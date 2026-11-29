/** "45s", "12m", "3h", "5d": enough to see what is stale. */
export function age(iso: string, now: number): string {
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (Number.isNaN(s)) return "?";
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86_400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86_400)}d`;
}

export function truncate(s: string, max: number): string {
  if (max <= 1) return s.slice(0, Math.max(0, max));
  return s.length > max ? s.slice(0, max - 1) + "…" : s;
}

/** Left-aligned columns; the last column is truncated to fit `width` when given. */
export function table(rows: string[][], width?: number): string {
  if (rows.length === 0) return "";
  const n = rows[0]!.length;
  const widths = Array.from({ length: n - 1 }, (_, i) => Math.max(...rows.map((r) => (r[i] ?? "").length)));
  const lead = widths.reduce((a, w) => a + w + 2, 0);
  return rows
    .map((r) => {
      const cells = widths.map((w, i) => (r[i] ?? "").padEnd(w + 2));
      const last = r[n - 1] ?? "";
      return (cells.join("") + (width ? truncate(last, width - lead) : last)).trimEnd();
    })
    .join("\n");
}

export function json(value: unknown): string {
  return JSON.stringify(value, null, 2) + "\n";
}
