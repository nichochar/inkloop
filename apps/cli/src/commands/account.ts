import { HubClient } from "../client.ts";
import { bool, intOption, list, str, type Command } from "../command.ts";
import { configPath, loadConfig, normalizeUrl, saveConfig } from "../config.ts";
import { CliError, EXIT, HubError, usageError } from "../errors.ts";
import { json } from "../format.ts";

export interface Whoami {
  /** Null for the bootstrap admin credential. */
  token_id: string | null;
  name: string;
  scopes: string[];
  admin: boolean;
}

export const SCOPES = ["submit", "read", "device", "admin"] as const;

export async function whoami(hub: HubClient): Promise<Whoami> {
  try {
    return await hub.json<Whoami>("GET", "/v1/whoami");
  } catch (e) {
    if (e instanceof HubError && e.status === 404) {
      throw new CliError(`${hub.baseUrl} has no /v1/whoami: is this an inkloop hub, and is it up to date?`);
    }
    throw e;
  }
}

export const login: Command = {
  name: "login",
  summary: "Save the hub URL and your token",
  positionals: 0,
  options: { url: { type: "string" }, token: { type: "string" } },
  help: `Usage: inkloop login --url <hub> [--token <token>]

Verifies the token against the hub, then saves both to
~/.config/inkloop/config.json (mode 0600). Without --token, the token is read
from stdin when it is piped, otherwise from a hidden prompt. Prefer those: a
--token value stays in your shell history.

INKLOOP_URL and INKLOOP_TOKEN, when set, override the saved values.`,
  async run({ values }, ctx) {
    const { io } = ctx;
    const existing = await loadConfig({ ...io, env: {} });
    const rawUrl = str(values, "url") ?? existing.url;
    if (!rawUrl) throw usageError("--url is required, e.g. inkloop login --url https://inkloop.example.com");
    const url = normalizeUrl(rawUrl);
    let token = str(values, "token")?.trim();
    if (!token) {
      token = io.stdinIsTTY
        ? (await io.promptHidden("Token: ")).trim()
        : Buffer.from(await io.readStdin()).toString("utf8").trim();
    }
    if (!token) throw usageError("no token given");
    if (/\s/.test(token)) throw usageError("the token must be a single word");

    const me = await whoami(new HubClient(url, token, io.fetch));
    const path = await saveConfig(io, { url, token });
    io.stdout(`Logged in to ${url} as ${me.name} (${me.scopes.join(", ")}). Saved to ${path}\n`);
    if (io.env.INKLOOP_URL || io.env.INKLOOP_TOKEN) {
      io.stderr("Note: INKLOOP_URL/INKLOOP_TOKEN are set in this shell and override the saved config.\n");
    }
  },
};

export const tokenCreate: Command = {
  name: "token create",
  summary: "Create an API token (admin)",
  positionals: 0,
  options: {
    name: { type: "string" },
    scopes: { type: "string", multiple: true },
    "expires-days": { type: "string" },
    json: { type: "boolean" },
  },
  help: `Usage: inkloop token create --name <name> --scopes submit,read [--expires-days N] [--json]

Mints a token and prints it once; only its hash is stored. Needs an admin token.
  --name <n>           Who uses it, e.g. "claude on laptop" or "github owner/repo"
  --scopes <list>      Comma-separated or repeated: ${SCOPES.join(", ")}
  --expires-days N     1-3650 (default: never)`,
  async run({ values }, ctx) {
    const name = str(values, "name");
    if (!name) throw usageError("--name is required");
    const scopes = [...new Set(list(values, "scopes").flatMap((s) => s.split(",").map((x) => x.trim()).filter(Boolean)))];
    if (scopes.length === 0) throw usageError("--scopes is required, e.g. --scopes submit,read");
    const bad = scopes.filter((s) => !(SCOPES as readonly string[]).includes(s));
    if (bad.length) throw usageError(`unknown scope ${bad.join(", ")}; use ${SCOPES.join(", ")}`);
    const days = intOption(values, "expires-days", 1, 3650);
    const hub = await ctx.hub();
    const res = await hub.json<{ id: string; token: string; name: string; scopes: string[]; expires_at: string | null }>(
      "POST",
      "/v1/tokens",
      { json: { name, scopes, ...(days !== undefined && { expires_in_days: days }) } },
    );
    if (bool(values, "json")) return ctx.io.stdout(json(res));
    ctx.io.stderr(`Created ${res.id} "${res.name}" (${res.scopes.join(", ")}), expires ${res.expires_at ?? "never"}. Shown once:\n`);
    ctx.io.stdout(res.token + "\n");
  },
};

export const tokenRevoke: Command = {
  name: "token revoke",
  summary: "Revoke an API token (admin)",
  positionals: 1,
  options: { json: { type: "boolean" } },
  help: `Usage: inkloop token revoke <token-id>

Revokes by id (tok_...), never by secret. Needs an admin token.`,
  async run({ values, positionals }, ctx) {
    const id = positionals[0]!;
    if (!/^tok_[A-Za-z0-9]+$/.test(id)) throw usageError(`not a token id (tok_...): ${id}`);
    const hub = await ctx.hub();
    const res = await hub.json<{ id: string; revoked: boolean }>("DELETE", `/v1/tokens/${id}`);
    if (bool(values, "json")) return ctx.io.stdout(json(res));
    ctx.io.stdout(`${res.id}  revoked\n`);
  },
};

