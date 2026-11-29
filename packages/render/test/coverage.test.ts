import { MAX_HTML_BYTES, PRESS_REJECT_PREFIX } from "@inkloop/core";
import { describe, expect, it } from "vitest";
import { stripNonContent } from "../src/sources.ts";
import { MAX_HTML_DOM_BYTES } from "../src/typeset.ts";
import { engine, run } from "./helpers.ts";

describe("glyph coverage", () => {
  it("has a glyph for emoji, arrows, check marks, box drawing and maths", () => {
    const text = "😀 🎉 👍 🚀 ❤️ ✅ ❌ 👩‍👩‍👧‍👦 → ⇒ ↔ ✓ ✗ ☐ ☑ ★ ● ◆ ─ │ ┌ ┘ ═ ≤ ≥ ≠ ± × ∞ √ ∑ ∈ ° € £ ₹ © ™ … ⚠ ♥ α Ω Ж";
    expect(engine.uncovered(text)).toBe("");
  });

  it("prints emoji without a warning", async () => {
    const out = await run("Shipped 🚀 — all green ✅, two blockers ❌ → see ☐ list ★\n", "markdown");
    expect(out.warnings).toEqual([]);
  });

  it("names the scripts it has no font for, once", async () => {
    const out = await run("中文 and 日本語 and العربية and עברית and more 中文\n\n한국어\n", "markdown", "Mixed");
    expect(out.warnings).toEqual(["no font for Chinese/Japanese, Arabic, Hebrew, Korean (20 distinct characters print as empty boxes)"]);
  });
});

describe("large HTML", () => {
  const article = `<article><h1>The real story</h1>${"<p>Reading on paper is slower, and that is the point of it all.</p>".repeat(40)}</article>`;

  it("strips scripts, styles, SVG and comments, closed or not", () => {
    expect(stripNonContent("a<SCRIPT type=x>alert('</p>')</script >b<style>p{}</style>c<!-- x -->d<svg><path/></svg>e")).toBe("abcde");
    expect(stripNonContent("keep<script>never closed <p>gone</p>")).toBe("keep");
    expect(stripNonContent("<p>x</p><!-- unclosed")).toBe("<p>x</p>");
  });

  it("extracts the article from a 4.5 MB page that is mostly scripts and markup", async () => {
    const scripts = `<script>${"window.track && track({event: 'view', id: 12345});\n".repeat(80_000)}</script>`;
    const svg = `<svg>${'<path d="M0 0L10 10"/>'.repeat(20_000)}</svg>`;
    const html = `<html><head><title>The real story | News</title>${scripts}<style>${"p{color:red}".repeat(20_000)}</style></head><body>${svg}${article}</body></html>`;
    expect(html.length).toBeGreaterThan(4_500_000);
    expect(html.length).toBeLessThan(MAX_HTML_BYTES);
    const out = await run(html, "html");
    expect(out.sourceTitle).toBe("The real story");
    expect(out.layout.blocks.length).toBeGreaterThan(30);
    expect(out.warnings).toEqual([]);
  });

  it("rejects HTML over the byte limit, markup over the DOM limit and articles over the text limit", async () => {
    const tooBig = new Uint8Array(MAX_HTML_BYTES + 1).fill(0x20);
    await expect(run(tooBig, "html")).rejects.toThrow(new RegExp(`^${PRESS_REJECT_PREFIX}source is`));

    const markup = `<div>${"<span>x</span>".repeat(Math.ceil(MAX_HTML_DOM_BYTES / 14) + 10)}</div>`;
    await expect(run(markup, "html")).rejects.toThrow(new RegExp(`^${PRESS_REJECT_PREFIX}page has \\d+ KiB of markup`));

    const words = `<p>${"word ".repeat(2000)}</p>`;
    const text = words.repeat(Math.ceil((600 * 1024) / words.length));
    expect(text.length).toBeLessThan(MAX_HTML_DOM_BYTES);
    await expect(run(text, "html")).rejects.toThrow(new RegExp(`^${PRESS_REJECT_PREFIX}extracted article is \\d+ KiB of text`));
  });

  it("still holds markdown and text to the source limit", async () => {
    await expect(run("x".repeat(600 * 1024), "markdown")).rejects.toThrow(new RegExp(`^${PRESS_REJECT_PREFIX}source is`));
  });
});
