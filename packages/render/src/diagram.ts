import { Graph, layout, type EdgeLabel, type GraphLabel, type NodeLabel, type Point } from "@dagrejs/dagre";
import { str } from "./typst.ts";

/**
 * Fenced diagrams become native PDF shapes and selectable text. Only numeric
 * coordinates, fixed drawing operations and escaped strings reach Typst.
 * Dagre sees synthetic ids, never input labels as keys or layout options.
 */
export const MAX_DIAGRAMS = 40;
const WIDTH = 300;
const HEIGHT = 380;

function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}

function pt(n: number): string {
  check(Number.isFinite(n), "invalid coordinate");
  return `${Math.round(n * 100) / 100}pt`;
}

const point = (x: number, y: number) => `(${pt(x)}, ${pt(y)})`;
const place = (x: number, y: number, body: string) => `place(top + left, dx: ${pt(x)}, dy: ${pt(y)}, ${body})`;

class Drawing {
  parts: string[] = [];

  text(x: number, y: number, width: number, text: string, size = 10, style = "") {
    check(width > 0 && text.length <= 60, "use a shorter label and leave space at the edges");
    this.parts.push(`diagram-text(${pt(x)}, ${pt(y)}, ${pt(width)}, ${pt(size)}, ${str(text)}${style})`);
  }

  rect(x: number, y: number, w: number, h: number, style: string) {
    this.parts.push(place(x, y, `rect(width: ${pt(w)}, height: ${pt(h)}, ${style})`));
  }

  node(x: number, y: number, w: number, h: number, name: string, dark = false) {
    const radius = name.endsWith("?") ? h / 2 : 3;
    this.rect(x - w / 2, y - h / 2, w, h, `radius: ${pt(radius)}, stroke: 1pt + ink, fill: ${dark ? "ink" : "white"}`);
    this.text(x, y, w - 12, name, 10, `, bold: true, inverse: ${dark}`);
  }

  circle(x: number, y: number, r: number, solid: boolean) {
    this.parts.push(place(x - r, y - r, `circle(radius: ${pt(r)}, ${solid ? "fill: ink" : "stroke: 1pt + ink"})`));
  }

  line(a: Point, b: Point, dashed = false, arrow = false) {
    const from = point(a.x, a.y);
    const to = point(b.x, b.y);
    const stroke = dashed ? '(thickness: 0.85pt, dash: "dashed")' : "1pt + ink";
    this.parts.push(`place(top + left, line(start: ${from}, end: ${to}, stroke: ${stroke}))`);
    if (!arrow) return;
    const angle = Math.atan2(b.y - a.y, b.x - a.x);
    const wing = (offset: number) => point(b.x - 6 * Math.cos(angle + offset), b.y - 6 * Math.sin(angle + offset));
    this.parts.push(`place(top + left, polygon(${to}, ${wing(0.46)}, ${wing(-0.46)}, fill: ink))`);
  }

  canvas(w: number, h: number): string {
    check(this.parts.length <= 110, "too many shapes, split the diagram");
    const k = Math.min(1, WIDTH / w, HEIGHT / h);
    check(k >= 0.76, "too dense for the tablet, split the diagram");
    const body = `block(width: ${pt(w + 4)}, height: ${pt(h + 4)}, inset: 2pt, breakable: false, clip: true, {
${this.parts.join("\n")}
})`;
    return `block(width: 100%, breakable: false, align(center, scale(${k * 100}%, reflow: true, ${body})))`;
  }
}

function connections(lines: string[]) {
  check(lines.length <= 12, "over 12 connections");
  return lines.map((line) => {
    const colon = line.indexOf(":");
    const path = colon < 0 ? line : line.slice(0, colon);
    const label = colon < 0 ? "" : line.slice(colon + 1).trim();
    const parts = path.split(/(--?>)/);
    check(parts.length === 3, "expected one A -> B: label per line");
    const from = parts[0]!.trim();
    const to = parts[2]!.trim();
    check(from && to && from.length <= 24 && to.length <= 24, "use names up to 24 characters");
    return { from, to, label, dashed: parts[1] === "-->" };
  });
}

