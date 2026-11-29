// Glue between the platform-free core and the tablet. Untested off-device.
import {CONFIG_PATH, parseConfig, type PluginConfig} from '../core/config';
import {sendDone, type DoneOutcome} from '../core/done';
import {InkloopError} from '../core/errors';
import {fetchDocuments, type FetchOutcome} from '../core/fetchDocs';
import {createHubClient} from '../core/hub';
import {announceNewFile, readSharedFile, readSharedText, rnfsFetchFs} from './files';
import {xhrHttp} from './http';
import {currentFilePath, ensurePermissions, markPages, PERM} from './sdk';

export async function loadConfig(): Promise<PluginConfig> {
  await ensurePermissions([PERM.read]);
  const text = await readSharedText(CONFIG_PATH);
  if (text === null) {
    throw new InkloopError(
      'config',
      'No settings yet. Put inkloop.json in the MyStyle folder (see the plugin README), then try again.',
    );
  }
  return parseConfig(text);
}

/** Whether this build carries react-native-fs, i.e. can save PDFs. */
export const canSaveFiles = (): boolean => rnfsFetchFs() !== null;

export async function runFetch(onProgress: (t: string) => void): Promise<FetchOutcome> {
  const config = await loadConfig();
  await ensurePermissions([PERM.internet, PERM.write]);
  const out = await fetchDocuments({config, hub: createHubClient(config, xhrHttp), fs: rnfsFetchFs(), onProgress});
  for (const p of out.saved) {
    await announceNewFile(p);
  }
  return out;
}

export async function runDone(onProgress: (t: string) => void): Promise<DoneOutcome> {
  const config = await loadConfig();
  await ensurePermissions([PERM.internet]);
  return sendDone({
    hub: createHubClient(config, xhrHttp),
    currentFilePath,
    readFile: readSharedFile,
    markPages,
    onProgress,
  });
}
