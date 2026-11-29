import { describe, expect, it } from "vitest";
import { deviceFilename, parseDeviceFilename, sanitizeTitle, sha256Hex, rectPtToPx, PX_PER_PT } from "../src/index.ts";

describe("device filenames", () => {
  it("round-trips title and doc id, for the pdf and its sidecar", () => {
    const name = deviceFilename("Plan: cache/invalidate?", "a1b2c3");
    expect(name).toBe("Plan cache invalidate [a1b2c3].pdf");
    expect(parseDeviceFilename(name)).toEqual({ title: "Plan cache invalidate", docId: "a1b2c3" });
    expect(parseDeviceFilename(name + ".mark")?.docId).toBe("a1b2c3");
  });
  it("rejects names that are not ours", () => {
    expect(parseDeviceFilename("holiday.pdf")).toBeNull();
    expect(parseDeviceFilename("x [zzzzzz].pdf")).toBeNull();
  });
  it("never returns an empty title and strips invisible characters", () => {
    expect(sanitizeTitle("  ///  ")).toBe("Untitled");
    expect(sanitizeTitle("Pl­ans")).toBe("Plans");
  });
});

describe("helpers", () => {
  it("hashes", async () => {
    expect(await sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
  it("maps pt to px at the Manta scale", () => {
    expect(PX_PER_PT).toBeCloseTo(4.16667, 4);
    expect(rectPtToPx({ x: 460.8, y: 614.4, w: 0, h: 0 }).x).toBeCloseTo(1920, 6);
  });
});
