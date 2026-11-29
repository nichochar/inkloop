// Copied from packages/core/src/ids.ts on purpose: a plugin is packaged on its
// own and cannot import the monorepo. Keep the rule identical to the hub's.
const FILENAME_RE = /^(.*) \[([0-9a-f]{6})\]\.pdf$/;

/** Accepts a PDF name or its `.mark` sidecar name. Returns null when it is not an inkloop file. */
export function parseDeviceFilename(name: string): {title: string; docId: string} | null {
  const base = name.endsWith('.pdf.mark') ? name.slice(0, -'.mark'.length) : name;
  const m = FILENAME_RE.exec(base);
  if (!m) {
    return null;
  }
  return {title: m[1]!, docId: m[2]!};
}

export function basename(path: string): string {
  const trimmed = path.replace(/\/+$/, '');
  const i = trimmed.lastIndexOf('/');
  return i < 0 ? trimmed : trimmed.slice(i + 1);
}

export function joinPath(...parts: string[]): string {
  const joined = parts.filter(p => p !== '').join('/');
  return joined.replace(/\/{2,}/g, '/');
}

/**
 * The hub names the file, so treat that name as untrusted before it becomes a
 * path on the tablet: one path segment, not hidden, no control characters.
 */
export function isSafeLeafName(name: string): boolean {
  if (name.length === 0 || name.length > 200) {
    return false;
  }
  if (name.includes('/') || name.includes('\\') || name.startsWith('.')) {
    return false;
  }
  return !/[\u0000-\u001f\u007f]/.test(name);
}