type Connection = ReturnType<typeof connections>[number];

function flow(edges: Connection[], names: string[], horizontal: boolean): string {
  check(names.length <= 10, "over 10 nodes");
  const graph = new Graph<GraphLabel, NodeLabel, EdgeLabel>({ multigraph: true });
  graph.setGraph({ rankdir: horizontal ? "LR" : "TB", nodesep: 18, edgesep: 14, ranksep: 29, marginx: 2, marginy: 2 });
  const id = (name: string) => `n${names.indexOf(name)}`;
  for (const name of names) graph.setNode(id(name), { width: Math.max(60, name.length * 5.9 + 22), height: 26 });
  for (const [i, { from, to, label }] of edges.entries()) {
    check(label.length <= 24, "use edge labels up to 24 characters");
    graph.setEdge(id(from), id(to), { width: label ? 5.1 * label.length + 8 : 0, height: label ? 14 : 0, labelpos: "c" }, String(i));
  }
  layout(graph);
  const { width, height } = graph.graph();
  const d = new Drawing();
  for (const e of graph.edges()) {
    const edge = graph.edge(e);
    const { label, dashed } = edges[Number(e.name)]!;
    const points = edge.points!;
    for (let i = 1; i < points.length; i++) d.line(points[i - 1]!, points[i]!, dashed, i === points.length - 1);
    if (label) {
      const w = edge.width!;
      d.rect(edge.x! - w / 2, edge.y! - 7, w, 14, "fill: white");
      d.text(edge.x!, edge.y!, w - 4, label, 9);
    }
  }
  for (const name of names) {
    const node = graph.node(id(name));
    d.node(node.x!, node.y!, node.width, node.height, name, !graph.inEdges(id(name))?.length);
  }
  return d.canvas(width!, height!);
}

// Reserve a row per line before drawing the lifelines. Typst fits each
// line to the actual font width, so long messages don't shrink to one row.
function messageLines(text: string, width: number): string[] {
  const lines: string[] = [];
  for (const word of text.split(/\s+/)) {
    const last = lines.at(-1);
    if (last && (last.length + word.length + 1) * 5 <= width) lines[lines.length - 1] += " " + word;
    else lines.push(word);
  }
  check(lines.length <= 3, "shorten the message");
  return lines;
}

function sequence(edges: Connection[], names: string[]): string {
  check(names.length >= 2 && names.length <= 4, "use two to four participants");
  const d = new Drawing();
  const step = (WIDTH - 76) / (names.length - 1);
  const x = (name: string) => 38 + names.indexOf(name) * step;
  let y = 18;
  const messages = edges.map(({ from, to, label, dashed }) => {
    const a = x(from);
    const b = x(to);
    check(a !== b, "messages need two different participants");
    const w = Math.abs(b - a) - 8;
    const lines = messageLines(label, w);
    y += 28 + (lines.length - 1) * 12;
    return { a, b, w, y, lines, dashed };
  });
  const h = y + 18;
  for (const name of names) {
    d.node(x(name), 12, Math.min(74, step - 4), 23, name);
    d.line({ x: x(name), y: 24 }, { x: x(name), y: h }, true);
    d.circle(x(name), h, 2, true);
  }
  for (const { a, b, w, y, lines, dashed } of messages) {
    const top = y - 3 - 12 * lines.length;
    if (lines[0]) d.rect((a + b - w) / 2, top, w, lines.length * 12 + 1, "fill: white");
    lines.forEach((label, i) => {
      if (label) d.text((a + b) / 2, top + 6 + i * 12, w, label, 9.5);
    });
    d.line({ x: a, y }, { x: b, y }, dashed, true);
    d.circle(a, y, 1.8, true);
  }
  return d.canvas(WIDTH, h + 2);
}

