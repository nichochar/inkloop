import type { Nodes, Root } from "mdast";
import { LayoutMap } from "@inkloop/core";
import { describe, expect, it } from "vitest";
import { emit } from "../src/emit.ts";
import { ALLOWED_IDENTIFIERS, checkTypstMath, latexHazard, MAX_FORMULA_CELLS, MAX_FORMULA_CHARS, MAX_FORMULA_DEPTH, texToTypst } from "../src/math.ts";
import { parseMarkdown } from "../src/sources.ts";
import { preamble } from "../src/template.ts";
import { engine, inkInMargin, run } from "./helpers.ts";

/** Node types in document order (depth first), for checking what the parser made of the input. */
function types(root: Root): string[] {
  const out: string[] = [];
  const walk = (n: Nodes) => {
    out.push(n.type);
    if ("children" in n) for (const c of n.children as Nodes[]) walk(c);
  };
  walk(root);
  return out;
}

const mathNodes = (md: string) => {
  const out: { type: string; value: string }[] = [];
  const walk = (n: Nodes) => {
    if (n.type === "math" || n.type === "inlineMath") out.push({ type: n.type, value: n.value });
    if ("children" in n) for (const c of n.children as Nodes[]) walk(c);
  };
  walk(parseMarkdown(md, "").root);
  return out;
};

describe("where markdown has maths", () => {
  it("reads $...$ as inline maths", () => {
    expect(mathNodes("Let $x^2 + y^2 = r^2$ hold, and $a+b$.")).toEqual([
      { type: "inlineMath", value: "x^2 + y^2 = r^2" },
      { type: "inlineMath", value: "a+b" },
    ]);
    expect(mathNodes("powers: $2^{10}$ and $\\frac{1}{2}$")).toHaveLength(2);
  });

  it("leaves prose about money alone", () => {
    for (const prose of [
      "The textbook costs $5 and the workbook $10.",
      "Between $5-$10 per seat.",
      "Prices: $5/$10.",
      "It was US$5 and then US$10.",
      "I paid $5, he paid $6.",
      "costs $5 (or $3 on sale)",
      "Escaped \\$x\\$ stays text.",
      "A $ sign alone, and $ x$ or $x $ with spaces inside.",
      "Ends with $x$5 is money after maths.",
    ]) {
      expect(mathNodes(prose), prose).toEqual([]);
    }
  });

  it("does not see maths inside code", () => {
    expect(mathNodes("Use `$x$` literally.\n\n```sh\necho $HOME $PATH\n```\n")).toEqual([]);
  });

  it("reads $$ blocks, a paragraph of only $$...$$, and math or latex fences as display maths", () => {
    const md = "$$\n\\int_0^1 x\\,dx\n$$\n\n$$e^{i\\pi} = -1$$\n\n```math\na^2\n```\n\n```latex\n\\frac{a}{b}\n```\n\nInline $$x$$ in text.\n";
    expect(mathNodes(md)).toEqual([
      { type: "math", value: "\\int_0^1 x\\,dx" },
      { type: "math", value: "e^{i\\pi} = -1" },
      { type: "math", value: "a^2" },
      { type: "math", value: "\\frac{a}{b}" },
      { type: "inlineMath", value: "x" },
    ]);
  });

  it("keeps a latex fence holding a document as code", () => {
    const root = parseMarkdown("```latex\n\\documentclass{article}\n\\begin{document}\nHi\n\\end{document}\n```\n", "").root;
    expect(types(root)).toEqual(["root", "code"]);
  });

  it("stays linear on paragraphs of lone dollars", () => {
    const started = performance.now();
    parseMarkdown("$a ".repeat(20_000) + "\n\n" + "$$b ".repeat(20_000), "");
    expect(performance.now() - started).toBeLessThan(2000);
  });
});

