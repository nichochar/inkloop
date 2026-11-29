import type {PluginConfig} from './config';
import {InkloopError} from './errors';
import type {Http, HttpResponse, LocalBytes} from './http';

/** Matches apps/hub/src/api/device.ts `pending`. */
export interface PendingItem {
  id: string;
  doc_id: string;
  title: string;
  filename: string;
  pages: number | null;
  pdf_url: string;
}

export interface PendingResponse {
  /** `plugin` when the hub expects this plugin to deliver PDFs. */
  delivery: string;
  items: PendingItem[];
}

/** Matches `recordInk` + `DoneResult` in apps/hub/src/ink.ts. */
export type DoneState = 'no_ink' | 'cancelled' | 'pending' | 'ready';

export interface InkResponse {
  id: string;
  sha256: string;
  new: boolean;
  done: {state: DoneState; review_id?: string | null} | null;
}

export interface HubClient {
  pending(): Promise<PendingResponse>;
  ack(id: string): Promise<void>;
  uploadInk(args: {docId: string; bytes: LocalBytes; done: boolean}): Promise<InkResponse>;
  /** Headers for a PDF link from `pending`: the token only goes to the hub itself. */
  downloadHeaders(url: string): Record<string, string>;
}

export const TIMEOUTS = {
  /** JSON calls are small; a slow answer means something is wrong. */
  api: 20_000,
  /** A .mark can be several MB over tablet Wi-Fi. */
  upload: 120_000,
};

export function createHubClient(config: PluginConfig, http: Http): HubClient {
  const auth = {authorization: `Bearer ${config.token}`};
  const origin = originOf(config.hubUrl);

  const call = async (what: string, res: Promise<HttpResponse>): Promise<unknown> => {
    const r = await res;
    if (r.status >= 200 && r.status < 300) {
      try {
        return JSON.parse(r.text);
      } catch {
        throw new InkloopError('protocol', `${what}: the hub sent something that is not JSON (HTTP ${r.status}).`);
      }
    }
    throw httpError(what, r);
  };

  return {
    async pending() {
      const body = await call(
        'Checking for new documents',
        http({method: 'GET', url: `${config.hubUrl}/v1/device/pending`, headers: auth, timeoutMs: TIMEOUTS.api}),
      );
      return parsePending(body);
    },

    async ack(id) {
      await call(
        'Confirming a download',
        http({
          method: 'POST',
          url: `${config.hubUrl}/v1/device/ack`,
          headers: {...auth, 'content-type': 'application/json'},
          body: JSON.stringify({id}),
          timeoutMs: TIMEOUTS.api,
        }),
      );
    },

    async uploadInk({docId, bytes, done}) {
      // The raw-body form of POST /v1/device/ink (fields as query parameters)
      // avoids building multipart bodies on the device.
      const q = `doc_id=${encodeURIComponent(docId)}${done ? '&done=true' : ''}`;
      const body = await call(
        'Sending ink',
        http({
          method: 'POST',
          url: `${config.hubUrl}/v1/device/ink?${q}`,
          headers: {...auth, 'content-type': 'application/octet-stream'},
          body: bytes,
          timeoutMs: TIMEOUTS.upload,
        }),
      );
      return parseInk(body);
    },

    downloadHeaders(url) {
      return originOf(url) === origin ? {...auth} : {};
    },
  };
}

/** Scheme + host + port. Hand-rolled because React Native's URL has no .origin. */
export function originOf(url: string): string | null {
  const m = /^(https?):\/\/([^/?#\s]+)/i.exec(url);
  return m ? `${m[1]!.toLowerCase()}://${m[2]!.toLowerCase()}` : null;
}

function hubErrorMessage(text: string): {code: string | null; message: string | null} {
  try {
    const e = (JSON.parse(text) as {error?: {code?: unknown; message?: unknown}}).error;
    return {
      code: typeof e?.code === 'string' ? e.code : null,
      message: typeof e?.message === 'string' ? e.message : null,
    };
  } catch {
    return {code: null, message: null};
  }
}

/** Turns a non-2xx answer into a sentence the owner can act on. */
export function httpError(what: string, r: HttpResponse): InkloopError {
  const {message} = hubErrorMessage(r.text);
  const detail = message ? ` (${message})` : '';
  switch (r.status) {
    case 401:
      return new InkloopError(
        'auth',
        'The hub did not accept the device token. Make a new one with "inkloop token create --name manta --scopes device" and put it in MyStyle/inkloop.json.',
      );
    case 403:
      return new InkloopError('forbidden', `The device token is not allowed to do this; it needs the "device" scope${detail}.`);
    case 404:
      return new InkloopError('not_found', `${what}: the hub does not know this document${detail}.`);
    case 409:
      return new InkloopError('conflict', `${what}: ${message ?? 'the hub refused because of the document state'}.`);
    case 413:
      return new InkloopError('too_large', `${what}: the file is too large for the hub${detail}.`);
    default:
      if (r.status >= 500) {
        return new InkloopError('server', `${what}: the hub had a problem (HTTP ${r.status}). Try again in a minute.`);
      }
      return new InkloopError('protocol', `${what}: the hub answered HTTP ${r.status}${detail}.`);
  }
}

function parsePending(body: unknown): PendingResponse {
  const o = body as {delivery?: unknown; items?: unknown} | null;
  if (!o || !Array.isArray(o.items)) {
    throw new InkloopError('protocol', 'The hub sent an unexpected list of documents.');
  }
  const items = o.items.map((raw): PendingItem => {
    const i = raw as Record<string, unknown>;
    if (typeof i.id !== 'string' || typeof i.filename !== 'string' || typeof i.pdf_url !== 'string') {
      throw new InkloopError('protocol', 'The hub sent a document without id, filename or link.');
    }
    return {
      id: i.id,
      doc_id: typeof i.doc_id === 'string' ? i.doc_id : '',
      title: typeof i.title === 'string' ? i.title : i.filename,
      filename: i.filename,
      pages: typeof i.pages === 'number' ? i.pages : null,
      pdf_url: i.pdf_url,
    };
  });
  return {delivery: typeof o.delivery === 'string' ? o.delivery : 'unknown', items};
}

function parseInk(body: unknown): InkResponse {
  const o = body as Record<string, unknown> | null;
  if (!o || typeof o.id !== 'string') {
    throw new InkloopError('protocol', 'The hub sent an unexpected answer to the ink upload.');
  }
  const done = o.done as {state?: unknown; review_id?: unknown} | null | undefined;
  return {
    id: o.id,
    sha256: typeof o.sha256 === 'string' ? o.sha256 : '',
    new: o.new === true,
    done:
      done && typeof done.state === 'string'
        ? {state: done.state as DoneState, review_id: typeof done.review_id === 'string' ? done.review_id : null}
        : null,
  };
}
