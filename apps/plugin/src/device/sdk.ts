// Every sn-plugin-lib call the plugin makes lives here, each with its source.
// Docs: https://docs.supernote.com/en (API reference). None of this has run on
// a device from this repo; see README "Device test checklist".
import {ToastAndroid} from 'react-native';
import {FileUtils, PluginCommAPI, PluginFileAPI, PluginManager} from 'sn-plugin-lib';
import {InkloopError} from '../core/errors';

export const PERM = {
  internet: 'plugin.permission.INTERNET',
  read: 'plugin.permission.FILE:READ',
  write: 'plugin.permission.FILE:WRITE',
} as const;

type APIResponse<T> = {success: boolean; result: T | null; error?: {code: number; message: string} | null};

const WHY: Record<string, string> = {
  [PERM.internet]: 'inkloop needs network access to reach your hub.',
  [PERM.read]: 'inkloop needs to read MyStyle/inkloop.json and the ink of inkloop documents.',
  [PERM.write]: 'inkloop needs to save new documents into the Document folder.',
};

/**
 * Check, then ask. "Allow this time only" ends with the plugin session, so this
 * runs before every action, as the docs recommend (Plugin Permissions:
 * "declare -> check -> request"; hasPermission 1 = granted; requestPermission
 * 1 = once, 2 = always, 0 = deny, -1 = cancelled).
 */
export async function ensurePermissions(perms: string[]): Promise<void> {
  for (const p of perms) {
    if ((await PluginManager.hasPermission(p)) === 1) {
      continue;
    }
    const choice = await PluginManager.requestPermission(p, WHY[p]);
    if (choice !== 1 && choice !== 2) {
      throw new InkloopError('permission', `${WHY[p]} Allow it when asked, or in Settings > Apps > Plugins > inkloop.`);
    }
  }
}

/** Docs: PluginCommAPI.getCurrentFilePath. readwise-supernote-digest and export-Epub-to-pdf use it the same way. */
export async function currentFilePath(): Promise<string | null> {
  const res = (await PluginCommAPI.getCurrentFilePath()) as APIResponse<string> | null;
  return res?.success && typeof res.result === 'string' && res.result ? res.result : null;
}

/**
 * Docs: PluginFileAPI.getMarkPages(filePath), with the PDF path (not the .mark
 * path), as export-Epub-to-pdf does on a Manta with 3.31.45. It treats the
 * result as 0-based page indices. Needs FILE:READ.
 */
export async function markPages(pdfPath: string): Promise<number[] | null> {
  const res = (await PluginFileAPI.getMarkPages(pdfPath)) as APIResponse<number[]> | null;
  if (!res?.success || !Array.isArray(res.result)) {
    return null;
  }
  return [...new Set(res.result.map(Number).filter(n => Number.isInteger(n) && n >= 0))];
}

/** Docs: PluginManager.getPluginDirPath. The only folder a plugin may use without permissions. */
export async function pluginDir(): Promise<string> {
  const dir = await PluginManager.getPluginDirPath();
  if (!dir) {
    throw new InkloopError('device', 'The plugin folder is not available. Restart the tablet and try again.');
  }
  return dir;
}

/**
 * Not in the docs: FileUtils is exported by sn-plugin-lib 0.2.3
 * (src/module/NativeFileUtils.ts). SuperClaude uses exists/copyFile/deleteFile
 * to read files from MyStyle by copying them into the plugin folder first.
 */
export const sdkFiles = {
  exists: (path: string): Promise<boolean> => FileUtils.exists(path),
  copy: (from: string, to: string): Promise<boolean> => FileUtils.copyFile(from, to),
  remove: (path: string): Promise<boolean> => FileUtils.deleteFile(path),
};

/** Docs: PluginFileAPI.openFile(path, page); -1 keeps the last viewed page. */
export async function openInReader(path: string): Promise<void> {
  const res = (await PluginFileAPI.openFile(path, -1)) as APIResponse<boolean> | null;
  if (!res?.success || res.result === false) {
    throw new InkloopError('device', res?.error?.message ?? `Could not open ${path}`);
  }
}

export const showView = (): Promise<boolean> => PluginManager.showPluginView();
export const closeView = (): Promise<boolean> => PluginManager.closePluginView();

/**
 * A toast over the reader, for buttons registered with showType 0. Pattern from
 * supernote-send-to-mac, which reports it works over notes and documents.
 */
export function toast(message: string, long = false): void {
  try {
    ToastAndroid.showWithGravityAndOffset(message, long ? ToastAndroid.LONG : ToastAndroid.SHORT, ToastAndroid.TOP, 0, 120);
  } catch {
    // The host may refuse toasts; the result is still shown in the plugin view on errors.
  }
}
