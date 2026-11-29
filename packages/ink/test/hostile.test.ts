import { describe, expect, it } from "vitest";
import { MarkError, MarkFile, MAX_MARK_BYTES } from "../src/mark.ts";
import { InkCanvas, writeMark } from "../src/testing.ts";

/** Small deterministic PRNG (mulberry32) so fuzz cases are reproducible. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Parse and decode everything; return "ok" or the MarkError code. Anything else thrown fails the test. */
function outcome(bytes: Uint8Array): string {
  try {
    const file = MarkFile.parse(bytes);
    for (const p of file.pages) file.decodePage(p.page);
    return "ok";
  } catch (e) {
    if (e instanceof MarkError) return e.code;
    throw e;
  }
}

// A 1404x1872 (non-Manta) page keeps each decode cheap enough to run thousands.
const small = () => writeMark({ 1: new InkCanvas(1404, 1872).ellipse(300, 300, 80, 40, 4), 4: new InkCanvas(1404, 1872).dot(9, 9, 3) }, { equipment: "A5X" });

describe("hostile input", () => {
  it("survives every truncation with a typed error", () => {
    const bytes = small();
    const codes = new Set<string>();
    for (let n = 1; n < bytes.length; n += n > bytes.length - 200 ? 1 : 5) codes.add(outcome(bytes.subarray(0, n)));
    expect([...codes].every((c) => ["truncated", "corrupt", "not-supernote"].includes(c))).toBe(true);
  });

  it("survives random byte corruption", () => {
    const bytes = small();
    const next = rng(42);
    const seen = new Set<string>();
    for (let round = 0; round < 400; round++) {
      const b = bytes.slice();
      const flips = 1 + Math.floor(next() * 8);
      for (let i = 0; i < flips; i++) b[Math.floor(next() * b.length)] = Math.floor(next() * 256);
      seen.add(outcome(b));
    }
    expect(seen.has("ok")).toBe(true);
    expect(seen.size).toBeGreaterThan(1);
  });

  it("survives random bytes behind a valid preamble", () => {
    const next = rng(7);
    const preamble = new TextEncoder().encode("markSN_FILE_VER_20260016");
    for (let round = 0; round < 300; round++) {
      const b = new Uint8Array(24 + Math.floor(next() * 4000));
      b.set(preamble);
      for (let i = 24; i < b.length; i++) b[i] = Math.floor(next() * 256);
      expect(["truncated", "corrupt", "ok"]).toContain(outcome(b));
    }
  });

  it("refuses addresses and lengths that point outside the file", () => {
    const bytes = small();
    const huge = bytes.slice();
    new DataView(huge.buffer).setUint32(huge.length - 4, 0xffffffff, true);
    expect(outcome(huge)).toBe("corrupt");
    const footerAt = new DataView(bytes.buffer).getUint32(bytes.length - 4, true);
    const longBlock = bytes.slice();
    new DataView(longBlock.buffer).setUint32(footerAt, 0xfffffff0, true);
    expect(outcome(longBlock)).toBe("truncated");
  });

  it("refuses a bitmap that would decode past the page instead of allocating for it", () => {
    // 0xFF runs of 0x4000 pixels each, far more than one 1404x1872 page.
    const page = new InkCanvas(1404, 1872);
    const bytes = writeMark({ 1: page }, { equipment: "A5X" });
    const text = new TextDecoder("latin1").decode(bytes);
    const bitmapAt = Number(/<LAYERBITMAP:(\d+)>/.exec(text)![1]);
    const len = new DataView(bytes.buffer).getUint32(bitmapAt, true);
    const b = bytes.slice();
    for (let i = 0; i < len; i += 2) {
      b[bitmapAt + 4 + i] = 0x61;
      b[bitmapAt + 4 + i + 1] = 0xff;
    }
    expect(outcome(b)).toBe("corrupt");
  });

  it("refuses a bitmap that decodes short", () => {
    const b = writeMark({ 1: new InkCanvas(1404, 1872) }, { equipment: "A5X" });
    const text = new TextDecoder("latin1").decode(b);
    const bitmapAt = Number(/<LAYERBITMAP:(\d+)>/.exec(text)![1]);
    new DataView(b.buffer).setUint32(bitmapAt, 2, true);
    expect(outcome(b)).toBe("corrupt");
  });

  it("refuses duplicate page keys and oversized files", () => {
    const b = writeMark({ 1: new InkCanvas(1404, 1872).dot(5, 5, 2), 2: new InkCanvas(1404, 1872) }, { equipment: "A5X" });
    const text = new TextDecoder("latin1").decode(b);
    const at = text.lastIndexOf("<PAGE0002:");
    b.set(new TextEncoder().encode("<PAGE0001:"), at);
    expect(outcome(b)).toBe("corrupt");
    expect(() => MarkFile.parse(new Uint8Array(MAX_MARK_BYTES + 1))).toThrow(expect.objectContaining({ code: "too-large" }));
  });
});
