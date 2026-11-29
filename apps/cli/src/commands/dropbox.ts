import { createHash, randomBytes } from "node:crypto";
import { access, chmod, mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { bool, str, type Command } from "../command.ts";
import { configPath } from "../config.ts";
import { CliError, usageError } from "../errors.ts";
import type { Io } from "../io.ts";

export const AUTHORIZE_URL = "https://www.dropbox.com/oauth2/authorize";
export const TOKEN_URL = "https://api.dropboxapi.com/oauth2/token";
export const SCOPES = ["files.metadata.read", "files.content.read", "files.content.write"] as const;

/** Next to config.json; the prototype's `dropbox.secrets` and `config.toml` there are never opened. */
export const secretsPath = (io: Io) => join(dirname(configPath(io)), "dropbox-hub.secrets");

/** RFC 7636: 64 random bytes give an 86-character verifier (43-128 allowed). */
export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(64).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

export function authorizeUrl(appKey: string, challenge: string): string {
  const u = new URL(AUTHORIZE_URL);
  u.search = new URLSearchParams({
    client_id: appKey,
    response_type: "code",
    code_challenge: challenge,
    code_challenge_method: "S256",
    token_access_type: "offline",
    scope: SCOPES.join(" "),
    // %20 rather than "+" for the scope separator: unambiguous for any query parser.
  }).toString().replace(/\+/g, "%20");
  return u.toString();
}

const CHECKLIST = `Dropbox App Console (https://www.dropbox.com/developers/apps), once:
  1. Create app: "Scoped access", "Full Dropbox" (the tablet syncs to /Supernote at the account root).
  2. Settings > OAuth 2: enable "Allow public clients (Implicit Grant & PKCE)". No redirect URI needed.
  3. Permissions: tick ${SCOPES.join(", ")}, then Submit.
     (Changing scopes later means running this command again.)
  4. Copy the App key from Settings (the app secret is not used).
`;

async function exchange(io: Io, appKey: string, code: string, verifier: string): Promise<string> {
  let res: Response;
  try {
    res = await io.fetch(TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "authorization_code", code, client_id: appKey, code_verifier: verifier }).toString(),
      signal: AbortSignal.timeout(30_000),
    });
  } catch (e) {
    throw new CliError(`cannot reach api.dropboxapi.com: ${(e as Error & { cause?: { code?: string } }).cause?.code ?? (e as Error).message}`);
  }
  const body = (await res.json().catch(() => ({}))) as { refresh_token?: string; scope?: string; error?: string; error_description?: string };
  if (!res.ok) {
    const why = body.error ? `${body.error}${body.error_description ? `: ${body.error_description}` : ""}` : `HTTP ${res.status}`;
    throw new CliError(`Dropbox refused the code (${why}). Codes are single-use and expire quickly: run the command again.`);
  }
  if (!body.refresh_token) throw new CliError("Dropbox returned no refresh token; check that the app allows public clients (PKCE)");
  const granted = new Set((body.scope ?? "").split(" "));
  const missing = SCOPES.filter((s) => !granted.has(s));
  if (body.scope !== undefined && missing.length) {
    io.stderr(`Warning: the token lacks ${missing.join(", ")}. Tick them under Permissions and run this again.\n`);
  }
  return body.refresh_token;
}

export const dropboxAuth: Command = {
  name: "dropbox-auth",
  summary: "Mint the Dropbox refresh token the hub needs",
  positionals: 0,
  options: { "app-key": { type: "string" }, force: { type: "boolean" }, "dry-run": { type: "boolean" } },
  help: `Usage: inkloop dropbox-auth --app-key <key> [--force] [--dry-run]

Runs Dropbox's OAuth code flow with PKCE (no app secret, no redirect URI): open
the printed URL, approve, paste the code. The refresh token is written to
~/.config/inkloop/dropbox-hub.secrets (mode 0600) and never printed; the
command prints the wrangler commands that load it into the hub.

  --app-key <key>   The app key from the Dropbox App Console
  --force           Overwrite an existing dropbox-hub.secrets
  --dry-run         Print the setup checklist and an example URL; write nothing`,
  async run({ values }, ctx) {
    const { io } = ctx;
    const appKey = str(values, "app-key")?.trim();
    if (!appKey) throw usageError("--app-key is required (Dropbox App Console > your app > Settings)");
    if (!/^[A-Za-z0-9]{5,64}$/.test(appKey)) throw usageError("--app-key should be the app key (letters and digits), not the secret or a token");
    const path = secretsPath(io);
    const { verifier, challenge } = pkcePair();
    const url = authorizeUrl(appKey, challenge);

    if (bool(values, "dry-run")) {
      io.stdout(`${CHECKLIST}\nExample authorize URL (a real run makes a fresh one):\n  ${url}\n\nWould write ${path}\n`);
      return;
    }
    if (!bool(values, "force") && (await access(path).then(() => true, () => false))) {
      throw usageError(`${path} already exists; pass --force to replace it`);
    }

    io.stderr(`${CHECKLIST}\nOpen this URL, approve, and copy the code Dropbox shows:\n  ${url}\n\n`);
    const raw = io.stdinIsTTY ? await io.promptHidden("Code: ") : Buffer.from(await io.readStdin()).toString("utf8");
    const code = raw.trim().split(/\s+/)[0] ?? "";
    if (!code) throw usageError("no code given");

    const refreshToken = await exchange(io, appKey, code, verifier);
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    await writeFile(path, `DROPBOX_APP_KEY=${appKey}\nDROPBOX_REFRESH_TOKEN=${refreshToken}\n`, {
      mode: 0o600,
      flag: bool(values, "force") ? "w" : "wx",
    });
    await chmod(path, 0o600);
    const put = (name: string) => `  sed -n 's/^${name}=//p' '${path}' | npx wrangler secret put ${name}`;
    io.stdout(
      `Saved the Dropbox app key and refresh token to ${path}\n` +
        `Load them into the hub (from apps/hub):\n${put("DROPBOX_APP_KEY")}\n${put("DROPBOX_REFRESH_TOKEN")}\n` +
        `For local dev, append the file's two lines to apps/hub/.dev.vars.\n`,
    );
  },
};
