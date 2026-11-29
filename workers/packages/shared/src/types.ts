/** Shapes shared between inkloop-api and inkloop-sync. */

/**
 * Ticket lifecycle:
 *   queued    -> api stored the markdown; sync has not typeset it yet
 *   typeset   -> PDF built and stored in R2, but NOT delivered (shadow mode)
 *   on_device -> PDF uploaded to /Supernote/Document/Plans/ (mode add)
 *   reviewed  -> at least one review (draft or final) recorded
 *   failed    -> gave up after retries (see `error`)
 */
export type TicketStatus = "queued" | "typeset" | "on_device" | "reviewed" | "failed";
export const OPEN_STATUSES: TicketStatus[] = ["queued", "typeset", "on_device"];

export type Scope = "submit" | "read:own";

/**
 * The entire RPC surface of inkloop-sync (service binding from inkloop-api).
 * Neither method takes a Dropbox path or returns Dropbox data.
 */
export interface SyncRpc {
  submit(ticketId: string): Promise<void>;
  poke(rawBody: string, signature: string | null): Promise<{ accepted: boolean }>;
}
