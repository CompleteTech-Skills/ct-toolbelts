import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { reopenLibraryBatch } from "../packages/core/src/library-batch-reopen.ts";
import { compareLibraryOriginMetadataDelta } from "../packages/core/src/library-origin-metadata-delta.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const FINGERPRINT = `sha256:${"a".repeat(64)}`;
const SKILL_KEY = JSON.stringify([
  "github.com/example-org/sample-skills",
  "skills/shared-check",
  COMMIT,
]);

function makeBeltText({ description, tasks, foundOn, comment }) {
  const lines = [
    ...(comment ? [`# ${comment}`] : []),
    "format_version: 1",
    "name: shared-belt",
    "version: 1.2.0",
    `description: ${JSON.stringify(description)}`,
    "license: CC-BY-4.0",
    "tasks:",
    ...tasks.map((task) => `  - ${JSON.stringify(task)}`),
    "category: testing-and-quality",
    "items:",
    "  - kind: skill",
    "    name: shared-check",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/shared-check",
    `    commit: ${COMMIT}`,
    "    found_on:",
    ...foundOn.map((site) => `      - ${site}`),
    "  - kind: tool",
    "    server: synthetic-tools",
    "    package: npm:@example-org/synthetic-tools@1.0.0",
    "    tools:",
    "      - name: check",
    `        fingerprint: ${FINGERPRINT}`,
  ];
  return `${lines.join("\n")}\n`;
}

function openLibrary(root, startMinute = 0) {
  let step = 0;
  return openBeltLibrary({
    root,
    read: (text, origin) =>
      readBelt(text, origin === "saved" ? "local" : "portable"),
    now: () => new Date(Date.UTC(2026, 11, 30, 12, startMinute, step++)),
  });
}

