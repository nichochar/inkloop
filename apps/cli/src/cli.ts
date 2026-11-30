import { makeCtx, parse, type Command } from "./command.ts";
import { doctor, login, logout, tokenCreate, tokenRevoke } from "./commands/account.ts";
import { dropboxAuth } from "./commands/dropbox.ts";
import { cancel, done, list, status } from "./commands/items.ts";
import { review } from "./commands/review.ts";
import { send } from "./commands/send.ts";
import { CliError, EXIT } from "./errors.ts";
import type { Io } from "./io.ts";

export const VERSION = "0.1.0";

const COMMANDS: Command[] = [send, status, list, review, done, cancel, login, logout, doctor, tokenCreate, tokenRevoke, dropboxAuth];

const HELP = `inkloop: send documents to the tablet for a pen review, and fetch the review.

Usage: inkloop <command> [options]     inkloop <command> --help

${COMMANDS.map((c) => `  ${c.name.padEnd(14)}${c.summary}`).join("\n")}

Config: ~/.config/inkloop/config.json, overridden by INKLOOP_URL and INKLOOP_TOKEN.
Exit codes: 0 ok, 1 failed, 2 usage or config, 3 no review yet (come back later), 4 auth.
`;

function find(argv: string[]): { cmd: Command; rest: string[] } | undefined {
  const two = argv.slice(0, 2).join(" ");
  const cmd = COMMANDS.find((c) => c.name === two) ?? COMMANDS.find((c) => c.name === argv[0]);
  return cmd && { cmd, rest: argv.slice(cmd.name.split(" ").length) };
}

/** Runs one invocation and returns the exit code; never throws. */
export async function run(argv: string[], io: Io): Promise<number> {
  try {
    if (argv.length === 0 || argv[0] === "--help" || argv[0] === "-h" || (argv[0] === "help" && argv.length === 1)) {
      io.stdout(HELP);
      return argv.length === 0 ? EXIT.usage : EXIT.ok;
    }
    if (argv[0] === "--version" || argv[0] === "-v") {
      io.stdout(VERSION + "\n");
      return EXIT.ok;
    }
    const helpFor = argv[0] === "help";
    const found = find(helpFor ? argv.slice(1) : argv);
    if (!found) {
      const group = COMMANDS.filter((c) => c.name.startsWith(argv[0] + " "));
      const hint = group.length ? `: ${group.map((c) => c.name).join(", ")}` : "; see inkloop --help";
      throw new CliError(`unknown command: ${argv.slice(0, group.length ? 2 : 1).join(" ")}${hint}`, EXIT.usage);
    }
    const parsed = helpFor ? null : parse(found.cmd, found.rest);
    if (!parsed) {
      io.stdout(found.cmd.help + "\n");
      return EXIT.ok;
    }
    return (await found.cmd.run(parsed, makeCtx(io))) ?? EXIT.ok;
  } catch (e) {
    if (e instanceof CliError) {
      io.stderr(`inkloop: ${e.message}\n`);
      if (e.exitCode === EXIT.auth && !/inkloop login/.test(e.message)) {
        io.stderr("Check the token (inkloop doctor) or log in again (inkloop login).\n");
      }
      return e.exitCode;
    }
    io.stderr(`inkloop: unexpected error: ${(e as Error).stack ?? String(e)}\n`);
    return EXIT.failure;
  }
}
