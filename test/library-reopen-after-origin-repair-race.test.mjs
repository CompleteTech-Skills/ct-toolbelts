import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { reopenLibraryBatch } from "../packages/core/src/library-batch-reopen.ts";

const NAME = "same-name-origin-repair";
const SAVED_AT = "2026-12-30T12:00:00.000Z";
const IMPORTED_AT = "2026-12-30T12:01:00.000Z";
const REPLACED_AT = "2026-12-30T12:02:00.000Z";

function beltText(origin, fingerprint, description) {
  const lines = [
    "format_version: 1",
    `name: ${NAME}`,
    "version: 1.0.0",
    `description: ${JSON.stringify(description)}`,
    "license: CC-BY-4.0",
    "tasks:",
    `  - ${JSON.stringify(`inspect ${origin} origin`)}`,
    "category: testing-and-quality",
    "items:",
    "  - kind: tool",
    `    server: ${origin}-checks`,
    ...(origin === "imported"
      ? ["    package: npm:@example/imported-checks@1.0.0"]
      : []),
    "    tools:",
    "      - name: inspect",
    `        fingerprint: sha256:${fingerprint.repeat(64)}`,
  ];
  return `${lines.join("\n")}\n`;
}

function open(root, now, fs) {
  return openBeltLibrary({
    root,
    read: (text, origin) =>
      readBelt(text, origin === "saved" ? "local" : "portable"),
    now: () => new Date(now),
    ...(fs ? { fs } : {}),
  });
}

async function makeRoot(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "library-origin-repair-race-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test("batch reopen retries a transient listing failure without crossing same-name origins", async (t) => {
  const root = await makeRoot(t);
  const seed = open(root, SAVED_AT);
  const savedText = beltText("saved", "a", "Original saved fingerprint.");
  const importedText = beltText(
    "imported",
    "b",
    "Original imported fingerprint.",
  );
  const saved = await seed.put(savedText, "saved");
  const imported = open(root, IMPORTED_AT);
  const importedResult = await imported.put(importedText, "imported");
  assert.equal(saved.status, "stored");
  assert.equal(importedResult.status, "stored");
  assert.equal(saved.entry.name, importedResult.entry.name);
  assert.notEqual(saved.entry.id, importedResult.entry.id);
  assert.notEqual(saved.entry.text, importedResult.entry.text);

  const selectionReader = open(root, REPLACED_AT);
  const selectedSaved = await selectionReader.get(saved.entry.id);
  const selectedImported = await selectionReader.get(importedResult.entry.id);
  assert.deepEqual(selectedSaved, saved.entry);
  assert.deepEqual(selectedImported, importedResult.entry);
  const selected = [
    selectedImported,
    selectedSaved,
    selectedImported,
    selectedSaved,
  ];

  let failedOnce = false;
  let listCalls = 0;
  const failingReader = open(root, REPLACED_AT, {
    async readdir(path) {
      listCalls += 1;
      return readdir(path);
    },
    async readFile(path, encoding) {
      if (!failedOnce && path.endsWith(`${importedResult.entry.id}.json`)) {
        failedOnce = true;
        const replacement = await open(root, REPLACED_AT).put(
          beltText("saved", "c", "Repaired saved fingerprint."),
          "saved",
          { replace: true },
        );
        assert.equal(replacement.status, "stored");
        throw Object.assign(new Error("injected one-time listing failure"), {
          code: "EIO",
        });
      }
      return readFile(path, encoding);
    },
  });

  const failedBatch = await reopenLibraryBatch(selected, failingReader);
  assert.equal(listCalls, 1, "one failing batch should make one listing");
  assert.deepEqual(
    failedBatch.map((result) => result.status),
    ["incomplete", "incomplete", "incomplete", "incomplete"],
  );
  assert.deepEqual(failedBatch[0], failedBatch[2]);
  assert.deepEqual(failedBatch[1], failedBatch[3]);
  assert.deepEqual(failedBatch[0], {
    status: "incomplete",
    reason: "unreadable-records",
    unreadable: [`${importedResult.entry.id}.json`],
  });

  let retryListCalls = 0;
  const reopened = open(root, REPLACED_AT, {
    async readdir(path) {
      retryListCalls += 1;
      return readdir(path);
    },
  });
  const retried = await reopenLibraryBatch(selected, reopened);
  assert.equal(retryListCalls, 1, "retry should reuse one fresh listing");
  assert.deepEqual(
    retried.map((result) => result.status),
    ["unchanged", "revised", "unchanged", "revised"],
  );
  assert.deepEqual(retried[0], retried[2]);
  assert.deepEqual(retried[1], retried[3]);

  const repairedSaved = retried[1];
  assert.equal(repairedSaved.entry.id, saved.entry.id);
  assert.equal(repairedSaved.entry.origin, "saved");
  assert.equal(repairedSaved.entry.storedAt, REPLACED_AT);
  assert.equal(
    repairedSaved.entry.text,
    beltText("saved", "c", "Repaired saved fingerprint."),
  );
  assert.deepEqual(repairedSaved.differences, {
    text: true,
    version: false,
    origin: false,
  });

  assert.equal(retried[0].entry.id, importedResult.entry.id);
  assert.equal(retried[0].entry.origin, "imported");
  assert.equal(retried[0].entry.storedAt, IMPORTED_AT);
  assert.equal(retried[0].entry.text, importedText);
  assert.deepEqual(retried[0].differences, {
    text: false,
    version: false,
    origin: false,
  });

  const finalListing = await open(root, REPLACED_AT).list();
  assert.deepEqual(finalListing.unreadable, []);
  assert.deepEqual(
    finalListing.entries.map(({ id, origin, storedAt, text }) => ({
      id,
      origin,
      storedAt,
      text,
    })),
    [
      {
        id: saved.entry.id,
        origin: "saved",
        storedAt: REPLACED_AT,
        text: beltText("saved", "c", "Repaired saved fingerprint."),
      },
      {
        id: importedResult.entry.id,
        origin: "imported",
        storedAt: IMPORTED_AT,
        text: importedText,
      },
    ].sort((a, b) => a.id.localeCompare(b.id)),
  );
});
