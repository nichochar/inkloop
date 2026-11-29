/**
 * Safe construction of Typst code.
 *
 * The emitter writes the document body in Typst *code* mode, never markup:
 * every piece of user text becomes a string literal, so nothing in the input
 * (`#`, `$`, `*`, `<`, `@`, `//`, backslashes, brackets) is ever parsed as
 * Typst. The only escaping needed is that of a string literal.
 */

// C0 controls other than tab and newline, DEL and C1 controls render as tofu at best.
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;

/** A Typst string literal holding `s` verbatim. */
export function str(s: string): string {
  let out = '"';
  for (const ch of s.replace(CONTROL, "")) {
    switch (ch) {
      case "\\":
        out += "\\\\";
        break;
      case '"':
        out += '\\"';
        break;
      case "\n":
        out += "\\n";
        break;
      case "\r":
        break;
      case "\t":
        out += "\\t";
        break;
      default:
        out += ch;
    }
  }
  return `${out}"`;
}

/** Content made of `parts` (Typst expressions). Arrays join in a loop, not as a deep `+` chain. */
export function seq(parts: string[]): string {
  if (parts.length === 0) return "[]";
  if (parts.length === 1) return parts[0]!;
  return `(${parts.join(", ")}).join()`;
}

/**
 * Inserts zero-width spaces into runs of `min`+ non-space characters so URLs,
 * hashes and identifiers can wrap instead of running into the note margin
 * (or out of a table cell). Typst does not break inside a word that its
 * hyphenator cannot split. Breaks go after punctuation where possible.
 */
export function breakLongWords(s: string, min = 30, every = 16): string {
  return s.replace(new RegExp(`\\S{${min},}`, "gu"), (word) => {
    let out = "";
    let run = 0;
    for (const ch of word) {
      out += ch;
      run++;
      if (run >= every || (run >= 6 && /[/\-_.,;:&?=]/.test(ch))) {
        out += "\u200b";
        run = 0;
      }
    }
    return out.endsWith("\u200b") ? out.slice(0, -1) : out;
  });
}

/**
 * Typographic quotes for prose. Typst only does this for markup, and the body
 * is emitted as strings. `before` is the character preceding `s` in the same
 * paragraph, if known.
 */
export function smartQuotes(s: string, before = " "): string {
  let out = "";
  let prev = before;
  for (const ch of s) {
    const opening = /[\s([{\u2014\u2013-]/u.test(prev);
    if (ch === '"') out += opening ? "\u201c" : "\u201d";
    else if (ch === "'") out += opening ? "\u2018" : "\u2019";
    else out += ch;
    prev = ch;
  }
  return out;
}
