/**
 * LaTeX maths to Typst maths, constrained.
 *
 * Conversion is done by `tex2typst` (pure JS, no dependencies). Its output is
 * not trusted: it passes unknown commands through as identifiers (`\read`
 * becomes `read`), does not escape quotes inside `\text{}`, and emits a few
 * `#` code expressions of its own. Typst maths mode can call any function in
 * scope, embed code after `#`, and end the equation at `$` or a `//` comment,
 * so every converted formula is re-tokenised here with Typst's own maths
 * lexing rules and must consist only of:
 *
 * - single letters, numbers, operators and punctuation;
 * - string literals (shown as upright text) with well-formed escapes;
 * - identifiers from a fixed allowlist of the maths module's symbols,
 *   operators (`sin`, `lim`) and layout functions (`frac`, `mat`, `cases`...);
 *   field access only on symbols (`arrow.r.double`, which picks a variant);
 * - named arguments from a fixed list (`delim`, `align`...);
 * - `#` only as `#none`, `#true`, `#false`, `#left`, `#center`, `#right`, or a
 *   one- or two-digit number (a matrix's augmentation line).
 *
 * Anything else (`#`, `$`, comments, `std`, preamble names such as `answer`,
 * spread arguments, unknown identifiers) rejects the formula, which then prints
 * as LaTeX source. Size, nesting and matrix limits are checked on the LaTeX
 * before conversion so neither the converter nor Typst sees a hostile shape.
 */
import { tex2typst } from "tex2typst";

/** Longest formula converted; a longer one prints as source. A dense page of maths is about 2000 characters. */
export const MAX_FORMULA_CHARS = 2000;
/** Deepest nesting of groups (`{}`, `\left`, `\begin`) in one formula. */
export const MAX_FORMULA_DEPTH = 12;
/** Most matrix or alignment cells (`&` and `\\`) in one formula: a 20x20 matrix. */
export const MAX_FORMULA_CELLS = 400;
/** Formulas per document beyond which the rest print as source: each costs layout time. */
export const MAX_DOCUMENT_FORMULAS = 2000;
/** Total LaTeX per document beyond which the rest print as source. */
export const MAX_DOCUMENT_MATH_CHARS = 200_000;
/** Deepest parenthesis nesting accepted in the converted Typst. */
const MAX_TYPST_DEPTH = 24;

export type Converted = { ok: true; typst: string } | { ok: false; reason: string };

/**
 * Typst maths functions the converter may call. Everything else in the maths
 * module is a symbol or an operator name (both inert). Left out on purpose:
 * `equation` (numbering, nested equations), `text` (fonts, arbitrary
 * styling), and the modules `control` and `gender`.
 */
const FUNCTIONS = new Set(
  (
    "lr mid attach stretch scripts limits accent underline overline underbrace overbrace underbracket overbracket " +
    "underparen overparen undershell overshell cancel frac binom vec mat cases root class op primes abs norm round sqrt " +
    "upright bold italic serif sans scr cal frak mono bb display inline script sscript"
  ).split(" "),
);

/** Operator names and spacings (content values in the maths module). */
const OPERATORS = new Set(
  (
    "arccos arcsin arctan arg cos cosh cot coth csc csch ctg deg det dim exp gcd lcm hom id im inf ker lg lim liminf " +
    "limsup ln log max min mod Pr sec sech sin sinc sinh sup tan tanh tg tr dif Dif thin med thick quad wide"
  ).split(" "),
);

/** Symbols of the maths module (Typst 0.15.1). Calling one is an accent (`hat(x)`) or an error; never code. */
const SYMBOLS = new Set(
  (
    "AA Alpha BB Beta CC Chi DD Delta Digamma EE Epsilon Eta FF GG Gamma HH II Im Iota JJ KK Kappa LL Lambda MM Mu " +
    "NN Nu OO Omega Omicron PP Phi Pi Psi QQ RR Re Rho SS Sha Sigma TT Tau Theta UU Upsilon VV WW XX Xi YY ZZ Zeta " +
    "acute afghani aleph alpha amp and angle angstrom angzarr approx arrow arrowhead arrows ast asymp at backslash " +
    "bag baht ballot bar because beta beth bitcoin bot bowtie brace bracket breve bullet caret caron cc cedi ceil " +
    "cent checkmark chevron chi circle co colon comma complement compose convolve copyleft copyright corner " +
    "crossmark currency dagger daleth dash degree delta diaer diameter diamond die digamma div divides dollar dong " +
    "dorome dot dotless dots dram earth ell ellipse emptyset epsilon eq equiv errorbar eta euro excl exists fence " +
    "flat floor floral forall forces frown gamma gimel gradient grave gt guarani harpoon harpoons hash hat hexa " +
    "hourglass hryvnia hyph image in infinity integral inter interleave interrobang iota join jupiter kappa kip " +
    "lambda laplace lari lat lira lozenge lrm lt macron maltese manat mapsfrom mapsto mars mercury minus miny " +
    "models mu multimap mustache nabla naira natural neptune not note nothing nu numero omega omicron oo or " +
    "original parallel parallelogram paren partial pataca pee penta percent permille permyriad perp peso phi pi " +
    "pilcrow planck plus pound power prec prime product prop psi qed quest quote ratio rect refmark rest rho riel " +
    "riyal rlm ruble rupee saturn section semi sha sharp shekel shell sigma slash smash smile smt som space " +
    "spacebar square star subset succ suit sum sun supset tack taka taman tau tenge therefore theta tilde times " +
    "tiny togrog top trademark triangle underscore union upsilon uranus venus without wj won wreath xi xor yen " +
    "yuan zero zeta zwj zwnj zws"
  ).split(" "),
);

