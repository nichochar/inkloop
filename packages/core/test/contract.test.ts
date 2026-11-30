import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DOCUMENT_CONTRACT } from "../src/index.ts";

describe("the document contract", () => {
  it("is copied verbatim into section 1 of the agent skill", () => {
    const skill = readFileSync(new URL("../../../skill/inkloop/SKILL.md", import.meta.url), "utf8");
    const section = skill.slice(skill.indexOf("## 1. "), skill.indexOf("## 2. "));
    expect(section, "paste DOCUMENT_CONTRACT from packages/core/src/contract.ts into skill/inkloop/SKILL.md section 1").toContain(DOCUMENT_CONTRACT);
  });

  it("states the rules the typesetter implements", () => {
    expect(DOCUMENT_CONTRACT).toContain("`- [ ] option`");
    expect(DOCUMENT_CONTRACT).toContain("`answer`");
    expect(DOCUMENT_CONTRACT).toMatch(/No remote images/);
  });
});
