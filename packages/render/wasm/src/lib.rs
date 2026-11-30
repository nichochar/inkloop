//! inkloop's Typst engine for Cloudflare Workers.
//!
//! A WebAssembly module with no imports that does exactly what the press Worker
//! needs: compile Typst markup (fonts compiled in), export the PDF, rasterise one
//! page at a time to an 8-bit grayscale PNG, and report where marked regions
//! ended up. Everything is synchronous and in memory: the caller hands over
//! every file before compiling, so Typst never needs I/O.
//!
//! The ABI is deliberately plain (pointers, lengths, handles) instead of
//! wasm-bindgen glue, so the host can throw an instance away and make a fresh
//! one after a trap. Calls return a status (0 ok, 1 error); the payload (bytes,
//! JSON, or an error message) is left in a result buffer read with
//! `result_ptr`/`result_len`.

use std::cell::RefCell;
use std::collections::HashMap;
use std::sync::LazyLock;

use typst::diag::{FileError, FileResult, Severity, SourceDiagnostic};
use typst::foundations::{Bytes, Content, Datetime, Duration, Smart, Value};
use typst::introspection::{MetadataElem, Tag};
use typst::layout::{Frame, FrameItem, Point, Transform};
use typst::syntax::{FileId, RootedPath, Source, VirtualPath, VirtualRoot};
use typst::text::{Font, FontBook};
use typst::utils::LazyHash;
use typst::{Library, LibraryExt, World, WorldExt};
use typst_layout::PagedDocument;

static FONT_DATA: &[&[u8]] = &[
    include_bytes!("../fonts/Literata-Regular.ttf"),
    include_bytes!("../fonts/Literata-Italic.ttf"),
    include_bytes!("../fonts/Literata-SemiBold.ttf"),
    include_bytes!("../fonts/Literata-Bold.ttf"),
    include_bytes!("../fonts/Literata-BoldItalic.ttf"),
    include_bytes!("../fonts/JetBrainsMonoNL-Regular.ttf"),
    include_bytes!("../fonts/JetBrainsMonoNL-Bold.ttf"),
    // Maths (OpenType MATH table), Book weight: darker strokes than Regular, which suits e-ink.
    include_bytes!("../fonts/NewCMMath-Book.otf"),
    // Fallbacks, picked by coverage: monochrome emoji (colour emoji dither badly
    // on e-ink), then arrows, check marks, box drawing and other symbols.
    include_bytes!("../fonts/NotoEmoji-VF.ttf"),
    include_bytes!("../fonts/NotoSansSymbols2-Regular.ttf"),
];

struct Fonts {
    book: LazyHash<FontBook>,
    fonts: Vec<Font>,
}

static FONTS: LazyLock<Fonts> = LazyLock::new(|| {
    let fonts: Vec<Font> = FONT_DATA.iter().flat_map(|data| Font::iter(Bytes::new(*data))).collect();
    Fonts { book: LazyHash::new(FontBook::from_fonts(&fonts)), fonts }
});

static LIBRARY: LazyLock<LazyHash<Library>> = LazyLock::new(|| LazyHash::new(Library::default()));

thread_local! {
    static RESULT: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
    static PANIC: RefCell<String> = const { RefCell::new(String::new()) };
    static FILES: RefCell<HashMap<FileId, Bytes>> = RefCell::new(HashMap::new());
    static DOCS: RefCell<Vec<Option<Doc>>> = const { RefCell::new(Vec::new()) };
}

struct Doc {
    doc: PagedDocument,
    warnings: String,
}

fn file_id(path: &str) -> Result<FileId, String> {
    let vpath = VirtualPath::new(path).map_err(|e| format!("bad path {path}: {e:?}"))?;
    Ok(RootedPath::new(VirtualRoot::Project, vpath).intern())
}

struct InkWorld {
    main: Source,
    files: HashMap<FileId, Bytes>,
}

impl World for InkWorld {
    fn library(&self) -> &LazyHash<Library> {
        &LIBRARY
    }

