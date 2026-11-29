import {InkloopError} from './errors';
import {basename, parseDeviceFilename} from './filename';
import type {LocalBytes} from './http';
import type {HubClient, InkResponse} from './hub';

export interface DoneDeps {
  hub: HubClient;
  /** Path of the document open in the reader, or null when none is. */
  currentFilePath(): Promise<string | null>;
  /** Bytes of a file in shared storage, or null when it does not exist. */
  readFile(path: string): Promise<LocalBytes | null>;
  /** 0-based pages that carry ink, or null when the SDK cannot say. */
  markPages(pdfPath: string): Promise<number[] | null>;
  onProgress?: (text: string) => void;
}

export interface DoneOutcome {
  title: string;
  docId: string;
  inkPages: number | null;
  bytes: number;
  hub: InkResponse;
  message: string;
}

/**
 * The reader keeps ink in `<name>.pdf.mark` next to the PDF. Whether that file
 * is current while the document is still open is not documented (there is no
 * DOC equivalent of saveCurrentNote), hence the advice to close and reopen.
 */
const NO_INK =
  'No saved ink for this document yet. If you just wrote on it, close the document (back to the file list), open it again and tap Done.';

export async function sendDone({hub, currentFilePath, readFile, markPages, onProgress}: DoneDeps): Promise<DoneOutcome> {
  const say = (t: string) => onProgress?.(t);
  const path = await currentFilePath();
  if (!path) {
    throw new InkloopError('no_document', 'Open an inkloop document first, then tap Done.');
  }
  const name = basename(path);
  const parsed = name.endsWith('.pdf') ? parseDeviceFilename(name) : null;
  if (!parsed) {
    throw new InkloopError('not_inkloop', `"${name}" is not an inkloop document (those are named "Title [abc123].pdf").`);
  }

  say('Reading your ink…');
  const bytes = await readFile(`${path}.mark`);
  if (!bytes || bytes.size === 0) {
    // Opening a PDF can leave an empty sidecar behind; the hub treats that as no ink.
    throw new InkloopError('no_ink', NO_INK);
  }
  const pages = await markPages(path).catch(() => null);

  say('Sending ink to inkloop…');
  const res = await hub.uploadInk({docId: parsed.docId, bytes, done: true});

  return {
    title: parsed.title,
    docId: parsed.docId,
    inkPages: pages ? pages.length : null,
    bytes: bytes.size,
    hub: res,
    message: doneMessage(res, pages ? pages.length : null, bytes.size),
  };
}

function doneMessage(res: InkResponse, pages: number | null, size: number): string {
  const amount = pages !== null && pages > 0 ? `${pages} page${pages === 1 ? '' : 's'} of ink` : `${Math.max(1, Math.round(size / 1024))} KB of ink`;
  const again = res.new ? '' : ' (same ink as last time)';
  switch (res.done?.state) {
    case 'ready':
    case 'pending':
      return `Sent: ${amount}${again}. inkloop is reading it now.`;
    case 'no_ink':
      return 'Sent, but the hub found no ink in it. Close and reopen the document, then tap Done again.';
    case 'cancelled':
      return 'This document was cancelled on the hub; the ink was kept but nothing more will happen.';
    default:
      return `Sent: ${amount}${again}.`;
  }
}
