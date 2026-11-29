import {describe, expect, it} from 'vitest';
import {createHubClient} from '../src/core/hub';
import {CONFIG, fakeHttp, json, offline} from './fakes';
import {query} from './url';

const item = {
  id: 'itm_1',
  doc_id: 'a1b2c3',
  title: 'Plan',
  filename: 'Plan [a1b2c3].pdf',
  pages: 3,
  pdf_url: 'https://hub.example/v1/items/itm_1/files/doc.pdf?sig=x',
  created_at: '2026-11-29T00:00:00Z',
};

describe('hub client', () => {
  it('lists pending documents with the bearer token', async () => {
    const {http, calls} = fakeHttp({'GET /v1/device/pending': json(200, {delivery: 'plugin', items: [item]})});
    const res = await createHubClient(CONFIG, http).pending();
    expect(res.items[0]).toMatchObject({id: 'itm_1', filename: 'Plan [a1b2c3].pdf', pages: 3});
    expect(calls[0]!.headers.authorization).toBe('Bearer ilk_secret_token');
    expect(calls[0]!.url).toBe('https://hub.example/v1/device/pending');
  });

  it('acks by item id as JSON', async () => {
    const {http, calls} = fakeHttp({'POST /v1/device/ack': json(200, {id: 'itm_1', status: 'delivered'})});
    await createHubClient(CONFIG, http).ack('itm_1');
    expect(JSON.parse(calls[0]!.body as string)).toEqual({id: 'itm_1'});
    expect(calls[0]!.headers['content-type']).toBe('application/json');
  });

  it('uploads ink as a raw body with doc_id and done in the query', async () => {
    const {http, calls} = fakeHttp({
      'POST /v1/device/ink': json(202, {id: 'itm_1', sha256: 'f'.repeat(64), new: true, done: {state: 'pending', review_id: null}}),
    });
    const bytes = {size: 4, data: 'blob'};
    const res = await createHubClient(CONFIG, http).uploadInk({docId: 'a1b2c3', bytes, done: true});
    expect(res.done?.state).toBe('pending');
    const u = query(calls[0]!.url);
    expect(u.doc_id).toBe('a1b2c3');
    expect(u.done).toBe('true');
    expect(calls[0]!.body).toBe(bytes);
    expect(calls[0]!.headers['content-type']).toBe('application/octet-stream');
  });

  it('sends the token only to the hub origin', () => {
    const hub = createHubClient(CONFIG, fakeHttp({}).http);
    expect(hub.downloadHeaders('https://hub.example/v1/items/x/files/doc.pdf')).toEqual({authorization: 'Bearer ilk_secret_token'});
    expect(hub.downloadHeaders('https://files.elsewhere.example/doc.pdf')).toEqual({});
  });

  it.each([
    [401, 'auth', 'inkloop token create'],
    [403, 'forbidden', '"device" scope'],
    [404, 'not_found', 'does not know this document (no matching item)'],
    [409, 'conflict', 'the item is cancelled'],
    [413, 'too_large', 'too large'],
    [503, 'server', 'Try again'],
    [418, 'protocol', 'HTTP 418'],
  ])('maps HTTP %i to %s', async (status, kind, text) => {
    const message = status === 409 ? 'the item is cancelled' : 'no matching item';
    const {http} = fakeHttp({'POST /v1/device/ink': json(status, {error: {code: 'x', message}})});
    const p = createHubClient(CONFIG, http).uploadInk({docId: 'a1b2c3', bytes: {size: 1, data: 0}, done: true});
    await expect(p).rejects.toMatchObject({kind});
    await expect(p).rejects.toThrow(text);
  });

  it('reports a non-JSON success as a protocol error', async () => {
    const {http} = fakeHttp({'GET /v1/device/pending': {status: 200, text: '<html>captive portal</html>'}});
    await expect(createHubClient(CONFIG, http).pending()).rejects.toMatchObject({kind: 'protocol'});
  });

  it('passes transport errors through', async () => {
    const {http} = fakeHttp({'GET /v1/device/pending': offline});
    await expect(createHubClient(CONFIG, http).pending()).rejects.toMatchObject({kind: 'offline'});
  });
});
