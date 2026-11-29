/**
 * Checks that a quote the structure model says was marked really occurs in the
 * printed block, and recovers the exact printed span so an agent can search
 * the source for it.
 *
 * Text is compared after normalisation that keeps an index back into the
 * original: Unicode compatibility forms, typographic quotes and dashes, soft
 * hyphens, runs of whitespace, and words hyphenated across a line break. Three
 * tiers are tried in order (exact, case-insensitive, ignoring whitespace and
 * hyphens); all of them still require the same letters in the same order, so
 * a match at any tier is a real occurrence.
 */

interface Normalized {
  text: string;
  /** For each char of `text`, the index of the original char it came from. */
  from: number[];
  /** For each char of `text`, the index just past the original char(s) it came from. */
  to: number[];
}

type Tier = "exact" | "fold" | "loose";

const DROP = /[\u00AD\u200B-\u200D\u2060\uFEFF]/;
const SINGLE_QUOTES = /[\u2018\u2019\u201A\u201B\u2032`\u00B4]/;
const DOUBLE_QUOTES = /[\u201C\u201D\u201E\u201F\u2033\u00AB\u00BB]/;
const DASHES = /[\u2010-\u2015\u2212\uFE58\uFE63\uFF0D]/;
const LETTER = /\p{L}/u;
const LOWER = /\p{Ll}/u;

function normalize(src: string, tier: Tier): Normalized {
  const out: string[] = [];
  const from: number[] = [];
  const to: number[] = [];
  const push = (s: string, i: number, j: number) => {
    for (const ch of s) {
      out.push(ch);
      from.push(i);
      to.push(j);
    }
  };

  const chars = Array.from(src);
  const offsets: number[] = [];
  let off = 0;
  for (const ch of chars) {
    offsets.push(off);
    off += ch.length;
  }
  offsets.push(off);

  for (let k = 0; k < chars.length; k++) {
    let ch = chars[k]!;
    const i = offsets[k]!;
    const j = offsets[k + 1]!;
    if (DROP.test(ch)) continue;
    ch = ch.normalize("NFKC");
    if (SINGLE_QUOTES.test(ch)) ch = "'";
    else if (DOUBLE_QUOTES.test(ch)) ch = '"';
    else if (DASHES.test(ch)) ch = "-";

    if (/\s/.test(ch)) {
      if (tier === "loose") continue;
      if (out.length === 0 || out[out.length - 1] === " ") continue;
      push(" ", i, j);
      continue;
    }

    if (ch === "-") {
      if (tier === "loose") continue;
      // "exam-\nple" or a reader's "exam- ple": a word broken at a line end.
      let n = k + 1;
      while (n < chars.length && /\s/.test(chars[n]!)) n++;
      const prev = k > 0 ? chars[k - 1]! : "";
      if (n > k + 1 && n < chars.length && LETTER.test(prev) && LOWER.test(chars[n]!)) {
        k = n - 1;
        continue;
      }
    }

    push(tier === "exact" ? ch : ch.toLowerCase(), i, j);
  }
  if (out[out.length - 1] === " ") {
    out.pop();
    from.pop();
    to.pop();
  }
  return { text: out.join(""), from, to };
}

/** Pieces of a quote the model shortened with an ellipsis ("first words … last words"). */
function quotePieces(quote: string): string[] {
  return quote
    .split(/\s*(?:\.\.\.|…)\s*/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
}

interface Span {
  start: number;
  end: number;
}

/** Every place the quote occurs, in text order. An ellipsis quote may start at any occurrence of its first piece. */
function findSpans(block: string, pieces: string[], tier: Tier): Span[] {
  const nb = normalize(block, tier);
  const np = pieces.map((p) => normalize(p, tier).text).filter((p) => p.length > 0);
  if (np.length === 0) return [];
  const spans: Span[] = [];
  for (let first = nb.text.indexOf(np[0]!); first >= 0; first = nb.text.indexOf(np[0]!, first + 1)) {
    let pos = first + np[0]!.length;
    let endAt = pos;
    let ok = true;
    for (const piece of np.slice(1)) {
      const at = nb.text.indexOf(piece, pos);
      if (at < 0) {
        ok = false;
        break;
      }
      pos = endAt = at + piece.length;
    }
    if (!ok) break;
    spans.push({ start: nb.from[first]!, end: nb.to[endAt - 1]! });
  }
  return spans;
}

function tidy(s: string): string {
  return s.replace(/[\u00AD\u200B-\u200D\u2060\uFEFF]/g, "").replace(/\s+/g, " ").trim();
}

export interface QuoteCheck {
  verified: boolean;
  /** The printed span when verified (whitespace tidied), else the model's quote. */
  quote: string;
  /**
   * Surrounding printed text when the quote alone would not pin down the
   * place, or, when the quote occurs several times and the ink could not say
   * which, a statement of that (see `ambiguousContext`).
   */
  context?: string;
  /** How many times the quote occurs in the block (0 when not verified). */
  occurrences: number;
  /** True when several occurrences exist and none could be chosen. */
  ambiguous: boolean;
}

/** The `context` written when a quote occurs `n` times and the marked one is unknown. */
export function ambiguousContext(n: number): string {
  return `(appears ${n} times in this block; the crop shows which one was marked)`;
}
export const AMBIGUOUS_CONTEXT = /^\(appears (\d+) times in this block; the crop shows which one was marked\)$/;

const CONTEXT_CHARS = 60;

/**
 * Picks the marked occurrence from where the ink sits in the block. `position`
 * is the ink's vertical centre as a fraction of the block's height; text runs
 * top to bottom, so it roughly matches the fraction of the text before the
 * mark. Only an occurrence that is clearly nearer than every other is chosen:
 * two occurrences on the same or neighbouring lines stay ambiguous.
 */
function pickByPosition(spans: Span[], textLength: number, position: number | undefined): Span | undefined {
  if (position === undefined || !Number.isFinite(position) || textLength === 0) return undefined;
  const p = Math.min(1, Math.max(0, position));
  const ranked = spans
    .map((s) => ({ s, d: Math.abs((s.start + s.end) / 2 / textLength - p) }))
    .sort((a, b) => a.d - b.d);
  const [best, next] = ranked;
  if (!best || !next) return best?.s;
  return best.d <= 0.25 && next.d - best.d >= 0.15 ? best.s : undefined;
}

function contextAround(blockText: string, span: Span, printed: string): string | undefined {
  let a = Math.max(0, span.start - CONTEXT_CHARS);
  let b = Math.min(blockText.length, span.end + CONTEXT_CHARS);
  // Widen to word boundaries so the context does not start mid-word.
  while (a > 0 && /\S/.test(blockText[a - 1]!)) a--;
  while (b < blockText.length && /\S/.test(blockText[b]!)) b++;
  const ctx = tidy(blockText.slice(a, b));
  if (ctx === printed) return undefined;
  return (a > 0 ? "… " : "") + ctx + (b < blockText.length ? " …" : "");
}

/**
 * `position`: where the mark sits within the block, as a fraction of the
 * block's height (0 top, 1 bottom). Only pass it when the block's text is all
 * on this page; a block split across pages has text the fraction cannot map to.
 */
export function verifyQuote(quote: string, blockText: string, position?: number): QuoteCheck {
  const pieces = quotePieces(quote);
  const fallback: QuoteCheck = { verified: false, quote: tidy(quote), occurrences: 0, ambiguous: false };
  if (pieces.length === 0 || !blockText.trim()) return fallback;

  for (const tier of ["exact", "fold", "loose"] as const) {
    const spans = findSpans(blockText, pieces, tier);
    if (spans.length === 0) continue;
    if (spans.length === 1) {
      const span = spans[0]!;
      const printed = tidy(blockText.slice(span.start, span.end));
      const context = printed.split(" ").length < 3 ? contextAround(blockText, span, printed) : undefined;
      return { verified: true, quote: printed, occurrences: 1, ambiguous: false, ...(context ? { context } : {}) };
    }
    const chosen = pickByPosition(spans, blockText.length, position);
    if (chosen) {
      const printed = tidy(blockText.slice(chosen.start, chosen.end));
      const context = contextAround(blockText, chosen, printed);
      return { verified: true, quote: printed, occurrences: spans.length, ambiguous: false, ...(context ? { context } : {}) };
    }
    const printed = tidy(blockText.slice(spans[0]!.start, spans[0]!.end));
    return { verified: true, quote: printed, occurrences: spans.length, ambiguous: true, context: ambiguousContext(spans.length) };
  }
  return fallback;
}