async function makeDisposableRoot(t) {
  const root = await realpath(
    await mkdtemp(join(await realpath(tmpdir()), "library-one-sided-repair-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test("shared library preserves origin and isolates unreadable imported copy across one-sided repair", async (t) => {
  const root = await makeDisposableRoot(t);
  const writer = openLibrary(root, 0);
  const reader = openLibrary(root, 10);

  const savedText = makeBeltText({
    description: "Saved description for local checks.",
    tasks: ["check links", "verify manifest"],
    foundOn: ["local.example", "internal.example"],
  });
  const importedInitialText = makeBeltText({
    description: "Imported description from portable bundle.",
    tasks: ["audit bundle", "verify manifest"],
    foundOn: ["portable.example", "catalog.example"],
  });
  const importedRepairedText = makeBeltText({
    comment: "repaired imported copy",
    description: "Saved description for local checks.",
    tasks: ["check links", "verify manifest"],
    foundOn: ["local.example", "internal.example"],
  });

  const savedPut = await writer.put(savedText, "saved");
  const importedPut = await writer.put(importedInitialText, "imported");
  assert.equal(savedPut.status, "stored");
  assert.equal(importedPut.status, "stored");
  assert.notEqual(savedPut.entry.id, importedPut.entry.id);

  // Stage 1: both copies readable with same name, version and pins, different metadata.
  const initialListing = await reader.list();
  assert.deepEqual(initialListing.unreadable, []);
  assert.equal(initialListing.entries.length, 2);

  const capturedSaved = await reader.get(savedPut.entry.id);
  const capturedImported = await reader.get(importedPut.entry.id);
  assert.ok(capturedSaved);
  assert.ok(capturedImported);
  assert.equal(capturedSaved.origin, "saved");
  assert.equal(capturedImported.origin, "imported");

  const selection = Object.freeze([capturedSaved, capturedImported]);

  const initialDelta = compareLibraryOriginMetadataDelta(
    capturedSaved,
    capturedImported,
  );
  assert.equal(initialDelta.status, "different");
  assert.deepEqual(initialDelta.readable, { saved: true, imported: true });
  assert.deepEqual(initialDelta.problems, { saved: [], imported: [] });
  assert.deepEqual(initialDelta.ambiguousSkills, []);
  assert.deepEqual(initialDelta.differences, [
    {
      field: "description",
      kind: "changed",
      savedPresent: true,
      importedPresent: true,
      saved: "Saved description for local checks.",
      imported: "Imported description from portable bundle.",
    },
    {
      field: "tasks",
      kind: "changed",
      savedPresent: true,
      importedPresent: true,
      saved: ["check links", "verify manifest"],
      imported: ["audit bundle", "verify manifest"],
      added: ["audit bundle"],
      removed: ["check links"],
    },
    {
      field: `skills[${SKILL_KEY}].found_on`,
      kind: "changed",
      savedPresent: true,
      importedPresent: true,
      saved: ["local.example", "internal.example"],
      imported: ["portable.example", "catalog.example"],
      added: ["portable.example", "catalog.example"],
      removed: ["local.example", "internal.example"],
    },
  ]);

  const initialBatch = await reopenLibraryBatch(selection, reader);
  assert.deepEqual(initialBatch, [
    {
      status: "unchanged",
      entry: capturedSaved,
      differences: { text: false, version: false, origin: false },
    },
    {
      status: "unchanged",
      entry: capturedImported,
      differences: { text: false, version: false, origin: false },
    },
  ]);

  // Stage 2: make only the imported copy unreadable in temporary storage.
  const savedFilePath = join(root, `${capturedSaved.id}.json`);
  const importedFilePath = join(root, `${capturedImported.id}.json`);
  const savedDiskBefore = await readFile(savedFilePath, "utf8");
  const brokenRaw = "{";
  await writeFile(importedFilePath, brokenRaw, "utf8");

  const brokenListing = await reader.list();
  assert.deepEqual(brokenListing.unreadable, [`${capturedImported.id}.json`]);
  assert.deepEqual(brokenListing.entries, [capturedSaved]);

  const savedWhileBroken = await reader.get(capturedSaved.id);
  const importedWhileBroken = await reader.get(capturedImported.id);
  assert.deepEqual(savedWhileBroken, capturedSaved);
  assert.equal(importedWhileBroken, undefined);

  const unreadableDelta = compareLibraryOriginMetadataDelta(savedWhileBroken, {
    ...capturedImported,
    text: brokenRaw,
  });
  assert.equal(unreadableDelta.status, "unreadable");
  assert.deepEqual(unreadableDelta.readable, { saved: true, imported: false });
  assert.deepEqual(unreadableDelta.problems.saved, []);
  assert.ok(unreadableDelta.problems.imported.length > 0);
  assert.deepEqual(unreadableDelta.differences, []);
  assert.deepEqual(unreadableDelta.ambiguousSkills, []);
  assert.equal(unreadableDelta.saved.origin, "saved");
  assert.equal(unreadableDelta.imported.origin, "imported");
  assert.notEqual(unreadableDelta.imported.text, savedWhileBroken.text);

  const brokenBatch = await reopenLibraryBatch(selection, reader);
  assert.deepEqual(brokenBatch, [
    {
      status: "incomplete",
      reason: "unreadable-records",
      unreadable: [`${capturedImported.id}.json`],
    },
    {
      status: "incomplete",
      reason: "unreadable-records",
      unreadable: [`${capturedImported.id}.json`],
    },
  ]);

  assert.equal(await readFile(savedFilePath, "utf8"), savedDiskBefore);

  // Stage 3: restore the imported copy with valid content whose metadata matches saved.
  const repairedPut = await writer.put(importedRepairedText, "imported", {
    replace: true,
  });
  assert.equal(repairedPut.status, "stored");
  assert.equal(repairedPut.entry.id, capturedImported.id);
  assert.equal(repairedPut.entry.origin, "imported");

  const repairedListing = await reader.list();
  assert.deepEqual(repairedListing.unreadable, []);
  assert.equal(repairedListing.entries.length, 2);

  const savedAfterRepair = await reader.get(capturedSaved.id);
  const importedAfterRepair = await reader.get(capturedImported.id);
  assert.ok(savedAfterRepair);
  assert.ok(importedAfterRepair);
  assert.equal(savedAfterRepair.id, capturedSaved.id);
  assert.equal(savedAfterRepair.origin, "saved");
  assert.equal(importedAfterRepair.id, capturedImported.id);
  assert.equal(importedAfterRepair.origin, "imported");
  assert.notEqual(savedAfterRepair.id, importedAfterRepair.id);

  const repairedDelta = compareLibraryOriginMetadataDelta(
    savedAfterRepair,
    importedAfterRepair,
  );
  assert.equal(repairedDelta.status, "same");
  assert.deepEqual(repairedDelta.readable, { saved: true, imported: true });
  assert.deepEqual(repairedDelta.problems, { saved: [], imported: [] });
  assert.deepEqual(repairedDelta.differences, []);
  assert.deepEqual(repairedDelta.ambiguousSkills, []);
  assert.equal(repairedDelta.saved.origin, "saved");
  assert.equal(repairedDelta.imported.origin, "imported");

  const repairedBatch = await reopenLibraryBatch(selection, reader);
  assert.deepEqual(repairedBatch, [
    {
      status: "unchanged",
      entry: savedAfterRepair,
      differences: { text: false, version: false, origin: false },
    },
    {
      status: "revised",
      entry: importedAfterRepair,
      differences: { text: true, version: false, origin: false },
    },
  ]);

  assert.equal(await readFile(savedFilePath, "utf8"), savedDiskBefore);
});
