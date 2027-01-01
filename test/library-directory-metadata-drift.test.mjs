import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { compareLibraryOriginMetadataDelta } from "../packages/core/src/library-origin-metadata-delta.ts";
import { readLibraryVersionDirectory } from "../packages/core/src/library-version-directory.ts";

const BELT_NAME = "shared-belt";
const SKILL_REPO = "github.com/example-org/sample-skills";
const SKILL_PATH = "skills/sample-skill";
const SKILL_COMMIT = "0123456789abcdef0123456789abcdef01234567";
const SKILL_KEY = JSON.stringify([SKILL_REPO, SKILL_PATH, SKILL_COMMIT]);
const FOUND_ON_FIELD = `skills[${SKILL_KEY}].found_on`;

const readByOrigin = (text, origin) =>
  readBelt(text, origin === "saved" ? "local" : "portable");

function beltYaml({
  version,
  description = "Shared description",
  license = "CC-BY-4.0",
  category = "testing-and-quality",
  tasks,
  foundOn,
  prefix = "",
  eol = "\n",
}) {
  const lines = [
    ...(prefix ? [prefix] : []),
    "format_version: 1",
    `name: ${BELT_NAME}`,
    `version: ${version}`,
    `description: ${JSON.stringify(description)}`,
    `license: ${license}`,
    "tasks:",
    ...tasks.map((task) => `  - ${JSON.stringify(task)}`),
    `category: ${category}`,
    "items:",
    "  - kind: skill",
    "    name: sample-skill",
    `    repo: ${SKILL_REPO}`,
    `    path: ${SKILL_PATH}`,
    `    commit: ${SKILL_COMMIT}`,
    "    found_on:",
    ...foundOn.map((site) => `      - ${site}`),
    "",
  ];
  return lines.join(eol);
}

function createClock(startIso) {
  let ms = Date.parse(startIso);
  return () => {
    const value = new Date(ms);
    ms += 1000;
    return value;
  };
}

async function makeRoot(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "library-directory-metadata-drift-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function snapshotFiles(root) {
  const names = (await readdir(root)).sort();
  const files = [];
  for (const name of names) {
    files.push([name, await readFile(join(root, name), "utf8")]);
  }
  return files;
}

async function readCopiesByOrigin(library, copies) {
  const byOrigin = new Map();
  for (const copy of copies) {
    const entry = await library.get(copy.id);
    assert.ok(entry, `expected direct read for ${copy.origin} copy ${copy.id}`);
    assert.equal(entry.id, copy.id);
    assert.equal(entry.origin, copy.origin);
    assert.equal(entry.storedAt, copy.storedAt);
    assert.equal(entry.name, copy.name);
    assert.equal(entry.version, copy.version);
    assert.equal(byOrigin.has(copy.origin), false);
    byOrigin.set(copy.origin, entry);
  }
  return byOrigin;
}