    fn book(&self) -> &LazyHash<FontBook> {
        &FONTS.book
    }

    fn main(&self) -> FileId {
        self.main.id()
    }

    fn source(&self, id: FileId) -> FileResult<Source> {
        if id == self.main.id() { Ok(self.main.clone()) } else { Err(FileError::NotSource) }
    }

    fn file(&self, id: FileId) -> FileResult<Bytes> {
        if id == self.main.id() {
            return Ok(Bytes::from_string(self.main.clone()));
        }
        self.files.get(&id).cloned().ok_or_else(|| FileError::NotFound(id.vpath().get_without_slash().into()))
    }

    fn font(&self, index: usize) -> Option<Font> {
        FONTS.fonts.get(index).cloned()
    }

    // The printed date comes from the caller, so output never depends on the clock.
    fn today(&self, _offset: Option<Duration>) -> Option<Datetime> {
        None
    }
}

fn set_result(bytes: Vec<u8>) {
    RESULT.with(|r| *r.borrow_mut() = bytes);
}

fn finish(result: Result<Vec<u8>, String>) -> u32 {
    match result {
        Ok(bytes) => {
            set_result(bytes);
            0
        }
        Err(message) => {
            set_result(message.into_bytes());
            1
        }
    }
}

/// # Safety
/// `ptr..ptr+len` must be memory obtained from `alloc` and filled by the host.
unsafe fn input(ptr: *mut u8, len: usize) -> Vec<u8> {
    unsafe { Vec::from_raw_parts(ptr, len, len) }
}

