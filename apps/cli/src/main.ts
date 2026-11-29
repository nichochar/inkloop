#!/usr/bin/env node
import { homedir } from "node:os";
import { run } from "./cli.ts";
import { CliError, EXIT } from "./errors.ts";
import type { Io } from "./io.ts";

async function readStdin(): Promise<Uint8Array> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

function promptHidden(question: string): Promise<string> {
  const stdin = process.stdin;
  process.stderr.write(question);
  stdin.setRawMode(true);
  stdin.setEncoding("utf8");
  stdin.resume();
  return new Promise((resolve, reject) => {
    let buf = "";
    const finish = (err?: Error) => {
      stdin.off("data", onData);
      stdin.setRawMode(false);
      stdin.pause();
      process.stderr.write("\n");
      if (err) reject(err);
      else resolve(buf);
    };
    const onData = (s: string) => {
      for (const ch of s) {
        if (ch === "\r" || ch === "\n" || ch === "\u0004") return finish();
        if (ch === "\u0003") return finish(new CliError("cancelled", EXIT.interrupted));
        if (ch === "\u007f" || ch === "\b") buf = buf.slice(0, -1);
        else buf += ch;
      }
    };
    stdin.on("data", onData);
  });
}

const io: Io = {
  env: process.env,
  homedir: homedir(),
  cwd: process.cwd(),
  stdout: (s) => void process.stdout.write(s),
  stderr: (s) => void process.stderr.write(s),
  stdinIsTTY: process.stdin.isTTY === true,
  readStdin,
  promptHidden,
  columns: process.stdout.isTTY ? process.stdout.columns : undefined,
  now: Date.now,
  fetch: globalThis.fetch,
};

process.exitCode = await run(process.argv.slice(2), io);
