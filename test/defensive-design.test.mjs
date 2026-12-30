import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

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
