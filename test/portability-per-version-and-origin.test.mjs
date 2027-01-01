import assert from "node:assert/strict";
import {
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import {
  EXPORT_CLEARANCE_NOTICE,
  reviewLibraryPortability,
} from "../packages/core/src/library-portability-review.ts";
import { readLibraryVersionDirectory } from "../packages/core/src/library-version-directory.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const FINGERPRINT = `sha256:${"a".repeat(64)}`;

const readByOrigin = (text, origin) =>
  readBelt(text, origin === "saved" ? "local" : "portable");

function skill(name = "site-check") {
  return {
    kind: "skill",
    name,
    repo: "github.com/example-org/sample-skills",
    path: `skills/${name}`,
    commit: COMMIT,
  };
}

function server(name, origin = {}) {
  return {
    kind: "tool",
    server: name,
    ...origin,
    tools: [{ name: `${name}_tool`, fingerprint: FINGERPRINT }],
  };
}

function beltDoc(name, version, items) {
  return {
    format_version: 1,
    name,
    version,
    items,
  };
}

function serialize(value, eol = "\n") {
  return `${JSON.stringify(value, null, 2).replace(/\n/g, eol)}${eol}`;
}

function createClock(startIso = "2026-12-30T12:00:00.000Z") {
  let ms = Date.parse(startIso);
  return () => {
    const value = new Date(ms);
    ms += 1000;
    return value;
  };
}

async function makeRoot(t) {
  const dir = await mkdtemp(join(tmpdir(), "portability-version-origin-"));
  const root = await realpath(dir);
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function snapshotFiles(root) {
  const names = (await readdir(root)).sort();
  const files = new Map();
  for (const name of names) {
    files.set(name, await readFile(join(root, name), "utf8"));
  }
  return { names, files };
}

function assertSnapshotUnchanged(before, after) {
  assert.deepEqual(after.names, before.names);
  for (const name of before.names) {
    assert.equal(after.files.get(name), before.files.get(name));
  }
}

function flattenDirectoryCopies(directory) {
  const byId = new Map();
  for (const nameGroup of directory.names) {
    for (const versionGroup of nameGroup.versions) {
      for (const copy of versionGroup.copies) {
        assert.equal(copy.name, nameGroup.name);
        assert.equal(copy.version, versionGroup.version);
        assert.equal(byId.has(copy.id), false);
        byId.set(copy.id, copy);
      }
    }
  }
  return byId;
}

function indexReviewById(review) {
  const byId = new Map();
  for (const entry of review.entries) {
    assert.equal(byId.has(entry.id), false);
    byId.set(entry.id, entry);
  }
  return byId;
}

function assertDirectoryMatchesReview(directory, review) {
  const dirById = flattenDirectoryCopies(directory);
  const reviewById = indexReviewById(review);

  assert.deepEqual([...dirById.keys()].sort(), [...reviewById.keys()].sort());
  for (const [id, copy] of dirById) {
    const reviewed = reviewById.get(id);
    assert.deepEqual(
      {
        id: reviewed.id,
        origin: reviewed.origin,
        name: reviewed.name,
        version: reviewed.version,
        storedAt: reviewed.storedAt,
      },
      copy,
    );
    const lookup = directory.find(copy.name, copy.version);
    assert.equal(lookup.status, "found");
    assert.ok(lookup.copies.some((item) => item.id === id));
  }

  for (const nameGroup of directory.names) {
    for (const versionGroup of nameGroup.versions) {
      const lookup = directory.find(nameGroup.name, versionGroup.version);
      assert.equal(lookup.status, "found");
      assert.equal(lookup.complete, directory.complete);
      assert.deepEqual(lookup.copies, versionGroup.copies);
      assert.deepEqual(lookup.problems, directory.problems);
    }
  }

  const savedIds = review.byOrigin.saved.map((entry) => entry.id).sort();
  const importedIds = review.byOrigin.imported.map((entry) => entry.id).sort();
  const dirSavedIds = [...dirById.values()]
    .filter((copy) => copy.origin === "saved")
    .map((copy) => copy.id)
    .sort();
  const dirImportedIds = [...dirById.values()]
    .filter((copy) => copy.origin === "imported")
    .map((copy) => copy.id)
    .sort();
  assert.deepEqual(savedIds, dirSavedIds);
  assert.deepEqual(importedIds, dirImportedIds);
}

function assertNoExportImplied(directory, review) {
  assert.equal("exportCleared" in directory, false);
  for (const copy of flattenDirectoryCopies(directory).values()) {
    assert.deepEqual(Object.keys(copy).sort(), [
      "id",
      "name",
      "origin",
      "storedAt",
      "version",
    ]);
  }
  assert.equal(review.exportCleared, false);
  assert.equal(review.notice, EXPORT_CLEARANCE_NOTICE);
  assert.match(review.notice, /does not clear a belt for export/i);
  for (const entry of review.entries) {
    assert.equal(entry.exportCleared, false);
  }
}

test("identifies which saved or imported copy needs portability repair by library identity without writing or clearing export", async (t) => {
  const root = await makeRoot(t);
  const now = createClock();
  const library = openBeltLibrary({ root, read: readByOrigin, now });

  // Repeated exact version across saved (missing server address) and imported (portable).
  const sharedSavedPut = await library.put(
    serialize(
      beltDoc("shared-belt", "1.0.0", [skill(), server("local-tools")]),
      "\r\n",
    ),
    "saved",
  );
  const sharedImportedPut = await library.put(
    serialize(
      beltDoc("shared-belt", "1.0.0", [
        skill(),
        server("remote-tools", { url: "https://tools.example.org/mcp" }),
      ]),
    ),
    "imported",
  );

  // Earlier saved version missing server address alongside a later imported version that fixes it.
  const repairSavedV1Put = await library.put(
    serialize(
      beltDoc("repair-belt", "1.0.0", [
        skill("repair-check"),
        server("fix-tools"),
      ]),
    ),
    "saved",
  );
  const repairImportedV2Put = await library.put(
    serialize(
      beltDoc("repair-belt", "1.1.0", [
        skill("repair-check"),
        server("fix-tools", { url: "https://tools.example.org/fix-tools" }),
      ]),
    ),
    "imported",
  );

  assert.equal(sharedSavedPut.status, "stored");
  assert.equal(sharedImportedPut.status, "stored");
  assert.equal(repairSavedV1Put.status, "stored");
  assert.equal(repairImportedV2Put.status, "stored");

  const before = await snapshotFiles(root);
  const directory = await readLibraryVersionDirectory(library);
  const afterDirectory = await snapshotFiles(root);
  const review = await reviewLibraryPortability(library);
  const afterReview = await snapshotFiles(root);

  assertSnapshotUnchanged(before, afterDirectory);
  assertSnapshotUnchanged(before, afterReview);
  assertNoExportImplied(directory, review);
  assert.equal(directory.complete, true);
  assert.deepEqual(directory.problems, { unreadable: [], rejected: [] });
  assert.equal(review.ok, false);
  assert.equal(review.listError, undefined);
  assert.deepEqual(review.unreadable, []);
  assert.deepEqual(review.summary, {
    total: 4,
    formatPortable: 2,
    needsEditing: 2,
    saved: 2,
    imported: 2,
    unreadable: 0,
    listingFailed: false,
  });

  assertDirectoryMatchesReview(directory, review);

  // Repeated exact version shared-belt@1.0.0 maps each copy identity to its own portability outcome.
  const sharedLookup = directory.find("shared-belt", "1.0.0");
  assert.equal(sharedLookup.status, "found");
  assert.deepEqual(
    sharedLookup.copies.map((copy) => [copy.origin, copy.id]),
    [
      ["imported", sharedImportedPut.entry.id],
      ["saved", sharedSavedPut.entry.id],
    ],
  );

  const reviewById = indexReviewById(review);
  const sharedSavedReview = reviewById.get(sharedSavedPut.entry.id);
  const sharedImportedReview = reviewById.get(sharedImportedPut.entry.id);
  assert.equal(sharedSavedReview.needsEditing, true);
  assert.equal(sharedSavedReview.formatPortable, false);
  assert.deepEqual(sharedSavedReview.sharedProblems, []);
  assert.deepEqual(sharedSavedReview.localOnlyProblems, []);
  assert.deepEqual(sharedSavedReview.portableOnlyProblems, [
    {
      line: 13,
      field: "items[1]",
      message: "Portable tool servers require an origin.",
      fix: "Add exactly one package or URL origin.",
    },
  ]);
  assert.equal(sharedImportedReview.formatPortable, true);
  assert.equal(sharedImportedReview.needsEditing, false);
  assert.deepEqual(sharedImportedReview.sharedProblems, []);
  assert.deepEqual(sharedImportedReview.localOnlyProblems, []);
  assert.deepEqual(sharedImportedReview.portableOnlyProblems, []);

  // repair-belt groups 1.0.0 (saved, needs repair) separately from 1.1.0 (imported, fixed).
  const repairV1 = directory.find("repair-belt", "1.0.0");
  const repairV2 = directory.find("repair-belt", "1.1.0");
  assert.deepEqual(
    repairV1.copies.map((copy) => copy.id),
    [repairSavedV1Put.entry.id],
  );
  assert.deepEqual(
    repairV2.copies.map((copy) => copy.id),
    [repairImportedV2Put.entry.id],
  );
  assert.equal(reviewById.get(repairSavedV1Put.entry.id).needsEditing, true);
  assert.equal(
    reviewById.get(repairImportedV2Put.entry.id).formatPortable,
    true,
  );

  // Upgrading the saved repair-belt to 1.1.0 fixes its missing server address and merges version groups.
  const upgraded = await library.replaceIfUnchanged(
    repairSavedV1Put.entry.id,
    repairSavedV1Put.entry.text,
    serialize(
      beltDoc("repair-belt", "1.1.0", [
        skill("repair-check"),
        server("fix-tools", { package: "npm:@example-org/fix-tools@1.1.0" }),
      ]),
    ),
    "saved",
  );
  assert.equal(upgraded.status, "stored");

  const reopened = openBeltLibrary({ root, read: readByOrigin, now });
  const beforeReopen = await snapshotFiles(root);
  const directoryAfterUpgrade = await readLibraryVersionDirectory(reopened);
  const reviewAfterUpgrade = await reviewLibraryPortability(reopened);
  assertSnapshotUnchanged(beforeReopen, await snapshotFiles(root));
  assertNoExportImplied(directoryAfterUpgrade, reviewAfterUpgrade);
  assertDirectoryMatchesReview(directoryAfterUpgrade, reviewAfterUpgrade);

  assert.equal(
    directoryAfterUpgrade.find("repair-belt", "1.0.0").status,
    "absent",
  );
  assert.deepEqual(
    directoryAfterUpgrade
      .find("repair-belt", "1.1.0")
      .copies.map((copy) => [copy.origin, copy.id]),
    [
      ["imported", repairImportedV2Put.entry.id],
      ["saved", repairSavedV1Put.entry.id],
    ],
  );
  assert.deepEqual(reviewAfterUpgrade.summary, {
    total: 4,
    formatPortable: 3,
    needsEditing: 1,
    saved: 2,
    imported: 2,
    unreadable: 0,
    listingFailed: false,
  });
});

test("keeps readable siblings, detailed problems, and version groups consistent when one record becomes unreadable and is restored with a different portability outcome", async (t) => {
  const root = await makeRoot(t);
  const now = createClock("2026-12-30T13:00:00.000Z");
  const writer = openBeltLibrary({ root, read: readByOrigin, now });

  const sharedSavedPut = await writer.put(
    serialize(
      beltDoc("shared-belt", "1.0.0", [skill(), server("local-tools")]),
    ),
    "saved",
  );
  const sharedImportedPut = await writer.put(
    serialize(
      beltDoc("shared-belt", "1.0.0", [
        skill(),
        server("remote-tools", { url: "https://tools.example.org/mcp" }),
      ]),
    ),
    "imported",
  );
  const siblingSavedPut = await writer.put(
    serialize(
      beltDoc("sibling-belt", "2.0.0", [
        skill("sibling-check"),
        server("sibling-tools", {
          package: "npm:@example-org/sibling-tools@2.0.0",
        }),
      ]),
    ),
    "saved",
  );

  assert.equal(sharedSavedPut.status, "stored");
  assert.equal(sharedImportedPut.status, "stored");
  assert.equal(siblingSavedPut.status, "stored");

  const targetFile = `${sharedSavedPut.entry.id}.json`;
  const targetPath = join(root, targetFile);
  const originalRecord = JSON.parse(await readFile(targetPath, "utf8"));

  // Corrupt the saved copy of shared-belt@1.0.0 so it becomes unreadable.
  await writeFile(targetPath, "{not valid json");

  const reopenedUnreadable = openBeltLibrary({ root, read: readByOrigin, now });
  const beforeUnreadable = await snapshotFiles(root);
  const dirUnreadable = await readLibraryVersionDirectory(reopenedUnreadable);
  const reviewUnreadable = await reviewLibraryPortability(reopenedUnreadable);
  assertSnapshotUnchanged(beforeUnreadable, await snapshotFiles(root));
  assertNoExportImplied(dirUnreadable, reviewUnreadable);
  assertDirectoryMatchesReview(dirUnreadable, reviewUnreadable);

  assert.equal(dirUnreadable.complete, false);
  assert.deepEqual(dirUnreadable.problems, {
    unreadable: [{ file: targetFile }],
    rejected: [],
  });
  assert.equal(reviewUnreadable.ok, false);
  assert.deepEqual(reviewUnreadable.unreadable, [targetFile]);
  assert.deepEqual(reviewUnreadable.summary, {
    total: 2,
    formatPortable: 2,
    needsEditing: 0,
    saved: 1,
    imported: 1,
    unreadable: 1,
    listingFailed: false,
  });

  // Readable sibling copy of shared-belt@1.0.0 and sibling-belt@2.0.0 stay intact.
  const sharedWhileBroken = dirUnreadable.find("shared-belt", "1.0.0");
  assert.equal(sharedWhileBroken.status, "found");
  assert.equal(sharedWhileBroken.complete, false);
  assert.deepEqual(
    sharedWhileBroken.copies.map((copy) => copy.id),
    [sharedImportedPut.entry.id],
  );
  assert.deepEqual(sharedWhileBroken.problems.unreadable, [
    { file: targetFile },
  ]);
  assert.equal(dirUnreadable.find("shared-belt", "9.9.9").status, "incomplete");
  assert.deepEqual(
    dirUnreadable.find("sibling-belt", "2.0.0").copies.map((copy) => copy.id),
    [siblingSavedPut.entry.id],
  );

  // Restore the same record identity with a fixed server address (different portability outcome).
  const fixedText = serialize(
    beltDoc("shared-belt", "1.0.0", [
      skill(),
      server("local-tools", { url: "https://tools.example.org/local-tools" }),
    ]),
  );
  await writeFile(
    targetPath,
    JSON.stringify({
      ...originalRecord,
      text: fixedText,
    }),
  );

  const reopenedRestored = openBeltLibrary({ root, read: readByOrigin, now });
  const beforeRestored = await snapshotFiles(root);
  const dirRestored = await readLibraryVersionDirectory(reopenedRestored);
  const reviewRestored = await reviewLibraryPortability(reopenedRestored);
  assertSnapshotUnchanged(beforeRestored, await snapshotFiles(root));
  assertNoExportImplied(dirRestored, reviewRestored);
  assertDirectoryMatchesReview(dirRestored, reviewRestored);

  assert.equal(dirRestored.complete, true);
  assert.deepEqual(dirRestored.problems, { unreadable: [], rejected: [] });
  assert.equal(reviewRestored.ok, true);
  assert.deepEqual(reviewRestored.unreadable, []);
  assert.deepEqual(reviewRestored.summary, {
    total: 3,
    formatPortable: 3,
    needsEditing: 0,
    saved: 2,
    imported: 1,
    unreadable: 0,
    listingFailed: false,
  });

  const restoredLookup = dirRestored.find("shared-belt", "1.0.0");
  assert.equal(restoredLookup.status, "found");
  assert.equal(restoredLookup.complete, true);
  assert.deepEqual(
    restoredLookup.copies.map((copy) => [copy.origin, copy.id]),
    [
      ["imported", sharedImportedPut.entry.id],
      ["saved", sharedSavedPut.entry.id],
    ],
  );

  const restoredReview = indexReviewById(reviewRestored).get(
    sharedSavedPut.entry.id,
  );
  assert.equal(restoredReview.formatPortable, true);
  assert.equal(restoredReview.needsEditing, false);
  assert.equal(restoredReview.exportCleared, false);
  assert.deepEqual(restoredReview.sharedProblems, []);
  assert.deepEqual(restoredReview.localOnlyProblems, []);
  assert.deepEqual(restoredReview.portableOnlyProblems, []);
});

test("reports a rejected imported record with detailed problems without disturbing readable siblings across reopen", async (t) => {
  const root = await makeRoot(t);
  const now = createClock("2026-12-30T14:00:00.000Z");
  const writer = openBeltLibrary({ root, read: readByOrigin, now });

  const savedPut = await writer.put(
    serialize(beltDoc("pair-belt", "1.0.0", [skill(), server("local-tools")])),
    "saved",
  );
  const importedPut = await writer.put(
    serialize(
      beltDoc("pair-belt", "1.0.0", [
        skill(),
        server("remote-tools", { url: "https://tools.example.org/mcp" }),
      ]),
    ),
    "imported",
  );
  assert.equal(savedPut.status, "stored");
  assert.equal(importedPut.status, "stored");

  const importedFile = `${importedPut.entry.id}.json`;
  const importedPath = join(root, importedFile);
  const originalImported = JSON.parse(await readFile(importedPath, "utf8"));
  await writeFile(
    importedPath,
    JSON.stringify({
      ...originalImported,
      text: serialize(
        beltDoc("pair-belt", "1.0.0", [skill(), server("remote-tools")]),
      ),
    }),
  );

  const reopened = openBeltLibrary({ root, read: readByOrigin, now });
  const before = await snapshotFiles(root);
  const directory = await readLibraryVersionDirectory(reopened);
  const review = await reviewLibraryPortability(reopened);
  assertSnapshotUnchanged(before, await snapshotFiles(root));
  assertNoExportImplied(directory, review);
  assertDirectoryMatchesReview(directory, review);

  assert.equal(directory.complete, false);
  assert.deepEqual(directory.problems.unreadable, []);
  assert.equal(directory.problems.rejected.length, 1);
  assert.equal(directory.problems.rejected[0].file, importedFile);
  assert.equal(directory.problems.rejected[0].origin, "imported");
  assert.equal(directory.problems.rejected[0].problems.length, 1);
  assert.equal(
    directory.problems.rejected[0].problems[0].message,
    "Portable tool servers require an origin.",
  );

  assert.equal(review.ok, false);
  assert.deepEqual(review.unreadable, [importedFile]);
  assert.deepEqual(review.summary, {
    total: 1,
    formatPortable: 0,
    needsEditing: 1,
    saved: 1,
    imported: 0,
    unreadable: 1,
    listingFailed: false,
  });

  const siblingLookup = directory.find("pair-belt", "1.0.0");
  assert.equal(siblingLookup.status, "found");
  assert.equal(siblingLookup.complete, false);
  assert.deepEqual(
    siblingLookup.copies.map((copy) => copy.id),
    [savedPut.entry.id],
  );
  assert.equal(siblingLookup.problems.rejected.length, 1);
  assert.equal(
    indexReviewById(review).get(savedPut.entry.id).needsEditing,
    true,
  );
});
