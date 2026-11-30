/**
 * Comparing two models' LaTeX for the same handwriting.
 *
 * The same formula can be written many ways, so readings are compared by a
 * key that removes only differences that do not change what is printed:
 * spacing, sizing commands (`\left`, `\big`), braces around one token
 * (`x^{2}` and `x^2`), the order of a sub- and superscript on the same base
 * (`x_i^2` and `x^2_i`), synonyms (`\le` and `\leq`, `\dfrac` and `\frac`) and
 * Unicode written for a command (`θ` and `\theta`). Anything that changes the
 * formula (a different symbol, operator, grouping or number) still differs,
 * so a disagreement on maths is never hidden. Plain words between formulas are
 * compared like any reading.
 *
 * This is string work on model output only; nothing is rendered or evaluated.
 */

/** Commands with the same printed result, mapped to one spelling. */
const SYNONYMS: Record<string, string> = {
  "\\dfrac": "\\frac",
  "\\tfrac": "\\frac",
  "\\cfrac": "\\frac",
  "\\le": "\\leq",
  "\\leqslant": "\\leq",
  "\\ge": "\\geq",
  "\\geqslant": "\\geq",
  "\\ne": "\\neq",
  "\\to": "\\rightarrow",
  "\\gets": "\\leftarrow",
  "\\implies": "\\Longrightarrow",
  "\\iff": "\\Longleftrightarrow",
  "\\land": "\\wedge",
  "\\lor": "\\vee",
  "\\lnot": "\\neg",
  "\\lbrace": "\\{",
  "\\rbrace": "\\}",
  "\\lvert": "|",
  "\\rvert": "|",
  "\\vert": "|",
  "\\lVert": "\\|",
  "\\rVert": "\\|",
  "\\Vert": "\\|",
  "\\dots": "\\ldots",
  "\\dotsc": "\\ldots",
  "\\varnothing": "\\emptyset",
  "\\bm": "\\mathbf",
  "\\boldsymbol": "\\mathbf",
  "\\lt": "<",
  "\\gt": ">",
};

/** Unicode a model may write instead of a command. */
const UNICODE: Record<string, string> = {
  α: "\\alpha", β: "\\beta", γ: "\\gamma", δ: "\\delta", ε: "\\epsilon", ζ: "\\zeta", η: "\\eta", θ: "\\theta",
  ι: "\\iota", κ: "\\kappa", λ: "\\lambda", μ: "\\mu", ν: "\\nu", ξ: "\\xi", π: "\\pi", ρ: "\\rho", σ: "\\sigma",
  τ: "\\tau", υ: "\\upsilon", φ: "\\phi", χ: "\\chi", ψ: "\\psi", ω: "\\omega", Γ: "\\Gamma", Δ: "\\Delta",
  Θ: "\\Theta", Λ: "\\Lambda", Ξ: "\\Xi", Π: "\\Pi", Σ: "\\Sigma", Φ: "\\Phi", Ψ: "\\Psi", Ω: "\\Omega",
  "≤": "\\leq", "≥": "\\geq", "≠": "\\neq", "×": "\\times", "·": "\\cdot", "÷": "\\div", "±": "\\pm", "∓": "\\mp",
  "∞": "\\infty", "→": "\\rightarrow", "←": "\\leftarrow", "⇒": "\\Rightarrow", "⇔": "\\Leftrightarrow",
  "∈": "\\in", "∉": "\\notin", "⊂": "\\subset", "⊆": "\\subseteq", "∪": "\\cup", "∩": "\\cap", "∀": "\\forall",
  "∃": "\\exists", "∂": "\\partial", "∇": "\\nabla", "∑": "\\sum", "∏": "\\prod", "∫": "\\int", "√": "\\sqrt",
  "≈": "\\approx", "≡": "\\equiv", "°": "^\\circ", "−": "-", "…": "\\ldots", "′": "'",
};

/** Commands that only size or space things. */
const DROPPED = new Set([
  "\\left", "\\right", "\\middle", "\\big", "\\Big", "\\bigg", "\\Bigg", "\\bigl", "\\bigr", "\\Bigl", "\\Bigr",
  "\\biggl", "\\biggr", "\\Biggl", "\\Biggr", "\\displaystyle", "\\textstyle", "\\,", "\\;", "\\:", "\\!", "\\ ",
  "\\quad", "\\qquad", "\\limits", "\\nolimits",
]);

