// Port of the prototype's allowlist tests (the earlier three-Worker version)
// with the hub's write policy: PDFs directly in the device folder, plus /Inkloop/outbox.
import { describe, expect, it } from "vitest";
import { checkMove, checkWrite, isDeviceFolder, isInboxFolder, isOutboxFolder, joinPath, normalizePath, parentPath, PathAllowlist, PathNotAllowed, pathKey } from "../src/lib/allowlist.ts";

const DEVICE = "/Supernote/Document/Inkloop";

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
    expect(pathKey("/CAFÉ")).toBe("/café");
  });

  it("narrower allowlists work", () => {
    const a = new PathAllowlist(["/Inkloop/outbox"]);
    expect(a.allows("/Inkloop/outbox/a")).toBe(true);
    expect(a.allows("/Inkloop")).toBe(false);
    expect(a.allows("/Inkloop/sources/a")).toBe(false);
  });
});

describe("write policy", () => {
  it("allows new PDFs directly in the device folder, and the outbox", () => {
    expect(checkWrite(`${DEVICE}/Plan [abc123].pdf`, DEVICE)).toBe(`${DEVICE}/Plan [abc123].pdf`);
    expect(checkWrite("/supernote/document/inkloop/A.PDF", DEVICE)).toBe("/supernote/document/inkloop/A.PDF");
    expect(checkWrite("/Inkloop/outbox/Plan [abc123]/review.json", DEVICE)).toBeTruthy();
  });

  it.each([
    `${DEVICE}/x.pdf.mark`, // never write sidecars
    `${DEVICE}/x.md`,
    `${DEVICE}/sub/x.pdf`, // only direct children
    "/Supernote/Document/x.pdf",
    "/Supernote/Note/x.note",
    DEVICE, // the folder itself
    "/Inkloop/x.md",
    "/Inkloop/outbox", // the root itself
    "/Inkloop/inbox/a.md",
    "/Photos/x.pdf",
    "/x.pdf",
  ])("refuses %s", (p) => {
    expect(() => checkWrite(p, DEVICE)).toThrow(PathNotAllowed);
  });

  it("refuses everything under /Supernote when the device folder is misconfigured", () => {
    expect(() => checkWrite("/Inkloop/x.pdf", "/Inkloop")).toThrow(PathNotAllowed);
    expect(() => checkWrite("/Supernote/x.pdf", "/Supernote")).toThrow(/not inside/);
  });

  it("device folders must sit strictly inside /Supernote", () => {
    expect(isDeviceFolder(DEVICE)).toBe(true);
    expect(isDeviceFolder("/Supernote")).toBe(false);
    expect(isDeviceFolder("/Inkloop/device")).toBe(false);
    expect(isDeviceFolder("/Supernote/../Photos")).toBe(false);
  });
});

describe("move policy (inbox -> processed)", () => {
  const INBOX = "/Inkloop/inbox";

  it("allows a direct child of the inbox into processed/", () => {
    expect(checkMove(`${INBOX}/a.md`, `${INBOX}/processed/2030-01-01/a.md`, INBOX)).toEqual({
      from: `${INBOX}/a.md`,
      to: `${INBOX}/processed/2030-01-01/a.md`,
    });
  });

  it.each([
    [`${INBOX}/sub/a.md`, `${INBOX}/processed/a.md`], // only direct children
    [`${INBOX}/a.md`, `${INBOX}/a2.md`], // only into processed/
    [`${INBOX}/a.md`, "/Inkloop/outbox/a.md"],
    [`${INBOX}/a.md`, "/Supernote/Document/a.md"],
    [`${DEVICE}/x.pdf.mark`, `${INBOX}/processed/x.pdf.mark`], // never a sidecar
    [`${INBOX}/a.md`, `${INBOX}/processed/../../Photos/a.md`],
  ])("refuses %s -> %s", (from, to) => {
    expect(() => checkMove(from, to, INBOX)).toThrow(PathNotAllowed);
  });

  it("refuses everything when the inbox is misconfigured", () => {
    expect(() => checkMove("/Supernote/a.md", "/Supernote/processed/a.md", "/Supernote")).toThrow(PathNotAllowed);
    expect(isInboxFolder("/Inkloop")).toBe(false);
    expect(isInboxFolder("/Inkloop/outbox/in")).toBe(false);
    expect(isInboxFolder(INBOX)).toBe(true);
  });

  it("outbox folders", () => {
    expect(isOutboxFolder("/Inkloop/outbox")).toBe(true);
    expect(isOutboxFolder("/inkloop/OUTBOX/x")).toBe(true);
    expect(isOutboxFolder("/Inkloop/outbox2")).toBe(false);
    expect(isOutboxFolder("/Supernote/outbox")).toBe(false);
  });
});
