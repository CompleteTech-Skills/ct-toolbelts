import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { compareLibraryOriginMetadataDelta } from "../packages/core/src/library-origin-metadata-delta.ts";
import { createLibraryOriginVersionHistory } from "../packages/core/src/library-origin-version-history.ts";

const NAME = "metadata-gap-belt";
const VERSION = "1.0.0";
const STAMP = "2026-12-30T12:00:00.000Z";
const REPO = "github.com/example/skills";
const SKILL_PATH = "skills/one";
const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const SKILL_LOCATION = JSON.stringify([REPO, SKILL_PATH]);

function makeBelt({ license, tasks, commit, prefix = "", eol = "\n" }) {
  const lines = [
    ...(prefix ? [prefix] : []),
    "format_version: 1",
    `name: ${NAME}`,
    `version: ${VERSION}`,
    "description: Check a local site",
    `license: ${license}`,
    "category: testing-and-quality",
    "tasks:",
    ...tasks.map((task) => `  - ${task}`),
    "items:",
    "  - kind: skill",
    "    name: site-check",
    `    repo: ${REPO}`,
    `    path: ${SKILL_PATH}`,
    `    commit: ${commit}`,
  ];
  return lines.join(eol) + eol;
}

const readForOrigin = (text, origin) =>
  readBelt(text, origin === "saved" ? "local" : "portable");

async function tempRoot(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "metadata-gap-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function entryByOrigin(listing, origin) {
  return listing.entries.find((entry) => entry.origin === origin);
}

