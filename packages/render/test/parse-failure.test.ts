import { describe, expect, it, vi } from "vitest";

// A parser that blows up in a way no pre-scan foresaw (the stack overflows in remark-gfm's visitors on hostile input).
vi.mock("../src/sources.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/sources.ts")>();
  const overflow = () => {
    throw new RangeError("Maximum call stack size exceeded");
  };
  return { ...original, parseMarkdown: overflow, parseHtml: overflow };
});

const { run } = await import("./helpers.ts");

describe("a parser exception", () => {
  it("falls back to plain text instead of escaping as a retryable error", async () => {
    const md = await run("# Title\n\nSome *text*.\n", "markdown");
    expect(md.warnings[0]).toBe("could not parse the markdown (Maximum call stack size exceeded); printed as plain text");
    expect(md.layout.blocks.map((b) => b.text)).toEqual(["# Title", "Some *text*."]);

    const html = await run("<p>One</p><p>Two &amp; three</p>", "html");
    expect(html.warnings[0]).toBe("could not parse the html (Maximum call stack size exceeded); printed as plain text");
    expect(html.layout.blocks.map((b) => b.text)).toEqual(["One", "Two & three"]);
  });
});