/** Every identifier a converted formula may use. Exported for the test that checks it against the engine. */
export const ALLOWED_IDENTIFIERS: ReadonlyMap<string, "function" | "operator" | "symbol"> = new Map([
  ...[...FUNCTIONS].map((n) => [n, "function"] as const),
  ...[...OPERATORS].map((n) => [n, "operator"] as const),
  ...[...SYMBOLS].map((n) => [n, "symbol"] as const),
]);

/** Named arguments of the allowed functions that the converter uses. */
const NAMED_ARGS = new Set(["delim", "align", "augment", "gap", "size", "limits", "reverse", "t", "b", "tl", "tr", "bl", "br"]);

/** The only code expressions allowed after `#`. */
const HASH_LITERALS = /^#(none|true|false|left|center|right|\d{1,2})(?![\p{ID_Continue}\-.([])/u;

/** Typst's line breaks (`is_newline`), which also end `//` comments. */
const NEWLINES = /\r\n|[\n\v\f\r\u0085\u2028\u2029]/g;
const NEWLINE = /[\n\v\f\r\u0085\u2028\u2029]/;
const CONTROL = /[\u0000-\u0008\u000e-\u001f\u007f-\u009f]/g;

/** Commands that define or load things; never expanded, and named in the reason. */
const UNSUPPORTED = /\\(def|edef|gdef|xdef|let|newcommand|renewcommand|providecommand|DeclareMathOperator|input|include|usepackage|require|catcode|csname|expandafter)(?![a-zA-Z])/;

/**
 * Commands that take arguments (tex2typst's TEX_UNARY_COMMANDS and
 * TEX_BINARY_COMMANDS, plus the ones MACROS maps onto them). The converter
 * converts a call's first argument twice, so its time doubles with every
 * level of nesting: `\frac\frac\frac...` (no braces) nests as deeply as
 * `\frac{\frac{...}}` and must count towards the depth limit.
 */
const ARG_COMMANDS = new Set(
  (
    "sqrt text bar bold boldsymbol ddot dot hat mathbb mathbf mathcal mathfrak mathit mathrm mathscr mathsf mathtt " +
    "operatorname overbrace overline pmb rm tilde underbrace underline vec widehat widetilde overleftarrow " +
    "overrightarrow hspace substack displaylines mathinner mathrel mathbin mathop not bra ket braket set Bra Ket " +
    "Braket Set pmod cancel frac tfrac binom dbinom dfrac tbinom overset underset textcolor cfrac stackrel bm"
  ).split(" "),
);

/**
 * Why a formula's LaTeX is too large or deep to convert, or undefined. Linear
 * in its length. Depth counts groups (`{`, `\left`, `\begin`) plus any run of
 * argument-taking commands written without braces.
 */