test("reopens library across version drift and version restore without carrying earlier metadata differences forward", async (t) => {
  const root = await makeRoot(t);
  const now = createClock("2026-12-30T12:00:00.000Z");
  const open = () => openBeltLibrary({ root, read: readByOrigin, now });

  const savedInitialText = beltYaml({
    version: "1.0.0",
    tasks: ["check links", "audit accessibility"],
    foundOn: ["skills.sh", "catalog.example"],
  });
  const importedText = beltYaml({
    version: "1.0.0",
    tasks: ["audit accessibility", "check links"],
    foundOn: ["catalog.example", "registry.example"],
  });
  const savedRevisionText = beltYaml({
    version: "2.0.0",
    description: "Intermediate v2 saved description",
    license: "MIT",
    category: "documentation",
    tasks: ["publish site"],
    foundOn: ["archive.example"],
  });
  const savedRestoredText = beltYaml({
    version: "1.0.0",
    description: "Restored v1 saved description",
    license: "CC-BY-4.0",
    category: "testing-and-quality",
    tasks: ["audit accessibility", "check links"],
    foundOn: ["catalog.example", "registry.example"],
  });

  // 1. Store both copies sharing exact name, version, and pins.
  const writer = open();
  const savedPut = await writer.put(savedInitialText, "saved");
  const importedPut = await writer.put(importedText, "imported");
  assert.equal(savedPut.status, "stored");
  assert.equal(importedPut.status, "stored");

  // 2. Reopen and capture the initial version directory and direct-read snapshots.
  const reopenedInitial = open();
  const initialFiles = await snapshotFiles(root);
  const initialDirectory = await readLibraryVersionDirectory(reopenedInitial);
  assert.equal(initialDirectory.complete, true);
  assert.deepEqual(initialDirectory.problems, { unreadable: [], rejected: [] });

  const initialLookup = initialDirectory.find(BELT_NAME, "1.0.0");
  assert.equal(initialLookup.status, "found");
  assert.deepEqual(
    initialLookup.copies.map((copy) => copy.origin),
    ["imported", "saved"],
  );

  const initialByOrigin = await readCopiesByOrigin(
    reopenedInitial,
    initialLookup.copies,
  );
  const retainedSaved = structuredClone(initialByOrigin.get("saved"));
  const retainedImported = structuredClone(initialByOrigin.get("imported"));

  const initialDelta = compareLibraryOriginMetadataDelta(
    initialByOrigin.get("saved"),
    initialByOrigin.get("imported"),
  );
  assert.equal(initialDelta.status, "different");
  assert.deepEqual(initialDelta.ambiguousSkills, []);
  assert.deepEqual(
    initialDelta.differences.map((entry) => [entry.field, entry.kind]),
    [
      ["tasks", "reordered"],
      [FOUND_ON_FIELD, "changed"],
    ],
  );
  const initialFoundOn = initialDelta.differences.find(
    (entry) => entry.field === FOUND_ON_FIELD,
  );
  assert.deepEqual(initialFoundOn.removed, ["skills.sh"]);
  assert.deepEqual(initialFoundOn.added, ["registry.example"]);
  assert.deepEqual(initialByOrigin.get("saved"), retainedSaved);
  assert.deepEqual(initialByOrigin.get("imported"), retainedImported);
  assert.deepEqual(await snapshotFiles(root), initialFiles);

  // 3. Replace only the saved copy with a revision whose version changes to 2.0.0.
  const revReplace = await reopenedInitial.replaceIfUnchanged(
    savedPut.entry.id,
    savedInitialText,
    savedRevisionText,
    "saved",
  );
  assert.equal(revReplace.status, "stored");

  const reopenedMid = open();
  const midFiles = await snapshotFiles(root);
  const midDirectory = await readLibraryVersionDirectory(reopenedMid);
  assert.equal(midDirectory.complete, true);

  const midV1 = midDirectory.find(BELT_NAME, "1.0.0");
  const midV2 = midDirectory.find(BELT_NAME, "2.0.0");
  assert.equal(midV1.status, "found");
  assert.equal(midV2.status, "found");
  assert.deepEqual(
    midV1.copies.map((copy) => copy.origin),
    ["imported"],
  );
  assert.deepEqual(
    midV2.copies.map((copy) => copy.origin),
    ["saved"],
  );

  const midImported = (await readCopiesByOrigin(reopenedMid, midV1.copies)).get(
    "imported",
  );
  const midSaved = (await readCopiesByOrigin(reopenedMid, midV2.copies)).get(
    "saved",
  );
  assert.equal(midImported.storedAt, importedPut.entry.storedAt);
  assert.equal(midSaved.storedAt, revReplace.entry.storedAt);

  const midDelta = compareLibraryOriginMetadataDelta(midSaved, midImported);
  assert.equal(midDelta.status, "different");
  const midFields = new Set(midDelta.differences.map((entry) => entry.field));
  assert.equal(midFields.has("description"), true);
  assert.equal(midFields.has("license"), true);
  assert.equal(midFields.has("category"), true);
  assert.equal(midFields.has("tasks"), true);
  assert.equal(midFields.has(FOUND_ON_FIELD), true);
  assert.deepEqual(await snapshotFiles(root), midFiles);

  // 4. Restore the original version on the saved copy with different metadata.
  const restoreReplace = await reopenedMid.replaceIfUnchanged(
    savedPut.entry.id,
    savedRevisionText,
    savedRestoredText,
    "saved",
  );
  assert.equal(restoreReplace.status, "stored");

  // 5. Reopen and verify fresh directory entries match direct reads with no stale drift.
  const reopenedFinal = open();
  const finalFiles = await snapshotFiles(root);
  const finalDirectory = await readLibraryVersionDirectory(reopenedFinal);
  assert.equal(finalDirectory.complete, true);
  assert.deepEqual(finalDirectory.problems, { unreadable: [], rejected: [] });
  assert.equal(finalDirectory.find(BELT_NAME, "2.0.0").status, "absent");

  const finalLookup = finalDirectory.find(BELT_NAME, "1.0.0");
  assert.equal(finalLookup.status, "found");
  assert.deepEqual(
    finalLookup.copies.map((copy) => copy.origin),
    ["imported", "saved"],
  );

  const finalByOrigin = await readCopiesByOrigin(
    reopenedFinal,
    finalLookup.copies,
  );
  const finalSaved = finalByOrigin.get("saved");
  const finalImported = finalByOrigin.get("imported");
  const finalSavedBefore = structuredClone(finalSaved);
  const finalImportedBefore = structuredClone(finalImported);

  assert.equal(finalImported.storedAt, importedPut.entry.storedAt);
  assert.equal(finalSaved.storedAt, restoreReplace.entry.storedAt);
  assert.notEqual(finalSaved.storedAt, retainedSaved.storedAt);
  assert.notEqual(finalSaved.storedAt, revReplace.entry.storedAt);

  const finalDelta = compareLibraryOriginMetadataDelta(
    finalSaved,
    finalImported,
  );
  assert.equal(finalDelta.status, "different");
  assert.deepEqual(finalDelta.ambiguousSkills, []);
  assert.deepEqual(finalDelta.differences, [
    {
      field: "description",
      kind: "changed",
      savedPresent: true,
      importedPresent: true,
      saved: "Restored v1 saved description",
      imported: "Shared description",
    },
  ]);

  // 6. Retained old snapshot still reflects the pre-drift state and original comparison.
  const oldSnapshotV1 = initialDirectory.find(BELT_NAME, "1.0.0");
  assert.equal(oldSnapshotV1.status, "found");
  assert.equal(
    oldSnapshotV1.copies.find((copy) => copy.origin === "saved").storedAt,
    retainedSaved.storedAt,
  );
  assert.equal(initialDirectory.find(BELT_NAME, "2.0.0").status, "absent");

  const retainedVsFinalDelta = compareLibraryOriginMetadataDelta(
    retainedSaved,
    finalImported,
  );
  assert.equal(retainedVsFinalDelta.status, "different");
  assert.deepEqual(
    retainedVsFinalDelta.differences.map((entry) => [entry.field, entry.kind]),
    [
      ["tasks", "reordered"],
      [FOUND_ON_FIELD, "changed"],
    ],
  );

  // 7. Reads and comparisons leave both documents and all library files unchanged.
  assert.deepEqual(finalSaved, finalSavedBefore);
  assert.deepEqual(finalImported, finalImportedBefore);
  assert.deepEqual(finalImported, retainedImported);
  assert.deepEqual(await snapshotFiles(root), finalFiles);
});