test("tracks imported metadata edits during saved unreadable interval and distinguishes matching metadata from equal pins", async (t) => {
  const root = await tempRoot(t);
  let failSavedRead = false;
  let savedId = "";

  const library = openBeltLibrary({
    root,
    read: readForOrigin,
    now: () => new Date(STAMP),
    fs: {
      async readFile(path, encoding) {
        if (failSavedRead && savedId && path.endsWith(`${savedId}.json`)) {
          const error = new Error("temporary read failure");
          error.code = "EIO";
          throw error;
        }
        return readFile(path, encoding);
      },
    },
  });

  const initialTasks = ["check links", "verify headers"];
  const updatedTasks = ["check links", "audit contrast"];
  const initialSavedText = makeBelt({
    license: "MIT",
    tasks: initialTasks,
    commit: COMMIT_A,
  });
  const initialImportedText = makeBelt({
    license: "MIT",
    tasks: initialTasks,
    commit: COMMIT_A,
    eol: "\r\n",
  });

  const savedPut = await library.put(initialSavedText, "saved");
  const importedPut = await library.put(initialImportedText, "imported");
  assert.equal(savedPut.status, "stored");
  assert.equal(importedPut.status, "stored");
  savedId = savedPut.entry.id;
  const importedId = importedPut.entry.id;
  assert.notEqual(savedId, importedId);

  const history = createLibraryOriginVersionHistory();
  const baseline = await library.list();
  assert.deepEqual(baseline.unreadable, []);
  const baselineSaved = entryByOrigin(baseline, "saved");
  const baselineImported = entryByOrigin(baseline, "imported");
  assert.ok(baselineSaved);
  assert.ok(baselineImported);

  assert.deepEqual(history.observe(baseline), {
    additions: [],
    removals: [],
    versionChanges: [],
    textEdits: [],
    unresolved: [],
  });

  const baselineDelta = compareLibraryOriginMetadataDelta(
    baselineSaved,
    baselineImported,
  );
  assert.equal(baselineDelta.status, "same");
  assert.deepEqual(baselineDelta.differences, []);
  assert.deepEqual(baselineDelta.ambiguousSkills, []);
  assert.deepEqual(baselineDelta.readable, { saved: true, imported: true });

  // While saved cannot be read, imported changes its tasks and license without changing version.
  const updatedImportedText = makeBelt({
    license: "CC-BY-4.0",
    tasks: updatedTasks,
    commit: COMMIT_A,
  });
  const importedUpdate = await library.replaceIfUnchanged(
    importedId,
    initialImportedText,
    updatedImportedText,
    "imported",
  );
  assert.equal(importedUpdate.status, "stored");

  failSavedRead = true;
  const gapListing = await library.list();
  assert.equal(entryByOrigin(gapListing, "saved"), undefined);
  assert.deepEqual(gapListing.unreadable, [`${savedId}.json`]);
  const gapImported = entryByOrigin(gapListing, "imported");
  assert.ok(gapImported);

  const gapChange = history.observe(gapListing);
  assert.deepEqual(gapChange, {
    additions: [],
    removals: [],
    versionChanges: [],
    textEdits: [
      {
        id: importedId,
        origin: "imported",
        name: NAME,
        version: VERSION,
      },
    ],
    unresolved: [savedId],
  });

  // Supported during the gap: comparing the last readable saved snapshot with current imported.
  const gapCrossDelta = compareLibraryOriginMetadataDelta(
    baselineSaved,
    gapImported,
  );
  assert.equal(gapCrossDelta.status, "different");
  assert.deepEqual(gapCrossDelta.readable, { saved: true, imported: true });
  assert.deepEqual(gapCrossDelta.ambiguousSkills, []);
  const gapByField = new Map(
    gapCrossDelta.differences.map((entry) => [entry.field, entry]),
  );
  assert.equal(gapByField.size, 2);
  assert.deepEqual(gapByField.get("license"), {
    field: "license",
    kind: "changed",
    savedPresent: true,
    importedPresent: true,
    saved: "MIT",
    imported: "CC-BY-4.0",
  });
  assert.deepEqual(gapByField.get("tasks"), {
    field: "tasks",
    kind: "changed",
    savedPresent: true,
    importedPresent: true,
    saved: initialTasks,
    imported: updatedTasks,
    added: ["audit contrast"],
    removed: ["verify headers"],
  });

  // Supported during the gap: comparing baseline imported with current imported attributes the change to imported.
  const importedSelfDelta = compareLibraryOriginMetadataDelta(
    baselineImported,
    gapImported,
  );
  assert.equal(importedSelfDelta.status, "different");
  assert.deepEqual(
    importedSelfDelta.differences.map((entry) => entry.field).sort(),
    ["license", "tasks"],
  );

  // Unsupported during the gap: comparing an unreadable saved snapshot refuses to choose a winner.
  const unreadableDelta = compareLibraryOriginMetadataDelta(
    { ...baselineSaved, text: "not: [valid" },
    gapImported,
  );
  assert.equal(unreadableDelta.status, "unreadable");
  assert.deepEqual(unreadableDelta.readable, { saved: false, imported: true });
  assert.equal(unreadableDelta.problems.saved.length > 0, true);
  assert.deepEqual(unreadableDelta.problems.imported, []);
  assert.deepEqual(unreadableDelta.differences, []);
  assert.deepEqual(unreadableDelta.ambiguousSkills, []);

  // Restore saved with matching metadata (license and tasks) but a different skill item pin.
  failSavedRead = false;
  const restoredSavedText = makeBelt({
    license: "CC-BY-4.0",
    tasks: updatedTasks,
    commit: COMMIT_B,
  });
  const savedRestore = await library.replaceIfUnchanged(
    savedId,
    initialSavedText,
    restoredSavedText,
    "saved",
  );
  assert.equal(savedRestore.status, "stored");

  const restoredListing = await library.list();
  assert.deepEqual(restoredListing.unreadable, []);
  const restoredSaved = entryByOrigin(restoredListing, "saved");
  const restoredImported = entryByOrigin(restoredListing, "imported");
  assert.ok(restoredSaved);
  assert.ok(restoredImported);

  const restoredChange = history.observe(restoredListing);
  assert.deepEqual(restoredChange, {
    additions: [],
    removals: [],
    versionChanges: [],
    textEdits: [
      {
        id: savedId,
        origin: "saved",
        name: NAME,
        version: VERSION,
      },
    ],
    unresolved: [],
  });

  // Metadata fields have converged (zero metadata differences), but belt contents differ by pin.
  const restoredDelta = compareLibraryOriginMetadataDelta(
    restoredSaved,
    restoredImported,
  );
  assert.equal(restoredDelta.status, "ambiguous");
  assert.deepEqual(restoredDelta.readable, { saved: true, imported: true });
  assert.deepEqual(restoredDelta.differences, []);
  assert.deepEqual(restoredDelta.ambiguousSkills, [SKILL_LOCATION]);
  assert.notEqual(restoredSaved.text, restoredImported.text);

  // Aligning the pin makes both metadata and item pins converge, even when raw YAML formatting differs.
  const alignedSavedText = makeBelt({
    license: "CC-BY-4.0",
    tasks: updatedTasks,
    commit: COMMIT_A,
    prefix: "# restored local copy",
  });
  const savedAlign = await library.replaceIfUnchanged(
    savedId,
    restoredSavedText,
    alignedSavedText,
    "saved",
  );
  assert.equal(savedAlign.status, "stored");

  const alignedListing = await library.list();
  const alignedSaved = entryByOrigin(alignedListing, "saved");
  const alignedImported = entryByOrigin(alignedListing, "imported");
  assert.ok(alignedSaved);
  assert.ok(alignedImported);

  const alignedChange = history.observe(alignedListing);
  assert.deepEqual(alignedChange.textEdits, [
    {
      id: savedId,
      origin: "saved",
      name: NAME,
      version: VERSION,
    },
  ]);
  assert.deepEqual(alignedChange.unresolved, []);

  const alignedDelta = compareLibraryOriginMetadataDelta(
    alignedSaved,
    alignedImported,
  );
  assert.equal(alignedDelta.status, "same");
  assert.deepEqual(alignedDelta.differences, []);
  assert.deepEqual(alignedDelta.ambiguousSkills, []);
  assert.notEqual(alignedSaved.text, alignedImported.text);
});

