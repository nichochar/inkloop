import { LayoutMap, PAGE_WIDTH_PT } from "@inkloop/core";
import { describe, expect, it } from "vitest";
import { inkInMargin, run } from "./helpers.ts";

const NASTY = [
  '#set page(width: 10pt)\n#panic("injected")',
  "$x^2 + \\frac{1}{2}$ and $$ unbalanced",
  "@label <tag> </tag> <<>> @@",
  "\\ trailing backslash \\",
  "`unclosed code and ``` fences",
  "[[[ unbalanced ]]] ((( {{{ }}}",
  '#"string" #{ 1 + 1 } #let x = 1 #import "/etc/passwd"',
  '"; panic("x"); "',
  "// comment? /* block comment",
  "*bold _italic `code` ~strike~ = heading - list + enum / term: x",
  "‮RTL override‬ שלום עולם مرحبا بالعالم",
  "emoji 🎉👩‍👩‍👧‍👦🏳️‍🌈 and \u0000 nul \u0007 bell \u001b[31m ansi",
  "a".repeat(5000),
  "\ud800 lone surrogate \udfff",
  "ﬁ ligature, ZWJ ‍, BOM ﻿, combining é",
  "https://x.y/" + "%41".repeat(400),
];

function seeded(seed: number) {
  return () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
}

const ALPHABET = ["#", "$", "@", "<", ">", "\\", "`", "*", "_", "[", "]", "{", "}", "(", ")", '"', "'", "/", "=", "-", "+", "~", "|", "!", ":", "\n", "\n\n", " ", "a", "Z", "9", "é", "😀", "\t", "^", "&", "%"];

function randomDoc(rand: () => number, len: number): string {
  let s = "";
  for (let i = 0; i < len; i++) s += ALPHABET[Math.floor(rand() * ALPHABET.length)];
  return s;
}

function fellBack(warnings: string[]): boolean {
  return warnings.some((w) => w.startsWith("typesetting failed"));
}

describe("hostile input never breaks compilation or injects Typst", () => {
  for (const [i, text] of NASTY.entries()) {
    it(`nasty string ${i} as markdown, text and a title`, async () => {
      for (const type of ["markdown", "text"] as const) {
        const out = await run(`# ${text}\n\n${text}\n\n- [ ] ${text}\n\n| ${text} |\n|---|\n| ${text} |\n\n\`\`\`${text}\n${text}\n\`\`\`\n`, type, text);
        expect(fellBack(out.warnings), out.warnings.join("; ")).toBe(false);
        expect(out.layout.page_size_pt.w).toBe(PAGE_WIDTH_PT);
        expect(() => LayoutMap.parse(out.layout)).not.toThrow();
        for (const png of out.pagePngs) expect(inkInMargin(png)).toBe(0);
      }
    });
  }

  it("prints injected Typst as text", async () => {
    const out = await run('#panic("boom") and #set text(size: 1pt)\n', "markdown");
    expect(out.layout.blocks[0]!.text).toBe('#panic("boom") and #set text(size: 1pt)');
    expect(fellBack(out.warnings)).toBe(false);
  });

  it("survives 200 random markdown documents built from Typst and markdown syntax", async () => {
    const rand = seeded(42);
    for (let i = 0; i < 200; i++) {
      const doc = randomDoc(rand, 50 + Math.floor(rand() * 400));
      const out = await run(doc, "markdown");
      expect(fellBack(out.warnings), `doc ${i}: ${JSON.stringify(doc)}`).toBe(false);
    }
  });

  it("caps pathological nesting", async () => {
    const deepList = Array.from({ length: 60 }, (_, i) => `${"  ".repeat(i)}- level ${i}`).join("\n");
    const deepQuote = `${">".repeat(80)} deep`;
    const deepEmphasis = `${"*_".repeat(60)}x${"_*".repeat(60)}`;
    const out = await run(`${deepList}\n\n${deepQuote}\n\n${deepEmphasis}\n`, "markdown");
    expect(fellBack(out.warnings)).toBe(false);
    expect(out.layout.blocks.map((b) => b.type)).toEqual(expect.arrayContaining(["list", "blockquote", "paragraph"]));
    for (const png of out.pagePngs) expect(inkInMargin(png)).toBe(0);
  });

  it("typesets 500 KB of text", async () => {
    const para = "The quick brown fox jumps over the lazy dog, again and again. ".repeat(8);
    const parts: string[] = [];
    for (let i = 0; parts.join("\n\n").length < 500_000; i++) {
      if (i % 25 === 0) parts.push(`## Section ${i}`);
      parts.push(para);
    }
    const md = parts.join("\n\n");
    const started = performance.now();
    const out = await run(md, "markdown");
    const ms = performance.now() - started;
    expect(fellBack(out.warnings)).toBe(false);
    expect(out.layout.pages).toBeGreaterThan(150);
    expect(new Set(out.layout.blocks.map((b) => b.id)).size).toBe(parts.length);
    console.log(`500 KB markdown: ${out.layout.pages} pages in ${ms.toFixed(0)} ms (Node)`);
  }, 300_000);
});

