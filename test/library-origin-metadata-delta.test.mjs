import assert from "node:assert/strict";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { compareLibraryOriginMetadataDelta } from "../packages/core/src/library-origin-metadata-delta.ts";

const commit = "a".repeat(40);

function snapshot(origin, text) {
  const parsed = readBelt(text, origin === "saved" ? "local" : "portable");
  assert.equal(parsed.ok, true);
  return {
    id: `${origin}-id`,
    origin,
    storedAt: "2026-01-01T00:00:00.000Z",
    name: parsed.belt.name,
    version: parsed.belt.version,
    text,
  };
}

function belt(extra = "") {
  return `format_version: 1\nname: same\nversion: 1.0.0\n${extra}items:\n  - kind: skill\n    name: original\n    repo: github.com/example/skills\n    path: skills/one\n    commit: ${commit}\n    found_on:\n      - skills.sh\n      - catalog.example\n`;
}

function diff(savedText, importedText) {
  return compareLibraryOriginMetadataDelta(
    snapshot("saved", savedText),
    snapshot("imported", importedText),
  );
}

test("ignores YAML formatting when parsed metadata is identical", () => {
  const result = diff(
    belt("description: hello\n"),
    `# imported\r\n${belt("description: hello\n")}`,
  );
  assert.equal(result.status, "same");
  assert.deepEqual(result.differences, []);
});

test("reports task changes and order separately", () => {
  const saved = belt("tasks:\n  - build a site\n  - check links\n");
  const reordered = belt("tasks:\n  - check links\n  - build a site\n");
  const changed = belt("tasks:\n  - build a website\n  - check links\n");
  assert.equal(diff(saved, reordered).differences[0].kind, "reordered");
  const changedResult = diff(saved, changed);
  assert.deepEqual(changedResult.differences[0].removed, ["build a site"]);
  assert.deepEqual(changedResult.differences[0].added, ["build a website"]);
});

test("distinguishes absent metadata from empty arrays and reports field edits", () => {
  const absent = belt();
  const present = belt(
    "description: Updated\nlicense: MIT\ncategory: testing\ntasks: []\n",
  );
  const result = diff(absent, present);
  const byField = new Map(
    result.differences.map((entry) => [entry.field, entry]),
  );
  assert.equal(byField.get("description").kind, "added");
  assert.equal(byField.get("license").kind, "added");
  assert.equal(byField.get("category").kind, "added");
  assert.equal(byField.get("tasks").kind, "added");
  assert.deepEqual(byField.get("tasks").added, []);
});

test("matches skills by repository, path and commit and detects a rename", () => {
  const renamed = belt().replace("name: original", "name: renamed");
  const result = diff(belt(), renamed);
  assert.equal(result.differences[0].field.endsWith(".name"), true);
  assert.equal(result.differences[0].saved, "original");
  assert.equal(result.differences[0].imported, "renamed");
});

test("reports source additions, removals and reordered values independently", () => {
  const saved = belt();
  const reordered = saved.replace(
    "- skills.sh\n      - catalog.example",
    "- catalog.example\n      - skills.sh",
  );
  const changed = saved.replace(
    "- skills.sh\n      - catalog.example",
    "- catalog.example\n      - new.example",
  );
  const orderResult = diff(saved, reordered);
  assert.equal(orderResult.differences[0].kind, "reordered");
  const changeResult = diff(saved, changed);
  assert.deepEqual(changeResult.differences[0].removed, ["skills.sh"]);
  assert.deepEqual(changeResult.differences[0].added, ["new.example"]);
});

test("returns unreadable snapshots without attempting to select a winner", () => {
  const saved = snapshot("saved", belt());
  const result = compareLibraryOriginMetadataDelta(saved, {
    id: "imported-id",
    origin: "imported",
    storedAt: "2026-01-01T00:00:00.000Z",
    name: "same",
    version: "1.0.0",
    text: "not: [valid",
  });
  assert.equal(result.status, "unreadable");
  assert.equal(result.readable.imported, false);
  assert.equal(result.differences.length, 0);
});

test("reports a changed pin as ambiguous instead of guessing the skill match", () => {
  const changedCommit = "b".repeat(40);
  const result = diff(belt(), belt().replace(commit, changedCommit));
  assert.equal(result.status, "ambiguous");
  assert.equal(result.ambiguousSkills.length, 1);
  assert.deepEqual(result.differences, []);
});

test("reports swapped skill item order while matching by repository, path and commit", () => {
  const second = `  - kind: skill\n    name: second\n    repo: github.com/example/other\n    path: skills/two\n    commit: ${"c".repeat(40)}\n`;
  const firstText = belt().replace("items:\n", "items:\n") + second;
  const firstItem = firstText.slice(
    firstText.indexOf("  - kind: skill"),
    firstText.indexOf(second),
  );
  const secondItem = firstText.slice(firstText.indexOf(second));
  const swapped = firstText.replace(
    `${firstItem}${secondItem}`,
    `${secondItem}${firstItem}`,
  );
  const result = diff(firstText, swapped);
  const order = result.differences.find(
    (entry) => entry.field === "skills.order",
  );
  assert.equal(order?.kind, "reordered");
  assert.equal(
    result.differences.some(
      (entry) => entry.kind === "added" || entry.kind === "removed",
    ),
    false,
  );
});
