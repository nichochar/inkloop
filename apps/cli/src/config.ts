import { chmod, mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { CliError, EXIT, usageError } from "./errors.ts";
import type { Io } from "./io.ts";

/** A browser login (`inkloop login` without a token): what refreshing the access token needs. */
export interface OAuthStored {
  issuer: string;
  client_id: string;
  refresh_token: string;
  /** Unix ms when `token` expires. */
  expires_at: number;
}

export interface StoredConfig {
  url?: string;
  token?: string;
  oauth?: OAuthStored;
}

export type Source = "env" | "file";

export interface ResolvedConfig {
  path: string;
  fileExists: boolean;
  /** Permission bits of the config file, when it exists. */
  fileMode?: number;
  url?: string;
  urlSource?: Source;
  token?: string;
  tokenSource?: Source;
  /** Set when the saved token came from a browser login and can be refreshed. */
  oauth?: OAuthStored;
}

function isOAuthStored(v: unknown): v is OAuthStored {
  const o = v as Record<string, unknown> | null;
  return !!o && typeof o === "object" && typeof o.issuer === "string" && typeof o.client_id === "string" && typeof o.refresh_token === "string" && typeof o.expires_at === "number";
}

/**
 * Only `config.json` is ours. The Python prototype left `config.toml` and
 * `dropbox.secrets` in the same directory; they are never opened.
 */
export function configPath(io: Io): string {
  const base = io.env.XDG_CONFIG_HOME || join(io.homedir, ".config");
  return join(base, "inkloop", "config.json");
}

export function normalizeUrl(raw: string): string {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw usageError(`not a URL: ${raw}`);
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") throw usageError(`hub URL must be http(s): ${raw}`);
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
  // A bearer token over plain HTTP to a remote host would be readable on the wire.
  if (u.protocol === "http:" && !loopback) throw usageError(`use https for a remote hub (plain http only for localhost): ${raw}`);
  if (u.search || u.hash) throw usageError(`hub URL must not have a query or fragment: ${raw}`);
  return u.origin + u.pathname.replace(/\/+$/, "");
}

export async function loadConfig(io: Io): Promise<ResolvedConfig> {
  const path = configPath(io);
  const out: ResolvedConfig = { path, fileExists: false };
  let stored: StoredConfig = {};
  try {
    const [raw, st] = await Promise.all([readFile(path, "utf8"), stat(path)]);
    out.fileExists = true;
    out.fileMode = st.mode & 0o777;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new CliError(`${path} is not valid JSON; fix it or run inkloop login again`, EXIT.usage);
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new CliError(`${path} must contain a JSON object`, EXIT.usage);
    }
    const p = parsed as Record<string, unknown>;
    if (typeof p.url === "string" && p.url) stored.url = p.url;
    if (typeof p.token === "string" && p.token) stored.token = p.token;
    if (isOAuthStored(p.oauth)) stored.oauth = p.oauth;
  } catch (e) {
    if (e instanceof CliError) throw e;
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") {
      throw new CliError(`cannot read ${path}: ${(e as Error).message}`, EXIT.usage);
    }
  }
  const envUrl = io.env.INKLOOP_URL?.trim();
  const envToken = io.env.INKLOOP_TOKEN?.trim();
  if (envUrl) Object.assign(out, { url: envUrl, urlSource: "env" });
  else if (stored.url) Object.assign(out, { url: stored.url, urlSource: "file" });
  if (envToken) Object.assign(out, { token: envToken, tokenSource: "env" });
  else if (stored.token) Object.assign(out, { token: stored.token, tokenSource: "file", ...(stored.oauth ? { oauth: stored.oauth } : {}) });
  return out;
}

/** Writes atomically with mode 0600 in a 0700 directory: the file holds a bearer token (and maybe a refresh token). */
export async function saveConfig(io: Io, cfg: StoredConfig): Promise<string> {
  const path = configPath(io);
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(cfg, null, 2) + "\n", { mode: 0o600 });
  await chmod(tmp, 0o600);
  await rename(tmp, path);
  return path;
}

export interface HubTarget {
  url: string;
  token: string;
}

export function requireHub(cfg: ResolvedConfig): HubTarget {
  if (!cfg.url) {
    throw new CliError("no hub configured: run `inkloop login --url <hub>` or set INKLOOP_URL", EXIT.usage);
  }
  if (!cfg.token) {
    throw new CliError("no token configured: run `inkloop login` or set INKLOOP_TOKEN", EXIT.auth);
  }
  return { url: normalizeUrl(cfg.url), token: cfg.token };
}