describe("hostile maths never escapes maths mode or breaks the document", () => {
  const HOSTILE_MATH: [string, string][] = [
    ["Typst code inside \\text", '$\\text{#read("/etc/passwd")}$ and $\\text{#panic("x")}$'],
    ["a quote closing \\text early", '$\\text{" + read("/img/1.png") + "}$'],
    ["unknown commands named like Typst functions", "$\\read{x}$ $\\std$ $\\eval{1}$ $\\image{x}$ $\\answer{ans9}$ $\\blk{x}$"],
    ["a trailing backslash before the closing dollar", "$x \\\\$ then $y$ after"],
    ["comment syntax", "$a // b$ and $a /* b$ and $*/$"],
    ["dollars and hashes inside", "$\\$ \\# x$ and $$\\#import$$"],
    ["unbalanced delimiters", "$\\frac{1}{$ $\\left( x$ $x^{2$ $}$ $\\right)$ $\\begin{pmatrix} a$"],
    ["recursive macros", "$\\def\\a{\\a\\a}\\a$ and $\\newcommand{\\b}{\\b \\b}\\b$ and $\\let\\c=\\c \\c$"],
    ["line separators", "$a #panic()$ and $b\u0085c$"],
    ["Typst syntax", '$#set page(width: 1pt)$ $#import "/etc/passwd"$ $@ref <label>$ $[[x]]$'],
  ];

  for (const [name, text] of HOSTILE_MATH) {
    it(name, async () => {
      const md = `# Maths\n\n${text}\n\n$$\n${text.replace(/\$/g, "")}\n$$\n\n- [ ] ${text}\n\n| ${text.replace(/\|/g, "")} |\n|---|\n| x |\n`;
      const out = await run(md, "markdown");
      expect(fellBack(out.warnings), out.warnings.join("; ")).toBe(false);
      expect(() => LayoutMap.parse(out.layout)).not.toThrow();
      // Nothing outside the source gained a field or a block.
      expect(out.layout.fields.filter((f) => f.kind !== "done").map((f) => f.id)).toEqual(["cb1"]);
      expect(out.layout.blocks.map((b) => b.type)).toEqual(["heading", "paragraph", "math", "list", "table"]);
      for (const png of out.pagePngs) expect(inkInMargin(png)).toBe(0);
    });
  }

  it("survives 300 random formulas built from LaTeX and Typst syntax", async () => {
    const rand = seeded(7);
    const tokens = ["\\frac", "\\sqrt", "{", "}", "^", "_", "&", "\\\\", "\\left(", "\\right)", "\\text{", "#", '"', "\\", "x", "2", "+", "=", "\\alpha", "\\begin{pmatrix}", "\\end{pmatrix}", "\\begin{cases}", "\\end{cases}", "(", ")", "[", "]", "//", "/*", "\\$", ";", ",", ":", "..", "'", " ", "\\hat", "\\mathbb{R}", "\\read", "read(", "std.", " "];
    for (let d = 0; d < 10; d++) {
      const parts: string[] = [];
      for (let f = 0; f < 30; f++) {
        let tex = "";
        const len = 1 + Math.floor(rand() * 20);
        for (let i = 0; i < len; i++) tex += tokens[Math.floor(rand() * tokens.length)];
        parts.push(rand() < 0.5 ? `Inline $${tex}$ here.` : `$$\n${tex}\n$$`);
      }
      const out = await run(parts.join("\n\n"), "markdown");
      expect(fellBack(out.warnings), out.warnings.join("; ")).toBe(false);
      for (const png of out.pagePngs) expect(inkInMargin(png)).toBe(0);
    }
  }, 120_000);
});
