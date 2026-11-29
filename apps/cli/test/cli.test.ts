import { Kind, MAX_PDF_BYTES as CORE_MAX_PDF, MAX_SOURCE_BYTES as CORE_MAX_SOURCE, Profile } from "@inkloop/core";
import { describe, expect, it } from "vitest";
import { KINDS, MAX_PDF_BYTES, MAX_SOURCE_BYTES, PROFILES } from "../src/commands/send.ts";
import { age, table } from "../src/format.ts";
import { cli, makeIo } from "./helpers.ts";

describe("argument parsing and help", () => {
  it("prints top-level help; bare invocation is a usage error", async () => {
    const io = await makeIo();
    expect(await cli(io, "--help")).toBe(0);
    expect(io.out).toContain("inkloop <command>");
    expect(io.out).toContain("token create");
    expect(await cli(io)).toBe(2);
  });

  it("prints per-command help with --help, -h and `help <cmd>`, without touching config", async () => {
    const io = await makeIo();
    for (const argv of [["send", "--help"], ["send", "-h"], ["help", "send"]]) {
      expect(await cli(io, ...argv)).toBe(0);
      expect(io.out).toMatch(/^Usage: inkloop send/);
    }
    expect(await cli(io, "token", "create", "--help")).toBe(0);
    expect(io.out).toMatch(/^Usage: inkloop token create/);
  });

  it("prints the version", async () => {
    const io = await makeIo();
    expect(await cli(io, "--version")).toBe(0);
    expect(io.out).toMatch(/^\d+\.\d+\.\d+\n$/);
  });

  it("rejects unknown commands, flags and argument counts with exit 2", async () => {
    const io = await makeIo();
    expect(await cli(io, "frobnicate")).toBe(2);
    expect(io.err).toContain("unknown command: frobnicate");
    expect(await cli(io, "token", "list")).toBe(2);
    expect(io.err).toContain("token create, token revoke");
    expect(await cli(io, "list", "--bogus")).toBe(2);
    expect(io.err).toContain("--bogus");
    expect(io.err).toContain("inkloop list --help");
    expect(await cli(io, "status")).toBe(2);
    expect(io.err).toContain("missing argument");
    expect(await cli(io, "status", "a", "b")).toBe(2);
    expect(io.err).toContain("unexpected argument: b");
  });

  it("validates option values before any network call", async () => {
    const io = await makeIo();
    expect(await cli(io, "list", "--limit", "0")).toBe(2);
    expect(io.err).toContain("--limit must be a whole number from 1 to 200");
    expect(await cli(io, "list", "--status", "lost")).toBe(2);
    expect(await cli(io, "status", "../etc")).toBe(2);
    expect(io.err).toContain("not an item id");
  });
});

describe("shared constants", () => {
  it("match @inkloop/core", () => {
    expect(MAX_SOURCE_BYTES).toBe(CORE_MAX_SOURCE);
    expect(MAX_PDF_BYTES).toBe(CORE_MAX_PDF);
    expect([...KINDS]).toEqual(Kind.options);
    expect([...PROFILES]).toEqual(Profile.options);
  });
});

describe("format", () => {
  it("ages", () => {
    const now = Date.parse("2026-11-29T12:00:00Z");
    expect(age("2026-11-29T11:59:30Z", now)).toBe("30s");
    expect(age("2026-11-29T11:00:00Z", now)).toBe("1h");
    expect(age("2026-11-26T12:00:00Z", now)).toBe("3d");
  });

  it("aligns columns and truncates the last one to the width", () => {
    const t = table(
      [
        ["ID", "S", "TITLE"],
        ["itm_1", "delivered", "a very long title indeed"],
      ],
      30,
    );
    expect(t.split("\n")).toEqual(["ID     S          TITLE", "itm_1  delivered  a very long…"]);
  });
});
