import type { Hub } from "../context.ts";

/**
 * A source turns outside input into items through `createItem` (src/intake.ts),
 * which handles storage, dedupe (`inbound`), the event trail and the render job.
 * The HTTP API (`POST /v1/items`) is built in; other sources hook in here.
 */
export interface Source {
  name: string;
  /**
   * Runs as a `source.poll` queue job: every 5 minutes from the cron, and on
   * each Dropbox webhook when `onDropboxChange` is set. Throwing retries it.
   */
  poll?(hub: Hub): Promise<void>;
  onDropboxChange?: boolean;
  /**
   * Offered every inbound email, in registry order. Return true when this
   * source took it; the first taker wins. Unclaimed mail is rejected.
   */
  email?(message: ForwardableEmailMessage, hub: Hub): Promise<boolean>;
}
