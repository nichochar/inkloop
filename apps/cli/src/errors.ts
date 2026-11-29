/** Exit codes are part of the CLI's contract with scripts and agents. */
export const EXIT = {
  ok: 0,
  /** The hub said no, the network failed, or a check did not pass. */
  failure: 1,
  /** Bad arguments, missing or unreadable config. */
  usage: 2,
  /** Nothing to fetch yet (no review). Come back later; do not poll. */
  notReady: 3,
  /** Token missing, rejected or lacking a scope. */
  auth: 4,
  interrupted: 130,
} as const;

export class CliError extends Error {
  readonly exitCode: number;
  constructor(message: string, exitCode: number = EXIT.failure) {
    super(message);
    this.exitCode = exitCode;
  }
}

export const usageError = (message: string) => new CliError(message, EXIT.usage);

/** An error response from the hub: `{ error: { code, message, ...details } }`. */
export class HubError extends CliError {
  readonly status: number;
  readonly code: string;
  readonly details: Record<string, unknown>;
  constructor(status: number, code: string, message: string, details: Record<string, unknown> = {}) {
    super(message, status === 401 || status === 403 ? EXIT.auth : EXIT.failure);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}
