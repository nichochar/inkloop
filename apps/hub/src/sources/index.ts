import { emailSource } from "./email.ts";
import { inboxSource } from "./inbox.ts";
import type { Source } from "./types.ts";

/** Sources beyond the HTTP API. Add a source: one file, one line here. */
export const SOURCES: readonly Source[] = [emailSource, inboxSource];

export function sourceNamed(name: string): Source | undefined {
  return SOURCES.find((s) => s.name === name);
}
