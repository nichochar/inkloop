// Port of the allowlist rules/tests in host/inkloop/dropbox_io.py and
// host/tests/test_dropbox_io.py, plus the stricter Worker write policy.
import { describe, expect, it } from "vitest";
import {
  canCreateFolder,
  checkWrite,
  joinPath,
  normalizePath,
  parentPath,
  PathAllowlist,
  PathNotAllowed,
  pathKey,
} from "@inkloop/shared";

describe("normalizePath", () => {
  it("collapses slashes, converts backslashes, NFC-normalizes", () => {
    expect(normalizePath("//Supernote///Document/")).toBe("/Supernote/Document");
    expect(normalizePath("/Supernote\\Document\\a.pdf")).toBe("/Supernote/Document/a.pdf");
    expect(normalizePath("/Inkloop/café.md")).toBe("/Inkloop/café.md");
  });

  it.each([
    ["relative", "Supernote/a"],
    ["dot", "/Supernote/./a"],
    ["dotdot", "/Inkloop/../Photos/x.json"],
    ["NUL", "/Supernote/a\u0000b"],
    ["leading space", "/Supernote/ a"],
    ["trailing space", "/Supernote/a "],
  ])("rejects %s", (_n, p) => {
    expect(() => normalizePath(p)).toThrow(PathNotAllowed);
  });

  it("rejects non-strings", () => {
    expect(() => normalizePath(42)).toThrow(PathNotAllowed);
  });

  it("join/parent helpers", () => {
    expect(joinPath("/Inkloop/", "/outbox/", "a")).toBe("/Inkloop/outbox/a");
    expect(parentPath("/Inkloop/outbox")).toBe("/Inkloop");
    expect(parentPath("/Inkloop")).toBe("/");
  });
});

describe("PathAllowlist", () => {
  const allow = new PathAllowlist();

  it.each(["/Supernote", "/Supernote/Document/a.pdf.mark", "/Inkloop/outbox/x", "/supernote/document", "/INKLOOP/Sources/a.md"])(
    "allows %s (case-insensitive)",
    (p) => {
      expect(allow.allows(p)).toBe(true);
      expect(allow.check(p)).toBe(normalizePath(p));
    },
  );

  it.each(["/Photos/x.json", "/x.json", "/", "", "/Inkloop-evil/a/b.json", "/Inkloop/../Photos/x.json", "/Supernote2/a.json", "relative/Supernote"])(
    "rejects %s",
    (p) => {
      expect(allow.allows(p)).toBe(false);
      expect(() => allow.check(p)).toThrow(PathNotAllowed);
    },
  );

  it("never allowlists the account root", () => {
    expect(() => new PathAllowlist(["/"])).toThrow(/root/);
    expect(() => new PathAllowlist(["//"])).toThrow(/root/);
    expect(() => new PathAllowlist([])).toThrow();
  });

  it("NFC: a decomposed root matches a composed path", () => {
    const a = new PathAllowlist(["/Café"]);
    expect(a.allows("/café/x")).toBe(true);
    expect(pathKey("/CAFÉ")).toBe("/café");
  });

  it("narrower allowlists work", () => {
    const a = new PathAllowlist(["/Inkloop/outbox"]);
    expect(a.allows("/Inkloop/outbox/a")).toBe(true);
    expect(a.allows("/Inkloop")).toBe(false);
    expect(a.allows("/Inkloop/sources/a")).toBe(false);
  });
});

describe("write policy", () => {
  const live = { shadow: false };
  const shadow = { shadow: true };

  it("allows new PDFs directly in Plans/, sources and outbox", () => {
    expect(checkWrite("/Supernote/Document/Plans/2026-11-29--x--abc123.pdf", live)).toBe(
      "/Supernote/Document/Plans/2026-11-29--x--abc123.pdf",
    );
    expect(checkWrite("/supernote/document/plans/A.PDF", live)).toBe("/supernote/document/plans/A.PDF");
    expect(checkWrite("/Inkloop/sources/abc123.md", live)).toBeTruthy();
    expect(checkWrite("/Inkloop/outbox/abc123/r/crops/p001-r01.png", shadow)).toBeTruthy();
  });

  it.each([
    "/Supernote/Document/Plans/x.pdf.mark", // never write marks
    "/Supernote/Document/Plans/x.md",
    "/Supernote/Document/Plans/sub/x.pdf", // only direct children
    "/Supernote/Document/x.pdf",
    "/Supernote/Note/x.note",
    "/Supernote/Document/Plans", // the folder itself
    "/Inkloop/x.md",
    "/Inkloop/sources", // folder root itself
    "/Inkloop/requests/a.json",
    "/Photos/x.pdf",
    "/x.pdf",
  ])("refuses %s", (p) => {
    expect(() => checkWrite(p, live)).toThrow(PathNotAllowed);
  });

  it("shadow mode refuses everything under /Supernote", () => {
    expect(() => checkWrite("/Supernote/Document/Plans/x.pdf", shadow)).toThrow(/shadow/);
  });

  it("folders may only be created inside /Inkloop", () => {
    expect(canCreateFolder("/Inkloop")).toBe(true);
    expect(canCreateFolder("/Inkloop/outbox/abc123")).toBe(true);
    expect(canCreateFolder("/Supernote/Document/Plans")).toBe(false);
    expect(canCreateFolder("/Supernote")).toBe(false);
    expect(canCreateFolder("/")).toBe(false);
    expect(canCreateFolder("/Photos")).toBe(false);
  });
});