export function latexHazard(tex: string): string | undefined {
  if (tex.length > MAX_FORMULA_CHARS) return `longer than ${MAX_FORMULA_CHARS} characters`;
  const unsupported = UNSUPPORTED.exec(tex);
  if (unsupported) return `\\${unsupported[1]} is not supported`;
  // Nesting level here; the level outside each open group; argument-taking commands in a row since the last atom.
  let level = 0;
  const outer: number[] = [];
  let chain = 0;
  let cells = 0;
  const deep = () => `nested more than ${MAX_FORMULA_DEPTH} deep`;
  for (const m of tex.matchAll(/\\[a-zA-Z]+\*?|\\\\|\\[^a-zA-Z]|\s+|[\s\S]/g)) {
    const t = m[0];
    if (/^\s+$/.test(t)) continue;
    if (t === "{" || t === "\\left" || t === "\\begin") {
      // The group is the argument of the last command in the chain; the ones before it nest without braces.
      outer.push(level);
      level += 1 + Math.max(0, chain - 1);
      chain = 0;
      if (level > MAX_FORMULA_DEPTH) return deep();
    } else if (t === "}" || t === "\\right" || t === "\\end") {
      level = outer.pop() ?? 0;
      chain = 0;
    } else if (t === "&" || t === "\\\\") {
      chain = 0;
      if (++cells > MAX_FORMULA_CELLS) return `more than ${MAX_FORMULA_CELLS} matrix cells`;
    } else if (t.startsWith("\\") && ARG_COMMANDS.has(t.slice(1).replace(/\*$/, ""))) {
      if (level + ++chain > MAX_FORMULA_DEPTH + 1) return deep();
    } else {
      chain = 0;
    }
  }
  return undefined;
}

/**
 * Commands the converter lacks, rewritten to ones it has. Expanded once by the
 * converter's own token pass (never recursively). Sizing commands are dropped:
 * Typst sizes matched delimiters itself.
 */
const MACROS: Record<string, string> = {
  "\\cfrac": "\\frac",
  "\\stackrel": "\\overset",
  "\\bm": "\\mathbf",
  "\\boldsymbol": "\\mathbf",
  "\\lVert": "\\|",
  "\\rVert": "\\|",
  "\\lvert": "|",
  "\\rvert": "|",
  ...Object.fromEntries(
    // An empty expansion would be ignored, so a space.
    ["big", "Big", "bigg", "Bigg"].flatMap((b) => ["", "l", "r", "m"].map((s) => [`\\${b}${s}`, " "])),
  ),
};

/** Environments the converter lacks, as ones it has. Numbering is dropped: there is nothing to refer to on paper. */
function normaliseLatex(tex: string): string {
  return tex
    .replace(/\\(?:tag\*?|label)\s*\{[^{}]*\}|\\(?:nonumber|notag|hline)(?![a-zA-Z])/g, "")
    .replace(/\\(begin|end)\s*\{(equation|displaymath)\*?\}/g, "")
    .replace(/\\(begin|end)\s*\{(?:align|alignat|gather|gathered|split|multline|flalign)\*?\}/g, "\\$1{aligned}")
    .replace(/\\(begin|end)\s*\{smallmatrix\}/g, "\\$1{matrix}");
}

/** Symbol names the converter takes from older Typst versions. */
const RENAMES: Record<string, string> = { alef: "aleph", "dot.circle": "dot.o", "minus.circle": "minus.o", "times.circle": "times.o" };

/** Applies `RENAMES` outside string literals. */
function renameSymbols(typst: string): string {
  return typst.replace(/("(?:[^"\\]|\\.)*")|(?<!(?!_)[\p{ID_Continue}.])(alef|dot\.circle|minus\.circle|times\.circle)(?!(?!_)[\p{ID_Continue}.])/gu, (all, quoted, name) =>
    quoted ? all : RENAMES[name as string]!,
  );
}

/**
 * Converts one formula. The result is Typst maths code without the
 * surrounding `$`, on one line, that passed `checkTypstMath`.
 */
export function texToTypst(latex: string): Converted {
  const tex = normaliseLatex(latex.replace(CONTROL, "").replace(NEWLINES, " ")).trim();
  if (tex === "") return { ok: false, reason: "empty formula" };
  const hazard = latexHazard(tex);
  if (hazard) return { ok: false, reason: hazard };
  let typst: string;
  try {
    // Straight double quotes only ever end up inside \text{}, where the
    // converter does not escape them; a typographic quote reads the same.
    typst = tex2typst(tex.replace(/"/g, "”"), {
      nonStrict: true,
      fracToSlash: false,
      preferShorthands: true,
      customTexMacros: MACROS,
    });
  } catch (e) {
    return { ok: false, reason: describe(e) };
  }
  typst = renameSymbols(typst.replace(NEWLINES, " ")).trim();
  if (typst === "") return { ok: false, reason: "nothing to typeset" };
  const problem = checkTypstMath(typst);
  return problem ? { ok: false, reason: problem } : { ok: true, typst };
}

function describe(e: unknown): string {
  const message = (e instanceof Error ? e.message : String(e)).replace(/\s+/g, " ").trim();
  return message.length > 120 ? `${message.slice(0, 120)}…` : message || "conversion failed";
}

const ID_START = /\p{ID_Start}/u;
const ID_CONTINUE = /[\p{ID_Continue}]/u;
const MARK = /\p{M}/u;

