import { describe, expect, it } from "vitest";
import { ambiguousContext, verifyQuote } from "../src/quote.ts";

const para =
  "Today the cache is invalidated on every write, which means the hit rate collapses under load. We propose to invali-\ndate only when the “schema version” changes.";

describe("verifyQuote", () => {
  it("finds an exact quote and returns the printed span", () => {
    expect(verifyQuote("the hit rate collapses under load", para)).toEqual({
      verified: true,
      quote: "the hit rate collapses under load",
      occurrences: 1,
      ambiguous: false,
    });
  });

  it("joins a word hyphenated across a line break", () => {
    const r = verifyQuote("propose to invalidate only", para);
    expect(r.verified).toBe(true);
    expect(r.quote).toBe("propose to invali- date only");
  });

  it("accepts the reader's own break of a hyphenated word", () => {
    expect(verifyQuote("invali- date only when", para).verified).toBe(true);
  });

  it("treats straight and typographic quotes and whitespace as equal", () => {
    const r = verifyQuote('when the "schema   version"\nchanges', para);
    expect(r.verified).toBe(true);
    expect(r.quote).toBe("when the “schema version” changes");
  });

  it("ignores case differences but still returns the printed casing", () => {
    expect(verifyQuote("TODAY THE CACHE", para)).toMatchObject({ verified: true, quote: "Today the cache" });
  });

  it("matches a compound broken at a line end against its unbroken form", () => {
    const text = "We want a state-\nof-the-art cache.";
    expect(verifyQuote("state-of-the-art cache", text)).toMatchObject({ verified: true, quote: "state- of-the-art cache" });
  });

  it("expands a quote shortened with an ellipsis to the full marked span", () => {
    const r = verifyQuote("the cache is invalidated … under load", para);
    expect(r).toMatchObject({ verified: true, quote: "the cache is invalidated on every write, which means the hit rate collapses under load" });
  });

  it("requires ellipsis pieces in order", () => {
    expect(verifyQuote("under load … the cache", para).verified).toBe(false);
  });

  it("rejects words that are not in the block and keeps the model's quote", () => {
    expect(verifyQuote("the cache is flushed nightly", para)).toMatchObject({ verified: false, quote: "the cache is flushed nightly" });
  });

  it("adds context to a short quote that occurs once", () => {
    const r = verifyQuote("hit rate", para);
    expect(r).toMatchObject({ verified: true, occurrences: 1, ambiguous: false });
    expect(r.context).toMatch(/which means the hit rate collapses under load/);
  });

  describe("a quote that occurs more than once", () => {
    const twice =
      "We retry the request on timeout. Most failures are transient, so a second attempt usually works and the user never notices anything. " +
      "If the queue is full, do not retry the request on timeout: drop it and log the reason instead.";

    it("is verified but marked ambiguous, with no made-up context, when position is unknown", () => {
      const r = verifyQuote("retry the request on timeout", twice);
      expect(r).toMatchObject({ verified: true, occurrences: 2, ambiguous: true, context: ambiguousContext(2) });
    });

    it("is pinned by where the ink sits in the block", () => {
      const late = verifyQuote("retry the request on timeout", twice, 0.85);
      expect(late).toMatchObject({ verified: true, occurrences: 2, ambiguous: false });
      expect(late.context).toContain("queue is full, do not retry the request on timeout");
      const early = verifyQuote("retry the request on timeout", twice, 0.05);
      expect(early.context).toMatch(/^We retry the request on timeout\. Most failures/);
    });

    it("stays ambiguous when the ink is between occurrences", () => {
      expect(verifyQuote("retry the request on timeout", twice, 0.5).ambiguous).toBe(true);
    });

    it("stays ambiguous when the occurrences are on the same line", () => {
      expect(verifyQuote("on", "We rely on it and on them.", 0.5).ambiguous).toBe(true);
    });
  });

  it("keeps code identifiers exact", () => {
    const code = "def get_user(user_id):\n    return cache.get(user_id) or db.load(user_id)";
    expect(verifyQuote("cache.get(user_id)", code)).toMatchObject({ verified: true, quote: "cache.get(user_id)" });
    expect(verifyQuote("cache.get(userid)", code).verified).toBe(false);
    expect(verifyQuote("cache.fetch(user_id)", code).verified).toBe(false);
  });

  it("cannot verify against an empty block (placed PDF page)", () => {
    expect(verifyQuote("anything", "")).toMatchObject({ verified: false, quote: "anything" });
  });
});
