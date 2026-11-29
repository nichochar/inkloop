/**
 * Markdown to Notion blocks, for what `@inkloop/interpret` emits in notes.md
 * and summary.md: headings, paragraphs, block quotes, bulleted / numbered /
 * task lists (with indented continuation lines), dividers, and inline bold,
 * italic, code, links and backslash escapes. Not a general converter.
 */

export const MAX_TEXT = 2000;
/** Notion accepts at most 100 rich-text items in one array. */
const MAX_RICH = 100;

export interface RichText {
  type: "text";
  text: { content: string; link?: { url: string } };
  annotations?: { bold?: boolean; italic?: boolean; code?: boolean };
}

export type Block = { object: "block"; type: string } & Record<string, unknown>;

type Style = { bold?: boolean; italic?: boolean; code?: boolean };

function push(out: RichText[], content: string, style: Style, link?: string): void {
  // Notion caps each text item at 2000 characters.
  for (let i = 0; i < content.length; i += MAX_TEXT) {
    const piece: RichText = { type: "text", text: { content: content.slice(i, i + MAX_TEXT), ...(link ? { link: { url: link } } : {}) } };
    if (style.bold || style.italic || style.code) piece.annotations = { ...style };
    out.push(piece);
  }
}

const INLINE = /\\([\\`*_[\]<>|~#.!()-])|\*\*(.+?)\*\*|`([^`]+)`|(?<![\w\\])_(.+?)_(?!\w)|(?<![\w*\\])\*([^*\s][^*]*?)\*(?!\w)|\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g;

/** Inline markdown to rich text. Nested styles are flattened one level (bold or italic inside each other become both). */
export function richText(md: string, base: Style = {}): RichText[] {
  const out: RichText[] = [];
  let plain = "";
  let last = 0;
  const flush = () => {
    if (plain) push(out, plain, base);
    plain = "";
  };
  for (const m of md.matchAll(INLINE)) {
    plain += md.slice(last, m.index);
    last = m.index! + m[0].length;
    if (m[1] !== undefined) {
      plain += m[1];
      continue;
    }
    flush();
    if (m[2] !== undefined) out.push(...richText(m[2], { ...base, bold: true }));
    else if (m[3] !== undefined) push(out, m[3], { ...base, code: true });
    else if (m[4] !== undefined) out.push(...richText(m[4], { ...base, italic: true }));
    else if (m[5] !== undefined) out.push(...richText(m[5], { ...base, italic: true }));
    else if (m[6] !== undefined) push(out, m[6], base, m[7]);
  }
  plain += md.slice(last);
  flush();
  return out;
}

/** A text block, split into several blocks when it has more rich-text items than Notion allows. */
function textBlocks(type: string, md: string, extra: Record<string, unknown> = {}): Block[] {
  const rt = richText(md);
  const blocks: Block[] = [];
  for (let i = 0; i < Math.max(rt.length, 1); i += MAX_RICH) {
    blocks.push({ object: "block", type, [type]: { rich_text: rt.slice(i, i + MAX_RICH), ...extra } });
  }
  return blocks;
}

export function paragraph(md: string): Block[] {
  return textBlocks("paragraph", md);
}

export function markdownToBlocks(md: string): Block[] {
  const lines = md.replace(/\r\n?/g, "\n").split("\n");
  const blocks: Block[] = [];
  let para: string[] = [];
  let quote: string[] = [];
  let item: { type: string; text: string[]; checked?: boolean } | null = null;

  const flush = () => {
    if (para.length) blocks.push(...paragraph(para.join(" ")));
    if (quote.length) blocks.push(...textBlocks("quote", quote.join("\n")));
    if (item) {
      const text = item.text.join("\n");
      blocks.push(...textBlocks(item.type, text, item.type === "to_do" ? { checked: !!item.checked } : {}));
    }
    para = [];
    quote = [];
    item = null;
  };

  for (const line of lines) {
    if (!line.trim()) {
      flush();
      continue;
    }
    // Indented lines continue the current list item ("   Marked: ..." in summary.md).
    if (item && /^\s{2,}\S/.test(line)) {
      item.text.push(line.trim());
      continue;
    }
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) {
      flush();
      const level = Math.min(h[1]!.length, 3);
      blocks.push(...textBlocks(`heading_${level}`, h[2]!.trim()));
      continue;
    }
    if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      flush();
      blocks.push({ object: "block", type: "divider", divider: {} });
      continue;
    }
    const q = /^>\s?(.*)$/.exec(line);
    if (q) {
      if (!quote.length) flush();
      quote.push(q[1]!);
      continue;
    }
    const task = /^[-*]\s+\[( |x|X|\?)\]\s+(.*)$/.exec(line);
    const bullet = /^[-*]\s+(.*)$/.exec(line);
    const numbered = /^\d+[.)]\s+(.*)$/.exec(line);
    if (task || bullet || numbered) {
      flush();
      if (task) item = { type: "to_do", text: [(task[1] === "?" ? "(unclear) " : "") + task[2]!], checked: task[1]!.toLowerCase() === "x" };
      else if (bullet) item = { type: "bulleted_list_item", text: [bullet[1]!] };
      else item = { type: "numbered_list_item", text: [numbered![1]!] };
      continue;
    }
    if (quote.length || item) flush();
    para.push(line.trim());
  }
  flush();
  return blocks;
}
