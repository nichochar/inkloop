/** Everything a command touches outside itself, so tests can run commands in-process. */
export interface Io {
  env: Record<string, string | undefined>;
  homedir: string;
  cwd: string;
  stdout(s: string): void;
  stderr(s: string): void;
  stdinIsTTY: boolean;
  readStdin(): Promise<Uint8Array>;
  /** Reads a line from the terminal without echoing it. */
  promptHidden(question: string): Promise<string>;
  /** Terminal width, when stdout is a terminal. */
  columns: number | undefined;
  now(): number;
  fetch: typeof fetch;
  /** Opens a URL in the user's browser; false when there is no way to (no display, a remote shell). */
  openBrowser(url: string): Promise<boolean>;
}
