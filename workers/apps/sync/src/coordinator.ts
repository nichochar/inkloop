/**
 * SyncCoordinator — the single Durable Object (one per Dropbox account) that
 * owns all Dropbox traffic and all render dispatches.
 *
 * State (DO SQLite, private to inkloop-sync):
 *   kv            cursor (scoped), dirty flag, full-scan flag
 *   pending       .mark paths waiting out the 90 s debounce
 *   seen          path -> (rev, sha256) already handled
 *   jobs          mark_key -> state + lease (idempotency across repeated alarms)
 *   ticket_queue  tickets waiting to be typeset (+ delivered unless shadow)
 *
 * Flow: poke()/submit()/cron() only record intent and arm the alarm. All work
 * happens in alarm(), and only one alarm runs at a time per object, so two
 * webhooks can never run two pulls at once. Alarms are at-least-once, so every
 * mark goes through a job lease keyed on (doc_id|path, sha256(mark), request).
 */
import { DurableObject } from "cloudflare:workers";
import {
  basename,
  defaultPdfName,
  DOC_ID_RE,
  OUTBOX_DIR,
  parsePdfName,
  PLANS_DIR,
  randomDocId,
  readTar,
  sha256Hex,
  SOURCES_DIR,
  WATCH_PATH,
} from "@inkloop/shared";
import {
  CursorReset,
  DropboxClient,
  NotFound,
  RemoteConflict,
  type DbxEntry,
  type FetchFn,
  type ScopedCursor,
} from "./dropbox";
import { isShadow, type SyncEnv } from "./env";
import { HttpRenderClient, type RenderClient } from "./render";

export const POKE_DELAY_MS = 3_000;
export const LEASE_MS = 10 * 60_000;
export const MAX_ATTEMPTS = 3;
export const STUCK_TICKET_MS = 2 * 60_000;
const REVIEW_ID_RE = /^[A-Za-z0-9._-]{1,120}$/;

/** Test seams: tests replace these through runInDurableObject(). */
export interface CoordinatorDeps {
  fetch: FetchFn; // used by the Dropbox client
  render: RenderClient;
  now: () => number;
}

export interface AlarmReport {
  tickets: Record<string, string>;
  pulled: number;
  scanned: number;
  processed: Record<string, string>;
  errors: string[];
}

type PendingRow = {
  path_lower: string;
  path: string;
  last_change: number;
  rev: string | null;
  size: number | null;
};

export class SyncCoordinator extends DurableObject<SyncEnv> {
  deps: CoordinatorDeps;
  private dbx: DropboxClient | null = null;
  readonly sql: SqlStorage;