test("clears drift to same when restored imported copy matches metadata with different formatting and rejects stale replace", async (t) => {
  const root = await makeRoot(t);
  const now = createClock("2026-12-30T13:00:00.000Z");
  const open = () => openBeltLibrary({ root, read: readByOrigin, now });

  const savedText = beltYaml({
    version: "1.0.0",
    tasks: ["check links", "audit accessibility"],
    foundOn: ["skills.sh", "catalog.example"],
  });
  const importedInitialText = beltYaml({
    version: "1.0.0",
    tasks: ["audit accessibility", "check links"],
    foundOn: ["catalog.example", "skills.sh"],
  });
  const importedRevisionText = beltYaml({
    version: "1.1.0",
    description: "Temporary imported revision",
    tasks: ["check links"],
    foundOn: ["other.example"],
  });
  const importedRestoredText = beltYaml({
    version: "1.0.0",
    tasks: ["check links", "audit accessibility"],
    foundOn: ["skills.sh", "catalog.example"],
    prefix: "# restored imported copy",
    eol: "\r\n",
  });

  const library = open();
  const savedPut = await library.put(savedText, "saved");
  const importedPut = await library.put(importedInitialText, "imported");
  assert.equal(savedPut.status, "stored");
  assert.equal(importedPut.status, "stored");

  const initialDirectory = await readLibraryVersionDirectory(open());
  const initialImported = (
    await readCopiesByOrigin(
      open(),
      initialDirectory.find(BELT_NAME, "1.0.0").copies,
    )
  ).get("imported");

  const bumped = await library.replaceIfUnchanged(
    importedPut.entry.id,
    importedInitialText,
    importedRevisionText,
    "imported",
  );
  assert.equal(bumped.status, "stored");

  // Stale replace using the retained pre-drift text fails without modifying files.
  const beforeStale = await snapshotFiles(root);
  const stale = await open().replaceIfUnchanged(
    importedPut.entry.id,
    initialImported.text,
    importedRestoredText,
    "imported",
  );
  assert.equal(stale.status, "changed");
  assert.deepEqual(await snapshotFiles(root), beforeStale);

  const restored = await open().replaceIfUnchanged(
    importedPut.entry.id,
    importedRevisionText,
    importedRestoredText,
    "imported",
  );
  assert.equal(restored.status, "stored");

  const reopened = open();
  const filesBeforeRead = await snapshotFiles(root);
  const finalDirectory = await readLibraryVersionDirectory(reopened);
  assert.equal(finalDirectory.find(BELT_NAME, "1.1.0").status, "absent");

  const finalByOrigin = await readCopiesByOrigin(
    reopened,
    finalDirectory.find(BELT_NAME, "1.0.0").copies,
  );
  const finalSaved = finalByOrigin.get("saved");
  const finalImported = finalByOrigin.get("imported");
  const savedSnapshot = structuredClone(finalSaved);
  const importedSnapshot = structuredClone(finalImported);

  const finalDelta = compareLibraryOriginMetadataDelta(
    finalSaved,
    finalImported,
  );
  assert.equal(finalDelta.status, "same");
  assert.deepEqual(finalDelta.differences, []);
  assert.deepEqual(finalDelta.ambiguousSkills, []);
  assert.deepEqual(finalSaved, savedSnapshot);
  assert.deepEqual(finalImported, importedSnapshot);
  assert.deepEqual(await snapshotFiles(root), filesBeforeRead);

  // Retained initial directory still shows the original timestamp for imported.
  assert.equal(
    initialDirectory
      .find(BELT_NAME, "1.0.0")
      .copies.find((copy) => copy.origin === "imported").storedAt,
    importedPut.entry.storedAt,
  );
});
