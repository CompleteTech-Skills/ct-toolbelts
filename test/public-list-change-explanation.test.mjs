import assert from "node:assert/strict";
import test from "node:test";
import { buildBeltList } from "../packages/core/src/belt-list.ts";
import { explainPublicListChanges } from "../packages/core/src/public-list-change-explanation.ts";

function belt(
  name,
  {
    version = "1.0.0",
    description,
    commit = "a".repeat(40),
    task = "check sites",
  } = {},
) {
  return [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    ...(description ? [`description: ${description}`] : []),
    "license: CC-BY-4.0",
    "tasks:",
    `  - ${task}`,
    "category: testing-and-quality",
    "items:",
    "  - kind: skill",
    "    name: site-check",
    "    repo: github.com/example/site-check",
    "    path: skills/site-check",
    `    commit: ${commit}`,
    "",
  ].join("\n");
}

function snapshot(files) {
  const result = buildBeltList(files);
  assert.equal(result.ok, true);
  return result.text;
}

test("explains mixed file and belt changes deterministically", () => {
  const previous = snapshot([
    { name: "alpha.yaml", text: belt("alpha") },
    { name: "bravo.yaml", text: belt("bravo") },
    { name: "charlie.yaml", text: belt("charlie") },
  ]);
  const currentFiles = [
    { name: "delta.yaml", text: belt("delta") },
    // A new pin at the same belt version is still an item edit.
    { name: "alpha.yaml", text: belt("alpha", { commit: "b".repeat(40) }) },
    // Comment-only source changes leave the parsed belt untouched.
    { name: "charlie.yaml", text: `# editorial note\n${belt("charlie")}` },
  ];

  const result = explainPublicListChanges(previous, currentFiles);
  assert.equal(result.status, "changed");
  assert.deepEqual(
    result.added.map((entry) => entry.file),
    ["belts/delta.yaml"],
  );
  assert.deepEqual(
    result.removed.map((entry) => entry.file),
    ["belts/bravo.yaml"],
  );
  assert.deepEqual(
    result.changed.map((entry) => entry.file),
    ["belts/alpha.yaml", "belts/charlie.yaml"],
  );
  const alpha = result.changed.find(
    (entry) => entry.file === "belts/alpha.yaml",
  );
  assert.equal(alpha?.sourceDigestChanged, true);
  assert.equal(alpha?.beltChange, "items");
  assert.equal(alpha?.sameVersion, true);
  assert.equal(alpha?.pinChanged, true);
  const charlie = result.changed.find(
    (entry) => entry.file === "belts/charlie.yaml",
  );
  assert.equal(charlie?.sourceDigestChanged, true);
  assert.equal(charlie?.beltChange, "text-only");
});

test("input ordering does not affect explanation ordering", () => {
  const previous = snapshot([
    { name: "a.yaml", text: belt("a") },
    { name: "b.yaml", text: belt("b") },
  ]);
  const files = [
    { name: "z.yaml", text: belt("z") },
    { name: "b.yaml", text: belt("b", { description: "Updated metadata." }) },
    { name: "a.yaml", text: belt("a") },
  ];
  assert.deepEqual(
    explainPublicListChanges(previous, files),
    explainPublicListChanges(previous, [...files].reverse()),
  );
  const result = explainPublicListChanges(previous, files);
  assert.equal(result.status, "changed");
  assert.equal(result.changed[0]?.beltChange, "metadata");
});

test("CRLF normalization produces no change", () => {
  const text = belt("alpha");
  const previous = snapshot([{ name: "alpha.yaml", text }]);
  const result = explainPublicListChanges(previous, [
    { name: "alpha.yaml", text: text.replaceAll("\n", "\r\n") },
  ]);
  assert.deepEqual(result, {
    status: "unchanged",
    added: [],
    removed: [],
    changed: [],
  });
});

test("malformed and unsupported previous snapshots are reported separately from empty", () => {
  const empty = snapshot([]);
  assert.equal(explainPublicListChanges(empty, []).status, "unchanged");
  const malformed = explainPublicListChanges("{not json", []);
  assert.equal(malformed.status, "invalid");
  if (malformed.status === "invalid")
    assert.match(malformed.message, /JSON|public/i);
  const unsupported = explainPublicListChanges(
    JSON.stringify({ list_version: 2, belts: [] }),
    [],
  );
  assert.equal(unsupported.status, "invalid");
  if (unsupported.status === "invalid")
    assert.match(unsupported.message, /unsupported/i);
});

test("invalid fresh source input is not described as an empty list", () => {
  const result = explainPublicListChanges(snapshot([]), [
    { name: "broken.yaml", text: "format_version: 2\n" },
  ]);
  assert.equal(result.status, "invalid");
});
