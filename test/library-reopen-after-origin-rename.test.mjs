import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const ORIGINAL_NAME = "origin-rename-check";
const RENAMED_NAME = "origin-rename-edited";
const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "89abcdef0123456789abcdef0123456789abcdef";
const FINGERPRINT_A = `sha256:${"a".repeat(64)}`;
const FINGERPRINT_B = `sha256:${"b".repeat(64)}`;

function beltText({ name, version, commit, fingerprint, task }) {
  return [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: ${JSON.stringify(`Synthetic ${name} ${version} belt.`)}`,
    "license: CC-BY-4.0",
    "category: testing-and-quality",
    "tasks:",
    `  - ${JSON.stringify(task)}`,
    "items:",
    "  - kind: skill",
    "    name: sample-skill",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/sample-skill",
    `    commit: ${commit}`,
    "  - kind: tool",
    "    server: sample-tools",
    "    package: npm:@example/sample-tools@1.0.0",
    "    tools:",
    "      - name: run_check",
    `        fingerprint: ${fingerprint}`,
    "",
  ].join("\n");
}

const readByOrigin = (text, origin) =>
  readBelt(text, origin === "saved" ? "local" : "portable");

function options(root, extra = {}) {
  return {
    root,
    read: readByOrigin,
    now: () => new Date("2026-12-31T12:00:00.000Z"),
    ...extra,
  };
}

async function makeRoot(t) {
  const root = await realpath(
    await mkdtemp(join(await realpath(tmpdir()), "library-origin-rename-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function assertItems(text, origin, expected) {
  const parsed = readByOrigin(text, origin);
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.belt.items, expected);
}

async function assertReopened(root, expected) {
  const reader = openBeltLibrary(options(root));
  const listing = await reader.list();
  assert.deepEqual(listing.unreadable, []);
  assert.deepEqual(
    listing.entries
      .map(({ id, origin, name, version, text }) => ({
        id,
        origin,
        name,
        version,
        text,
      }))
      .sort((a, b) => a.id.localeCompare(b.id)),
    expected
      .map(({ id, origin, name, version, text }) => ({
        id,
        origin,
        name,
        version,
        text,
      }))
      .sort((a, b) => a.id.localeCompare(b.id)),
  );
  for (const entry of expected) {
    const { id, origin, storedAt, name, version, text } = entry;
    assert.deepEqual(await reader.get(entry.id), {
      id,
      origin,
      storedAt,
      name,
      version,
      text,
    });
    assertItems(entry.text, entry.origin, entry.items);
    const disk = JSON.parse(
      await readFile(join(root, `${entry.id}.json`), "utf8"),
    );
    assert.equal(disk.origin, entry.origin);
    assert.equal(disk.text, entry.text);
    assert.doesNotMatch(disk.text, /^\s*origin\s*:/im);
    assert.doesNotMatch(disk.text, /"origin"\s*:/);
  }
}

test("renamed saved copy and imported original survive independent edits and reopen", async (t) => {
  const root = await makeRoot(t);
  const writer = openBeltLibrary(options(root));
  const reader = openBeltLibrary(options(root));

  const originalItems = [
    {
      kind: "skill",
      name: "sample-skill",
      repo: "github.com/example-org/sample-skills",
      path: "skills/sample-skill",
      commit: COMMIT_A,
    },
    {
      kind: "tool",
      server: "sample-tools",
      package: "npm:@example/sample-tools@1.0.0",
      tools: [{ name: "run_check", fingerprint: FINGERPRINT_A }],
    },
  ];
  const editedItems = [
    {
      kind: "skill",
      name: "sample-skill",
      repo: "github.com/example-org/sample-skills",
      path: "skills/sample-skill",
      commit: COMMIT_B,
    },
    {
      kind: "tool",
      server: "sample-tools",
      package: "npm:@example/sample-tools@1.0.0",
      tools: [{ name: "run_check", fingerprint: FINGERPRINT_B }],
    },
  ];
  const importedV1 = beltText({
    name: ORIGINAL_NAME,
    version: "1.0.0",
    commit: COMMIT_A,
    fingerprint: FINGERPRINT_A,
    task: "check original imports",
  });
  const savedV1 = beltText({
    name: RENAMED_NAME,
    version: "1.0.0",
    commit: COMMIT_A,
    fingerprint: FINGERPRINT_A,
    task: "check original imports",
  });
  assert.equal(readByOrigin(importedV1, "imported").ok, true);
  assert.equal(readByOrigin(savedV1, "saved").ok, true);
  assertItems(importedV1, "imported", originalItems);
  assertItems(savedV1, "saved", originalItems);

  const imported = await writer.put(importedV1, "imported");
  const renamedSaved = await writer.put(savedV1, "saved");
  assert.equal(imported.status, "stored");
  assert.equal(renamedSaved.status, "stored");
  assert.notEqual(imported.entry.id, renamedSaved.entry.id);

  let expected = [
    { ...imported.entry, items: originalItems },
    { ...renamedSaved.entry, items: originalItems },
  ];
  await assertReopened(root, expected);

  const importedV2 = beltText({
    name: ORIGINAL_NAME,
    version: "1.1.0",
    commit: COMMIT_B,
    fingerprint: FINGERPRINT_B,
    task: "check updated imports",
  });
  const savedV2 = beltText({
    name: RENAMED_NAME,
    version: "1.1.0",
    commit: COMMIT_B,
    fingerprint: FINGERPRINT_B,
    task: "check updated imports",
  });
  const updatedImported = await reader.replaceIfUnchanged(
    imported.entry.id,
    importedV1,
    importedV2,
    "imported",
  );
  const updatedSaved = await writer.replaceIfUnchanged(
    renamedSaved.entry.id,
    savedV1,
    savedV2,
    "saved",
  );
  assert.equal(updatedImported.status, "stored");
  assert.equal(updatedSaved.status, "stored");
  assert.equal(updatedImported.entry.version, "1.1.0");
  assert.equal(updatedSaved.entry.version, "1.1.0");
  assertItems(importedV2, "imported", editedItems);
  assertItems(savedV2, "saved", editedItems);

  expected = [
    { ...updatedImported.entry, items: editedItems },
    { ...updatedSaved.entry, items: editedItems },
  ];
  await assertReopened(root, expected);

  const savedOriginalNameText = beltText({
    name: ORIGINAL_NAME,
    version: "1.0.0",
    commit: COMMIT_A,
    fingerprint: FINGERPRINT_A,
    task: "check original imports",
  });
  const savedOriginalName = await reader.put(savedOriginalNameText, "saved");
  assert.equal(savedOriginalName.status, "stored");
  assert.notEqual(savedOriginalName.entry.id, imported.entry.id);
  assertItems(savedOriginalNameText, "saved", originalItems);
  expected.push({ ...savedOriginalName.entry, items: originalItems });
  await assertReopened(root, expected);

  const failedWriteText = beltText({
    name: "failed-new-copy",
    version: "1.0.0",
    commit: COMMIT_A,
    fingerprint: FINGERPRINT_A,
    task: "check failed new copy",
  });
  const failingWriter = openBeltLibrary(
    options(root, {
      fs: {
        async link() {
          throw new Error("synthetic new-name publication failure");
        },
      },
    }),
  );
  await assert.rejects(
    failingWriter.put(failedWriteText, "saved"),
    /synthetic new-name publication failure/,
  );
  await assertReopened(root, expected);
});
