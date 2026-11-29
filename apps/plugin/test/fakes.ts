import type {PluginConfig} from '../src/core/config';
import {InkloopError} from '../src/core/errors';
import type {FetchFs} from '../src/core/fetchDocs';
import type {Http, HttpRequest, HttpResponse} from '../src/core/http';
import {pathOf} from './url';

export const CONFIG: PluginConfig = {hubUrl: 'https://hub.example', token: 'ilk_secret_token', folder: 'Document/Inkloop'};

type Route = (req: HttpRequest) => HttpResponse | Promise<HttpResponse>;

/** Scripted HTTP: routes keyed by "METHOD path" (query ignored), records every request. */
export function fakeHttp(routes: Record<string, Route | HttpResponse>) {
  const calls: HttpRequest[] = [];
  const http: Http = async req => {
    calls.push(req);
    const r = routes[`${req.method} ${pathOf(req.url)}`];
    if (!r) {
      throw new Error(`unexpected request ${req.method} ${req.url}`);
    }
    return typeof r === 'function' ? r(req) : r;
  };
  return {http, calls};
}

export const json = (status: number, body: unknown): HttpResponse => ({status, text: JSON.stringify(body)});

export const offline = (): never => {
  throw new InkloopError('offline', 'Could not reach the hub. Check Wi-Fi and try again.');
};

/** In-memory file system with a scriptable download. */
export function fakeFs(opts: {
  files?: Record<string, string>;
  download?: (url: string, headers: Record<string, string>) => {status: number; body: string} | Promise<{status: number; body: string}>;
}) {
  const files = new Map<string, string>(Object.entries(opts.files ?? {}));
  const dirs = new Set<string>();
  const downloads: {url: string; headers: Record<string, string>; path: string}[] = [];
  const fs: FetchFs = {
    async exists(p) {
      return files.has(p) || dirs.has(p);
    },
    async mkdirp(p) {
      dirs.add(p);
    },
    async unlink(p) {
      files.delete(p);
    },
    async move(a, b) {
      const v = files.get(a);
      if (v === undefined) {
        throw new Error(`move: no ${a}`);
      }
      files.delete(a);
      files.set(b, v);
    },
    async download(url, headers, path) {
      downloads.push({url, headers, path});
      const r = await (opts.download ?? (() => ({status: 200, body: '%PDF-1.7'})))(url, headers);
      files.set(path, r.body);
      return {status: r.status, bytes: r.body.length};
    },
  };
  return {fs, files, dirs, downloads};
}
