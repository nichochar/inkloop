export type ErrorKind =
  | 'config' // missing or invalid MyStyle/inkloop.json
  | 'permission' // the user did not grant a plugin permission
  | 'offline' // no connection to the hub
  | 'timeout'
  | 'auth' // 401: bad, revoked or expired token
  | 'forbidden' // 403: token without the device scope
  | 'not_found'
  | 'conflict'
  | 'too_large'
  | 'server' // 5xx
  | 'protocol' // the hub answered something we cannot read
  | 'not_inkloop' // the open file is not `<Title> [<docid>].pdf`
  | 'no_document'
  | 'no_ink'
  | 'device' // a file operation on the tablet failed
  | 'unsupported'; // this build lacks a capability (no file writer)

/** An error whose message is written for the person holding the tablet. */
export class InkloopError extends Error {
  readonly kind: ErrorKind;
  constructor(kind: ErrorKind, message: string) {
    super(message);
    this.kind = kind;
    this.name = 'InkloopError';
  }
}

/** Errors after which trying the next document in a batch is pointless. */
export function isFatalForBatch(e: unknown): boolean {
  return e instanceof InkloopError && ['offline', 'timeout', 'auth', 'forbidden', 'permission', 'unsupported'].includes(e.kind);
}

export function userMessage(e: unknown): string {
  if (e instanceof InkloopError) {
    return e.message;
  }
  const msg = e instanceof Error ? e.message : String(e);
  return `Something went wrong: ${msg}`;
}
