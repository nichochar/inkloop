// Tests are typechecked against React Native's lib types, whose URL lacks
// pathname/searchParams, so requests are picked apart by hand here too.
export function pathOf(url: string): string {
  return url.replace(/^https?:\/\/[^/]+/, '').split('?')[0]!;
}

export function query(url: string): Record<string, string> {
  const q = url.split('?')[1] ?? '';
  return Object.fromEntries(
    q
      .split('&')
      .filter(Boolean)
      .map(kv => kv.split('=').map(decodeURIComponent) as [string, string]),
  );
}
