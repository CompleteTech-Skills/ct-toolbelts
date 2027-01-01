import assert from "node:assert/strict";
import {
  mkdtemp,
  readFile,
  realpath,
  rm,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { reconcileLibraryIndividualRead } from "../packages/core/src/library-individual-read-reconciliation.ts";
import { compareLibraryOriginCopies } from "../packages/core/src/library-origin-copy-comparison.ts";
import { previewLibraryOriginRepair } from "../packages/core/src/library-origin-repair-preview.ts";
import { reconcileLibraryRevisionSelection } from "../packages/core/src/library-revision-selection.ts";

const INITIAL_STAMP = "2026-12-30T12:00:00.000Z";
const REPAIR_STAMP = "2026-12-30T12:05:00.000Z";
const SAVED_COMMIT = "0123456789abcdef0123456789abcdef01234567";
const IMPORTED_COMMIT = "89abcdef0123456789abcdef0123456789abcdef";

function beltText(name, version, commit) {
  return [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    "items:",
    "  - kind: skill",
    "    name: sample",
    "    repo: github.com/example/sample",
    "    path: skills/sample",
    `    commit: ${commit}`,
    "",
  ].join("\n");
}

function libraryOptions(root, stamp) {
  return {
    root,
    read: (text, origin) =>
      readBelt(text, origin === "saved" ? "local" : "portable"),
    now: () => new Date(stamp),
  };
}

async function makeRoot(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "repair-preview-after-copy-text-swap-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test("repairing a rejected copy with its sibling text preserves distinct origins across handles", async (t) => {
  const root = await makeRoot(t);
  let writerStamp = INITIAL_STAMP;
  const writer = openBeltLibrary({
    root,
    read: (text, origin) =>
      readBelt(text, origin === "saved" ? "local" : "portable"),
    now: () => new Date(writerStamp),
  });
  const reader = openBeltLibrary(libraryOptions(root, INITIAL_STAMP));

  const savedText = beltText("shared", "1.0.0", SAVED_COMMIT);
  const importedText = beltText("shared", "1.0.0", IMPORTED_COMMIT);
  const savedPut = await writer.put(savedText, "saved");
  const importedPut = await writer.put(importedText, "imported");
  assert.equal(savedPut.status, "stored");
  assert.equal(importedPut.status, "stored");

  const saved = savedPut.entry;
  const imported = importedPut.entry;
  assert.notEqual(saved.id, imported.id);
  assert.equal(saved.name, imported.name);
  assert.equal(saved.version, imported.version);
  assert.equal(saved.origin, "saved");
  assert.equal(imported.origin, "imported");
  assert.notEqual(saved.text, imported.text);

  const baseline = await reader.listDetailed();
  const selected = await reader.get(saved.id);
  assert.deepEqual(selected, saved);
  assert.deepEqual(await reader.get(imported.id), imported);
  assert.equal(baseline.entries.length, 2);
  assert.deepEqual(baseline.unreadable, []);
  assert.deepEqual(baseline.rejected, []);

  const beforeComparison = await compareLibraryOriginCopies(reader, "shared");
  assert.equal(beforeComparison.status, "different");
  assert.equal(beforeComparison.sameText, false);
  assert.equal(beforeComparison.sameVersion, true);
  assert.equal(beforeComparison.formattingOnly, false);
  assert.equal(beforeComparison.saved.status, "present");
  assert.equal(beforeComparison.imported.status, "present");
  assert.deepEqual(beforeComparison.differences, [
    {
      field:
        'items[["skill","github.com/example/sample","skills/sample"]].commit',
      kind: "version-pin-changed",
      saved: SAVED_COMMIT,
      imported: IMPORTED_COMMIT,
    },
  ]);
  assert.deepEqual(await reconcileLibraryIndividualRead(selected, reader), {
    status: "unchanged",
    entry: saved,
  });
  assert.deepEqual(await reconcileLibraryRevisionSelection(selected, reader), {
    status: "unchanged",
    entry: saved,
    differences: { text: false, version: false, origin: false },
  });

  // Corrupt only the saved copy strictly inside the temporary directory.
  const rejectedText = [
    "format_version: 1",
    "name: shared",
    "version: 1.0.0",
    "items: []",
    "",
  ].join("\n");
  const savedFile = join(root, `${saved.id}.json`);
  const importedFile = join(root, `${imported.id}.json`);
  await writeFile(
    savedFile,
    JSON.stringify({
      format: 1,
      origin: "saved",
      storedAt: saved.storedAt,
      text: rejectedText,
    }),
  );

  const rejectedListing = await reader.listDetailed();
  assert.deepEqual(rejectedListing.entries, [
    {
      id: imported.id,
      origin: "imported",
      storedAt: imported.storedAt,
      name: "shared",
      version: "1.0.0",
    },
  ]);
  assert.deepEqual(rejectedListing.unreadable, []);
  assert.equal(rejectedListing.rejected.length, 1);
  assert.equal(rejectedListing.rejected[0].file, `${saved.id}.json`);
  assert.equal(rejectedListing.rejected[0].origin, "saved");
  assert.ok(rejectedListing.rejected[0].problems.length > 0);

  const rejectedPreview = previewLibraryOriginRepair(baseline, rejectedListing);
  assert.equal(rejectedPreview.listingComplete, true);
  assert.deepEqual(rejectedPreview.confirmedReadable, [
    {
      id: imported.id,
      origin: "imported",
      storedAt: imported.storedAt,
      name: "shared",
      version: "1.0.0",
    },
  ]);
  assert.deepEqual(rejectedPreview.previouslyReadableNowProblem, [
    {
      entry: baseline.entries.find(({ id }) => id === saved.id),
      problem: "rejected",
    },
  ]);
  assert.deepEqual(rejectedPreview.newlyUnreadable, []);
  assert.deepEqual(rejectedPreview.absentFromCompletedListing, []);
  assert.equal(JSON.stringify(rejectedPreview).includes(saved.text), false);

  assert.deepEqual(await reconcileLibraryIndividualRead(selected, reader), {
    status: "read-failed",
  });
  assert.deepEqual(await reconcileLibraryIndividualRead(imported, reader), {
    status: "unchanged",
    entry: imported,
  });

  const rejectedComparison = await compareLibraryOriginCopies(reader, "shared");
  assert.equal(rejectedComparison.status, "incomplete");
  assert.equal(rejectedComparison.sameText, false);
  assert.equal(rejectedComparison.sameVersion, false);
  assert.equal(rejectedComparison.formattingOnly, false);
  assert.equal(rejectedComparison.saved.status, "unreadable");
  assert.equal(rejectedComparison.saved.id, saved.id);
  assert.equal(rejectedComparison.saved.origin, "saved");
  assert.equal(rejectedComparison.saved.reason, "invalid-belt");
  assert.ok(rejectedComparison.saved.problems.length > 0);
  assert.equal(rejectedComparison.imported.status, "present");
  assert.equal(rejectedComparison.imported.id, imported.id);
  assert.equal(rejectedComparison.imported.origin, "imported");
  assert.equal(rejectedComparison.imported.text, imported.text);

  assert.deepEqual(await reconcileLibraryRevisionSelection(selected, reader), {
    status: "incomplete",
    reason: "unreadable-records",
    unreadable: [`${saved.id}.json`],
  });

  // Repair the saved copy using text matching its imported sibling.
  writerStamp = REPAIR_STAMP;
  const repairPut = await writer.put(importedText, "saved", { replace: true });
  assert.equal(repairPut.status, "stored");
  const repaired = repairPut.entry;
  assert.equal(repaired.id, saved.id);
  assert.notEqual(repaired.id, imported.id);
  assert.equal(repaired.origin, "saved");
  assert.equal(repaired.name, "shared");
  assert.equal(repaired.version, "1.0.0");
  assert.equal(repaired.storedAt, REPAIR_STAMP);
  assert.equal(repaired.text, imported.text);

  const repairedListing = await reader.listDetailed();
  assert.deepEqual(repairedListing.unreadable, []);
  assert.deepEqual(repairedListing.rejected, []);
  assert.deepEqual(
    repairedListing.entries,
    [
      {
        id: saved.id,
        origin: "saved",
        storedAt: REPAIR_STAMP,
        name: "shared",
        version: "1.0.0",
      },
      {
        id: imported.id,
        origin: "imported",
        storedAt: INITIAL_STAMP,
        name: "shared",
        version: "1.0.0",
      },
    ].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
  );

  const repairedPreview = previewLibraryOriginRepair(baseline, repairedListing);
  assert.equal(repairedPreview.listingComplete, true);
  assert.deepEqual(repairedPreview.previouslyReadableNowProblem, []);
  assert.deepEqual(repairedPreview.newlyUnreadable, []);
  assert.deepEqual(repairedPreview.absentFromCompletedListing, []);
  assert.deepEqual(
    repairedPreview.confirmedReadable.map(({ id, origin, storedAt }) => ({
      id,
      origin,
      storedAt,
    })),
    repairedListing.entries.map(({ id, origin, storedAt }) => ({
      id,
      origin,
      storedAt,
    })),
  );

  // Old selection evidence still tracks the saved ID and sees the text change.
  assert.deepEqual(await reconcileLibraryIndividualRead(selected, reader), {
    status: "different-text",
    entry: repaired,
  });
  assert.deepEqual(await reconcileLibraryIndividualRead(imported, reader), {
    status: "unchanged",
    entry: imported,
  });
  assert.deepEqual(await reconcileLibraryRevisionSelection(selected, reader), {
    status: "revised",
    entry: repaired,
    differences: { text: true, version: false, origin: false },
  });
  assert.equal(selected.text, savedText);

  const afterComparison = await compareLibraryOriginCopies(reader, "shared");
  assert.equal(afterComparison.status, "exact-match");
  assert.equal(afterComparison.sameText, true);
  assert.equal(afterComparison.sameVersion, true);
  assert.equal(afterComparison.formattingOnly, false);
  assert.deepEqual(afterComparison.differences, []);
  assert.equal(afterComparison.saved.status, "present");
  assert.equal(afterComparison.saved.id, saved.id);
  assert.equal(afterComparison.saved.origin, "saved");
  assert.equal(afterComparison.saved.storedAt, REPAIR_STAMP);
  assert.equal(afterComparison.saved.text, importedText);
  assert.equal(afterComparison.imported.status, "present");
  assert.equal(afterComparison.imported.id, imported.id);
  assert.equal(afterComparison.imported.origin, "imported");
  assert.equal(afterComparison.imported.storedAt, INITIAL_STAMP);
  assert.equal(afterComparison.imported.text, importedText);
  assert.notEqual(afterComparison.saved.id, afterComparison.imported.id);
  assert.notEqual(
    afterComparison.saved.origin,
    afterComparison.imported.origin,
  );

  // A fresh handle agrees with both the reader handle and raw disk records.
  const fresh = openBeltLibrary(libraryOptions(root, REPAIR_STAMP));
  assert.deepEqual(await fresh.listDetailed(), repairedListing);
  assert.deepEqual(await fresh.get(saved.id), repaired);
  assert.deepEqual(await fresh.get(imported.id), imported);
  assert.deepEqual(
    await compareLibraryOriginCopies(fresh, "shared"),
    afterComparison,
  );
  assert.deepEqual(await reconcileLibraryIndividualRead(selected, fresh), {
    status: "different-text",
    entry: repaired,
  });

  const savedOnDisk = JSON.parse(await readFile(savedFile, "utf8"));
  const importedOnDisk = JSON.parse(await readFile(importedFile, "utf8"));
  assert.deepEqual(savedOnDisk, {
    format: 1,
    origin: "saved",
    storedAt: REPAIR_STAMP,
    text: importedText,
  });
  assert.deepEqual(importedOnDisk, {
    format: 1,
    origin: "imported",
    storedAt: INITIAL_STAMP,
    text: importedText,
  });

  // Removing the repaired saved copy never lets old selection evidence
  // silently resolve to the imported sibling with identical text.
  await unlink(savedFile);
  assert.deepEqual(await reconcileLibraryIndividualRead(selected, fresh), {
    status: "missing",
  });
  assert.deepEqual(await reconcileLibraryRevisionSelection(selected, fresh), {
    status: "alternative",
    alternative: imported,
  });
  const afterRemovalPreview = previewLibraryOriginRepair(
    baseline,
    await fresh.listDetailed(),
  );
  assert.deepEqual(
    afterRemovalPreview.absentFromCompletedListing.map(({ id, origin }) => ({
      id,
      origin,
    })),
    [{ id: saved.id, origin: "saved" }],
  );
});
