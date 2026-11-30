/**
 * Host side of the Typst engine (`wasm/src/lib.rs`).
 *
 * The module has no imports, so one `WebAssembly.Module` works in workerd and
 * Node alike. The instance is created on first use (not at Worker startup) and
 * thrown away after a trap, or when its memory has grown past what we want to
 * keep resident between jobs: wasm memory never shrinks, so dropping the
 * instance is the only way to give it back.
 */

interface Exports {
  memory: WebAssembly.Memory;
  init(): void;
  alloc(len: number): number;
  result_ptr(): number;
  result_len(): number;
  result_clear(): void;
  panic_message(): number;
  add_file(pathPtr: number, pathLen: number, dataPtr: number, dataLen: number): number;
  compile(ptr: number, len: number): number;
  doc_free(handle: number): void;
  doc_info(handle: number): number;
  doc_pdf(handle: number, identPtr: number, identLen: number): number;
  doc_png(handle: number, index: number, pixelPerPt: number): number;
  doc_regions(handle: number, bodyTop: number, bodyBottom: number): number;
  pdf_info(ptr: number, len: number): number;
  uncovered(ptr: number, len: number): number;
}

export interface Diagnostic {
  severity: "error" | "warning";
  message: string;
  hints: string[];
  line: number | null;
}

/** Typst rejected the document. `diagnostics` says why; their line numbers are lines of `source`. */
export class TypstCompileError extends Error {
  readonly diagnostics: Diagnostic[];
  readonly source: string;

  constructor(diagnostics: Diagnostic[], source = "") {
    super(`typst: ${diagnostics.map((d) => (d.line ? `line ${d.line}: ` : "") + d.message).join("; ")}`);
    this.diagnostics = diagnostics;
    this.source = source;
  }
}

/** Painted extent of a marked region on one page, in pt. */
export interface Region {
  id: string;
  page: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** Memory above which the instance is recycled after a job. */
const KEEP_RESIDENT_BYTES = 96 * 1024 * 1024;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export class TypstEngine {
  #module: WebAssembly.Module;
  #instance: Exports | undefined;
  #generation = 0;
  #peak = 0;
  #queue: Promise<unknown> = Promise.resolve();

  constructor(module: WebAssembly.Module) {
    this.#module = module;
  }

  /**
   * Runs `job` with the engine to itself. A Worker isolate interleaves
   * requests at every `await`; two documents alive at once would double the
   * peak memory, so jobs queue instead.
   */
  exclusive<T>(job: () => Promise<T>): Promise<T> {
    const run = this.#queue.then(job, job);
    this.#queue = run.then(
      () => this.#recycleIfLarge(),
      () => this.#recycleIfLarge(),
    );
    return run;
  }

  /** Most wasm linear memory any instance of this engine has held: the engine's share of the Worker's 128 MB. */
  get peakBytes(): number {
    return Math.max(this.#peak, this.residentBytes);
  }

  /** Bytes of wasm linear memory currently held (0 when no instance exists). It never shrinks while the instance lives. */
  get residentBytes(): number {
    return this.#instance?.memory.buffer.byteLength ?? 0;
  }

  /** Compiles Typst markup. `files` maps absolute virtual paths ("/src.pdf") to bytes. */
  compile(main: string, files: ReadonlyMap<string, Uint8Array> = new Map()): CompiledDocument {
    return this.#call((x) => {
      for (const [path, data] of files) {
        const [pp, pl] = this.#write(x, encoder.encode(path));
        const [dp, dl] = this.#write(x, data);
        this.#check(x, x.add_file(pp, pl, dp, dl));
      }
      const [ptr, len] = this.#write(x, encoder.encode(main));
      if (x.compile(ptr, len) !== 0) {
        const raw = this.#text(x);
        let diagnostics: Diagnostic[];
        try {
          diagnostics = JSON.parse(raw) as Diagnostic[];
        } catch {
          diagnostics = [{ severity: "error", message: raw, hints: [], line: null }];
        }
        throw new TypstCompileError(diagnostics, main);
      }
      const handle = new DataView(this.#bytes(x).buffer).getUint32(0, true);
      return new CompiledDocument(this, handle, this.#generation);
    });
  }

  /** Page count of a PDF, or an Error whose message starts with "encrypted" or "invalid". */
  pdfInfo(pdf: Uint8Array): { pages: number } {
    return this.#call((x) => {
      const [ptr, len] = this.#write(x, pdf);
      this.#check(x, x.pdf_info(ptr, len));
      return JSON.parse(this.#text(x)) as { pages: number };
    });
  }