function tokens(tex: string): string[] {
  const out: string[] = [];
  for (const m of tex.normalize("NFC").matchAll(/\\[a-zA-Z]+|\\[^a-zA-Z]|\s+|[\s\S]/gu)) {
    let t = m[0];
    if (/^\s+$/u.test(t)) continue;
    t = UNICODE[t] ?? t;
    // A Unicode stand-in may itself be two tokens ("^\circ").
    for (const u of t === "^\\circ" ? ["^", "\\circ"] : [t]) {
      const s = SYNONYMS[u] ?? u;
      if (!DROPPED.has(s)) out.push(s);
    }
  }
  return out;
}

/** End index (exclusive) of the group or single token starting at `i`. */
function argEnd(ts: string[], i: number): number {
  if (ts[i] !== "{") return i + 1;
  let depth = 0;
  for (let j = i; j < ts.length; j++) {
    if (ts[j] === "{") depth++;
    else if (ts[j] === "}" && --depth === 0) return j + 1;
  }
  return ts.length;
}

/** Removes braces around a single token, and puts `_` before `^` on a shared base. */
function canonical(ts: string[]): string[] {
  let changed = true;
  while (changed) {
    changed = false;
    for (let i = 0; i + 2 < ts.length; i++) {
      // `{x}` and `x` print the same: braces only group.
      if (ts[i] === "{" && ts[i + 2] === "}" && ts[i + 1] !== "{" && ts[i + 1] !== "}") {
        ts.splice(i, 3, ts[i + 1]!);
        changed = true;
      }
    }
  }
  const out: string[] = [];
  for (let i = 0; i < ts.length; ) {
    if (ts[i] === "^") {
      const supEnd = argEnd(ts, i + 1);
      if (ts[supEnd] === "_") {
        const subEnd = argEnd(ts, supEnd + 1);
        out.push(...ts.slice(supEnd, subEnd), ...ts.slice(i, supEnd));
        i = subEnd;
        continue;
      }
    }
    out.push(ts[i]!);
    i++;
  }
  return out;
}

/** Comparison key for one formula (no `$`). */
export function latexKey(tex: string): string {
  return canonical(tokens(tex)).join(" ");
}

/** Splits a reading with `$...$` / `$$...$$` maths into alternating words and formulas. `\$` is a literal dollar. */
export function splitMath(reading: string): { math: boolean; value: string }[] {
  const parts: { math: boolean; value: string }[] = [];
  const re = /(?<!\\)(\$\$?)([\s\S]+?)(?<!\\)\1/g;
  let at = 0;
  for (let m = re.exec(reading); m; m = re.exec(reading)) {
    if (m.index > at) parts.push({ math: false, value: reading.slice(at, m.index) });
    parts.push({ math: true, value: m[2]! });
    at = m.index + m[0].length;
  }
  if (at < reading.length) parts.push({ math: false, value: reading.slice(at) });
  return parts;
}

/**
 * Comparison key for a reading with maths: words compared loosely (case,
 * spacing, final punctuation) by `wordsKey`, formulas by `latexKey`.
 */
export function mathReadingKey(reading: string, wordsKey: (s: string) => string): string {
  return splitMath(reading)
    .map((p) => (p.math ? `$${latexKey(p.value)}$` : wordsKey(p.value)))
    .filter((s) => s !== "")
    .join(" ");
}

/**
 * A model's LaTeX tidied for the review: trimmed, and wrapped in `$...$` when
 * it came back without delimiters (a bare formula). Empty means none.
 */
export function cleanLatex(latex: string | null | undefined): string | undefined {
  const t = latex?.trim();
  if (!t) return undefined;
  if (splitMath(t).some((p) => p.math)) return t;
  const bare = t.replace(/^\\\[([\s\S]*)\\\]$|^\\\(([\s\S]*)\\\)$/, (_, a?: string, b?: string) => a ?? b ?? "").trim();
  return bare ? `$${bare}$` : undefined;
}