  constructor(ctx: DurableObjectState, env: SyncEnv) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.deps = {
      fetch: (i, init) => fetch(i, init),
      render: defaultRenderClient(env),
      now: () => Date.now(),
    };
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT);
      CREATE TABLE IF NOT EXISTS pending (path_lower TEXT PRIMARY KEY, path TEXT NOT NULL,
        first_seen INTEGER NOT NULL, last_change INTEGER NOT NULL, rev TEXT, size INTEGER);
      CREATE TABLE IF NOT EXISTS seen (path_lower TEXT PRIMARY KEY, rev TEXT, sha256 TEXT,
        status TEXT, updated_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS jobs (mark_key TEXT PRIMARY KEY, path TEXT NOT NULL, state TEXT NOT NULL,
        lease_until INTEGER, attempts INTEGER NOT NULL DEFAULT 0, review_id TEXT, error TEXT,
        updated_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS ticket_queue (ticket_id TEXT PRIMARY KEY, enqueued_at INTEGER NOT NULL,
        next_attempt_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0);
    `);
  }

  // ----------------------------------------------------------- config

  get shadow(): boolean {
    return isShadow(this.env);
  }
  get debounceMs(): number {
    const s = Number(this.env.DEBOUNCE_SECONDS ?? "90");
    return (Number.isFinite(s) && s >= 0 ? s : 90) * 1000;
  }
  private dropbox(): DropboxClient {
    if (!this.dbx) {
      this.dbx = new DropboxClient({
        creds: this.env.DROPBOX_APP_KEY && this.env.DROPBOX_REFRESH_TOKEN
          ? { appKey: this.env.DROPBOX_APP_KEY, refreshToken: this.env.DROPBOX_REFRESH_TOKEN, appSecret: undefined }
          : null,
        fetch: (i, init) => this.deps.fetch(i, init),
        shadow: this.shadow,
        now: () => this.deps.now(),
      });
    }
    return this.dbx;
  }
  /** Tests swap deps.fetch; drop the cached client (and its token cache) too. */
  resetClient(): void {
    this.dbx = null;
  }

  // --------------------------------------------------------------- kv

  private kvGet(k: string): string | null {
    const rows = this.sql.exec<{ v: string }>(`SELECT v FROM kv WHERE k = ?`, k).toArray();
    return rows[0]?.v ?? null;
  }
  private kvSet(k: string, v: string | null): void {
    if (v === null) this.sql.exec(`DELETE FROM kv WHERE k = ?`, k);
    else this.sql.exec(`INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v`, k, v);
  }
  private get cursor(): ScopedCursor | null {
    const v = this.kvGet("cursor");
    return v ? (JSON.parse(v) as ScopedCursor) : null;
  }
  private set cursor(c: ScopedCursor | null) {
    this.kvSet("cursor", c ? JSON.stringify(c) : null);
  }

  private async armAlarm(at: number): Promise<void> {
    const cur = await this.ctx.storage.getAlarm();
    if (cur === null || cur > at) await this.ctx.storage.setAlarm(at);
  }

  // -------------------------------------------------------------- RPC

  /** A ticket was created by inkloop-api. Typeset (and deliver) it on the next alarm. */
  async submit(ticketId: string): Promise<void> {
    if (!/^tkt_[0-9a-f]{16}$/.test(ticketId)) throw new Error("bad ticket id");
    const now = this.deps.now();
    this.sql.exec(
      `INSERT INTO ticket_queue (ticket_id, enqueued_at, next_attempt_at) VALUES (?, ?, ?)
       ON CONFLICT(ticket_id) DO NOTHING`,
      ticketId,
      now,
      now,
    );
    await this.armAlarm(now);
  }

  /** Webhook doorbell (signature already checked by the entrypoint). Bursts collapse into one alarm. */
  async poke(): Promise<void> {
    this.kvSet("dirty", "1");
    await this.armAlarm(this.deps.now() + POKE_DELAY_MS);
  }

  /** Cron safety net: pull + full scan + retry tickets stuck in "queued". */
  async cron(): Promise<void> {
    const now = this.deps.now();
    this.kvSet("dirty", "1");
    this.kvSet("full_scan", "1");
    const { results } = await this.env.DB.prepare(
      `SELECT id FROM tickets WHERE status = 'queued' AND updated_at < ?1 LIMIT 50`,
    )
      .bind(now - STUCK_TICKET_MS)
      .all<{ id: string }>();
    for (const r of results) {
      this.sql.exec(
        `INSERT INTO ticket_queue (ticket_id, enqueued_at, next_attempt_at) VALUES (?, ?, ?)
         ON CONFLICT(ticket_id) DO NOTHING`,
        r.id,
        now,
        now,
      );
    }
    await this.armAlarm(now);
  }

  /** Read-only view for tests and debugging (no secrets). */
  async status(): Promise<Record<string, unknown>> {
    return {
      shadow: this.shadow,
      cursor: this.cursor ? { scope: this.cursor.scope } : null,
      dirty: this.kvGet("dirty") === "1",
      pending: this.sql.exec(`SELECT path, last_change FROM pending ORDER BY path_lower`).toArray(),
      seen: this.sql.exec(`SELECT path_lower, rev, sha256, status FROM seen ORDER BY path_lower`).toArray(),
      jobs: this.sql.exec(`SELECT mark_key, state, attempts, review_id, error FROM jobs ORDER BY mark_key`).toArray(),
      tickets: this.sql.exec(`SELECT ticket_id, attempts FROM ticket_queue`).toArray(),
      alarm: await this.ctx.storage.getAlarm(),
    };
  }

  // ------------------------------------------------------------ alarm

  override async alarm(): Promise<void> {
    await this.runOnce();
  }

  /** One alarm's worth of work. Errors are caught and re-armed, never thrown in a loop. */
  async runOnce(): Promise<AlarmReport> {
    const report: AlarmReport = { tickets: {}, pulled: 0, scanned: 0, processed: {}, errors: [] };
    const now = this.deps.now();
    report.tickets = await this.processTickets(now);

    if (this.kvGet("dirty") === "1" || this.kvGet("full_scan") === "1") {
      const hasCreds = !!(this.env.DROPBOX_APP_KEY && this.env.DROPBOX_REFRESH_TOKEN);
      if (!hasCreds) {
        report.errors.push("dropbox credentials not configured; skipping pull");
        this.kvSet("dirty", null);
        this.kvSet("full_scan", null);
      } else {
        try {
          this.kvSet("dirty", null);
          report.pulled = await this.pullChanges(now);
          if (this.kvGet("full_scan") === "1") {
            this.kvSet("full_scan", null);
            report.scanned = await this.fullScan(now);
          }
        } catch (e) {
          this.kvSet("dirty", "1"); // try again on the next alarm
          report.errors.push(`pull: ${errMsg(e)}`);
        }
      }
    }

    report.processed = await this.processReady(this.deps.now());
    await this.scheduleNext(report.errors.length > 0);
    for (const e of report.errors) console.warn("inkloop-sync:", e);
    return report;
  }

  private async scheduleNext(hadErrors: boolean): Promise<void> {
    const candidates: number[] = [];
    const p = this.sql.exec<{ t: number | null }>(`SELECT MIN(last_change) AS t FROM pending`).one();
    if (p.t !== null) candidates.push(p.t + this.debounceMs);
    const q = this.sql.exec<{ t: number | null }>(`SELECT MIN(next_attempt_at) AS t FROM ticket_queue`).one();
    if (q.t !== null) candidates.push(q.t);
    if (this.kvGet("dirty") === "1" && hadErrors) candidates.push(this.deps.now() + 60_000);
    if (candidates.length) await this.ctx.storage.setAlarm(Math.max(Math.min(...candidates), this.deps.now()));
  }

  // ---------------------------------------------------- change intake

  isMark(path: string): boolean {
    const p = path.toLowerCase();
    return p.endsWith(".pdf.mark") && p.startsWith(WATCH_PATH.toLowerCase() + "/");
  }
  isRequest(path: string): boolean {
    const p = path.toLowerCase();
    return p.startsWith(`${WATCH_PATH.toLowerCase()}/inkloop/requests/`) && p.endsWith(".json");
  }

  /** Each change resets the path's quiet timer (the 90 s debounce). */
  observe(entries: DbxEntry[], now: number): number {
    let n = 0;
    for (const e of entries) {
      if (e.tag !== "file") {
        this.sql.exec(`DELETE FROM pending WHERE path_lower = ?`, e.pathLower);
        continue;
      }
      if (this.isMark(e.path)) {
        this.sql.exec(
          `INSERT INTO pending (path_lower, path, first_seen, last_change, rev, size) VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(path_lower) DO UPDATE SET last_change = excluded.last_change, rev = excluded.rev,
             size = excluded.size, path = excluded.path`,
          e.pathLower,
          e.path,
          now,
          now,
          e.rev ?? null,
          e.size ?? null,
        );
        n++;
      } else if (this.isRequest(e.path)) {
        console.log("plugin request seen (pairing lands with M4):", e.path);
      }
    }
    return n;
  }

  /** get_latest_cursor on first run (+ full scan), then list_folder/continue until !has_more. */
  async pullChanges(now: number): Promise<number> {
    const dbx = this.dropbox();
    let cursor = this.cursor;
    if (!cursor) {
      this.cursor = cursor = await dbx.getLatestCursor(WATCH_PATH, true);
      this.kvSet("full_scan", "1"); // first start: pick up marks that predate the cursor
    }
    let total = 0;
    for (;;) {
      let page;
      try {
        page = await dbx.listFolderContinue(cursor);
      } catch (e) {
        if (!(e instanceof CursorReset)) throw e;
        this.cursor = cursor = await dbx.getLatestCursor(WATCH_PATH, true);
        this.kvSet("full_scan", "1"); // per-mark idempotency makes the rescan harmless
        return total;
      }
      this.cursor = cursor = page.cursor; // persist after every page
      total += this.observe(page.entries, now);
      if (!page.hasMore) return total;
    }
  }

  /** Safety net: enqueue marks whose rev differs from `seen`. */
  async fullScan(now: number): Promise<number> {
    const { entries } = await this.dropbox().listFolder(WATCH_PATH, true);
    const fresh = entries.filter((e) => {
      if (e.tag !== "file" || !this.isMark(e.path)) return false;
      const s = this.sql.exec<{ rev: string | null }>(`SELECT rev FROM seen WHERE path_lower = ?`, e.pathLower).toArray()[0];
      return !s || s.rev !== (e.rev ?? null);
    });
    return this.observe(fresh, now);
  }

  // ------------------------------------------------------- mark jobs

  ready(now: number): PendingRow[] {
    return this.sql
      .exec<PendingRow>(
        `SELECT path_lower, path, last_change, rev, size FROM pending WHERE last_change <= ? ORDER BY path_lower`,
        now - this.debounceMs,
      )
      .toArray();
  }

  private markSeen(pathLower: string, rev: string | null, sha: string | null, status: string): void {
    this.sql.exec(
      `INSERT INTO seen (path_lower, rev, sha256, status, updated_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(path_lower) DO UPDATE SET rev = excluded.rev, sha256 = excluded.sha256,
         status = excluded.status, updated_at = excluded.updated_at`,
      pathLower,
      rev,
      sha,
      status,
      this.deps.now(),
    );
  }

  async processReady(now: number): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    for (const p of this.ready(now)) {
      this.sql.exec(`DELETE FROM pending WHERE path_lower = ?`, p.path_lower);
      try {
        out[p.path] = await this.processMark(p);
      } catch (e) {
        out[p.path] = `error: ${errMsg(e)}`;
      }
    }
    return out;
  }

  private repend(p: PendingRow): void {
    const now = this.deps.now();
    this.sql.exec(
      `INSERT INTO pending (path_lower, path, first_seen, last_change, rev, size) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(path_lower) DO NOTHING`,
      p.path_lower,
      p.path,
      now,
      now,
      p.rev,
      p.size,
    );
  }

  async processMark(p: PendingRow): Promise<string> {
    if (p.size === 0) {
      // The device writes a zero-byte sidecar when a PDF is merely opened.
      this.markSeen(p.path_lower, p.rev, null, "empty");
      return "skipped: zero-byte mark";
    }
    if (!this.env.DROPBOX_APP_KEY || !this.env.DROPBOX_REFRESH_TOKEN) {
      this.repend(p);
      return "deferred: dropbox credentials not configured";
    }
    const dbx = this.dropbox();
    const { data: mark, entry } = await dbx.download(p.path);
    const rev = entry?.rev ?? p.rev;
    if (mark.byteLength === 0) {
      this.markSeen(p.path_lower, rev, null, "empty");
      return "skipped: zero-byte mark";
    }
    const sha = await sha256Hex(mark);
    const pdfPath = p.path.slice(0, -".mark".length);
    const pdfName = basename(pdfPath);
    const docId = parsePdfName(pdfName)?.docId ?? null;
    const markKey = `${docId ?? p.path_lower}|${sha}|`; // (doc_id or path, sha256(mark), request path)

    const now = this.deps.now();
    const job = this.sql
      .exec<{ state: string; lease_until: number | null; attempts: number }>(
        `SELECT state, lease_until, attempts FROM jobs WHERE mark_key = ?`,
        markKey,
      )
      .toArray()[0];
    if (job?.state === "done" || job?.state === "no_marks") {
      this.markSeen(p.path_lower, rev, sha, job.state);
      return `duplicate: ${job.state}`;
    }
    if (job?.state === "running" && (job.lease_until ?? 0) > now) {
      this.repend(p);
      return "skipped: lease held";
    }
    if (job?.state === "failed" && job.attempts >= MAX_ATTEMPTS) {
      this.markSeen(p.path_lower, rev, sha, "failed");
      return "skipped: gave up";
    }
    this.sql.exec(
      `INSERT INTO jobs (mark_key, path, state, lease_until, attempts, updated_at) VALUES (?, ?, 'running', ?, 1, ?)
       ON CONFLICT(mark_key) DO UPDATE SET state = 'running', lease_until = excluded.lease_until,
         attempts = jobs.attempts + 1, updated_at = excluded.updated_at, error = NULL`,
      markKey,
      p.path,
      now + LEASE_MS,
      now,
    );

    try {
      const result = await this.renderMark(p, mark, sha, pdfPath, pdfName, docId);
      this.sql.exec(
        `UPDATE jobs SET state = ?, lease_until = NULL, review_id = ?, updated_at = ? WHERE mark_key = ?`,
        result.state,
        result.reviewId,
        this.deps.now(),
        markKey,
      );
      this.markSeen(p.path_lower, rev, sha, result.state);
      return result.state === "done" ? `review ${result.reviewId}` : "no marks";
    } catch (e) {
      const attempts = (job?.attempts ?? 0) + 1;
      this.sql.exec(
        `UPDATE jobs SET state = 'failed', lease_until = NULL, error = ?, updated_at = ? WHERE mark_key = ?`,
        errMsg(e).slice(0, 500),
        this.deps.now(),
        markKey,
      );
      if (attempts < MAX_ATTEMPTS) this.repend(p);
      else this.markSeen(p.path_lower, rev, sha, "failed");
      throw e;
    }
  }

  private async renderMark(
    p: PendingRow,
    mark: Uint8Array,
    sha: string,
    pdfPath: string,
    pdfName: string,
    docId: string | null,
  ): Promise<{ state: "done" | "no_marks"; reviewId: string | null }> {
    const dbx = this.dropbox();
    let pdf: Uint8Array;
    try {
      pdf = (await dbx.download(pdfPath)).data;
    } catch (e) {
      if (e instanceof NotFound) throw new Error(`PDF for ${p.path} not found`);
      throw e;
    }

    const ticket = docId
      ? await this.env.DB.prepare(`SELECT id FROM tickets WHERE doc_id = ?1`).bind(docId).first<{ id: string }>()
      : null;
    let source: string | null = null;
    if (ticket) {
      source = (await (await this.env.ARTIFACTS.get(`submissions/${ticket.id}/plan.md`))?.text()) ?? null;
    } else if (docId) {
      try {
        source = new TextDecoder().decode((await dbx.download(`${SOURCES_DIR}/${docId}.md`)).data);
      } catch {
        source = null; // hand-pushed plan without an archived source
      }
    }

    const res = await this.deps.render.render({
      pdf,
      pdfName,
      mark,
      source,
      meta: { dropbox_pdf_path: pdfPath, dropbox_outbox_root: OUTBOX_DIR, mark_sha256: sha, mark_path: p.path },
    });
    if (res.status === "no_marks") return { state: "no_marks", reviewId: null };

    const files = readTar(res.tar);
    const manifestFile = files.find((f) => f.name === "manifest.json");
    if (!manifestFile) throw new Error("render bundle has no manifest.json");
    const manifest = JSON.parse(new TextDecoder().decode(manifestFile.data)) as Record<string, any>;
    const reviewId = String(manifest.review_id ?? "");
    if (!REVIEW_ID_RE.test(reviewId)) throw new Error(`bad review_id in bundle: ${reviewId}`);
    const bundleDoc = (manifest.doc?.id as string | null) ?? docId;

    // 1. R2: reviews/<review_id>/... (what the API signs links for)
    const prefix = `reviews/${reviewId}/`;
    for (const f of files) await this.env.ARTIFACTS.put(prefix + f.name, f.data);

    // 2. D1: review row (idempotent on review_id) + ticket status
    const now = this.deps.now();
    await this.env.DB.prepare(
      `INSERT INTO reviews (review_id, ticket_id, doc_id, revision, event, verdict, mark_sha256, summary_markdown,
         manifest_json, r2_prefix, shadow, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12) ON CONFLICT(review_id) DO NOTHING`,
    )
      .bind(
        reviewId,
        ticket?.id ?? null,
        bundleDoc,
        manifest.doc?.revision ?? null,
        manifest.event ?? null,
        manifest.verdict ?? null,
        sha,
        String(manifest.summary_markdown ?? ""),
        JSON.stringify(manifest),
        prefix,
        this.shadow ? 1 : 0,
        now,
      )
      .run();
    if (ticket) {
      await this.env.DB.prepare(`UPDATE tickets SET status = 'reviewed', updated_at = ?1 WHERE id = ?2`)
        .bind(now, ticket.id)
        .run();
    }

    // 3. Dropbox archive /Inkloop/outbox/<doc>/<review_id>/ (skipped in shadow unless opted in)
    if (!this.shadow || this.env.INKLOOP_SHADOW_OUTBOX === "1") {
      const base = `${OUTBOX_DIR}/${bundleDoc && DOC_ID_RE.test(bundleDoc) ? bundleDoc : "unknown"}/${reviewId}`;
      for (const f of files) {
        try {
          await dbx.upload(`${base}/${f.name}`, f.data);
        } catch (e) {
          if (!(e instanceof RemoteConflict)) throw e; // already archived by an earlier attempt
        }
      }
    }
    return { state: "done", reviewId };
  }

  // --------------------------------------------------------- tickets

  async processTickets(now: number): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    const due = this.sql
      .exec<{ ticket_id: string; attempts: number }>(
        `SELECT ticket_id, attempts FROM ticket_queue WHERE next_attempt_at <= ? ORDER BY enqueued_at LIMIT 10`,
        now,
      )
      .toArray();
    for (const q of due) {
      try {
        out[q.ticket_id] = await this.deliverTicket(q.ticket_id);
        this.sql.exec(`DELETE FROM ticket_queue WHERE ticket_id = ?`, q.ticket_id);
      } catch (e) {
        const attempts = q.attempts + 1;
        const msg = errMsg(e).slice(0, 500);
        out[q.ticket_id] = `error: ${msg}`;
        if (attempts >= MAX_ATTEMPTS) {
          this.sql.exec(`DELETE FROM ticket_queue WHERE ticket_id = ?`, q.ticket_id);
          await this.env.DB.prepare(
            `UPDATE tickets SET status = 'failed', error = ?1, attempts = ?2, updated_at = ?3 WHERE id = ?4`,
          )
            .bind(msg, attempts, this.deps.now(), q.ticket_id)
            .run();
        } else {
          this.sql.exec(
            `UPDATE ticket_queue SET attempts = ?, next_attempt_at = ? WHERE ticket_id = ?`,
            attempts,
            this.deps.now() + 60_000 * attempts,
            q.ticket_id,
          );
          await this.env.DB.prepare(`UPDATE tickets SET error = ?1, attempts = ?2 WHERE id = ?3`)
            .bind(msg, attempts, q.ticket_id)
            .run();
        }
      }
    }
    return out;
  }

  private async assignDocId(ticketId: string): Promise<string> {
    for (let i = 0; i < 8; i++) {
      const id = randomDocId();
      try {
        const r = await this.env.DB.prepare(`UPDATE tickets SET doc_id = ?1 WHERE id = ?2 AND doc_id IS NULL`)
          .bind(id, ticketId)
          .run();
        if (r.meta.changes === 1) return id;
        const row = await this.env.DB.prepare(`SELECT doc_id FROM tickets WHERE id = ?1`).bind(ticketId).first<{ doc_id: string }>();
        if (row?.doc_id) return row.doc_id;
      } catch (e) {
        if (!/UNIQUE/i.test(errMsg(e))) throw e; // doc_id collision: draw again
      }
    }
    throw new Error("could not allocate a unique doc_id");
  }

  /** Typeset -> R2 plans/<doc>.pdf -> (unless shadow) Plans/ + /Inkloop/sources/. */
  async deliverTicket(ticketId: string): Promise<string> {
    const t = await this.env.DB.prepare(
      `SELECT id, title, status, doc_id, revision, created_at FROM tickets WHERE id = ?1`,
    )
      .bind(ticketId)
      .first<{ id: string; title: string; status: string; doc_id: string | null; revision: number; created_at: number }>();
    if (!t) return "skipped: no such ticket";
    if (t.status !== "queued") return `skipped: status ${t.status}`;
    const md = await (await this.env.ARTIFACTS.get(`submissions/${t.id}/plan.md`))?.text();
    if (md == null) throw new Error("submission markdown missing from R2");

    const docId = t.doc_id ?? (await this.assignDocId(t.id));
    const created = new Date(t.created_at);
    const pdf = await this.deps.render.typeset({
      markdown: md,
      title: t.title,
      doc_id: docId,
      revision: t.revision,
      date: created.toISOString().slice(0, 10),
    });
    const pdfName = defaultPdfName(t.title, docId, created, t.revision);
    await this.env.ARTIFACTS.put(`plans/${docId}.pdf`, pdf, { httpMetadata: { contentType: "application/pdf" } });

    if (this.shadow) {
      await this.env.DB.prepare(`UPDATE tickets SET status = 'typeset', pdf_name = ?1, error = NULL, updated_at = ?2 WHERE id = ?3`)
        .bind(pdfName, this.deps.now(), t.id)
        .run();
      return `typeset (shadow): plans/${docId}.pdf`;
    }

    const dbx = this.dropbox();
    const dest = `${PLANS_DIR}/${pdfName}`;
    try {
      await dbx.upload(dest, pdf); // mode add: never overwrites a delivered PDF
    } catch (e) {
      if (!(e instanceof RemoteConflict)) throw e; // delivered by an earlier attempt
    }
    try {
      await dbx.upload(`${SOURCES_DIR}/${docId}.md`, md);
    } catch (e) {
      if (!(e instanceof RemoteConflict)) throw e;
    }
    await this.env.DB.prepare(
      `UPDATE tickets SET status = 'on_device', pdf_name = ?1, dropbox_pdf_path = ?2, error = NULL, updated_at = ?3 WHERE id = ?4`,
    )
      .bind(pdfName, dest, this.deps.now(), t.id)
      .run();
    return `on_device: ${dest}`;
  }
}

function errMsg(e: unknown): string {
  return e instanceof Error ? `${e.name}: ${e.message}` : String(e);
}

export function defaultRenderClient(env: SyncEnv): RenderClient {
  if (env.RENDER_URL) {
    return new HttpRenderClient({ fetch: (i, init) => fetch(i, init) }, env.RENDER_URL.replace(/\/+$/, ""));
  }
  if (env.RENDER) return new HttpRenderClient(env.RENDER);
  return {
    typeset: () => Promise.reject(new Error("no RENDER binding or RENDER_URL configured")),
    render: () => Promise.reject(new Error("no RENDER binding or RENDER_URL configured")),
  };
}
