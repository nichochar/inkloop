/**
 * Make agent markdown safe and self-contained before it is stored and typeset.
 * The real isolation is the render Container (no secrets, no internet), but we
 * still strip anything that would reach out or pull in other files:
 *   - images (remote or local paths): replaced by "[image: alt]"
 *   - raw HTML that loads things (<img>, <script>, <iframe>, <object>, <embed>, <link>, <style>)
 *   - pandoc raw-attribute blocks/spans ({=typst}, {=latex}, ...) -> plain code
 *   - include directives (!include, {{< include >}}, #include at line start)
 *   - control characters other than \t \n \r
 */
export interface SanitizeReport {
  images: number;
  html: number;
  raw_blocks: number;
  includes: number;
}

export function sanitizeMarkdown(md: string): { markdown: string; report: SanitizeReport } {
  const report: SanitizeReport = { images: 0, html: 0, raw_blocks: 0, includes: 0 };
  let s = md.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "");

  s = s.replace(/^(\s{0,3}(?:`{3,}|~{3,})\s*)\{=[^}\n]*\}/gm, (_m, fence: string) => {
    report.raw_blocks++;
    return `${fence}text`;
  });
  s = s.replace(/(`+)([^`\n]*?)\1\{=[^}\n]*\}/g, (_m, ticks: string, body: string) => {
    report.raw_blocks++;
    return `${ticks}${body}${ticks}`;
  });
  s = s.replace(/!\[([^\]\n]*)\]\([^)\n]*\)/g, (_m, alt: string) => {
    report.images++;
    return `[image: ${alt || "removed"}]`;
  });
  s = s.replace(/!\[([^\]\n]*)\]\[[^\]\n]*\]/g, (_m, alt: string) => {
    report.images++;
    return `[image: ${alt || "removed"}]`;
  });
  s = s.replace(/<script\b[\s\S]*?<\/script\s*>/gi, () => {
    report.html++;
    return "";
  });
  s = s.replace(/<style\b[\s\S]*?<\/style\s*>/gi, () => {
    report.html++;
    return "";
  });
  s = s.replace(/<\/?(?:img|iframe|object|embed|link|script|style|base|meta|source|video|audio)\b[^>]*>/gi, () => {
    report.html++;
    return "";
  });
  s = s.replace(/^\s*(?:!include\b|#include\b|\{\{<\s*include\b).*$/gim, () => {
    report.includes++;
    return "";
  });
  return { markdown: s, report };
}
