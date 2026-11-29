import { IMPLICIT_SINKS, type HubConfig, type SinkEntry } from "./config.ts";
import { dropboxConfigured, hasSecret, type Env } from "./env.ts";
import { SINKS } from "./sinks/index.ts";

export interface Routes {
  review: string[];
  read: string[];
}

/** Configured sinks plus the implicit `dropbox_folder` when Dropbox is set up and the name is free. */
export function effectiveSinks(cfg: HubConfig, env: Env): Record<string, SinkEntry> {
  const out: Record<string, SinkEntry> = {};
  if (dropboxConfigured(env)) for (const [name, entry] of Object.entries(IMPLICIT_SINKS)) out[name] = entry;
  return { ...out, ...cfg.sinks };
}

/**
 * Sinks per profile. An explicit `routes.<profile>` wins (`[]` means pull
 * only). Otherwise: review is pull only; read goes to the first usable
 * `notion` sink (NOTION_TOKEN set), else the first `dropbox_folder` sink
 * (Dropbox set up), else nowhere.
 */
export function effectiveRoutes(cfg: HubConfig, env: Env, sinks: Record<string, SinkEntry>): Routes {
  const ofType = (type: string) => Object.entries(sinks).find(([, e]) => e.type === type)?.[0];
  let readDefault: string[] = [];
  const notion = ofType("notion");
  const folder = ofType("dropbox_folder");
  if (notion && hasSecret(env, "NOTION_TOKEN")) readDefault = [notion];
  else if (folder && dropboxConfigured(env)) readDefault = [folder];
  return { review: cfg.routes.review ?? [], read: cfg.routes.read ?? readDefault };
}

/** Why the named sink cannot deliver, or null when it can. */
export function sinkProblem(entry: SinkEntry, env: Env): string | null {
  const sink = SINKS[entry.type];
  if (!sink) return `unknown sink type ${entry.type}`;
  const parsed = sink.options.safeParse(entry);
  if (!parsed.success) return "invalid options";
  return sink.problem?.(parsed.data, env) ?? null;
}