fn with_doc<T>(handle: u32, f: impl FnOnce(&Doc) -> Result<T, String>) -> Result<T, String> {
    DOCS.with(|docs| {
        let docs = docs.borrow();
        let doc = docs.get(handle as usize).and_then(|d| d.as_ref()).ok_or("unknown document handle")?;
        f(doc)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn init() {
    std::panic::set_hook(Box::new(|info| PANIC.with(|p| *p.borrow_mut() = info.to_string())));
    LazyLock::force(&FONTS);
    LazyLock::force(&LIBRARY);
}

#[unsafe(no_mangle)]
pub extern "C" fn alloc(len: usize) -> *mut u8 {
    let mut buf = Vec::<u8>::with_capacity(len);
    let ptr = buf.as_mut_ptr();
    std::mem::forget(buf);
    ptr
}

#[unsafe(no_mangle)]
pub extern "C" fn result_ptr() -> *const u8 {
    RESULT.with(|r| r.borrow().as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn result_len() -> usize {
    RESULT.with(|r| r.borrow().len())
}

/// Releases the result buffer so a large PNG or PDF does not linger.
#[unsafe(no_mangle)]
pub extern "C" fn result_clear() {
    set_result(Vec::new());
}

/// The panic message of the last trap, written into the result buffer. Only
/// meant to be called on an instance that is about to be discarded.
#[unsafe(no_mangle)]
pub extern "C" fn panic_message() -> u32 {
    let message = PANIC.with(|p| p.borrow().clone());
    set_result(message.into_bytes());
    0
}

/// Adds a binary file (source PDF, inlined image) for the next `compile`.
///
/// # Safety
/// Both ranges must come from `alloc`; ownership passes to the module.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn add_file(path_ptr: *mut u8, path_len: usize, data_ptr: *mut u8, data_len: usize) -> u32 {
    let path = unsafe { input(path_ptr, path_len) };
    let data = unsafe { input(data_ptr, data_len) };
    finish((|| {
        let path = String::from_utf8(path).map_err(|_| "path is not utf-8")?;
        let id = file_id(&path)?;
        FILES.with(|f| f.borrow_mut().insert(id, Bytes::new(data)));
        Ok(Vec::new())
    })())
}

/// Compiles Typst markup with the files added so far (which are then
/// forgotten). Ok: the result is a 4-byte little-endian document handle.
/// Error: the result is a JSON array of diagnostics.
///
/// # Safety
/// The range must come from `alloc`; ownership passes to the module.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn compile(main_ptr: *mut u8, main_len: usize) -> u32 {
    let main = unsafe { input(main_ptr, main_len) };
    let files = FILES.with(|f| std::mem::take(&mut *f.borrow_mut()));
    finish((|| {
        let main = String::from_utf8(main).map_err(|_| "main is not utf-8")?;
        let world = InkWorld { main: Source::new(file_id("/main.typ")?, main), files };
        let result = typst::compile::<PagedDocument>(&world);
        // Typst memoizes layout and image decoding in global caches that are
        // meant for incremental recompiles. We never recompile, and in a 128 MB
        // isolate they are the difference between fitting and not.
        typst::comemo::evict(0);
        let warnings = diagnostics_json(&world, &result.warnings);
        let doc = result.output.map_err(|errors| diagnostics_json(&world, &errors))?;
        let handle = DOCS.with(|docs| {
            let mut docs = docs.borrow_mut();
            let slot = docs.iter().position(Option::is_none).unwrap_or_else(|| {
                docs.push(None);
                docs.len() - 1
            });
            docs[slot] = Some(Doc { doc, warnings });
            slot as u32
        });
        Ok(handle.to_le_bytes().to_vec())
    })())
}

fn diagnostics_json(world: &InkWorld, diags: &[SourceDiagnostic]) -> String {
    let list: Vec<serde_json::Value> = diags
        .iter()
        .map(|d| {
            let line = d.span.id().filter(|id| *id == world.main.id()).and_then(|_| {
                let range = world.range(d.span)?;
                world.main.lines().byte_to_line(range.start).map(|l| l + 1)
            });
            serde_json::json!({
                "severity": if d.severity == Severity::Error { "error" } else { "warning" },
                "message": d.message.as_str(),
                "hints": d.hints.iter().map(|h| h.v.as_str()).collect::<Vec<_>>(),
                "line": line,
            })
        })
        .collect();
    serde_json::Value::Array(list).to_string()
}

#[unsafe(no_mangle)]
pub extern "C" fn doc_free(handle: u32) {
    DOCS.with(|docs| {
        if let Some(slot) = docs.borrow_mut().get_mut(handle as usize) {
            *slot = None;
        }
    });
}

/// JSON `{"pages": n, "warnings": [...]}`.
#[unsafe(no_mangle)]
pub extern "C" fn doc_info(handle: u32) -> u32 {
    finish(with_doc(handle, |d| {
        Ok(format!("{{\"pages\":{},\"warnings\":{}}}", d.doc.pages().len(), d.warnings).into_bytes())
    }))
}

/// Exports the PDF. `ident` must be stable for the document so typesetting
/// the same input again yields the same PDF identifier.
///
/// # Safety
/// The range must come from `alloc`; ownership passes to the module.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn doc_pdf(handle: u32, ident_ptr: *mut u8, ident_len: usize) -> u32 {
    let ident = String::from_utf8_lossy(&unsafe { input(ident_ptr, ident_len) }).into_owned();
    finish(with_doc(handle, |d| {
        let options = typst_pdf::PdfOptions { ident: Smart::Custom(ident), ..Default::default() };
        let pdf = typst_pdf::pdf(&d.doc, &options)
            .map_err(|errors| errors.iter().map(|e| e.message.as_str()).collect::<Vec<_>>().join("; "));
        typst::comemo::evict(0);
        pdf
    }))
}

/// Rasterises one page (0-based) to an 8-bit grayscale PNG.
#[unsafe(no_mangle)]
pub extern "C" fn doc_png(handle: u32, index: usize, pixel_per_pt: f64) -> u32 {
    finish(with_doc(handle, |d| {
        let page = d.doc.pages().get(index).ok_or("page out of range")?;
        let options = typst_render::RenderOptions { pixel_per_pt: pixel_per_pt.into(), render_bleed: false };
        let pixmap = typst_render::render(page, &options);
        // Rasterised PDF pages and images are cached per page; drop them before the next one.
        typst::comemo::evict(0);
        let (w, h) = (pixmap.width(), pixmap.height());
        // Pages are painted on opaque white, so premultiplied RGB is plain RGB.
        let gray: Vec<u8> = pixmap
            .data()
            .chunks_exact(4)
            .map(|p| ((p[0] as u32 * 299 + p[1] as u32 * 587 + p[2] as u32 * 114 + 500) / 1000) as u8)
            .collect();
        drop(pixmap);
        let mut out = Vec::with_capacity(gray.len() / 8);
        let mut encoder = png::Encoder::new(&mut out, w, h);
        encoder.set_color(png::ColorType::Grayscale);
        encoder.set_depth(png::BitDepth::Eight);
        encoder.set_compression(png::Compression::Fast);
        let mut writer = encoder.write_header().map_err(|e| e.to_string())?;
        writer.write_image_data(&gray).map_err(|e| e.to_string())?;
        writer.finish().map_err(|e| e.to_string())?;
        Ok(out)
    }))
}

/// Where marked regions ended up: JSON `[{id, page, x0, y0, x1, y1}]` in pt.
///
/// A region starts at `#metadata((s: id))` and ends at `#metadata((e: id))`.
/// Its extent is the union of everything painted in between, per page, so a
/// region that breaks across pages yields one entry per page. With
/// `clip: true` in the start marker, items entirely outside the body band
/// (`body_top..body_bottom`: running header and footer) are ignored. Shapes
/// count by geometry without stroke, so a stroked box reports the centre line
/// of its outline.
#[unsafe(no_mangle)]
pub extern "C" fn doc_regions(handle: u32, body_top: f64, body_bottom: f64) -> u32 {
    finish(with_doc(handle, |d| {
        let mut walker =
            Walker { open: Vec::new(), out: Vec::new(), index: HashMap::new(), page: 0, body: (body_top, body_bottom) };
        for (i, page) in d.doc.pages().iter().enumerate() {
            walker.page = i + 1;
            walker.frame(&page.frame, Transform::identity());
        }
        let list: Vec<serde_json::Value> = walker
            .out
            .iter()
            .map(|r| serde_json::json!({ "id": r.id, "page": r.page, "x0": r.x0, "y0": r.y0, "x1": r.x1, "y1": r.y1 }))
            .collect();
        Ok(serde_json::Value::Array(list).to_string().into_bytes())
    }))
}

/// Characters of the text that no bundled font has a glyph for, each once, in
/// order of first appearance (UTF-8). Invisible characters are skipped: they
/// never need a glyph.
///
/// # Safety
/// The range must come from `alloc`; ownership passes to the module.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn uncovered(ptr: *mut u8, len: usize) -> u32 {
    let text = String::from_utf8_lossy(&unsafe { input(ptr, len) }).into_owned();
    let mut seen = std::collections::HashSet::new();
    let mut out = String::new();
    for c in text.chars() {
        if c.is_whitespace() || c.is_control() || invisible(c) || !seen.insert(c) {
            continue;
        }
        if !FONTS.fonts.iter().any(|f| f.info().coverage.contains(c as u32)) {
            out.push(c);
        }
    }
    finish(Ok(out.into_bytes()))
}

/// Zero-width and joining characters, variation selectors, tag characters.
fn invisible(c: char) -> bool {
    matches!(c as u32, 0x200B..=0x200F | 0x2028..=0x202E | 0x2060..=0x206F | 0xFE00..=0xFE0F | 0xFEFF | 0xE0000..=0xE007F)
}

/// Checks a PDF before it is placed. Ok: JSON `{"pages": n}`. Error: a message
/// starting with "encrypted" or "invalid".
///
/// # Safety
/// The range must come from `alloc`; ownership passes to the module.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pdf_info(ptr: *mut u8, len: usize) -> u32 {
    let data = unsafe { input(ptr, len) };
    finish(match hayro_syntax::Pdf::new(data) {
        Ok(pdf) => Ok(format!("{{\"pages\":{}}}", pdf.pages().len()).into_bytes()),
        Err(hayro_syntax::LoadPdfError::Decryption(e)) => Err(format!("encrypted: {e:?}")),
        Err(hayro_syntax::LoadPdfError::Invalid) => Err("invalid: not a readable PDF".into()),
    })
}