/** Formulas a maths or CS lesson uses. Each must convert and compile on its own. */
const LESSON = [
  "\\frac{a}{b}", "\\dfrac{\\sin\\theta}{\\cos\\theta}", "\\sqrt{2}", "\\sqrt[3]{x^2+1}", "\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}",
  "\\int_0^{\\pi} \\sin x \\, dx = 2", "\\lim_{x \\to 0} \\frac{\\sin x}{x} = 1", "\\alpha, \\beta, \\gamma, \\Delta, \\theta, \\varphi, \\omega, \\Omega",
  "x_i^2 + y_{ij}^{k+1}", "\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}", "\\begin{bmatrix} 1 & 0 \\\\ 0 & 1 \\end{bmatrix}",
  "\\begin{vmatrix} a & b \\\\ c & d \\end{vmatrix} = ad - bc", "|x| = \\begin{cases} x & \\text{if } x \\ge 0 \\\\ -x & \\text{otherwise} \\end{cases}",
  "\\begin{aligned} \\sin^2\\theta + \\cos^2\\theta &= 1 \\\\ \\tan^2\\theta + 1 &= \\sec^2\\theta \\end{aligned}",
  "\\begin{align*} a &= b \\\\ c &= d \\end{align*}", "\\text{area} = \\pi r^2", "\\mathbb{R}, \\mathbb{N}, \\mathbb{Z}", "\\vec{v} \\cdot \\hat{n}",
  "\\mathbf{F} = m\\mathbf{a}", "\\sin x, \\cos x, \\tan x, \\log_2 n, \\ln x, \\exp(x), \\arcsin x", "\\left( \\frac{a}{b} \\right)^2",
  "\\left\\{ x \\mid x > 0 \\right\\}", "O(n \\log n)", "\\forall x \\in A, \\exists y \\notin B", "a \\leq b \\neq c \\geq d \\approx e",
  "f: A \\to B, x \\mapsto x^2", "\\binom{n}{k}", "\\overline{AB}", "\\angle ABC = 90^\\circ", "\\partial f / \\partial x", "\\nabla \\cdot \\mathbf{E}",
  "\\operatorname{argmax}_x f(x)", "\\mathcal{O}(1)", "\\lfloor x \\rfloor + \\lceil y \\rceil", "\\prod_{k=1}^n k = n!", "\\|x\\|, \\lVert x \\rVert, \\langle u, v \\rangle",
  "\\bar{x}, \\dot{x}, \\ddot{x}, \\tilde{x}, \\widehat{AB}, \\overrightarrow{AB}", "\\iint_D f\\,dA", "\\frac{\\partial^2 u}{\\partial x^2}",
  "\\cfrac{1}{1+\\cfrac{1}{x}}", "\\sum_{\\substack{i<n \\\\ j<m}} a_{ij}", "\\overset{?}{=}", "p \\land q, \\neg p, a \\oplus b, a \\otimes b",
  "\\hbar, \\ell, \\aleph_0, f^\\prime", "E = mc^2 \\tag{1}", "\\big( x \\big), \\Big[ x \\Big]", "\\begin{array}{c|c} a & b \\\\ \\hline c & d \\end{array}",
  "x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}", "T(n) = 2T(n/2) + O(n) \\Rightarrow T(n) = O(n \\log n)", "\\mathbb{E}[X] = \\sum_x x\\,P(X = x)",
  "e^{i\\pi} + 1 = 0", "\\begin{smallmatrix} a & b \\\\ c & d \\end{smallmatrix}", "\\begin{split} a &= b + c \\\\ &= d \\end{split}",
];

const pre = preamble({ title: "t", docId: "d", date: "2026-11-29", revision: 1 });

