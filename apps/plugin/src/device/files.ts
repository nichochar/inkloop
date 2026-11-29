import {NativeModules} from 'react-native';
import {InkloopError} from '../core/errors';
import type {FetchFs} from '../core/fetchDocs';
import type {LocalBytes} from '../core/http';
import {pluginDir, sdkFiles} from './sdk';

/**
 * Read a file from shared storage (Document/, MyStyle/) without a native
 * module of our own: copy it into the plugin folder with the SDK's
 * FileUtils.copyFile (permission-checked against FILE:READ), then read the copy
 * through XMLHttpRequest on a file:// URL. That is SuperClaude's
 * importarDeMyStyle / aBase64, written after reading MyStyle directly failed.
 * SuperTask's notes add that file:// reads report HTTP status 0, so the status
 * is ignored here.
 */
export async function readSharedFile(path: string): Promise<LocalBytes | null> {
  const blob = await readSharedBlob(path);
  return blob ? {size: blob.size ?? 0, data: blob} : null;
}

export async function readSharedText(path: string): Promise<string | null> {
  const blob = await readSharedBlob(path);
  return blob ? blobText(blob) : null;
}

async function readSharedBlob(path: string): Promise<Blob | null> {
  if (!(await sdkFiles.exists(path).catch(() => false))) {
    return null;
  }
  const copy = `${await pluginDir()}/staging-${Date.now()}`;
  try {
    await copyIntoPluginDir(path, copy);
    return (await xhrRead(copy)) as Blob;
  } finally {
    // The Blob's bytes live in React Native's blob store, not in the file.
    await sdkFiles.remove(copy).catch(() => false);
  }
}

/**
 * FileUtils.copyFile first (no native module needed). In the full build,
 * react-native-fs's copyFile is a second chance: SuperTask reads and copies
 * files in MyStyle with it on a Manta.
 */
async function copyIntoPluginDir(from: string, to: string): Promise<void> {
  let sdkError: unknown = null;
  try {
    if ((await sdkFiles.copy(from, to)) !== false) {
      return;
    }
  } catch (e) {
    sdkError = e;
  }
  if (NativeModules.RNFSManager) {
    const RNFS = require('react-native-fs') as typeof import('react-native-fs');
    await RNFS.copyFile(from, to);
    return;
  }
  const why = sdkError instanceof Error ? `: ${sdkError.message}` : '';
  throw new InkloopError('device', `Could not read ${from}${why}. Check that inkloop may read files (Settings > Apps > Plugins).`);
}

/**
 * On Android only responseType 'blob' can read a file:// URL: BlobModule's
 * URI handler claims non-http URIs for 'blob' and nothing else
 * (ReactAndroid/.../modules/blob/BlobModule.java, `supports`). A text read
 * goes to OkHttp, which cannot open file:// — likely why SuperClaude found its
 * text import unreliable. So text is read as a Blob and decoded.
 */
function xhrRead(path: string): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.responseType = 'blob';
    xhr.onload = () => resolve(xhr.response);
    xhr.onerror = () => reject(new InkloopError('device', `Could not read ${path}.`));
    xhr.open('GET', path.startsWith('file://') ? path : `file://${path}`);
    xhr.send();
  });
}

function blobText(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(new InkloopError('device', 'Could not decode the settings file.'));
    reader.readAsText(blob);
  });
}

/**
 * React Native and sn-plugin-lib have no way to write bytes to a file
 * (SuperTask's notes: "FileUtils.writeFile() does not exist"), so Fetch needs
 * react-native-fs, a native module. SuperTask ships it and reports writes to
 * MyStyle working on a Manta (firmware 3.29.44).
 *
 * The JS bundle always contains react-native-fs, but its native half is only
 * present in the full build. Its module body reads NativeModules.RNFSManager at
 * load time and crashes without it, so it is required lazily, behind a check.
 */
export function rnfsFetchFs(): FetchFs | null {
  if (!NativeModules.RNFSManager) {
    return null;
  }
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const RNFS = require('react-native-fs') as typeof import('react-native-fs');
  return {
    exists: p => RNFS.exists(p),
    mkdirp: p => RNFS.mkdir(p),
    unlink: async p => {
      if (await RNFS.exists(p)) {
        await RNFS.unlink(p);
      }
    },
    move: (a, b) => RNFS.moveFile(a, b),
    async download(url, headers, path, timeoutMs) {
      try {
        const job = RNFS.downloadFile({fromUrl: url, toFile: path, headers, connectionTimeout: 20_000, readTimeout: timeoutMs});
        const res = await job.promise;
        return {status: res.statusCode, bytes: res.bytesWritten};
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        // RNFS rejects with the Java exception text; the common ones mean no network.
        if (/timeout|timed out/i.test(msg)) {
          throw new InkloopError('timeout', 'The download took too long. Try again on a better connection.');
        }
        if (/UnknownHost|Unable to resolve|ConnectException|Network is unreachable|failed to connect/i.test(msg)) {
          throw new InkloopError('offline', 'Could not reach the hub. Check Wi-Fi and try again.');
        }
        throw new InkloopError('device', `Download failed: ${msg}`);
      }
    },
  };
}

/** Best effort: let the tablet's file index notice the new PDF. RNFS.scanFile wraps Android's MediaScanner. */
export async function announceNewFile(path: string): Promise<void> {
  if (!NativeModules.RNFSManager) {
    return;
  }
  const RNFS = require('react-native-fs') as typeof import('react-native-fs');
  await RNFS.scanFile(path).catch(() => undefined);
}
