import { z } from "zod";
import { DEFAULT_MODELS } from "@inkloop/core";
import type { Env } from "./env.ts";
import { isDeviceFolder, isInboxFolder } from "./lib/allowlist.ts";
import { SINKS } from "./sinks/index.ts";

const SINK_NAME_RE = /^[a-z][a-z0-9_-]{0,39}$/;

const SinkEntry = z.looseObject({ type: z.string().min(1) });
export type SinkEntry = z.infer<typeof SinkEntry>;

/** Sinks that exist without configuration (when their integration is set up; see src/routing.ts). */
export const IMPLICIT_SINKS: Record<string, SinkEntry> = { dropbox_folder: { type: "dropbox_folder" } };

const HubConfigSchema = z.object({
  /** Origin used for links in reviews, webhooks and status URLs. */
  public_base_url: z
    .url()
    .default("http://localhost:8787")
    .transform((u) => u.replace(/\/+$/, "")),
  device: z
    .object({
      /** Which transport pushes PDFs. Ink is accepted from both. */
      delivery: z.enum(["dropbox", "plugin"]).default("dropbox"),
      folder: z.string().default("/Supernote/Document/Inkloop"),
    })
    .prefault({}),
  inbox_folder: z.string().default("/Inkloop/inbox"),
  /** Sinks per profile. Absent: the default route (src/routing.ts). `[]`: pull only. */
  routes: z.object({ review: z.array(z.string()).optional(), read: z.array(z.string()).optional() }).prefault({}),
  sinks: z.record(z.string().regex(SINK_NAME_RE, "sink names are lowercase [a-z0-9_-], max 40"), SinkEntry).default({}),
  /** Header `From:` addresses accepted by the email source (case-insensitive). */
  email: z.object({ allow_from: z.array(z.string().min(3)).default([]) }).prefault({}),
  /** Without DROPBOX_APP_SECRET, webhook posts are refused unless this is set; the cron poll is the fallback. */
  dropbox_webhook: z.object({ allow_unsigned: z.boolean().default(false) }).prefault({}),
  models: z
    .object({
      transcribers: z.array(z.string()).default(DEFAULT_MODELS.transcribers),
      tiebreak: z.string().default(DEFAULT_MODELS.tiebreak!),
      structure: z.string().default(DEFAULT_MODELS.structure),
    })
    .prefault({}),
});

export type HubConfig = z.infer<typeof HubConfigSchema>;

export class ConfigError extends Error {
  override name = "ConfigError";
}

/** Parse and cross-check the config. Throws ConfigError with every problem listed. */
export function parseConfig(raw: string | undefined): HubConfig {
  let input: unknown = {};
  if (raw && raw.trim()) {
    try {
      input = JSON.parse(raw);
    } catch {
      throw new ConfigError("INKLOOP_CONFIG is not valid JSON");
    }
  }
  const parsed = HubConfigSchema.safeParse(input);
  if (!parsed.success) {
    throw new ConfigError(
      "INKLOOP_CONFIG: " + parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; "),
    );
  }
  const cfg = parsed.data;
  const problems: string[] = [];
  if (!isDeviceFolder(cfg.device.folder)) problems.push(`device.folder must be inside /Supernote (got ${cfg.device.folder})`);
  if (!isInboxFolder(cfg.inbox_folder)) problems.push(`inbox_folder must be inside /Inkloop and outside /Inkloop/outbox`);
  for (const [name, entry] of Object.entries(cfg.sinks)) {
    const sink = SINKS[entry.type];
    if (!sink) {
      problems.push(`sinks.${name}: unknown type "${entry.type}" (known: ${Object.keys(SINKS).join(", ")})`);
      continue;
    }
    const opts = sink.options.safeParse(entry);
    if (!opts.success) problems.push(`sinks.${name}: ${opts.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join(", ")}`);
  }
  for (const profile of ["review", "read"] as const) {
    for (const name of cfg.routes[profile] ?? []) {
      if (!cfg.sinks[name] && !IMPLICIT_SINKS[name]) problems.push(`routes.${profile}: "${name}" is not a configured sink`);
    }
  }
  if (problems.length) throw new ConfigError("INKLOOP_CONFIG: " + problems.join("; "));
  return cfg;
}

let cached: { raw: string | undefined; cfg: HubConfig } | null = null;

/** Parsed once per isolate (per distinct raw value). */
export function loadConfig(env: Env): HubConfig {
  if (cached && cached.raw === env.INKLOOP_CONFIG) return cached.cfg;
  const cfg = parseConfig(env.INKLOOP_CONFIG);
  cached = { raw: env.INKLOOP_CONFIG, cfg };
  return cfg;
}