  /**
   * Gives the instance's memory back now, ahead of something else that needs
   * the room (a large HTML DOM). The next call makes a fresh instance (~8 ms).
   * Only call it with no document alive, i.e. inside `exclusive`.
   */
  release(): void {
    if (this.#instance) this.#discard();
  }

  /** Characters of `text` that no bundled font can draw, each once. */
  uncovered(text: string): string {
    return this.#call((x) => {
      const [ptr, len] = this.#write(x, encoder.encode(text));
      this.#check(x, x.uncovered(ptr, len));
      return this.#text(x);
    });
  }

  /** @internal */
  isCurrent(generation: number): boolean {
    return generation === this.#generation;
  }

  /** @internal */
  docCall<T>(generation: number, f: (x: Exports) => T): T {
    if (generation !== this.#generation) throw new Error("typst document belongs to a discarded engine instance");
    return this.#call(f);
  }

  /** @internal */
  readBytes(x: Exports): Uint8Array {
    return this.#bytes(x);
  }

  /** @internal */
  readText(x: Exports): string {
    return this.#text(x);
  }

  /** @internal */
  check(x: Exports, status: number): void {
    this.#check(x, status);
  }

  /** @internal */
  write(x: Exports, bytes: Uint8Array): [number, number] {
    return this.#write(x, bytes);
  }

  #exports(): Exports {
    if (!this.#instance) {
      const instance = new WebAssembly.Instance(this.#module, {});
      const x = instance.exports as unknown as Exports;
      x.init();
      this.#instance = x;
    }
    return this.#instance;
  }

  #call<T>(f: (x: Exports) => T): T {
    const x = this.#exports();
    try {
      return f(x);
    } catch (e) {
      if (e instanceof WebAssembly.RuntimeError) {
        let detail = e.message;
        try {
          x.panic_message();
          detail = this.#text(x) || detail;
        } catch {
          // The instance is unusable; the trap message is all we have.
        }
        this.#discard();
        throw new Error(`typst engine trapped: ${detail}`);
      }
      throw e;
    }
  }

  #discard(): void {
    if (this.#instance) this.#peak = Math.max(this.#peak, this.#instance.memory.buffer.byteLength);
    this.#instance = undefined;
    this.#generation++;
  }

  #recycleIfLarge(): void {
    if (this.#instance && this.#instance.memory.buffer.byteLength > KEEP_RESIDENT_BYTES) this.#discard();
  }

  #write(x: Exports, bytes: Uint8Array): [number, number] {
    // alloc(0) would hand back a dangling pointer; Rust accepts it for an empty Vec.
    const ptr = x.alloc(bytes.length);
    new Uint8Array(x.memory.buffer, ptr, bytes.length).set(bytes);
    return [ptr, bytes.length];
  }

  #bytes(x: Exports): Uint8Array {
    const out = new Uint8Array(x.memory.buffer, x.result_ptr(), x.result_len()).slice();
    x.result_clear();
    return out;
  }

  #text(x: Exports): string {
    return decoder.decode(this.#bytes(x));
  }

  #check(x: Exports, status: number): void {
    if (status !== 0) throw new Error(this.#text(x));
  }
}

export class CompiledDocument {
  readonly pages: number;
  readonly warnings: Diagnostic[];
  private readonly engine: TypstEngine;
  private readonly handle: number;
  private readonly generation: number;
  #freed = false;

  constructor(engine: TypstEngine, handle: number, generation: number) {
    this.engine = engine;
    this.handle = handle;
    this.generation = generation;
    const info = this.#call((x) => {
      engine.check(x, x.doc_info(handle));
      return JSON.parse(engine.readText(x)) as { pages: number; warnings: Diagnostic[] };
    });
    this.pages = info.pages;
    this.warnings = info.warnings;
  }

  pdf(ident: string): Uint8Array {
    return this.#call((x) => {
      const [ptr, len] = this.engine.write(x, encoder.encode(ident));
      this.engine.check(x, x.doc_pdf(this.handle, ptr, len));
      return this.engine.readBytes(x);
    });
  }

  /** 8-bit grayscale PNG of page `index` (0-based). */
  png(index: number, pixelPerPt: number): Uint8Array {
    return this.#call((x) => {
      this.engine.check(x, x.doc_png(this.handle, index, pixelPerPt));
      return this.engine.readBytes(x);
    });
  }

  regions(bodyTop: number, bodyBottom: number): Region[] {
    return this.#call((x) => {
      this.engine.check(x, x.doc_regions(this.handle, bodyTop, bodyBottom));
      return JSON.parse(this.engine.readText(x)) as Region[];
    });
  }

  free(): void {
    if (this.#freed) return;
    // A document from a discarded instance went away with it.
    if (this.engine.isCurrent(this.generation)) this.#call((x) => x.doc_free(this.handle));
    this.#freed = true;
  }

  #call<T>(f: (x: Exports) => T): T {
    if (this.#freed) throw new Error("typst document already freed");
    return this.engine.docCall(this.generation, f);
  }
}
