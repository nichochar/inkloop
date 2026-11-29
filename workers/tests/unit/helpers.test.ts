import { createHmac, createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  defaultPdfName,
  generateAgentToken,
  hashAgentToken,
  parsePdfName,
  readTar,
  slugify,
  timingSafeEqual,
  verifyDropboxSignature,
  writeTar,
} from "@inkloop/shared";
import { sanitizeMarkdown } from "../../apps/api/src/sanitize";
import { signKey, verifySigned } from "../../apps/api/src/signed";

describe("webhook signature", () => {
  const body = '{"list_folder": {"accounts": ["dbid:AAA"]}, "delta": {"users": [1]}}';
  const secret = "test-app-secret-placeholder";
  const good = createHmac("sha256", secret).update(body).digest("hex");

  it("accepts Dropbox's hex HMAC-SHA256 of the raw body", async () => {
    expect(await verifyDropboxSignature(secret, body, good)).toBe(true);
    expect(await verifyDropboxSignature(secret, body, good.toUpperCase())).toBe(true);
  });
  it("rejects missing, wrong, or body-mismatched signatures", async () => {
    expect(await verifyDropboxSignature(secret, body, null)).toBe(false);
    expect(await verifyDropboxSignature(secret, body, "00".repeat(32))).toBe(false);
    expect(await verifyDropboxSignature(secret, body + " ", good)).toBe(false);
    expect(await verifyDropboxSignature("other", body, good)).toBe(false);
  });
});

describe("agent tokens", () => {
  it("are prefixed, random, and hashed with a stable domain-separated SHA-256", async () => {
    const a = generateAgentToken();
    const b = generateAgentToken();
    expect(a).toMatch(/^ilk_[A-Za-z0-9_-]{43}$/);
    expect(a).not.toBe(b);
    const h = await hashAgentToken(a);
    expect(h).toBe(createHash("sha256").update("inkloop.token.v1:" + a).digest("hex"));
    expect(h).not.toContain(a.slice(4));
  });
  it("timingSafeEqual", () => {
    expect(timingSafeEqual("abc", "abc")).toBe(true);
    expect(timingSafeEqual("abc", "abd")).toBe(false);
    expect(timingSafeEqual("abc", "abcd")).toBe(false);
  });
});

describe("tar", () => {
  it("round-trips and rejects unsafe names", () => {
    const tar = writeTar([
      { name: "manifest.json", data: "{}" },
      { name: "crops/p001-pair-r01-r02.png", data: new Uint8Array([0, 1, 2, 255]) },
    ]);
    const files = readTar(tar);
    expect(files.map((f) => f.name)).toEqual(["manifest.json", "crops/p001-pair-r01-r02.png"]);
    expect([...files[1]!.data]).toEqual([0, 1, 2, 255]);
    expect(() => readTar(writeTar([{ name: "../evil", data: "x" }]))).toThrow(/unsafe/);
    expect(() => readTar(writeTar([{ name: "/etc/passwd", data: "x" }]))).toThrow(/unsafe/);
  });
});

describe("naming (port of typeset.py)", () => {
  it("matches default_pdf_name / slugify / parse_pdf_name", () => {
    expect(slugify("Inkloop sample plan!")).toBe("inkloop-sample-plan");
    expect(slugify("!!!")).toBe("plan");
    expect(slugify("a".repeat(30) + " " + "b".repeat(30))).toBe("a".repeat(30));
    expect(defaultPdfName("Inkloop sample plan", "a1b2c3", new Date("2026-11-29T10:00:00Z"))).toBe(
      "2026-11-29--inkloop-sample-plan--a1b2c3.pdf",
    );
    expect(defaultPdfName("X", "a1b2c3", new Date("2026-11-29T10:00:00Z"), 2)).toBe("2026-11-29--x--a1b2c3--v2.pdf");
    expect(parsePdfName("2026-11-29--x--a1b2c3--v2.pdf")).toEqual({ date: "2026-11-29", slug: "x", docId: "a1b2c3", revision: 2 });
    expect(parsePdfName("random.pdf")).toBeNull();
  });
});

describe("sanitizeMarkdown", () => {
  it("strips images, loading HTML, raw blocks and includes", () => {
    const md = [
      "# Plan",
      "![diagram](https://evil.example/x.png) and ![local](./a.png)",
      '<img src="https://evil.example/t.gif"> <script>alert(1)</script> <iframe src="x"></iframe>',
      "```{=typst}",
      '#read("/etc/passwd")',
      "```",
      "inline `#image(\"x\")`{=typst}",
      "!include other.md",
      "{{< include secret.md >}}",
      "a\u0000b",
    ].join("\n");
    const { markdown, report } = sanitizeMarkdown(md);
    expect(markdown).not.toMatch(/evil\.example|<script|<iframe|<img|\{=typst\}|!include|\{\{</);
    expect(markdown).toContain("[image: diagram]");
    expect(markdown).toContain("```text");
    expect(markdown).toContain("ab");
    expect(report).toEqual({ images: 2, html: 4, raw_blocks: 2, includes: 2 });
  });
  it("leaves ordinary markdown alone", () => {
    const md = "# T\n\n- [ ] task\n\n| a | b |\n|---|---|\n| `x` | y |\n\n[link](https://example.com)\n";
    expect(sanitizeMarkdown(md).markdown).toBe(md);
  });
});

describe("signed file links", () => {
  const key = "test-only-file-signing-key";
  const now = Date.UTC(2026, 10, 29);

  it("verifies until expiry, rejects tampering and other prefixes", async () => {
    const { token, expires } = await signKey(key, "reviews/r1/summary.md", now);
    expect(expires).toBe(now / 1000 + 24 * 3600);
    expect(await verifySigned(key, token, now)).toBe("reviews/r1/summary.md");
    expect(await verifySigned(key, token, now + 25 * 3600 * 1000)).toBeNull();
    expect(await verifySigned("other-key", token, now)).toBeNull();
    const [p, s] = token.split(".");
    expect(await verifySigned(key, `${p}x.${s}`, now)).toBeNull();
    await expect(signKey(key, "submissions/tkt/plan.md", now)).rejects.toThrow();
    await expect(signKey(key, "reviews/../submissions/x", now)).rejects.toThrow();
    await expect(signKey("", "reviews/x", now)).rejects.toThrow();
  });
});
