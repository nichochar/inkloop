import {describe, expect, it} from 'vitest';
import {maskToken, parseConfig} from '../src/core/config';
import {InkloopError} from '../src/core/errors';
import {basename, isSafeLeafName, joinPath, parseDeviceFilename} from '../src/core/filename';

describe('parseDeviceFilename (same rule as packages/core)', () => {
  it('reads title and doc id from a PDF or its sidecar', () => {
    expect(parseDeviceFilename('Plan review [a1b2c3].pdf')).toEqual({title: 'Plan review', docId: 'a1b2c3'});
    expect(parseDeviceFilename('Plan review [a1b2c3].pdf.mark')).toEqual({title: 'Plan review', docId: 'a1b2c3'});
  });
  it('rejects other names', () => {
    for (const n of ['Plan.pdf', 'Plan [A1B2C3].pdf', 'Plan [a1b2c].pdf', 'Plan[a1b2c3].pdf', 'Plan [a1b2c3].epub', 'Plan [a1b2c3].pdf.bak']) {
      expect(parseDeviceFilename(n), n).toBeNull();
    }
  });
});

describe('paths', () => {
  it('basename and joinPath', () => {
    expect(basename('/storage/emulated/0/Document/Inkloop/A [abcdef].pdf')).toBe('A [abcdef].pdf');
    expect(joinPath('/storage/emulated/0', 'Document/Inkloop', 'x.pdf')).toBe('/storage/emulated/0/Document/Inkloop/x.pdf');
  });
  it('refuses names that would escape the folder or hide', () => {
    expect(isSafeLeafName('A [abcdef].pdf')).toBe(true);
    for (const n of ['../x [abcdef].pdf', 'a/b [abcdef].pdf', '.x [abcdef].pdf', '', 'a\u0000 [abcdef].pdf']) {
      expect(isSafeLeafName(n), JSON.stringify(n)).toBe(false);
    }
  });
});

describe('parseConfig', () => {
  const ok = {hub_url: 'https://hub.example.com/', token: 'ilk_abc123def456'};

  it('applies defaults and trims the URL', () => {
    expect(parseConfig(JSON.stringify(ok))).toEqual({hubUrl: 'https://hub.example.com', token: 'ilk_abc123def456', folder: 'Document/Inkloop'});
  });

  it('accepts a port and a path prefix', () => {
    expect(parseConfig(JSON.stringify({...ok, hub_url: 'https://hub.example.com:8443/inkloop/'})).hubUrl).toBe('https://hub.example.com:8443/inkloop');
  });

  it('accepts a BOM and absolute or relative folders inside shared storage', () => {
    expect(parseConfig('﻿' + JSON.stringify({...ok, folder: '/storage/emulated/0/Document/Reading/'})).folder).toBe('Document/Reading');
    expect(parseConfig(JSON.stringify({...ok, folder: 'INBOX'})).folder).toBe('INBOX');
  });

  it.each([
    ['not json', 'not valid JSON'],
    [JSON.stringify({token: 'x'}), '"hub_url" is missing'],
    [JSON.stringify({...ok, hub_url: 'http://hub.example.com'}), 'https://'],
    [JSON.stringify({...ok, hub_url: 'https://'}), 'plain https URL'],
    [JSON.stringify({...ok, hub_url: 'https://hub.example.com/?x=1'}), 'plain https URL'],
    [JSON.stringify({...ok, token: ''}), 'inkloop token create'],
    [JSON.stringify({...ok, token: 'a b'}), 'single word'],
    [JSON.stringify({...ok, folder: 'Document/../Note'}), 'clean relative path'],
    [JSON.stringify({...ok, folder: 'Android/data'}), 'must be inside'],
  ])('rejects %s', (text, msg) => {
    expect(() => parseConfig(text)).toThrow(InkloopError);
    expect(() => parseConfig(text)).toThrow(msg);
  });

  it('masks tokens', () => {
    expect(maskToken('ilk_abcdefghijklmnop')).toBe('ilk_…mnop');
    expect(maskToken('short')).toBe('•••••');
  });
});
