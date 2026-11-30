# Components

Import everything from `../components` (barrel). Tokens come from `../theme`
(`colors`, `fonts`, `type`, `layout`, `contentBox`), page geometry from
`../pageGeometry` (`PAGE`, `DONE_BOX`, `P1`, `P2`, `P3`, `NOTE_MARGIN`, `pt()`),
the chain from `../pipeline` (`STAGES`, `STATUSES`).

All `at` / `duration` props are **frames relative to the scene start**. Everything
animates from `useCurrentFrame()`; never use CSS transitions, timers or
`Math.random()`.

## Scene skeleton (every chapter)

```tsx
export const meta = { id: "S05", chapter: "05", title: "Typesetting" };
export const C = buildCaptions(["First caption.", { text: "Second.", hold: 1.5 }, { pause: 2 }]);
export const durationInFrames = C.durationInFrames;
export const Scene: React.FC = () => (
  <SceneFrame chapter={meta.chapter} title={meta.title} stage="typeset" track={C}>…</SceneFrame>
);
```
Sync visuals to narration with `C.cue(i)` (start frame of caption i) and `C.end(i)`.

## Frame and captions

- **SceneFrame**: paper, chapter label, optional `stage` strip, captions, global progress bar, fade in/out. Children are laid out in the content box (1728 x 720, or 1728 x 690 with `stage`); `fullBleed` gives 1920x1080.
  `<SceneFrame chapter="03" title="The pipeline" track={C}>…</SceneFrame>`
- **buildCaptions(specs, opts?)**: strings, `{ text, seconds?, hold? }`, or `{ pause }`; returns `{ captions, durationInFrames, cue(i), end(i) }`. Default time per caption: max(3.5 s, words / 2.5 + 1 s); lead-in 0.8 s, gap 0.3 s, lead-out 1.2 s.
  `const C = buildCaptions(["…", { text: "…", hold: 2 }]);`
- **Captions**: renders the active caption (SceneFrame already does this).
  `<Captions captions={C.captions} />`
- **PipelineStrip**: the compact 7-stage "you are here" strip (SceneFrame renders it when `stage` is set).
  `<PipelineStrip active="ink" />`

## Motion (functions of the frame)

- **progress(frame, start, duration, easing?)** → 0..1 eased, clamped.
  `const p = progress(frame, 30, 20);`
- **fadeIn / fadeOut(frame, start, duration?)** → opacity.
  `style={{ opacity: fadeIn(frame, C.cue(1)) }}`
- **slideIn(frame, start, { from, distance, duration })** → style (opacity + translate).
  `<div style={slideIn(frame, 40, { from: "left" })}>…</div>`
- **appear(frame, fps, start, { from, distance, scale })** → spring style, no bounce.
  `<div style={appear(frame, fps, 40)}>…</div>`
- **Reveal**: wrapper that appears at `at` (and optionally fades `out`).
  `<Reveal at={40} from="left"><Chip>review</Chip></Reveal>`
- **lerpRect(a, b, t)**, **sec(s)**, **ease**, **easeInOut**: helpers for zoom/pan and timing.
  `const view = lerpRect(FULL_PAGE, P1.b7, progress(frame, 60, 40, easeInOut));`

## Pen (draws on like a pen; coordinates in the parent's px)

Each pen primitive renders its own overflow-visible SVG at the parent's origin, so it works
on the frame, in the content box, or inside a `TabletPage` (page px; use `width={12}` there).

- **DrawPath**: any SVG path, stroke-dashoffset draw-on (`dashed` fades in instead).
  `<DrawPath d="M 0 0 L 200 0" at={10} duration={20} color={colors.ink} width={3} />`
- **PenCircle**: hand-drawn ellipse around a rect (`pad` grows it).
  `<PenCircle {...P1.default90} pad={10} at={30} width={12} />`
- **PenUnderline**: slightly sagging underline.
  `<PenUnderline x1={148} x2={552} y={1418} at={60} width={12} />`
- **PenTick**: check mark in a box at x, y of `size`.
  `<PenTick {...{ x: P2.cb3.x, y: P2.cb3.y }} size={P2.cb3.w} at={20} width={12} />`
- **PenArrow**: curved hand-drawn arrow; head drawn after the shaft.
  `<PenArrow from={[936, 2096]} to={[1478, 2120]} bend={0.14} at={40} width={12} />`