describe("LaTeX to Typst", () => {
  it("converts and compiles every formula a lesson uses", () => {
    const failures: string[] = [];
    for (const tex of LESSON) {
      const c = texToTypst(tex);
      if (!c.ok) {
        failures.push(`${tex}: ${c.reason}`);
        continue;
      }
      try {
        engine.compile(`${pre}#{\n$${c.typst}$\nmathblock(0, $${c.typst}$)\n}\n`).free();
      } catch (e) {
        failures.push(`${tex} -> ${c.typst}: ${(e as Error).message}`);
      }
    }
    expect(failures).toEqual([]);
  });

  it("refuses commands it cannot or must not convert", () => {
    for (const [tex, why] of [
      ["\\boxed{x}", /unknown name boxed/],
      ["\\textcolor{red}{x}", /embedded code/],
      ["\\hspace{1cm} x", /embedded code/],
      ["\\color{red} x", /unknown name color/],
      ["\\def\\foo{\\foo}\\foo", /\\def is not supported/],
      ["\\newcommand{\\a}{\\a \\a}\\a", /\\newcommand is not supported/],
      ["\\input{/etc/passwd}", /\\input is not supported/],
      ["\\read", /unknown name read/],
      ["\\frac{1}{", /Unmatched/],
      ["\\left( x", /Unmatched/],
      ["}", /Unmatched/],
      ["", /empty/],
    ] as const) {
      const c = texToTypst(tex);
      expect(c.ok, tex).toBe(false);
      if (!c.ok) expect(c.reason, tex).toMatch(why);
    }
  });

  it("bounds size, nesting and matrix cells before converting", () => {
    expect(latexHazard("x".repeat(MAX_FORMULA_CHARS + 1))).toMatch(/longer than/);
    expect(latexHazard("{".repeat(MAX_FORMULA_DEPTH + 1) + "x" + "}".repeat(MAX_FORMULA_DEPTH + 1))).toMatch(/nested more than/);
    expect(latexHazard("\\left(".repeat(MAX_FORMULA_DEPTH + 1))).toMatch(/nested more than/);
    expect(latexHazard("a & ".repeat(MAX_FORMULA_CELLS + 1))).toMatch(/matrix cells/);
    expect(latexHazard("\\{ \\} \\& ".repeat(100))).toBeUndefined();
    // Nesting without braces (\frac\frac\frac...) counts too: the converter's time doubles per level.
    expect(latexHazard("\\frac".repeat(40) + " x".repeat(41))).toMatch(/nested more than/);
    expect(latexHazard("\\sqrt".repeat(40) + " x")).toMatch(/nested more than/);
    expect(latexHazard("\\hat\\hat{\\vec".repeat(5) + " x" + "}".repeat(5))).toMatch(/nested more than/);
    expect(latexHazard("\\alpha \\beta \\gamma \\delta \\epsilon \\zeta \\eta \\theta \\iota \\kappa \\lambda \\mu \\nu \\xi")).toBeUndefined();
  });

  it("converts the worst formula within the limits quickly", () => {
    const deepest = "\\frac{".repeat(MAX_FORMULA_DEPTH) + "x" + "}{y}".repeat(MAX_FORMULA_DEPTH);
    const chained = "\\hat".repeat(MAX_FORMULA_DEPTH) + " x";
    const wide = Array.from({ length: 30 }, () => "\\sqrt{\\sqrt{\\sqrt{\\sqrt{\\sqrt{\\sqrt{\\sqrt{\\sqrt{x}}}}}}}}").join("+").slice(0, MAX_FORMULA_CHARS);
    for (const tex of [deepest, chained, wide, "a & ".repeat(MAX_FORMULA_CELLS - 1) + "a"]) {
      const started = performance.now();
      texToTypst(tex);
      expect(performance.now() - started, tex.slice(0, 40)).toBeLessThan(250);
    }
  });
});

