import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { isMalwareType } from "../packages/core/src/scan-overrides.ts";

const crosswalk = await readFile(
  new URL("../docs/defensive-design.md", import.meta.url),
  "utf8",
);

test("the crosswalk describes selected scanners and the all-off behavior", () => {
  assert.match(crosswalk, /Cisco Skill Scanner selected/);
  assert.match(crosswalk, /users can choose any mix or turn them all off/);
  assert.match(
    crosswalk,
    /mark the item “not scanned” and ask for approval for every new version/,
  );
  assert.doesNotMatch(crosswalk, /Scanner choice[^\n]*remains open/);
});

test("the malware override identity includes scanner and rule", () => {
  assert.match(
    crosswalk,
    /repo and path, scanner and rule, file, and matched content hash/,
  );
  assert.match(
    crosswalk,
    /A change to any part creates a new finding and pauses the item again/,
  );
});

test("every page gives the same rule for permanent overrides as the code", async () => {
  // When this changes, change the pages below too.
  for (const type of ["malware", "data-exfiltration", "secret", "anything"])
    assert.equal(isMalwareType(type), true, type);
  assert.equal(isMalwareType("prompt-injection"), false);

  for (const page of [
    "decisions",
    "defensive-design",
    "threat-model",
    "user-guide",
  ]) {
    const text = await readFile(
      new URL(`../docs/${page}.md`, import.meta.url),
      "utf8",
    );
    assert.match(
      text,
      /prompt[- ]injection[^|\n]* every such finding|every prompt-injection finding/i,
      page,
    );
    assert.doesNotMatch(
      text,
      /other (overrides?|override types|flag types)/i,
      page,
    );
  }
});
