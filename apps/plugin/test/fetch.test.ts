import {describe, expect, it} from 'vitest';
import {fetchDocuments} from '../src/core/fetchDocs';
import {createHubClient} from '../src/core/hub';
import {CONFIG, fakeFs, fakeHttp, json, offline} from './fakes';

const DIR = '/storage/emulated/0/Document/Inkloop';
const doc = (n: number, extra: Record<string, unknown> = {}) => ({
  id: `itm_${n}`,
  doc_id: `a1b2c${n}`,
  title: `Doc ${n}`,
  filename: `Doc ${n} [a1b2c${n}].pdf`,
  pages: 2,
  pdf_url: `https://hub.example/v1/items/itm_${n}/files/doc.pdf?sig=${n}`,
  ...extra,
});

function setup(items: unknown[], opts: Parameters<typeof fakeFs>[0] = {}, ack: Parameters<typeof fakeHttp>[0][string] = json(200, {})) {
  const {http, calls} = fakeHttp({
    'GET /v1/device/pending': json(200, {delivery: 'plugin', items}),
    'POST /v1/device/ack': ack,
  });
  const f = fakeFs(opts);
  const hub = createHubClient(CONFIG, http);
  const acked = () => calls.filter(c => c.url.endsWith('/ack')).map(c => JSON.parse(c.body as string).id);
  return {...f, hub, calls, acked};
}

describe('fetchDocuments', () => {
  it('downloads each PDF under its hub name, then acks it', async () => {
    const t = setup([doc(1), doc(2), doc(3)]);
    const out = await fetchDocuments({config: CONFIG, hub: t.hub, fs: t.fs});
    expect(out.summary).toBe('3 new documents.');
    expect([...t.files.keys()].sort()).toEqual([`${DIR}/Doc 1 [a1b2c1].pdf`, `${DIR}/Doc 2 [a1b2c2].pdf`, `${DIR}/Doc 3 [a1b2c3].pdf`]);
    expect(t.dirs.has(DIR)).toBe(true);
    expect(t.acked()).toEqual(['itm_1', 'itm_2', 'itm_3']);
    // Written to a hidden temporary name first, with the token since the link is on the hub.
    expect(t.downloads[0]).toMatchObject({path: `${DIR}/.Doc 1 [a1b2c1].pdf.part`, headers: {authorization: 'Bearer ilk_secret_token'}});
  });

  it('never overwrites a file already on the tablet, but still acks it', async () => {
    const t = setup([doc(1)], {files: {[`${DIR}/Doc 1 [a1b2c1].pdf`]: 'annotated copy'}});
    const out = await fetchDocuments({config: CONFIG, hub: t.hub, fs: t.fs});
    expect(t.downloads).toHaveLength(0);
    expect(t.files.get(`${DIR}/Doc 1 [a1b2c1].pdf`)).toBe('annotated copy');
    expect(t.acked()).toEqual(['itm_1']);
    expect(out.summary).toBe('1 already on the tablet.');
  });

  it('says so when nothing is waiting or the hub uses Dropbox', async () => {
    expect((await fetchDocuments({config: CONFIG, hub: setup([]).hub, fs: null})).summary).toBe('No new documents.');
    const {http} = fakeHttp({'GET /v1/device/pending': json(200, {delivery: 'dropbox', items: []})});
    const out = await fetchDocuments({config: CONFIG, hub: createHubClient(CONFIG, http), fs: null});
    expect(out.summary).toContain('through dropbox');
  });

  it('explains when this build cannot write files', async () => {
    const t = setup([doc(1)]);
    await expect(fetchDocuments({config: CONFIG, hub: t.hub, fs: null})).rejects.toMatchObject({kind: 'unsupported'});
  });

  it('does not ack a failed download, removes the partial file and carries on', async () => {
    const t = setup([doc(1), doc(2)], {download: url => (url.includes('itm_1') ? {status: 500, body: 'oops'} : {status: 200, body: '%PDF'})});
    const out = await fetchDocuments({config: CONFIG, hub: t.hub, fs: t.fs});
    expect(t.acked()).toEqual(['itm_2']);
    expect([...t.files.keys()]).toEqual([`${DIR}/Doc 2 [a1b2c2].pdf`]);
    expect(out.summary).toMatch(/^1 new document, 1 failed: Doc 1 \[a1b2c1\]\.pdf: download failed \(HTTP 500\)/);
  });

  it('treats an expired link as retryable', async () => {
    const t = setup([doc(1)], {download: () => ({status: 403, body: 'expired'})});
    const out = await fetchDocuments({config: CONFIG, hub: t.hub, fs: t.fs});
    expect(out.failed[0]!.reason).toContain('tap Fetch again');
  });

  it('stops the batch when the network goes away', async () => {
    const t = setup([doc(1), doc(2)], {download: offline});
    const out = await fetchDocuments({config: CONFIG, hub: t.hub, fs: t.fs});
    expect(out.stopped).toContain('Check Wi-Fi');
    expect(t.downloads).toHaveLength(1);
    expect(t.files.size).toBe(0);
    expect(out.summary).toBe('Stopped after 0 of 2: Could not reach the hub. Check Wi-Fi and try again.');
  });

  it('keeps the file when the ack fails; the next run acks without downloading', async () => {
    let fail = true;
    const t = setup([doc(1)], {}, () => (fail ? json(503, {}) : json(200, {})));
    const first = await fetchDocuments({config: CONFIG, hub: t.hub, fs: t.fs});
    expect(first.ackFailed).toEqual(['Doc 1 [a1b2c1].pdf']);
    expect(first.summary).toContain('not confirmed');
    fail = false;
    const second = await fetchDocuments({config: CONFIG, hub: t.hub, fs: t.fs});
    expect(t.downloads).toHaveLength(1);
    expect(second.alreadyThere).toHaveLength(1);
  });

  it('refuses file names that are not inkloop names or would escape the folder', async () => {
    const t = setup([doc(1, {filename: '../../Note/evil [a1b2c1].pdf'}), doc(2, {filename: 'plain.pdf'})]);
    const out = await fetchDocuments({config: CONFIG, hub: t.hub, fs: t.fs});
    expect(out.failed.map(f => f.reason)).toEqual([expect.stringContaining('unexpected file name'), expect.stringContaining('unexpected file name')]);
    expect(t.downloads).toHaveLength(0);
    expect(t.acked()).toEqual([]);
  });

  it('does not send the token to a link on another host', async () => {
    const t = setup([doc(1, {pdf_url: 'https://cdn.example/doc.pdf'})]);
    await fetchDocuments({config: CONFIG, hub: t.hub, fs: t.fs});
    expect(t.downloads[0]!.headers).toEqual({});
  });
});
