# @inkloop/ink

Supernote `.mark` sidecar to geometry and images. Pure TypeScript (plus `fast-png`, `fflate`, `pdf-lib`), no Node built-ins, runs in a Worker. Spec: `docs/spec.md` §6.

```ts
const mark = MarkFile.parse(bytes);            // throws MarkError {code}; zero bytes => status "empty"
inspectInk(mark, layout);                      // {status, pagesWithInk, done}
for (const ink of mark.inkPages()) {           // one page decoded at a time
  const a = analyzePage(ink, layout);          // {fields, clusters}
  const page = decodePage(pagePngBytes);
  renderOverview(page, ink, a.clusters);       // PNG, longest side 1600
  cropRegion(page, ink, rect_px);              // PNG, full resolution
}
assembleRegions(mark, layout, sha256, analyses);   // or analyzeInk(mark, layout, sha256)
await annotatedPdf(pdfBytes, mark.inkPages());
```

`@inkloop/ink/testing` has `InkCanvas` and `writeMark` for synthetic sidecars.

## Ink representation

`InkPage.data` is one byte per device pixel: 0 no ink, bit 7 highlighter, bits 0..6 darkness 1..127. White ink (the device's paint-over) is 0.

## Validation

- Decoding is pixel-identical to supernotelib 0.7.3 on every portrait page of the 30 real device files in supernote-typescript's test corpus (66 pages: N5 Manta `SN_FILE_VER_20230015` and `SN_FILE_VER_20260016`, A5X, A6X, N6), on files written by the earlier Python prototype's `synthmark.py`, and supernotelib decodes this package's writer output identically. Two real files and the synthetic ones are committed under `test/fixtures/` with supernotelib's renders.
- Not validated: a `.mark` from Nicholas's own Manta (Chauvet 3.31.45). The one real `.mark` in the corpus is an N5 `20230015` file; the `20260016` files are `.note`s, which share the container and RLE.
- Landscape pages are refused (`unsupported`).

## Thresholds

Documented next to the constants in `src/analyze.ts` (`BOX_FIELD_RULES`, `ANSWER_RULES`, `CLUSTER_RULES`). They were tuned on synthetic strokes and need checking against real ink.

## Cost (10-page Manta document, ink on every page, Apple M-series, Node 26)

Per page: decode 4 ms, analyze 16 ms, page PNG decode 40 ms, overview 110 ms, three crops 6 ms. `annotatedPdf` for 10 pages: 0.55 s. Live memory peaks at about 33 MB above the inputs when pages are processed one at a time.
