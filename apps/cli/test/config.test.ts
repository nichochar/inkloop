import { readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { configPath, loadConfig, normalizeUrl } from "../src/config.ts";
import { FakeHub, TOKEN } from "./fake-hub.ts";
import { cli, makeIo, writeConfig } from "./helpers.ts";

let hub: FakeHub;
beforeAll(async () => {
  hub = await new FakeHub().start();
});
afterAll(() => hub.stop());

describe("config", () => {
  it("lives at $XDG_CONFIG_HOME/inkloop/config.json, else ~/.config", async () => {
    const io = await makeIo();
    expect(configPath(io)).toBe(join(io.env.XDG_CONFIG_HOME!, "inkloop", "config.json"));
    expect(configPath({ ...io, env: {} })).toBe(join(io.homedir, ".config", "inkloop", "config.json"));
  });

  it("environment overrides the file, field by field", async () => {
    const io = await makeIo();
    await writeConfig(io, { url: "https://file.example", token: "ilk_file" });
    expect(await loadConfig(io)).toMatchObject({ url: "https://file.example", urlSource: "file", token: "ilk_file", tokenSource: "file" });
    io.env.INKLOOP_TOKEN = "ilk_env";
    expect(await loadConfig(io)).toMatchObject({ url: "https://file.example", urlSource: "file", token: "ilk_env", tokenSource: "env" });
    io.env.INKLOOP_URL = "https://env.example";
    expect(await loadConfig(io)).toMatchObject({ url: "https://env.example", urlSource: "env" });
  });

  it("works from the environment alone", async () => {
    const io = await makeIo();
    io.env.INKLOOP_URL = hub.url;
    io.env.INKLOOP_TOKEN = TOKEN;
    expect(await cli(io, "list")).toBe(0);
  });

  it("ignores the old prototype's files next to it", async () => {
    const io = await makeIo();
    const path = await writeConfig(io, { url: hub.url, token: TOKEN });
    await writeFile(join(path, "..", "config.toml"), "this is = [not json");
    await writeFile(join(path, "..", "dropbox.secrets"), "nope");
    expect(await cli(io, "list")).toBe(0);
  });

  it("reports a malformed file and a missing login as exit 2, missing token as exit 4", async () => {
    const io = await makeIo();
    expect(await cli(io, "list")).toBe(2);
    expect(io.err).toContain("inkloop login --url");
    const path = await writeConfig(io, {});
    await writeFile(path, "{oops");
    expect(await cli(io, "list")).toBe(2);
    expect(io.err).toContain("not valid JSON");
    await writeConfig(io, { url: hub.url });
    expect(await cli(io, "list")).toBe(4);
  });

  it("normalises hub URLs and refuses plain http to remote hosts", () => {
    expect(normalizeUrl("https://hub.example/")).toBe("https://hub.example");
    expect(normalizeUrl("https://hub.example/inkloop/")).toBe("https://hub.example/inkloop");
    expect(normalizeUrl("http://localhost:8787")).toBe("http://localhost:8787");
    expect(() => normalizeUrl("http://hub.example")).toThrow(/use https/);
    expect(() => normalizeUrl("ftp://hub.example")).toThrow(/http\(s\)/);
    expect(() => normalizeUrl("hub.example")).toThrow(/not a URL/);
  });
});

describe("login", () => {
  it("verifies with whoami and saves with mode 0600", async () => {
    const io = await makeIo();
    expect(await cli(io, "login", "--url", hub.url + "/", "--token", TOKEN)).toBe(0);
    expect(io.out).toContain(`Logged in to ${hub.url} as laptop (submit, read)`);
    expect(io.out).not.toContain(TOKEN);
    const path = configPath(io);
    expect(JSON.parse(await readFile(path, "utf8"))).toEqual({ url: hub.url, token: TOKEN });
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    expect((await stat(join(path, ".."))).mode & 0o777).toBe(0o700);
  });

  it("tightens the mode of an existing loose file", async () => {
    const io = await makeIo();
    await writeConfig(io, { url: "https://old.example" }, 0o644);
    expect(await cli(io, "login", "--url", hub.url, "--token", TOKEN)).toBe(0);
    expect((await stat(configPath(io))).mode & 0o777).toBe(0o600);
  });

  it("reads the token from piped stdin", async () => {
    const io = await makeIo({ stdin: `${TOKEN}\n` });
    expect(await cli(io, "login", "--url", hub.url)).toBe(0);
    expect(JSON.parse(await readFile(configPath(io), "utf8")).token).toBe(TOKEN);
  });

  it("uses a hidden prompt on a terminal with --paste-token", async () => {
    let asked = "";
    const io = await makeIo({
      stdinIsTTY: true,
      promptHidden: async (q) => {
        asked = q;
        return TOKEN;
      },
    });
    expect(await cli(io, "login", "--url", hub.url, "--paste-token")).toBe(0);
    expect(asked).toBe("Token: ");
    const piped = await makeIo({ stdin: TOKEN });
    expect(await cli(piped, "login", "--url", hub.url, "--paste-token")).toBe(2);
  });

  it("on a terminal without a token, starts the browser login (and says when the hub cannot do it)", async () => {
    const opened: string[] = [];
    const io = await makeIo({ stdinIsTTY: true, openBrowser: async (u) => (opened.push(u), true) });
    expect(await cli(io, "login", "--url", hub.url)).toBe(1);
    expect(io.err).toContain("does not offer browser login");
    expect(io.err).toContain("--paste-token");
    expect(opened).toEqual([]);
    await expect(stat(configPath(io))).rejects.toThrow();
  });

  it("logout forgets the token and keeps the URL", async () => {
    const io = await makeIo();
    await writeConfig(io, { url: hub.url, token: TOKEN });
    expect(await cli(io, "logout")).toBe(0);
    expect(JSON.parse(await readFile(configPath(io), "utf8"))).toEqual({ url: hub.url });
    expect(await cli(io, "logout")).toBe(0);
    expect(io.out).toContain("Not logged in");
  });

  it("does not save a rejected token", async () => {
    const io = await makeIo();
    expect(await cli(io, "login", "--url", hub.url, "--token", "ilk_wrong")).toBe(4);
    expect(io.err).toContain("unknown, expired or revoked token");
    expect(io.err).not.toContain("ilk_wrong");
    await expect(stat(configPath(io))).rejects.toThrow();
  });

  it("explains a hub without /v1/whoami", async () => {
    hub.hasWhoami = false;
    try {
      const io = await makeIo();
      expect(await cli(io, "login", "--url", hub.url, "--token", TOKEN)).toBe(1);
      expect(io.err).toContain("has no /v1/whoami");
    } finally {
      hub.hasWhoami = true;
    }
  });

  it("requires a URL", async () => {
    const io = await makeIo();
    expect(await cli(io, "login", "--token", TOKEN)).toBe(2);
  });
});
