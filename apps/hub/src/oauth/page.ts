/**
 * Server-rendered pages for `/oauth/authorize`: the approval form and errors.
 * No scripts, no external resources, every value escaped, and headers that
 * forbid framing (clickjacking) and caching.
 */

export function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

const STYLE = `
:root{--bg:#fafaf7;--fg:#1d1d1b;--muted:#5d5d58;--line:#d9d8d0;--card:#fff;--accent:#1d1d1b;--accent-fg:#fff;--warn-bg:#fff6dd;--warn-line:#e2c66b;--err:#a8261b}
@media (prefers-color-scheme:dark){:root{--bg:#161614;--fg:#ecebe4;--muted:#a3a29a;--line:#3a3934;--card:#1f1f1c;--accent:#ecebe4;--accent-fg:#161614;--warn-bg:#3a3017;--warn-line:#8a7225;--err:#ff8a7a}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:34rem;margin:0 auto;padding:2.5rem 16px 3rem}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:1.5rem}
h1{font-size:1.35rem;margin:0 0 1rem;line-height:1.3}
p{margin:.5rem 0}
.muted{color:var(--muted);font-size:.92rem}
dl{margin:1rem 0;display:grid;grid-template-columns:max-content 1fr;gap:.5rem 1rem}
dt{color:var(--muted);font-size:.92rem;padding-top:.1rem}
dd{margin:0;overflow-wrap:anywhere}
ul{margin:0;padding-left:1.1rem}
.warn{background:var(--warn-bg);border:1px solid var(--warn-line);border-radius:8px;padding:.75rem 1rem;margin:1rem 0;font-size:.95rem}
.error{color:var(--err);font-weight:600}
label{display:block;font-weight:600;margin:1.25rem 0 .35rem}
input[type=password]{width:100%;font:inherit;padding:.6rem .7rem;border:1px solid var(--line);border-radius:8px;background:var(--bg);color:var(--fg)}
.actions{display:flex;gap:.75rem;margin-top:1.5rem;flex-wrap:wrap}
button{font:inherit;font-weight:600;padding:.65rem 1.4rem;border-radius:8px;border:1px solid var(--accent);cursor:pointer}
button.approve{background:var(--accent);color:var(--accent-fg)}
button.deny{background:transparent;color:var(--fg)}
.brand{font-weight:700;letter-spacing:.02em;margin-bottom:1rem;color:var(--muted)}
@media (max-width:30rem){dl{grid-template-columns:1fr}dt{padding-top:.4rem}}
`;

export const PAGE_HEADERS: Record<string, string> = {
  "content-type": "text/html; charset=utf-8",
  "cache-control": "no-store",
  "x-frame-options": "DENY",
  "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
  // "same-origin", not "no-referrer": under no-referrer, browsers send "Origin: null" on the form's own POST.
  "referrer-policy": "same-origin",
  "x-content-type-options": "nosniff",
};

function layout(title: string, body: string): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>${esc(title)}</title><style>${STYLE}</style></head>
<body><main><div class="brand">inkloop</div><div class="card">${body}</div></main></body></html>`;
}

export function errorPage(status: number, title: string, message: string, extraHeaders: Record<string, string> = {}): Response {
  const body = `<h1>${esc(title)}</h1><p>${esc(message)}</p><p class="muted">You can close this window.</p>`;
  return new Response(layout(title, body), { status, headers: { ...PAGE_HEADERS, ...extraHeaders } });
}

export interface ApprovalView {
  clientName: string;
  /** "cimd": named by a metadata document at this URL; "dcr": registered itself. */
  kind: "cimd" | "dcr";
  clientId: string;
  redirectUri: string;
  loopback: boolean;
  scopes: string[];
  /** "mcp" or "api". */
  audience: "mcp" | "api";
  /** Hidden fields carried to the POST. */
  fields: Record<string, string>;
  needPassword: boolean;
  error?: string;
}

function redirectLabel(uri: string): string {
  const u = new URL(uri);
  // An https return address is shown with its path: the code goes to that exact page, not just that site.
  if (u.protocol === "https:") return u.host + u.pathname;
  return u.protocol === "http:" ? u.host : uri;
}

export function approvalPage(v: ApprovalView): string {
  const who =
    v.kind === "cimd"
      ? `<strong>${esc(v.clientName)}</strong><br><span class="muted">Described at ${esc(new URL(v.clientId).host)}, fetched by the hub just now.</span>`
      : `<strong>${esc(v.clientName)}</strong><br><span class="muted">The app registered itself; this name is its own claim.</span>`;
  const can: string[] = [];
  if (v.scopes.includes("submit")) can.push("Send documents to your tablet, and cancel items");
  if (v.scopes.includes("read")) can.push("See every inkloop item and read your reviews, including images of your handwriting");
  const hidden = Object.entries(v.fields)
    .map(([k, val]) => `<input type="hidden" name="${esc(k)}" value="${esc(val)}">`)
    .join("");
  const warn = v.loopback
    ? `<div class="warn">The approval goes to a program on <strong>this computer</strong> (${esc(redirectLabel(v.redirectUri))}). Approve only if you just started a sign-in from an app or command here.</div>`
    : "";
  const password = v.needPassword
    ? `<input type="text" name="username" value="owner" autocomplete="username" hidden aria-hidden="true" tabindex="-1">
<label for="password">Owner password</label>
<input type="password" id="password" name="password" autocomplete="current-password" required autofocus>
<p class="muted">This browser will be remembered for 30 days.</p>`
    : `<p class="muted">You are signed in as the owner in this browser, and have approved this app before.</p>`;
  const body = `<h1>Allow ${esc(v.clientName)} to use inkloop?</h1>
${v.error ? `<p class="error" role="alert">${esc(v.error)}</p>` : ""}
<dl>
<dt>App</dt><dd>${who}</dd>
<dt>Returns to</dt><dd>${esc(redirectLabel(v.redirectUri))}</dd>
<dt>It can</dt><dd><ul>${can.map((c) => `<li>${esc(c)}</li>`).join("")}</ul></dd>
<dt>Through</dt><dd>${v.audience === "mcp" ? "the MCP endpoint (AI clients)" : "the inkloop HTTP API (the CLI)"}</dd>
<dt>Until</dt><dd>You revoke it, or it goes unused for 30 days</dd>
</dl>
${warn}
<form method="post" action="/oauth/authorize">
${hidden}
${password}
<div class="actions">
<button class="approve" type="submit" name="decision" value="approve">Approve</button>
<button class="deny" type="submit" name="decision" value="deny" formnovalidate>Deny</button>
</div>
</form>`;
  return layout(`Allow ${v.clientName}?`, body);
}