function bars(lines: string[]): string {
  check(lines.length <= 12, "over 12 bars");
  const rows = lines.map((line) => {
    const m = /^([^:]+):\s*((\d+(?:\.\d+)?)\s*([^\d\s]*))$/.exec(line);
    check(m && m[2]!.length <= 12, "expected Name: 12 ms with nonnegative values");
    return { name: m[1]!.trim(), text: m[2]!, value: Number(m[3]), unit: m[4] };
  });
  check(rows.every((r) => r.unit === rows[0]!.unit), "use the same unit for all bars");
  const max = Math.max(...rows.map((r) => r.value)) || 1;
  const d = new Drawing();
  const x = Math.min(100, Math.max(...rows.map((r) => r.name.length)) * 5.8 + 12);
  const right = Math.max(...rows.map((r) => r.text.length)) * 5.8 + 10;
  for (const [i, row] of rows.entries()) {
    const y = 12 + 24 * i;
    const w = (WIDTH - x - right) * (row.value / max);
    d.text(x - 8, y, x - 8, row.name, 10, ", anchor: right");
    if (w > 0) d.rect(x, y - 5, w, 10, "fill: ink");
    d.text(x + w + 6, y, right - 6, row.text, 9.5, ", bold: true, anchor: left");
  }
  d.line({ x, y: 0 }, { x, y: rows.length * 24 });
  return d.canvas(WIDTH, rows.length * 24);
}

function sketch(lines: string[]): string {
  check(lines.length <= 48, "over 48 drawing operations");
  const d = new Drawing();
  let bottom = 0;
  for (const line of lines) {
    const [op, ...args] = line.split(/\s+/);
    const number = () => {
      const s = args.shift();
      check(s && /^\d{1,3}(?:\.\d{1,2})?$/.test(s), "expected a positive coordinate or zero");
      return Number(s);
    };
    const bounds = (x: number, y: number) => {
      check(x >= 0 && y >= 0 && x <= WIDTH && y <= HEIGHT, "outside the 300 by 380 drawing area");
      bottom = Math.max(bottom, y);
      return { x, y };
    };
    const { x, y } = bounds(number(), number());
    if (op === "label") {
      const label = args.join(" ");
      check(label && y >= 6, "leave room for the label");
      bounds(x, y + 6);
      d.text(x, y, 2 * Math.min(x, WIDTH - x), label);
    } else if (op === "box") {
      const w = number();
      const h = number();
      check(w >= 16 && h >= 16, "box too small");
      bounds(x + w, y + h);
      d.node(x + w / 2, y + h / 2, w, h, args.join(" "));
    } else if (op === "circle" || op === "dot") {
      const r = op === "dot" ? 2.2 : number();
      check(!args.length && r > 0, "expected circle x y radius or dot x y");
      bounds(x - r, y - r);
      bounds(x + r, y + r);
      d.circle(x, y, r, op === "dot");
    } else {
      check(op === "line" || op === "dash" || op === "arrow", "unknown sketch command");
      check(args.length >= 2 && args.length <= 32 && args.length % 2 === 0, "use 2 to 17 points per line");
      let a = { x, y };
      while (args.length) {
        const b = bounds(number(), number());
        d.line(a, b, op === "dash", op === "arrow" && !args.length);
        a = b;
      }
    }
  }
  return d.canvas(WIDTH, bottom + 2);
}

export function diagram(meta: string, source: string): string {
  check(source.length <= 3000, "over 3000 characters");
  const lines = source.split("\n").map((s) => s.trim()).filter(Boolean);
  check(lines.length, "empty diagram");
  const mode = meta.trim().toLowerCase();
  if (mode === "bars") return bars(lines);
  if (mode === "sketch") return sketch(lines);
  check(["flow", "flow lr", "sequence"].includes(mode), "expected flow, sequence, bars or sketch");
  const edges = connections(lines);
  const names = [...new Set(edges.flatMap(({ from, to }) => [from, to]))];
  if (mode === "sequence") return sequence(edges, names);
  return flow(edges, names, mode === "flow lr");
}
