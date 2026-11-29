import {InkloopError} from './errors';

/**
 * Shared storage root on the tablet. The SDK docs use this prefix in their own
 * examples (PluginFileAPI.openFile: '/storage/emulated/0/Document/demo.pdf').
 */
export const STORAGE_ROOT = '/storage/emulated/0';

/**
 * Settings live in a JSON file the owner drops into MyStyle (the folder he
 * already uses to install the plugin), so nothing has to be typed on the
 * e-ink keyboard. SuperClaude and SuperTask import settings from MyStyle too.
 */
export const CONFIG_PATH = `${STORAGE_ROOT}/MyStyle/inkloop.json`;

export const DEFAULT_FOLDER = 'Document/Inkloop';

/** Top-level shared folders a plugin may write to (docs: Plugin Permissions). */
const WRITABLE_ROOTS = ['Document', 'EXPORT', 'INBOX', 'MyStyle', 'Note', 'SCREENSHOT'];

export interface PluginConfig {
  /** `https://host`, no trailing slash. */
  hubUrl: string;
  token: string;
  /** Relative to STORAGE_ROOT, e.g. `Document/Inkloop`. */
  folder: string;
}

const fail = (msg: string): never => {
  throw new InkloopError('config', `MyStyle/inkloop.json: ${msg}`);
};

export function parseConfig(text: string): PluginConfig {
  let raw: unknown;
  try {
    raw = JSON.parse(text.replace(/^﻿/, ''));
  } catch {
    return fail('not valid JSON. Expected {"hub_url": "https://...", "token": "ilk_..."}');
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return fail('expected a JSON object');
  }
  const o = raw as Record<string, unknown>;
  const str = (...keys: string[]) => {
    for (const k of keys) {
      if (typeof o[k] === 'string') {
        return (o[k] as string).trim();
      }
    }
    return '';
  };

  const hubUrl = normalizeHubUrl(str('hub_url', 'hubUrl', 'url'));
  const token = str('token');
  if (!token) {
    fail('"token" is missing. Create one with: inkloop token create --name manta --scopes device');
  }
  if (/\s/.test(token)) {
    fail('"token" must be a single word');
  }
  const folder = normalizeFolder(str('folder') || DEFAULT_FOLDER);
  return {hubUrl, token, folder};
}

function normalizeHubUrl(value: string): string {
  if (!value) {
    return fail('"hub_url" is missing');
  }
  // send-to-mac reports that the plugin host blocks plain HTTP in fetch, and a
  // bearer token must not travel in clear text anyway.
  if (!/^https:\/\//i.test(value)) {
    return fail('"hub_url" must start with https://');
  }
  // No `new URL()` here: React Native 0.79's URL throws on .protocol/.host
  // (Libraries/Blob/URL.js), so URLs are checked by hand.
  if (!/^https:\/\/[a-z0-9.-]+(:\d+)?(\/[^?#\s]*)?$/i.test(value)) {
    return fail(`"hub_url" is not a plain https URL: ${value}`);
  }
  return value.replace(/\/+$/, '');
}

function normalizeFolder(value: string): string {
  let f = value.replace(/\\/g, '/');
  if (f.startsWith(STORAGE_ROOT + '/')) {
    f = f.slice(STORAGE_ROOT.length + 1);
  }
  f = f.replace(/^\/+|\/+$/g, '');
  const parts = f.split('/');
  if (parts.some(p => p === '' || p === '.' || p === '..')) {
    return fail(`"folder" is not a clean relative path: ${value}`);
  }
  if (!WRITABLE_ROOTS.includes(parts[0]!)) {
    return fail(`"folder" must be inside one of ${WRITABLE_ROOTS.join(', ')} (got ${value})`);
  }
  return parts.join('/');
}

/** For the settings screen: enough to recognise the token, not enough to use it. */
export function maskToken(token: string): string {
  return token.length <= 10 ? '•'.repeat(token.length) : `${token.slice(0, 4)}…${token.slice(-4)}`;
}
