import {STORAGE_ROOT, type PluginConfig} from './config';
import {InkloopError, isFatalForBatch, userMessage} from './errors';
import {isSafeLeafName, joinPath, parseDeviceFilename} from './filename';
import type {HubClient, PendingItem} from './hub';

/** File operations Fetch needs. The device layer implements them with react-native-fs. */
export interface FetchFs {
  exists(path: string): Promise<boolean>;
  mkdirp(path: string): Promise<void>;
  unlink(path: string): Promise<void>;
  /** Rename within one folder. */
  move(from: string, to: string): Promise<void>;
  /** Streams the body to `path`; resolves with the HTTP status whatever it is. */
  download(url: string, headers: Record<string, string>, path: string, timeoutMs: number): Promise<{status: number; bytes: number}>;
}

export interface FetchDeps {
  config: PluginConfig;
  hub: HubClient;
  /** null when this build has no file writer (JS-only build). */
  fs: FetchFs | null;
  onProgress?: (text: string) => void;
}

export interface FetchOutcome {
  delivery: string;
  /** Full paths of PDFs written by this run. */
  saved: string[];
  /** Already on the tablet from an earlier run; acknowledged again, not touched. */
  alreadyThere: string[];
  failed: {filename: string; reason: string}[];
  /** Saved but the hub did not hear about it; the next Fetch acknowledges them. */
  ackFailed: string[];
  /** Set when the run stopped early (offline, bad token...). */
  stopped: string | null;
  summary: string;
}

export const DOWNLOAD_TIMEOUT_MS = 120_000;

export async function fetchDocuments({config, hub, fs, onProgress}: FetchDeps): Promise<FetchOutcome> {
  const say = (t: string) => onProgress?.(t);
  const out: FetchOutcome = {delivery: '', saved: [], alreadyThere: [], failed: [], ackFailed: [], stopped: null, summary: ''};

  say('Asking the hub for new documents…');
  const pending = await hub.pending();
  out.delivery = pending.delivery;
  if (pending.delivery !== 'plugin') {
    out.summary = `The hub sends documents through ${pending.delivery} (device.delivery in the hub config), so there is nothing to fetch here.`;
    return out;
  }
  if (pending.items.length === 0) {
    out.summary = 'No new documents.';
    return out;
  }
  if (!fs) {
    throw new InkloopError(
      'unsupported',
      `${plural(pending.items.length, 'document')} waiting, but this build of the plugin cannot save files. Install the full build (with react-native-fs); see the plugin README.`,
    );
  }

  const dir = joinPath(STORAGE_ROOT, config.folder);
  await fs.mkdirp(dir);

  for (const [n, item] of pending.items.entries()) {
    say(`Downloading ${n + 1} of ${pending.items.length}: ${item.title}`);
    try {
      const path = await saveOne(fs, hub, dir, item);
      if (path.existed) {
        out.alreadyThere.push(path.path);
      } else {
        out.saved.push(path.path);
      }
    } catch (e) {
      if (isFatalForBatch(e)) {
        out.stopped = userMessage(e);
        break;
      }
      out.failed.push({filename: item.filename, reason: userMessage(e)});
      continue;
    }
    try {
      await hub.ack(item.id);
    } catch (e) {
      out.ackFailed.push(item.filename);
      if (isFatalForBatch(e)) {
        out.stopped = userMessage(e);
        break;
      }
    }
  }

  out.summary = summarize(out, pending.items.length);
  return out;
}

async function saveOne(fs: FetchFs, hub: HubClient, dir: string, item: PendingItem): Promise<{path: string; existed: boolean}> {
  if (!isSafeLeafName(item.filename) || !parseDeviceFilename(item.filename)) {
    throw new InkloopError('protocol', `unexpected file name from the hub: ${item.filename}`);
  }
  const target = joinPath(dir, item.filename);
  // An earlier run saved it but its acknowledgement was lost: never overwrite,
  // since the sidecar ink belongs to that copy.
  if (await fs.exists(target)) {
    return {path: target, existed: true};
  }
  // Hidden temporary name in the same folder, so the final step is a rename and
  // the reader never lists a half-written PDF.
  const part = joinPath(dir, `.${item.filename}.part`);
  if (await fs.exists(part)) {
    await fs.unlink(part);
  }
  let res: {status: number; bytes: number};
  try {
    res = await fs.download(item.pdf_url, hub.downloadHeaders(item.pdf_url), part, DOWNLOAD_TIMEOUT_MS);
  } catch (e) {
    await fs.unlink(part).catch(() => undefined);
    throw e;
  }
  if (res.status < 200 || res.status >= 300 || res.bytes === 0) {
    await fs.unlink(part).catch(() => undefined);
    if (res.status === 403 || res.status === 401) {
      throw new InkloopError('conflict', 'the download link was refused (it may have expired); tap Fetch again');
    }
    throw new InkloopError('server', `download failed (HTTP ${res.status}${res.bytes === 0 ? ', empty file' : ''})`);
  }
  if (await fs.exists(target)) {
    await fs.unlink(part).catch(() => undefined);
    return {path: target, existed: true};
  }
  await fs.move(part, target);
  return {path: target, existed: false};
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

function summarize(o: FetchOutcome, total: number): string {
  const parts: string[] = [];
  if (o.saved.length > 0) {
    parts.push(`${plural(o.saved.length, 'new document')}`);
  }
  if (o.alreadyThere.length > 0) {
    parts.push(`${o.alreadyThere.length} already on the tablet`);
  }
  if (o.failed.length > 0) {
    parts.push(`${o.failed.length} failed: ${o.failed.map(f => `${f.filename}: ${f.reason}`).join('; ')}`);
  }
  if (o.ackFailed.length > 0) {
    parts.push(`${o.ackFailed.length} saved but not confirmed to the hub (the next Fetch will confirm)`);
  }
  const attempted = o.saved.length + o.alreadyThere.length + o.failed.length;
  if (o.stopped) {
    parts.push(`stopped after ${attempted} of ${total}: ${o.stopped}`);
  }
  if (parts.length === 0) {
    return 'No new documents.';
  }
  const s = parts.join(', ').replace(/\.+$/, '');
  return s.charAt(0).toUpperCase() + s.slice(1) + '.';
}
