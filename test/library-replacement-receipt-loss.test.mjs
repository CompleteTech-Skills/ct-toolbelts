import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readLibrarySearchSnapshot } from "../packages/core/src/library-search-snapshot.ts";

const NAME = "receipt-loss-check";
const FINGERPRINT = `sha256:${"a".repeat(64)}`;
const COMMIT = "0123456789abcdef0123456789abcdef01234567";

function savedText(version, description) {
  return [
    "format_version: 1",
    `name: ${NAME}`,
    `version: ${version}`,
    `description: ${JSON.stringify(description)}`,
    "license: CC-BY-4.0",
    "category: testing-and-quality",
    "tasks:",
    `  - ${JSON.stringify(description)}`,
    "items:",
    "  - kind: tool",
    "    server: local-checks",
    "    tools:",
    "      - name: verify",
    `        fingerprint: ${FINGERPRINT}`,
    "",
  ].join("\n");
}

function importedText(version) {
  return [
    "format_version: 1",
    `name: ${NAME}`,
    `version: ${version}`,
    'description: "Independent portable copy"',
    "license: CC-BY-4.0",
    "category: documents-and-files",
    "tasks:",
    '  - "summarize portable notes"',
    "items:",
    "  - kind: skill",
    "    name: note-summarizer",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/note-summarizer",
    `    commit: ${COMMIT}`,
    "",
  ].join("\n");
}

const readForLibrary = (text, origin) =>
  readBelt(text, origin === "saved" ? "local" : "portable");

async function makeRoot(t) {
  const root = await realpath(
    await mkdtemp(join(await realpath(tmpdir()), "library-receipt-loss-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

const open = (root, extra = {}) =>
  openBeltLibrary({
    root,
    read: readForLibrary,
    now: () => new Date("2026-12-30T12:00:00.000Z"),
    ...extra,
  });

async function seed(root) {
  const library = open(root);
  const originalText = savedText("1.0.0", "Original complete belt");
  const importedBeltText = importedText("1.0.0");
  const saved = await library.put(originalText, "saved");
  const imported = await library.put(importedBeltText, "imported");
  assert.equal(saved.status, "stored");
  assert.equal(imported.status, "stored");
  assert.notEqual(saved.entry.id, imported.entry.id);
  return {
    originalText,
    importedBeltText,
    saved: saved.entry,
    imported: imported.entry,
  };
}

async function assertViews(root, expected) {
  const reader = open(root);
  const listed = await reader.list();
  assert.deepEqual(listed.unreadable, []);
  assert.equal(listed.entries.length, expected.length);
  assert.deepEqual(
    new Map(listed.entries.map((entry) => [entry.id, entry])),
    new Map(expected.map((entry) => [entry.id, entry])),
  );

  const snapshot = await readLibrarySearchSnapshot(reader);
  assert.deepEqual(snapshot.unreadable, []);
  assert.equal(snapshot.candidates.length, expected.length);
  assert.deepEqual(
    snapshot.candidates
      .map((candidate) => [candidate.entry.id, candidate.source])
      .sort(),
    expected.map((entry) => [entry.id, entry.origin]).sort(),
  );
  for (const entry of expected) {
    assert.deepEqual(await reader.get(entry.id), entry);
    assert.equal(
      snapshot.candidates.filter((candidate) => candidate.entry.id === entry.id)
        .length,
      1,
    );
  }
}

test("published replacement with lost acknowledgement is recognized on reopen; stale retries cannot overwrite later revisions", async (t) => {
  const root = await makeRoot(t);
  const seeded = await seed(root);
  const replacementText = savedText("2.0.0", "Complete published replacement");
  let renameCompleted = false;
  const losingWriter = open(root, {
    fs: {
      async rename(from, to) {
        const realFs = await import("node:fs/promises");
        await realFs.rename(from, to);
        renameCompleted = true;
        throw new Error("simulated lost rename acknowledgement");
      },
    },
  });

  await assert.rejects(
    losingWriter.replaceIfUnchanged(
      seeded.saved.id,
      seeded.originalText,
      replacementText,
      "saved",
    ),
    /simulated lost rename acknowledgement/,
  );
  assert.equal(renameCompleted, true);

  const reopened = open(root);
  const published = await reopened.get(seeded.saved.id);
  assert.ok(published);
  assert.equal(published.id, seeded.saved.id);
  assert.equal(published.origin, "saved");
  assert.equal(published.text, replacementText);
  assert.equal(published.version, "2.0.0");
  assert.deepEqual(await reopened.get(seeded.imported.id), seeded.imported);

  const retry = await open(root).replaceIfUnchanged(
    seeded.saved.id,
    seeded.originalText,
    replacementText,
    "saved",
  );
  assert.deepEqual(retry, { status: "changed" });
  await assertViews(root, [published, seeded.imported]);

  const laterText = savedText("3.0.0", "Subsequent complete revision");
  const later = await open(root).replaceIfUnchanged(
    seeded.saved.id,
    replacementText,
    laterText,
    "saved",
  );
  assert.equal(later.status, "stored");
  assert.equal(later.entry.id, seeded.saved.id);
  assert.equal(later.entry.origin, "saved");
  assert.equal(later.entry.text, laterText);

  const staleRetry = await open(root).replaceIfUnchanged(
    seeded.saved.id,
    seeded.originalText,
    replacementText,
    "saved",
  );
  assert.deepEqual(staleRetry, { status: "changed" });
  await assertViews(root, [later.entry, seeded.imported]);
});

test("failure before rename leaves the original intact and allows retry", async (t) => {
  const root = await makeRoot(t);
  const seeded = await seed(root);
  const replacementText = savedText(
    "2.0.0",
    "Replacement after pre-rename failure",
  );
  let renameAttempted = false;
  const failingWriter = open(root, {
    fs: {
      async rename() {
        renameAttempted = true;
        throw new Error("simulated failure before rename");
      },
    },
  });

  await assert.rejects(
    failingWriter.replaceIfUnchanged(
      seeded.saved.id,
      seeded.originalText,
      replacementText,
      "saved",
    ),
    /simulated failure before rename/,
  );
  assert.equal(renameAttempted, true);
  await assertViews(root, [seeded.saved, seeded.imported]);

  const retry = await open(root).replaceIfUnchanged(
    seeded.saved.id,
    seeded.originalText,
    replacementText,
    "saved",
  );
  assert.equal(retry.status, "stored");
  assert.equal(retry.entry.id, seeded.saved.id);
  assert.equal(retry.entry.origin, "saved");
  assert.equal(retry.entry.text, replacementText);
  assert.equal(retry.entry.version, "2.0.0");
  await assertViews(root, [retry.entry, seeded.imported]);
});
