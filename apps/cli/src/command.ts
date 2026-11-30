import { parseArgs } from "node:util";
import { HubClient } from "./client.ts";
import { loadConfig, requireHub, type ResolvedConfig } from "./config.ts";
import { freshToken } from "./oauth.ts";
import { usageError } from "./errors.ts";
import type { Io } from "./io.ts";

type OptionSpec = { type: "string" | "boolean"; multiple?: boolean; short?: string };

export type Values = Record<string, string | boolean | string[] | undefined>;

export interface Parsed {
  values: Values;
  positionals: string[];
}

export interface Ctx {
  io: Io;
  config(): Promise<ResolvedConfig>;
  /** A client for the configured hub; fails with a usage/auth error when not logged in. */
  hub(): Promise<HubClient>;
}

export interface Command {
  name: string;
  summary: string;
  /** Full help text, printed for `--help`. */
  help: string;
  options: Record<string, OptionSpec>;
  /** Exact number of positionals, or [min, max]. */
  positionals: number | [number, number];
  run(args: Parsed, ctx: Ctx): Promise<number | void>;
}

export function makeCtx(io: Io): Ctx {
  let cfg: Promise<ResolvedConfig> | undefined;
  const config = () => (cfg ??= loadConfig(io));
  return {
    io,
    config,
    async hub() {
      const cfg = await config();
      const t = requireHub(cfg);
      return new HubClient(t.url, (await freshToken(io, cfg)) ?? t.token, io.fetch);
    },
  };
}

/** Returns null when `--help` was asked for. */
export function parse(cmd: Command, args: string[]): Parsed | null {
  let out;
  try {
    out = parseArgs({
      args,
      options: { ...cmd.options, help: { type: "boolean", short: "h" } },
      allowPositionals: true,
      strict: true,
    });
  } catch (e) {
    throw usageError(`${(e as Error).message.replace(/\. To specify a positional.*$/s, "")}\nSee: inkloop ${cmd.name} --help`);
  }
  if (out.values.help) return null;
  const [min, max] = typeof cmd.positionals === "number" ? [cmd.positionals, cmd.positionals] : cmd.positionals;
  const n = out.positionals.length;
  if (n < min || n > max) {
    const usage = cmd.help.split("\n")[0];
    throw usageError(`${n < min ? "missing argument" : `unexpected argument: ${out.positionals[max]}`}\n${usage}`);
  }
  return { values: out.values as Values, positionals: out.positionals };
}

export const str = (v: Values, k: string): string | undefined => {
  const x = v[k];
  return typeof x === "string" ? x : undefined;
};
export const bool = (v: Values, k: string): boolean => v[k] === true;
export const list = (v: Values, k: string): string[] => {
  const x = v[k];
  return Array.isArray(x) ? x : typeof x === "string" ? [x] : [];
};

export function intOption(v: Values, k: string, min: number, max: number): number | undefined {
  const raw = str(v, k);
  if (raw === undefined) return undefined;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) throw usageError(`--${k} must be a whole number from ${min} to ${max}`);
  return n;
}

export function oneOf<T extends string>(v: Values, k: string, allowed: readonly T[]): T | undefined {
  const raw = str(v, k);
  if (raw === undefined) return undefined;
  if (!(allowed as readonly string[]).includes(raw)) throw usageError(`--${k} must be one of: ${allowed.join(", ")}`);
  return raw as T;
}

/** Item ids are opaque, but a stray flag or path is caught before it reaches a URL. */
export function itemId(raw: string): string {
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(raw)) throw usageError(`not an item id: ${raw}`);
  return raw;
}