struct OpenRegion {
    id: String,
    clip: bool,
}

struct Extent {
    id: String,
    page: usize,
    x0: f64,
    y0: f64,
    x1: f64,
    y1: f64,
}

struct Walker {
    open: Vec<OpenRegion>,
    out: Vec<Extent>,
    index: HashMap<(String, usize), usize>,
    page: usize,
    body: (f64, f64),
}

enum Marker {
    Start(String, bool),
    End(String),
}

fn marker(content: &Content) -> Option<Marker> {
    let meta = content.to_packed::<MetadataElem>()?;
    let Value::Dict(dict) = &meta.value else { return None };
    let text = |k: &str| match dict.get(k) {
        Ok(Value::Str(s)) => Some(s.to_string()),
        _ => None,
    };
    if let Some(id) = text("s") {
        Some(Marker::Start(id, matches!(dict.get("clip"), Ok(Value::Bool(true)))))
    } else {
        text("e").map(Marker::End)
    }
}

impl Walker {
    fn frame(&mut self, frame: &Frame, ts: Transform) {
        for (pos, item) in frame.items() {
            match item {
                FrameItem::Group(group) => {
                    let inner = ts.pre_concat(Transform::translate(pos.x, pos.y)).pre_concat(group.transform);
                    self.frame(&group.frame, inner);
                }
                FrameItem::Tag(Tag::Start(content, _)) => match marker(content) {
                    Some(Marker::Start(id, clip)) => self.open.push(OpenRegion { id, clip }),
                    Some(Marker::End(id)) => self.open.retain(|r| r.id != id),
                    None => {}
                },
                FrameItem::Text(text) => {
                    let m = text.font.metrics();
                    let min = Point::new(pos.x, pos.y - m.ascender.at(text.size));
                    let max = Point::new(pos.x + text.width(), pos.y - m.descender.at(text.size));
                    self.paint(min, max, ts);
                }
                FrameItem::Shape(shape, _) => {
                    let bbox = shape.bbox(false);
                    self.paint(*pos + bbox.min, *pos + bbox.max, ts);
                }
                FrameItem::Image(_, size, _) => self.paint(*pos, *pos + size.to_point(), ts),
                FrameItem::Link(..) | FrameItem::Tag(Tag::End(..)) => {}
            }
        }
    }