- **PenBox**: hand-drawn rectangle.
  `<PenBox x={0} y={0} w={300} h={120} at={10} />`
- **HandNote**: Caveat text that writes on left to right, line by line (`\n`).
  `<HandNote x={1496} y={2050} text={"too long?\ntry 30s"} size={108} at={80} />`
- **smoothPath(points)**: Catmull-Rom path string through points, for custom strokes.

## Running example (page px, drop inside a TabletPage)

- **InkPage1** (`parts={["a1","a2"]}`): circle on "(default 90 s)", arrow, margin note "too long? try 30s", underline "three duplicate reviews". Timing offsets in `INK_P1_TIMING`.
  `<TabletPage page={1} width={480} device><InkPage1 at={30} /></TabletPage>`
- **InkPage2**: tick in cb3. **InkPage3**: answer "60 s, covers two syncs" (+ `doneAt`). **DoneTick**: tick in the footer Done box.
  `<TabletPage page={3} width={480}><InkPage3 at={20} doneAt={90} /></TabletPage>`

## Pages and device

- **TabletPage**: a real page PNG at `width` (height defaults to 4/3), optional `device` frame, `view` rect (page px) to zoom/pan, children in page px (1920 x 2560) at any size. `src="assets/overview-p1.png"` works too (that PNG is 1200x1600 but is stretched onto the same 1920x2560 coordinate space). `sheet={false}` drops the paper shadow; `tint` toggles the e-ink tint.
  `<TabletPage page={2} width={600} view={{ x: 100, y: 1450, w: 1400, h: 500 }} height={214} />`
- **Tablet**: the bare device frame around any children (`width`/`height` = screen size).
  `<Tablet width={420} height={560}>…</Tablet>`
- **tabletOuterSize(screenWidth)** → `{ width, height }` including bezel, for layout math. **FULL_PAGE**: the whole-page rect.

## Diagrams

- **Node**: labelled box with `subtitle`, `tags`, `active` (pen-blue), `dim`, `mono`; absolutely positioned.
  `<Node x={0} y={100} w={320} h={150} label="inkloop-hub" subtitle="Worker" tags={["D1", "R2"]} at={20} />`
- **Connector / Arrow**: clean line between points that draws on, optional `label`, `bend`, `dashed`, `arrow`.
  `<Connector from={[320, 175]} to={[600, 175]} at={40} label="service binding" />`
- **Chip / Tag**: small mono label; `tone` ink | pen | red | faint, `solid`.
  `<Chip tone="red">Idempotency-Key</Chip>`
- **Card**: panel with `title`, `meta`; absolute if `x`/`y` given, else in flow.
  `<Card x={0} y={0} w={600} title="review" meta="review.json" at={10}>…</Card>`
- **Callout**: pen-blue rounded outline drawn around a rect with a label (`labelPos`); scale `width`/`size` on pages.
  `<Callout x={1462} y={0} w={458} h={2560} label="note margin" at={30} width={8} size={80} />`
- **Ledger**: checklist rows that appear and tick (`state` tick | open | cross, `detail`).
  `<Ledger rows={[{ text: "479 tests pass", at: 20, state: "tick" }, { text: "Nothing is deployed", at: 40, state: "open" }]} />`
- **Highlight**: marker sweep behind inline text.
  `<p>… <Highlight at={50}>three duplicate reviews</Highlight> …</p>`

## Code

- **CodeBlock**: mono card with `title`, `startLine`, `lineNumbers`, `highlight` (line numbers) from `highlightAt`, optional `stagger`.
  `<CodeBlock title="review-plan.md" startLine={13} lines={[…]} highlight={[14]} highlightAt={60} at={10} />`
- **Terminal**: commands typed one by one (`at` each), output after typing, optional dim `comment`.
  `<Terminal steps={[{ cmd: "inkloop send plan.md --kind plan", at: 20, output: ["itm_3f9c2a1b7e0d4c5a6b7c  ae0a8a  received"] }]} />`

## Pipeline

- **PipelineDiagram**: chapter 03's chain + status track + travelling token + "hours or days" gap; `compact` and `loopAt` for chapter 21.
  `<PipelineDiagram y={140} stageAt={[0, 0, 0, 0, 0, 0, 0]} compact loopAt={30} />`
- **PageToken**: the small page icon.