describe("the Typst maths allowlist", () => {
  it("accepts what the converter emits for lessons", () => {
    for (const code of ['mat(delim: "[", 1, 0; 0, 1)', "mat(delim: #none, augment: #1, align: #center, a, b; c, d)", 'cases(x & "if " x >= 0, -x)', "arrow.r.double", "op(\"argmax\")_x", 'x \\/ 2 "a\\"b"']) {
      expect(checkTypstMath(code), code).toBeUndefined();
    }
  });

  it("rejects every way out of maths mode or into code", () => {
    const cases: [string, RegExp][] = [
      ['read("/etc/passwd")', /unknown name read/],
      ['std.read("x")', /unknown name std/],
      ['#read("x")', /embedded code/],
      ['#import "x"', /embedded code/],
      ["#none.x", /embedded code/],
      ["#none(1)", /embedded code/],
      ["#nonex", /embedded code/],
      ["#{1}", /embedded code/],
      ["#(1)", /embedded code/],
      ["x $ #panic()", /unescaped \$/],
      ["x // comment eats the closing dollar", /comment/],
      ["x /* comment", /comment/],
      ["x */", /comment/],
      ["x \\", /trailing backslash/],
      ["x \\u{24}", /bad escape/],
      ['"unterminated', /unterminated text/],
      ['"bad \\q escape"', /bad escape in text/],
      ["x\ny", /line break/],
      ["x\u2028y", /line break/],
      ['answer("ans9", none, 3)', /unknown name answer/],
      ['blk("done-p1", x)', /unknown name blk/],
      // A hyphen is minus in maths, so hyphenated preamble names cannot be named at all.
      ["blk-x", /unknown name blk/],
      ["frac.with(1)", /field access on frac/],
      ["sin.x", /field access on sin/],
      ["mat(..args)", /spread argument/],
      ['text(font: "x", y)', /unknown name text/],
      ["equation(block: true, x)", /unknown name equation/],
      ["frac(numbering: 1, 2)", /argument numbering/],
      ["αβ", /unknown name αβ/],
      ["x2", /unknown name x2/],
      ["(".repeat(30), /nested too deep/],
    ];
    for (const [code, why] of cases) expect(checkTypstMath(code), code).toMatch(why);
  });

  it("names only what the engine's maths scope holds, as the kind it is", () => {
    // The engine lists its own maths scope; an allowlisted name that is not there (or not inert) would fail here after a Typst upgrade.
    const doc = engine.compile(
      `#let names = dictionary(math).pairs().map(((k, v)) => k + ":" + str(type(v))).join(",")\n#metadata((s: names)) x #metadata((e: names))`,
    );
    const listed = new Map(doc.regions(0, 10_000)[0]!.id.split(",").map((p) => p.split(":") as [string, string]));
    doc.free();
    const expected = { function: "function", operator: "content", symbol: "symbol" } as const;
    const wrong = [...ALLOWED_IDENTIFIERS].filter(([name, kind]) => listed.get(name) !== expected[kind]).map(([n]) => n);
    expect(wrong).toEqual([]);
    expect(ALLOWED_IDENTIFIERS.has("equation")).toBe(false);
    expect(ALLOWED_IDENTIFIERS.has("text")).toBe(false);
  });

  it("no preamble definition can be reached from maths", () => {
    // Maths looks names up in the document's own scope first. A single
    // letter (M) is always printed as a letter, and a hyphen is minus, so only
    // plain multi-letter names could resolve; none may be allowed.
    const names = [...pre.matchAll(/^#let ([\w-]+)/gm)].map((m) => m[1]!);
    expect(names.length).toBeGreaterThan(10);
    for (const name of names) {
      expect(ALLOWED_IDENTIFIERS.has(name), name).toBe(false);
      if (name.length > 1 && !name.includes("-")) expect(checkTypstMath(`${name}(x)`), name).toBeDefined();
    }
  });
});

describe("maths on the page", () => {
  it("gives display maths its own block with source lines, and inline maths stays in its paragraph", async () => {
    const md = "# Lesson\n\nText with $x^2$ inline.\n\n$$\n\\sin^2\\theta + \\cos^2\\theta = 1\n$$\n\nAfter.\n";
    const out = await run(md, "markdown");
    expect(out.warnings).toEqual([]);
    const blocks = out.layout.blocks.map((b) => ({ type: b.type, src: b.src, text: b.text }));
    expect(blocks).toEqual([
      { type: "heading", src: { start_line: 1, end_line: 1 }, text: "Lesson" },
      { type: "paragraph", src: { start_line: 3, end_line: 3 }, text: "Text with $x^2$ inline." },
      { type: "math", src: { start_line: 5, end_line: 7 }, text: "$$\\sin^2\\theta + \\cos^2\\theta = 1$$" },
      { type: "paragraph", src: { start_line: 9, end_line: 9 }, text: "After." },
    ]);
    const math = out.layout.blocks.find((b) => b.type === "math")!;
    expect(math.y1 - math.y0).toBeGreaterThan(8);
  });

  it("prints an unsupported formula as its source with a warning, and typesets the rest", async () => {
    const md = "Good $a^2$.\n\n$$\n\\boxed{x = 1}\n$$\n\nAlso $\\textcolor{red}{y}$ and $b^2$.\n";
    const out = await run(md, "markdown");
    expect(out.warnings).toEqual([
      "could not typeset the formula on line 3 (unknown name boxed); printed its LaTeX source",
      "could not typeset the formula on line 7 (embedded code); printed its LaTeX source",
    ]);
    expect(out.layout.blocks.map((b) => b.type)).toEqual(["paragraph", "math", "paragraph"]);
  });

  it("traces a formula Typst rejects to that formula alone", async () => {
    // These pass the allowlist but Typst refuses them (missing arguments).
    const md = "One $\\frac{}{}$ two $a^2$.\n\n$$\n\\sqrt{}\n$$\n\n$$\nx = 1\n$$\n\nThree $\\vec{}$ four $b$.\n";
    const out = await run(md, "markdown");
    expect(out.warnings.filter((w) => w.startsWith("typesetting failed"))).toEqual([]);
    expect(out.warnings).toEqual([
      expect.stringMatching(/^could not typeset the formula on line 1 \(typst: missing argument: denom\); printed its LaTeX source$/),
      expect.stringMatching(/^could not typeset the formula on line 3 \(typst: missing argument: radicand\)/),
      expect.stringMatching(/^could not typeset the formula on line 11 \(typst: missing argument: base\)/),
    ]);
  });

  it("emits each converted formula on its own marked line", () => {
    const { root, options } = parseMarkdown("A $x$ and $y$.\n\n$$z$$\n", "");
    const emitted = emit(root, options);
    const code = emitted.statements.map((s) => s.code).join("\n");
    expect(code.split("\n").filter((l) => /^\/\*m\d+\*\//.test(l))).toEqual(["/*m0*/$x$", "/*m1*/$y$", "/*m2*/mathblock(2, $z$)"]);
    expect(emitted.formulaLines).toEqual([1, 1, 3]);
  });

  it("fits long display formulas inside the text column, shrinking or breaking them", async () => {
    const terms = (n: number) => Array.from({ length: n }, (_, i) => `a_{${i}}\\cos(${i}\\theta)`).join(" + ");
    const md = [
      `$$\nf(\\theta) = ${terms(5)}\n$$`,
      `$$\nf(\\theta) = ${terms(30)}\n$$`,
      `$$\n\\frac{${terms(25)}}{2}\n$$`,
      `$$\n\\begin{pmatrix} ${Array.from({ length: 18 }, (_, i) => `x_{${i}}`).join(" & ")} \\end{pmatrix}\n$$`,
    ].join("\n\n");
    const out = await run(md, "markdown");
    for (const png of out.pagePngs) expect(inkInMargin(png)).toBe(0);
    expect(out.warnings.filter((w) => w.includes("wider than the text column")).length).toBeGreaterThanOrEqual(3);
  });

  it("works in headings, lists, tasks, tables, quotes and footnotes, never falling back", async () => {
    const md = [
      "## The case $n = 1$",
      "- item with $\\sqrt{2}$\n  - nested $\\frac{1}{2}$\n\n    $$\n    x^2\n    $$",
      "1. step $a_1$",
      "- [ ] option $\\theta = \\pi$\n- [x] option $\\theta = 0$",
      "| angle | value |\n|---|---|\n| $\\frac{\\pi}{6}$ | $\\frac{1}{2}$ |\n| $\\pi$ | $\\boxed{0}$ |",
      "> A quote with $e^{i\\pi}$\n>\n> $$\n> \\int x\\,dx\n> $$",
      "A footnote[^1].\n\n[^1]: With $x^2$ inside.",
      "```answer lines=3 math\nWhat is $\\frac{d}{dx} x^2$?\n```",
    ].join("\n\n");
    const out = await run(md, "markdown");
    expect(out.warnings).toEqual(["could not typeset the formula on line 18 (unknown name boxed); printed its LaTeX source"]);
    expect(() => LayoutMap.parse(out.layout)).not.toThrow();
    for (const png of out.pagePngs) expect(inkInMargin(png)).toBe(0);
    const answer = out.layout.fields.find((f) => f.kind === "answer")!;
    expect(answer).toMatchObject({ math: true, label: "What is $\\frac{d}{dx} x^2$?" });
    expect(out.layout.fields.filter((f) => f.kind === "checkbox").map((f) => f.label)).toEqual(["option $\\theta = \\pi$", "option $\\theta = 0$"]);
  });

  it("marks an answer box as expecting maths only when asked", async () => {
    const out = await run("Q?\n\n```answer math lines=2\n```\n\nR?\n\n```answer lines=2\n```\n\nS?\n\n```answer lines=2 mathematics\n```\n", "markdown");
    expect(out.layout.fields.filter((f) => f.kind === "answer").map((f) => f.math)).toEqual([true, undefined, undefined]);
  });

  it("still prints Unicode maths in plain text", async () => {
    const out = await run("sin²θ + cos²θ = 1, √2 ≈ 1.414, a ≤ b, π r²\n", "markdown");
    expect(out.warnings).toEqual([]);
    expect(out.layout.blocks[0]!.text).toBe("sin²θ + cos²θ = 1, √2 ≈ 1.414, a ≤ b, π r²");
  });
});
