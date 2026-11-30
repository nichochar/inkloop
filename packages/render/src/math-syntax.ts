/**
 * Markdown maths syntax: `$...$` inline, `$$...$$` display.
 *
 * Display maths (`$$` fences on their own lines) is micromark-extension-math's.
 * Inline maths is a stricter version of its tokenizer, so prose about money
 * stays prose. A single `$` opens maths only when the next character is not
 * a space, and closes it only when the character before is not a space and the
 * character after is not a digit (Pandoc's rule). So "costs $5 and $10" and
 * "$5-$10" print as written, while `$x$`, `$2^{10}$` and `$a+b$.` are maths.
 * `\$` is always a literal dollar. Runs of two or more dollars (`$$a$$` inside
 * a line) keep the plain rule: they are never money.
 */
import { mathFromMarkdown } from "mdast-util-math";
import { math } from "micromark-extension-math";
import type { Code, Construct, Extension, State, Token, TokenizeContext } from "micromark-util-types";
import type { Processor } from "unified";
import type {} from "remark-parse";

const DOLLAR = 36;
const SPACE = 32;
const TAB = -2;
const VIRTUAL_SPACE = -1;
const isLineEnding = (code: Code) => code !== null && code < TAB;
const isSpace = (code: Code) => code === SPACE || code === TAB || code === VIRTUAL_SPACE || isLineEnding(code);
const isDigit = (code: Code) => code !== null && code >= 48 && code <= 57;

/**
 * Spans of text known to hold no closing sequence, per parse and opening size.
 * Whether a `$` closes depends only on its neighbours, not on where the maths
 * opened, so once a scan reaches the end of the text without a closing, every
 * later opening of the same size up to that end fails too. Remembering that
 * keeps a paragraph of thousands of lone `$` linear instead of quadratic.
 */
const noCloser = new WeakMap<object, Map<number, { from: number; to: number }>>();

function tokenizeMathText(this: TokenizeContext, effects: Parameters<Construct["tokenize"]>[0], ok: State, nok: State): State {
  const self = this;
  const startOffset = self.now().offset;
  let sizeOpen = 0;
  let size = 0;
  let token: Token;
  // Whether the last character consumed inside the maths was a space or line ending.
  let afterSpace = false;

  const start: State = (code) => {
    effects.enter("mathText");
    effects.enter("mathTextSequence");
    return sequenceOpen(code);
  };

  const sequenceOpen: State = (code) => {
    if (code === DOLLAR) {
      effects.consume(code);
      sizeOpen++;
      return sequenceOpen;
    }
    // `$ ` is not an opening.
    if (sizeOpen === 1 && (code === null || isSpace(code))) return nok(code);
    const known = noCloser.get(self.parser)?.get(sizeOpen);
    if (known && startOffset >= known.from && startOffset < known.to) return nok(code);
    effects.exit("mathTextSequence");
    return between(code);
  };

  const between: State = (code) => {
    if (code === null) {
      let bySize = noCloser.get(self.parser);
      if (!bySize) noCloser.set(self.parser, (bySize = new Map()));
      bySize.set(sizeOpen, { from: startOffset, to: self.now().offset });
      return nok(code);
    }
    if (code === DOLLAR) {
      // ` $` cannot close single-dollar maths: the dollar is content.
      if (sizeOpen === 1 && afterSpace) {
        effects.enter("mathTextData");
        effects.consume(code);
        afterSpace = false;
        return data;
      }
      token = effects.enter("mathTextSequence");
      size = 0;
      return sequenceClose(code);
    }
    if (code === SPACE) {
      effects.enter("space");
      effects.consume(code);
      effects.exit("space");
      afterSpace = true;
      return between;
    }
    if (isLineEnding(code)) {
      effects.enter("lineEnding");
      effects.consume(code);
      effects.exit("lineEnding");
      afterSpace = true;
      return between;
    }
    effects.enter("mathTextData");
    return data(code);
  };

  const data: State = (code) => {
    if (code === null || code === SPACE || code === DOLLAR || isLineEnding(code)) {
      effects.exit("mathTextData");
      return between(code);
    }
    effects.consume(code);
    afterSpace = code === TAB || code === VIRTUAL_SPACE;
    return data;
  };

  const sequenceClose: State = (code) => {
    if (code === DOLLAR) {
      effects.consume(code);
      size++;
      return sequenceClose;
    }
    // `$5` after maths content is money, not a closing.
    if (size === sizeOpen && !(sizeOpen === 1 && isDigit(code))) {
      effects.exit("mathTextSequence");
      effects.exit("mathText");
      return ok(code);
    }
    token.type = "mathTextData";
    afterSpace = false;
    return data(code);
  };

  return start;
}

/** micromark's math extension with the stricter inline construct. */
export function mathSyntax(): Extension {
  const base = math({ singleDollarTextMath: true });
  const original = (base.text as Record<number, Construct>)[DOLLAR]!;
  const text: Construct = { ...original, tokenize: tokenizeMathText };
  return { flow: base.flow!, text: { [DOLLAR]: text } };
}

/** A unified plugin adding maths to remark-parse. */
export function remarkMathStrict(this: Processor): undefined {
  const data = this.data();
  (data.micromarkExtensions ??= []).push(mathSyntax());
  (data.fromMarkdownExtensions ??= []).push(mathFromMarkdown());
}
