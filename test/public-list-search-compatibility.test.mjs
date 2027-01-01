import test from "node:test";
import assert from "node:assert/strict";
import {
  buildBeltList,
  isListCurrent,
} from "../packages/core/src/belt-list.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";

function belt(name, license = "CC-BY-4.0") {
  return [
    "format_version: 1",
    `name: ${name}`,
    "version: 1.0.0",
    `license: ${license}`,
    "tasks:",
    `  - check ${name}`,
    "items:",
    "  - kind: skill",
    `    name: ${name}-skill`,
    "    repo: github.com/example-org/skills",
    `    path: skills/${name}`,
    "    commit: 0123456789abcdef0123456789abcdef01234567",
    "",
  ].join("\n");
}

test("builder rejects public-list-incompatible files and corrected batches round trip", () => {
  const before = { name: "alpha.yaml", text: belt("alpha") };
  const invalid = { name: "middle.yaml", text: belt("middle", "MIT") };
  const after = { name: "zeta.yaml", text: belt("zeta") };

  // The file passes ordinary portable parsing, but cannot be consumed as a public belt.
  assert.equal(readBelt(invalid.text, "portable").ok, true);
  const rejected = buildBeltList([after, invalid, before]);
  assert.equal(rejected.ok, false);
  assert.deepEqual(
    rejected.problems.map((problem) => problem.file),
    ["belts/middle.yaml"],
  );
  assert.match(rejected.problems[0].message, /license/);
  assert.match(rejected.problems[0].message, /Set license to CC-BY-4\.0/);

  const correctedFiles = [after, { ...invalid, text: belt("middle") }, before];
  const corrected = buildBeltList(correctedFiles);
  assert.equal(corrected.ok, true);
  const parsed = parsePublicBeltList(corrected.text);
  assert.deepEqual(
    parsed.map((entry) => entry.name),
    ["alpha", "middle", "zeta"],
  );

  const rebuilt = buildBeltList([...correctedFiles].reverse());
  assert.equal(rebuilt.ok, true);
  assert.equal(isListCurrent(corrected.text, rebuilt.text), true);
  assert.equal(
    isListCurrent(
      corrected.text,
      corrected.text.replace('"version": "1.0.0"', '"version": "1.0.1"'),
    ),
    false,
  );
});