test("treats a true deletion of the saved copy as a removal rather than an unreadable interval", async (t) => {
  const root = await tempRoot(t);
  const library = openBeltLibrary({
    root,
    read: readForOrigin,
    now: () => new Date(STAMP),
  });

  const savedText = makeBelt({
    license: "MIT",
    tasks: ["check links"],
    commit: COMMIT_A,
  });
  const importedText = makeBelt({
    license: "MIT",
    tasks: ["check links"],
    commit: COMMIT_A,
  });

  const savedPut = await library.put(savedText, "saved");
  const importedPut = await library.put(importedText, "imported");
  assert.equal(savedPut.status, "stored");
  assert.equal(importedPut.status, "stored");
  const savedId = savedPut.entry.id;
  const importedId = importedPut.entry.id;

  const history = createLibraryOriginVersionHistory();
  const baseline = await library.list();
  history.observe(baseline);

  // Delete the saved file outright; no unreadable entry is reported.
  await rm(join(root, `${savedId}.json`), { force: true });
  const deletedListing = await library.list();
  assert.deepEqual(deletedListing.unreadable, []);
  assert.equal(entryByOrigin(deletedListing, "saved"), undefined);
  assert.equal(entryByOrigin(deletedListing, "imported")?.id, importedId);

  const deletionChange = history.observe(deletedListing);
  assert.deepEqual(deletionChange, {
    additions: [],
    removals: [
      {
        id: savedId,
        origin: "saved",
        name: NAME,
        version: VERSION,
      },
    ],
    versionChanges: [],
    textEdits: [],
    unresolved: [],
  });

  // Re-adding the saved copy after a true deletion is reported as an addition, not a text edit.
  const readdedText = makeBelt({
    license: "CC-BY-4.0",
    tasks: ["check links", "audit contrast"],
    commit: COMMIT_B,
  });
  const readdedPut = await library.put(readdedText, "saved");
  assert.equal(readdedPut.status, "stored");

  const readdedListing = await library.list();
  const readdedChange = history.observe(readdedListing);
  assert.deepEqual(readdedChange, {
    additions: [
      {
        id: savedId,
        origin: "saved",
        name: NAME,
        version: VERSION,
      },
    ],
    removals: [],
    versionChanges: [],
    textEdits: [],
    unresolved: [],
  });
});