/**
 * `GET /healthz`. Without a token the hub answers only `{ok, config_valid}`;
 * with one, the detail below (names only). 503 when the config is invalid or D1 is down.
 */
interface Health {
  ok: boolean;
  config_valid?: boolean;
  errors?: string[];
  config?: {
    ok: boolean;
    error?: string;
    delivery?: string;
    device_folder?: string;
    /** Effective sinks: name -> {type, usable, problem} (older hubs: name -> type). */
    sinks?: Record<string, string | { type: string; usable?: boolean; problem?: string }>;
    /** Effective routes, defaults applied. `[]` is pull only. */
    routes?: Partial<Record<"review" | "read", string[]>>;
  };
  db?: { ok: boolean };
  integrations?: Record<string, boolean>;
  unconfigured?: string[];
}

function describeHub(h: Health): string {
  const c = h.config ?? { ok: false };
  const sinks = Object.entries(c.sinks ?? {}).map(([name, v]) => {
    const type = typeof v === "string" ? v : v.type;
    const label = name === type ? name : `${name} (${type})`;
    return typeof v !== "string" && v.usable === false ? `${label} [unusable: ${v.problem ?? "see /healthz"}]` : label;
  });
  const on = Object.entries(h.integrations ?? {}).filter(([, v]) => v).map(([k]) => k);
  const off = Object.entries(h.integrations ?? {}).filter(([, v]) => !v).map(([k]) => k);
  let out = `\nhub\n  delivery      ${c.delivery} -> ${c.device_folder}\n  sinks         ${sinks.join(", ") || "(none)"}\n`;
  for (const p of ["review", "read"] as const) {
    const r = c.routes?.[p] ?? [];
    out += `  route ${p.padEnd(8)}${r.length ? r.join(", ") : "pull only"}\n`;
  }
  out += `  integrations  ${on.join(", ") || "(none)"}\n`;
  if (off.length) out += `  not set up    ${off.join(", ")}\n`;
  return out;
}

export const doctor: Command = {
  name: "doctor",
  summary: "Check config, connectivity, token and hub health",
  positionals: 0,
  options: { json: { type: "boolean" } },
  help: `Usage: inkloop doctor [--json]

Checks the config file, that the hub answers, its /healthz (integrations,
sinks and routes), and that your token is accepted. Exit code 1 if anything failed.`,
  async run({ values }, ctx) {
    const { io } = ctx;
    const checks: { name: string; ok: boolean | "warn"; detail: string }[] = [];
    const add = (name: string, ok: boolean | "warn", detail: string) => checks.push({ name, ok, detail });
    let health: Health | undefined;
    let me: Whoami | undefined;

    const cfg = await loadConfig(io);
    if (cfg.fileExists) {
      const loose = (cfg.fileMode ?? 0) & 0o077;
      add("config", loose ? "warn" : true, `${cfg.path} (mode ${(cfg.fileMode ?? 0).toString(8)}${loose ? "; run chmod 600 on it" : ""})`);
    } else {
      add("config", cfg.url && cfg.token ? true : false, `${configPath(io)} not found${cfg.url && cfg.token ? "; using environment" : "; run inkloop login"}`);
    }
    let url: string | undefined;
    if (!cfg.url) add("url", false, "not set (INKLOOP_URL or inkloop login)");
    else {
      try {
        url = normalizeUrl(cfg.url);
        add("url", true, `${url} (from ${cfg.urlSource === "env" ? "INKLOOP_URL" : "config"})`);
      } catch (e) {
        add("url", false, (e as Error).message);
      }
    }
    add("token", cfg.token ? true : false, cfg.token ? `set (from ${cfg.tokenSource === "env" ? "INKLOOP_TOKEN" : "config"})` : "not set");

    if (url) {
      const hub = new HubClient(url, cfg.token, io.fetch);
      try {
        // The token unlocks the detail; without one the hub only says whether it is up.
        const res = await io.fetch(hub.url("/healthz"), {
          signal: AbortSignal.timeout(15_000),
          ...(cfg.token ? { headers: { authorization: `Bearer ${cfg.token}` } } : {}),
        });
        health = (await res.json()) as Health;
        const configOk = health.config?.ok ?? health.config_valid ?? false;
        const problems = health.errors?.length ? health.errors : configOk ? [] : [health.config?.error ?? "config invalid"];
        add("hub", health.ok, [`HTTP ${res.status}`, ...problems].join("; "));
      } catch (e) {
        add("hub", false, `cannot reach ${url}: ${(e as Error & { cause?: { code?: string } }).cause?.code ?? (e as Error).message}`);
      }
      if (cfg.token && health) {
        try {
          me = await whoami(hub);
          add("auth", true, `${me.name} (${me.scopes.join(", ")})`);
        } catch (e) {
          add("auth", false, (e as Error).message);
        }
      }
    }

    if (bool(values, "json")) {
      io.stdout(json({ ok: checks.every((c) => c.ok !== false), checks, health: health ?? null, whoami: me ?? null }));
    } else {
      let out = checks.map((c) => `${c.ok === true ? "ok  " : c.ok === "warn" ? "warn" : "FAIL"}  ${c.name.padEnd(7)}${c.detail}`).join("\n") + "\n";
      if (health?.config?.ok) out += describeHub(health);
      io.stdout(out);
    }
    return checks.some((c) => c.ok === false) ? EXIT.failure : EXIT.ok;
  },
};
