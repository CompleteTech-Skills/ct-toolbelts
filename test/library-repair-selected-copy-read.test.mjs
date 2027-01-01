import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { reconcileLibraryIndividualRead } from "../packages/core/src/library-individual-read-reconciliation.ts";
import { previewLibraryOriginRepair } from "../packages/core/src/library-origin-repair-preview.ts";

const STAMP = "2026-12-30T12:00:00.000Z";
const COMMIT = "0123456789abcdef0123456789abcdef01234567";

function beltText(name, description) {
  return [
    "format_version: 1",
    `name: ${name}`,
    "version: 1.0.0",
    `description: ${JSON.stringify(description)}`,
    "items:",
    "  - kind: skill",
    "    name: sample",
    "    repo: github.com/example/sample",
    "    path: skills/sample",
    `    commit: ${COMMIT}`,
    "",
  ].join("\n");
}

function options(root, fs = {}) {
  return {
    root,
    read: (text, origin) =>
      readBelt(text, origin === "saved" ? "local" : "portable"),
    now: () => new Date(STAMP),
    fs,
  };
}

test("a second reader reconciles a repaired selected copy without losing its sibling", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "library-repair-selected-copy-read-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  const writer = openBeltLibrary(options(root));
  let unreadableId;
  let failSelectedRead = false;
  const reader = openBeltLibrary(
    options(root, {
      async readFile(path, encoding) {
        if (failSelectedRead && path.endsWith(`${unreadableId}.json`)) {
          const error = new Error("injected selected-copy read failure");
          error.code = "EIO";
          throw error;
        }
        return readFile(path, encoding);
      },
    }),
  );

  const savedText = beltText("shared", "Saved document");
  const importedText = beltText("shared", "Imported document");
  const saved = (await writer.put(savedText, "saved")).entry;
  const imported = (await writer.put(importedText, "imported")).entry;
  unreadableId = saved.id;
  assert.notEqual(saved.id, imported.id);
  assert.equal(saved.name, imported.name);
  assert.notEqual(saved.text, imported.text);

  const baseline = await reader.listDetailed();
  const selected = await reader.get(saved.id);
  assert.deepEqual(selected, saved);
  assert.deepEqual(await reader.get(imported.id), imported);
  assert.deepEqual(
    baseline.entries.map(({ id, origin, name, version }) => ({
      id,
      origin,
      name,
      version,
    })),
    [
      {
        id: saved.id,
        origin: "saved",
        name: "shared",
        version: "1.0.0",
      },
      {
        id: imported.id,
        origin: "imported",
        name: "shared",
        version: "1.0.0",
      },
    ].sort((a, b) => a.id.localeCompare(b.id)),
  );

  failSelectedRead = true;
  const failedListing = await reader.listDetailed();
  assert.deepEqual(failedListing.entries, [
    {
      id: imported.id,
      origin: "imported",
      storedAt: imported.storedAt,
      name: imported.name,
      version: imported.version,
    },
  ]);
  assert.deepEqual(failedListing.unreadable, [{ file: `${saved.id}.json` }]);
  const failedPreview = previewLibraryOriginRepair(baseline, failedListing);
  assert.deepEqual(failedPreview.previouslyReadableNowProblem, [
    {
      entry: baseline.entries.find(({ id }) => id === saved.id),
      problem: "unreadable",
    },
  ]);
  assert.deepEqual(failedPreview.confirmedReadable, [
    {
      id: imported.id,
      origin: "imported",
      storedAt: imported.storedAt,
      name: imported.name,
      version: imported.version,
    },
  ]);
  assert.deepEqual(await reconcileLibraryIndividualRead(selected, reader), {
    status: "read-failed",
  });
  assert.deepEqual(await reader.get(imported.id), imported);

  failSelectedRead = false;
  const identicalRepair = (
    await writer.put(savedText, "saved", {
      replace: true,
    })
  ).entry;
  assert.deepEqual(identicalRepair, saved);
  const restoredListing = await reader.listDetailed();
  const restoredPreview = previewLibraryOriginRepair(baseline, restoredListing);
  assert.deepEqual(restoredPreview.previouslyReadableNowProblem, []);
  assert.deepEqual(restoredPreview.absentFromCompletedListing, []);
  assert.deepEqual(
    restoredPreview.confirmedReadable.find(({ id }) => id === saved.id),
    {
      id: saved.id,
      origin: "saved",
      storedAt: saved.storedAt,
      name: "shared",
      version: "1.0.0",
    },
  );
  assert.deepEqual(await reconcileLibraryIndividualRead(selected, reader), {
    status: "unchanged",
    entry: saved,
  });
  assert.deepEqual(await reader.get(imported.id), imported);

  const changedText = beltText("shared", "Changed saved document");
  const changed = (
    await writer.put(changedText, "saved", {
      replace: true,
    })
  ).entry;
  assert.equal(changed.id, selected.id);
  assert.equal(changed.origin, selected.origin);
  assert.equal(changed.version, selected.version);
  assert.notEqual(changed.text, selected.text);
  assert.deepEqual(await reconcileLibraryIndividualRead(selected, reader), {
    status: "different-text",
    entry: changed,
  });
  const changedPreview = previewLibraryOriginRepair(
    baseline,
    await reader.listDetailed(),
  );
  assert.deepEqual(changedPreview.previouslyReadableNowProblem, []);
  assert.deepEqual(changedPreview.absentFromCompletedListing, []);
  assert.deepEqual(await reader.get(imported.id), imported);

  const listedBeforeRemoval = await reader.listDetailed();
  assert.ok(listedBeforeRemoval.entries.some(({ id }) => id === saved.id));
  await unlink(join(root, `${saved.id}.json`));
  assert.deepEqual(await reconcileLibraryIndividualRead(selected, reader), {
    status: "missing",
  });
  const removedListing = await reader.listDetailed();
  const removedPreview = previewLibraryOriginRepair(baseline, removedListing);
  assert.deepEqual(removedPreview.previouslyReadableNowProblem, []);
  assert.deepEqual(removedPreview.absentFromCompletedListing, [
    {
      id: saved.id,
      origin: "saved",
      storedAt: saved.storedAt,
      name: "shared",
      version: "1.0.0",
    },
  ]);
  assert.deepEqual(await reader.get(imported.id), imported);
});
