/** Plan naming, ported from host/inkloop/typeset.py (default_pdf_name, slugify, parse_pdf_name). */

export const DOC_ID_RE = /^[0-9a-f]{6}$/;
const FILENAME_RE = /^(\d{4}-\d{2}-\d{2})--(.+?)--([0-9a-f]{6})(?:--v(\d+))?\.pdf$/;

export function slugify(text: string, maxLen = 40): string {
  let slug = text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  if (slug.length > maxLen) {
    const cut = slug.slice(0, maxLen);
    const i = cut.lastIndexOf("-");
    slug = (i > 0 ? cut.slice(0, i) : "") || cut;
  }
  return slug || "plan";
}

export function defaultPdfName(title: string, docId: string, date: Date, revision = 1): string {
  const d = date.toISOString().slice(0, 10);
  const rev = revision > 1 ? `--v${revision}` : "";
  return `${d}--${slugify(title)}--${docId}${rev}.pdf`;
}

export function parsePdfName(name: string): { date: string; slug: string; docId: string; revision: number } | null {
  const m = FILENAME_RE.exec(name);
  if (!m) return null;
  return { date: m[1]!, slug: m[2]!, docId: m[3]!, revision: m[4] ? parseInt(m[4], 10) : 1 };
}

export function randomDocId(): string {
  const b = new Uint8Array(3);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}
