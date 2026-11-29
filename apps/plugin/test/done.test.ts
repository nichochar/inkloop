import {describe, expect, it} from 'vitest';
import {sendDone, type DoneDeps} from '../src/core/done';
import {createHubClient} from '../src/core/hub';
import type {LocalBytes} from '../src/core/http';
import {CONFIG, fakeHttp, json, offline} from './fakes';
import {query} from './url';

const PDF = '/storage/emulated/0/Document/Inkloop/Plan review [a1b2c3].pdf';

function deps(over: Partial<DoneDeps> = {}, inkReply: Parameters<typeof fakeHttp>[0][string] = json(202, {id: 'itm_1', sha256: 'ab', new: true, done: {state: 'pending', review_id: null}})) {
  const {http, calls} = fakeHttp({'POST /v1/device/ink': inkReply});
  const read: string[] = [];
  const d: DoneDeps = {
    hub: createHubClient(CONFIG, http),
    currentFilePath: async () => PDF,
    readFile: async (p): Promise<LocalBytes | null> => {
      read.push(p);
      return {size: 2048, data: 'mark-bytes'};
    },
    markPages: async () => [0, 1, 4, 7],
    ...over,
  };
  return {d, calls, read};
}

describe('sendDone', () => {
  it('uploads the sidecar of the open document with done=true', async () => {
    const {d, calls, read} = deps();
    const out = await sendDone(d);
    expect(read).toEqual([`${PDF}.mark`]);
    expect(query(calls[0]!.url).doc_id).toBe('a1b2c3');
    expect(query(calls[0]!.url).done).toBe('true');
    expect(calls[0]!.body).toEqual({size: 2048, data: 'mark-bytes'});
    expect(out.message).toBe('Sent: 4 pages of ink. inkloop is reading it now.');
  });

  it('falls back to the size when the SDK cannot list ink pages', async () => {
    const {d} = deps({markPages: async () => Promise.reject(new Error('1503'))});
    expect((await sendDone(d)).message).toBe('Sent: 2 KB of ink. inkloop is reading it now.');
  });

  it('notes a repeat upload', async () => {
    const {d} = deps({}, json(202, {id: 'itm_1', sha256: 'ab', new: false, done: {state: 'ready', review_id: 'rev_1'}}));
    expect((await sendDone(d)).message).toContain('(same ink as last time)');
  });

  it('refuses documents that are not inkloop documents', async () => {
    const {d, calls} = deps({currentFilePath: async () => '/storage/emulated/0/Document/Some book.pdf'});
    await expect(sendDone(d)).rejects.toMatchObject({kind: 'not_inkloop'});
    await expect(sendDone(d)).rejects.toThrow('"Some book.pdf" is not an inkloop document');
    expect(calls).toHaveLength(0);
  });

  it('needs an open document', async () => {
    const {d} = deps({currentFilePath: async () => null});
    await expect(sendDone(d)).rejects.toMatchObject({kind: 'no_document'});
  });

  it.each([null, {size: 0, data: ''}])('explains when there is no saved ink (%o)', async bytes => {
    const {d, calls} = deps({readFile: async () => bytes});
    await expect(sendDone(d)).rejects.toMatchObject({kind: 'no_ink'});
    await expect(sendDone(d)).rejects.toThrow('close the document');
    expect(calls).toHaveLength(0);
  });

  it('reports offline plainly', async () => {
    const {d} = deps({}, offline);
    await expect(sendDone(d)).rejects.toThrow('Check Wi-Fi and try again');
  });

  it('reports a cancelled item', async () => {
    const {d} = deps({}, json(202, {id: 'itm_1', sha256: 'ab', new: true, done: {state: 'cancelled'}}));
    expect((await sendDone(d)).message).toContain('cancelled');
  });
});
