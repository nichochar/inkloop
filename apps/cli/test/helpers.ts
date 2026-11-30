import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "../src/cli.ts";
import type { Io } from "../src/io.ts";

export interface TestIo extends Io {
  out: string;
  err: string;
}

export async function tempDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), "inkloop-cli-"));
}

export async function makeIo(over: Partial<Io> & { stdin?: string } = {}): Promise<TestIo> {
  const home = await tempDir();
  const { stdin, ...rest } = over;
  const io: TestIo = {
    out: "",
    err: "",
    env: { XDG_CONFIG_HOME: join(home, ".config") },
    homedir: home,
    cwd: home,
    stdout(s) {
      io.out += s;
    },
    stderr(s) {
      io.err += s;
    },
    stdinIsTTY: false,
    readStdin: async () => new TextEncoder().encode(stdin ?? ""),
    promptHidden: async () => {
      throw new Error("no terminal in tests");
    },
    columns: undefined,
    now: Date.now,
    fetch: globalThis.fetch,
    openBrowser: async () => false,
    ...rest,
  };
  return io;
}

export async function writeConfig(io: Io, cfg: object, mode = 0o600): Promise<string> {
  const dir = join(io.env.XDG_CONFIG_HOME!, "inkloop");
  await mkdir(dir, { recursive: true });
  const path = join(dir, "config.json");
  await writeFile(path, JSON.stringify(cfg), { mode });
  return path;
}

/** Runs the CLI and returns the exit code; output accumulates on `io`. */
export async function cli(io: TestIo, ...argv: string[]): Promise<number> {
  io.out = "";
  io.err = "";
  return run(argv, io);
}