/**
 * Why `code` (Typst maths, the inside of `$...$`) is not in the allowed
 * subset, or undefined when it is. Follows the lexer of typst-syntax 0.15.1
 * (`Lexer::math`, `maybe_math_named_arg`, `maybe_math_spread_arg`).
 */
export function checkTypstMath(code: string): string | undefined {
  const chars = [...code];
  const n = chars.length;
  // One entry per open parenthesis: whether it opened a call's arguments.
  const parens: boolean[] = [];
  let argStart = false;
  let i = 0;
  const at = (j: number) => chars[j] ?? "";
  while (i < n) {
    const c = chars[i]!;
    if (/\s/u.test(c)) {
      if (NEWLINE.test(c)) return "line break in output";
      i++;
      continue;
    }
    const startOfArg = argStart;
    argStart = false;
    if (c === "$") return "unescaped $";
    if (c === "/" && (at(i + 1) === "/" || at(i + 1) === "*")) return "comment syntax";
    if (c === "*" && at(i + 1) === "/") return "comment syntax";
    if (c === "#") {
      const m = HASH_LITERALS.exec(chars.slice(i, i + 12).join(""));
      if (!m) return "embedded code";
      i += m[0].length;
      continue;
    }
    if (c === '"') {
      i++;
      let closed = false;
      while (i < n) {
        const s = chars[i]!;
        if (s === '"') {
          closed = true;
          i++;
          break;
        }
        if (s === "\\") {
          const e = at(i + 1);
          if (e === "u") {
            const m = /^u\{[0-9a-fA-F]{1,6}\}/.exec(chars.slice(i + 1, i + 10).join(""));
            if (!m) return "bad escape in text";
            i += 1 + m[0].length;
            continue;
          }
          if (!["\\", '"', "n", "t", "r"].includes(e)) return "bad escape in text";
          i += 2;
          continue;
        }
        i++;
      }
      if (!closed) return "unterminated text";
      continue;
    }
    if (c === "\\") {
      const e = at(i + 1);
      // A `\` at the end would escape the closing `$` of the equation.
      if (e === "") return "trailing backslash";
      // `\` + space is a line break; `\` + punctuation escapes it. No `\u{...}`.
      if (/\s/u.test(e) || /^[!-/:-@[-`{-~]$/.test(e)) {
        i += 2;
        continue;
      }
      return "bad escape";
    }
    // `..x` at the start of an argument spreads it (`...` is the ellipsis shorthand).
    if (startOfArg && c === "." && at(i + 1) === "." && !/^[\s.,;)$]?$/u.test(at(i + 2))) return "spread argument";
    if (c === "(") {
      parens.push(false);
      if (parens.length > MAX_TYPST_DEPTH) return "nested too deep";
      argStart = false;
      i++;
      continue;
    }
    if (c === ")") {
      parens.pop();
      i++;
      continue;
    }
    if (c === "," || c === ";") {
      argStart = parens.at(-1) === true;
      i++;
      continue;
    }
    if (ID_START.test(c)) {
      // Named argument: an identifier in code's sense (with `-` and `_`) right before `:` (not `:=`).
      if (startOfArg) {
        let j = i + 1;
        while (j < n && (ID_CONTINUE.test(chars[j]!) || chars[j] === "-" || chars[j] === "_")) j++;
        if (chars[j] === ":" && chars[j + 1] !== "=" && !(chars[j + 1] === ":" && chars[j + 2] === "=")) {
          const key = chars.slice(i, j).join("");
          if (!NAMED_ARGS.has(key)) return `argument ${key}`;
          i = j + 1;
          continue;
        }
      }
      let j = i + 1;
      while (j < n && ID_CONTINUE.test(chars[j]!) && chars[j] !== "_") j++;
      const word = chars.slice(i, j);
      // One grapheme (a letter, perhaps with combining marks) is text, never looked up.
      if (word.length > 1 && !word.slice(1).every((ch) => MARK.test(ch))) {
        const name = word.join("");
        const kind = ALLOWED_IDENTIFIERS.get(name);
        if (!kind) return `unknown name ${name}`;
        // Field access: variants of a symbol only.
        while (chars[j] === "." && ID_START.test(at(j + 1))) {
          if (kind !== "symbol") return `field access on ${name}`;
          j += 2;
          while (j < n && ID_CONTINUE.test(chars[j]!) && chars[j] !== "_") j++;
        }
        if (chars[j] === "(") {
          parens.push(true);
          if (parens.length > MAX_TYPST_DEPTH) return "nested too deep";
          argStart = true;
          j++;
        }
      }
      i = j;
      continue;
    }
    i++;
  }
  return undefined;
}