    fn paint(&mut self, min: Point, max: Point, ts: Transform) {
        if self.open.is_empty() {
            return;
        }
        let corners = [
            min.transform(ts),
            Point::new(max.x, min.y).transform(ts),
            Point::new(min.x, max.y).transform(ts),
            max.transform(ts),
        ];
        let xs = corners.map(|p| p.x.to_pt());
        let ys = corners.map(|p| p.y.to_pt());
        let x0 = xs.iter().copied().fold(f64::INFINITY, f64::min);
        let x1 = xs.iter().copied().fold(f64::NEG_INFINITY, f64::max);
        let y0 = ys.iter().copied().fold(f64::INFINITY, f64::min);
        let y1 = ys.iter().copied().fold(f64::NEG_INFINITY, f64::max);
        let outside_body = y1 <= self.body.0 || y0 >= self.body.1;
        for region in &self.open {
            if region.clip && outside_body {
                continue;
            }
            let key = (region.id.clone(), self.page);
            match self.index.get(&key) {
                Some(&i) => {
                    let e = &mut self.out[i];
                    e.x0 = e.x0.min(x0);
                    e.y0 = e.y0.min(y0);
                    e.x1 = e.x1.max(x1);
                    e.y1 = e.y1.max(y1);
                }
                None => {
                    self.index.insert(key, self.out.len());
                    self.out.push(Extent { id: region.id.clone(), page: self.page, x0, y0, x1, y1 });
                }
            }
        }
    }
}
