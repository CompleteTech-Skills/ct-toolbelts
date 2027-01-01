import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { createLibraryCopyRevisionReturn } from "../packages/core/src/library-copy-revision-return.ts";
import { compareLibraryOriginCopies } from "../packages/core/src/library-origin-copy-comparison.ts";
import { compareLibraryOriginMetadataDelta } from "../packages/core/src/library-origin-metadata-delta.ts";

const BELT_NAME = "origin-reversal-sample";
const BELT_VERSION = "1.0.0";
const SKILL_REPO = "github.com/example-org/reversal-skills";
const SKILL_PATH = "skills/audit-site";
const SKILL_COMMIT = "a".repeat(40);
const SKILL_KEY = JSON.stringify([SKILL_REPO, SKILL_PATH, SKILL_COMMIT]);
const SKILL_ID = JSON.stringify(["skill", SKILL_REPO, SKILL_PATH]);
const TOOL_SERVER = "site-audit-tools";
const TOOL_ID = JSON.stringify(["tool", TOOL_SERVER]);

const PACKAGE_A = "npm:@example-org/site-audit-tools@1.2.0";
const PACKAGE_B = "npm:@example-org/site-audit-tools@1.3.0";
const FP_A = `sha256:${"1".repeat(64)}`;
const FP_B = `sha256:${"2".repeat(64)}`;

const TASKS_A = ["audit dependencies", "check links"];
const TASKS_B = ["check links", "audit dependencies"];
const SOURCES_A = ["skills.sh", "catalog-alpha.example"];
const SOURCES_B = ["skills.sh", "catalog-beta.example"];

function buildPortableBelt({ tasks, foundOn, toolPackage, fingerprint }) {
  return [
    "format_version: 1",
    `name: ${BELT_NAME}`,
    `version: ${BELT_VERSION}`,
    "description: Verify a static site before release.",
    "license: CC-BY-4.0",
    "tasks:",
    ...tasks.map((task) => `  - ${task}`),
    "category: testing-and-quality",
    "items:",
    "  - kind: skill",
    "    name: audit-site",
    `    repo: ${SKILL_REPO}`,
    `    path: ${SKILL_PATH}`,
    `    commit: ${SKILL_COMMIT}`,
    "    found_on:",
    ...foundOn.map((source) => `      - ${source}`),
    "  - kind: tool",
    `    server: ${TOOL_SERVER}`,
    `    package: ${toolPackage}`,
    "    tools:",
    "      - name: check_links",
    `        fingerprint: ${fingerprint}`,
    "",
  ].join("\n");
}

function readForLibrary(text, origin) {
  return readBelt(text, origin === "saved" ? "local" : "portable");
}

async function createTempLibrary(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "origin-reversal-delta-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  let tick = 0;
  const open = () =>
    openBeltLibrary({
      root,
      read: readForLibrary,
      now: () =>
        new Date(Date.parse("2026-12-30T00:00:00.000Z") + tick++ * 1000),
    });
  return { root, open };
}

async function readDiskRecord(root, id, expectedOrigin) {
  const raw = JSON.parse(await readFile(join(root, `${id}.json`), "utf8"));
  assert.equal(raw.format, 1);
  assert.equal(raw.origin, expectedOrigin);
  assert.equal(typeof raw.text, "string");
  assert.equal(raw.text.includes("origin:"), false);
  const parsed = readBelt(
    raw.text,
    expectedOrigin === "saved" ? "local" : "portable",
  );
  assert.equal(parsed.ok, true);
  assert.equal("origin" in parsed.belt, false);
  return { raw, belt: parsed.belt };
}

function diffByField(differences) {
  return new Map(differences.map((entry) => [entry.field, entry]));
}

function assertDirectionalDifference({
  copyComparison,
  metadataDelta,
  savedId,
  importedId,
  savedParsed,
  importedParsed,
}) {
  assert.equal(copyComparison.status, "different");
  assert.equal(copyComparison.sameText, false);
  assert.equal(copyComparison.sameVersion, true);
  assert.equal(copyComparison.formattingOnly, false);
  assert.equal(copyComparison.saved.status, "present");
  assert.equal(copyComparison.imported.status, "present");
  assert.equal(copyComparison.saved.id, savedId);
  assert.equal(copyComparison.imported.id, importedId);
  assert.equal(copyComparison.saved.origin, "saved");
  assert.equal(copyComparison.imported.origin, "imported");
  assert.equal(copyComparison.saved.version, BELT_VERSION);
  assert.equal(copyComparison.imported.version, BELT_VERSION);

  assert.equal(metadataDelta.status, "different");
  assert.deepEqual(metadataDelta.readable, { saved: true, imported: true });
  assert.equal(metadataDelta.saved.id, savedId);
  assert.equal(metadataDelta.imported.id, importedId);
  assert.equal(metadataDelta.saved.origin, "saved");
  assert.equal(metadataDelta.imported.origin, "imported");
  assert.equal(metadataDelta.saved.text, copyComparison.saved.text);
  assert.equal(metadataDelta.imported.text, copyComparison.imported.text);
  assert.deepEqual(metadataDelta.ambiguousSkills, []);

  const copyDiffs = diffByField(copyComparison.differences);
  const metaDiffs = diffByField(metadataDelta.differences);

  const copyTasks = copyDiffs.get("tasks");
  const metaTasks = metaDiffs.get("tasks");
  assert.equal(copyTasks?.kind, "order-changed");
  assert.deepEqual(copyTasks?.saved, savedParsed.tasks);
  assert.deepEqual(copyTasks?.imported, importedParsed.tasks);
  assert.equal(metaTasks?.kind, "reordered");
  assert.deepEqual(metaTasks?.saved, savedParsed.tasks);
  assert.deepEqual(metaTasks?.imported, importedParsed.tasks);
  assert.deepEqual(metaTasks?.added, []);
  assert.deepEqual(metaTasks?.removed, []);

  const savedSkill = savedParsed.items.find((item) => item.kind === "skill");
  const importedSkill = importedParsed.items.find(
    (item) => item.kind === "skill",
  );
  const copyFoundOn = copyDiffs.get(`items[${SKILL_ID}].found_on`);
  const metaFoundOn = metaDiffs.get(`skills[${SKILL_KEY}].found_on`);
  assert.equal(copyFoundOn?.kind, "field-changed");
  assert.deepEqual(copyFoundOn?.saved, savedSkill.found_on);
  assert.deepEqual(copyFoundOn?.imported, importedSkill.found_on);
  assert.equal(metaFoundOn?.kind, "changed");
  assert.deepEqual(metaFoundOn?.saved, savedSkill.found_on);
  assert.deepEqual(metaFoundOn?.imported, importedSkill.found_on);
  assert.deepEqual(
    metaFoundOn?.added,
    importedSkill.found_on.filter(
      (value) => !savedSkill.found_on.includes(value),
    ),
  );
  assert.deepEqual(
    metaFoundOn?.removed,
    savedSkill.found_on.filter(
      (value) => !importedSkill.found_on.includes(value),
    ),
  );

  const savedTool = savedParsed.items.find((item) => item.kind === "tool");
  const importedTool = importedParsed.items.find(
    (item) => item.kind === "tool",
  );
  const copyPackage = copyDiffs.get(`items[${TOOL_ID}].package`);
  const copyFingerprint = copyDiffs.get(
    `items[${TOOL_ID}].tools["check_links"].fingerprint`,
  );
  assert.equal(copyPackage?.kind, "version-pin-changed");
  assert.equal(copyPackage?.saved, savedTool.package);
  assert.equal(copyPackage?.imported, importedTool.package);
  assert.equal(copyFingerprint?.kind, "version-pin-changed");
  assert.equal(copyFingerprint?.saved, savedTool.tools[0].fingerprint);
  assert.equal(copyFingerprint?.imported, importedTool.tools[0].fingerprint);
  assert.equal(metaDiffs.has(`items[${TOOL_ID}].package`), false);
}

test("compareLibraryOriginCopies and compareLibraryOriginMetadataDelta track reversed namesake copies consistently", async (t) => {
  const { root, open } = await createTempLibrary(t);
  const textA = buildPortableBelt({
    tasks: TASKS_A,
    foundOn: SOURCES_A,
    toolPackage: PACKAGE_A,
    fingerprint: FP_A,
  });
  const textB = buildPortableBelt({
    tasks: TASKS_B,
    foundOn: SOURCES_B,
    toolPackage: PACKAGE_B,
    fingerprint: FP_B,
  });

  // Both fixtures are valid portable belts without embedded origin metadata.
  assert.equal(readBelt(textA, "portable").ok, true);
  assert.equal(readBelt(textB, "portable").ok, true);
  assert.equal(textA.includes("origin:"), false);
  assert.equal(textB.includes("origin:"), false);

  // Initial state: saved holds A, imported holds B.
  const initialLibrary = open();
  const initialSaved = await initialLibrary.put(textA, "saved");
  const initialImported = await initialLibrary.put(textB, "imported");
  assert.equal(initialSaved.status, "stored");
  assert.equal(initialImported.status, "stored");
  assert.notEqual(initialSaved.entry.id, initialImported.entry.id);

  const initialFiles = (await readdir(root)).sort();
  assert.deepEqual(
    initialFiles,
    [
      `${initialSaved.entry.id}.json`,
      `${initialImported.entry.id}.json`,
    ].sort(),
  );

  const savedDisk1 = await readDiskRecord(root, initialSaved.entry.id, "saved");
  const importedDisk1 = await readDiskRecord(
    root,
    initialImported.entry.id,
    "imported",
  );
  const initialCopyComparison = await compareLibraryOriginCopies(
    initialLibrary,
    BELT_NAME,
  );
  const initialMetadataDelta = compareLibraryOriginMetadataDelta(
    initialSaved.entry,
    initialImported.entry,
  );
  assertDirectionalDifference({
    copyComparison: initialCopyComparison,
    metadataDelta: initialMetadataDelta,
    savedId: initialSaved.entry.id,
    importedId: initialImported.entry.id,
    savedParsed: savedDisk1.belt,
    importedParsed: importedDisk1.belt,
  });

  // Replace only the saved copy with B and reopen the library.
  const replacedSaved = await initialLibrary.replaceIfUnchanged(
    initialSaved.entry.id,
    textA,
    textB,
    "saved",
  );
  assert.equal(replacedSaved.status, "stored");

  const intermediateLibrary = open();
  const savedAfterFirst = await intermediateLibrary.get(initialSaved.entry.id);
  const importedAfterFirst = await intermediateLibrary.get(
    initialImported.entry.id,
  );
  assert.ok(savedAfterFirst);
  assert.ok(importedAfterFirst);

  const savedDisk2 = await readDiskRecord(root, savedAfterFirst.id, "saved");
  const importedDisk2 = await readDiskRecord(
    root,
    importedAfterFirst.id,
    "imported",
  );
  assert.equal(savedDisk2.raw.text, textB);
  assert.equal(importedDisk2.raw.text, textB);

  const intermediateCopyComparison = await compareLibraryOriginCopies(
    intermediateLibrary,
    BELT_NAME,
  );
  const intermediateMetadataDelta = compareLibraryOriginMetadataDelta(
    savedAfterFirst,
    importedAfterFirst,
  );
  assert.equal(intermediateCopyComparison.status, "exact-match");
  assert.equal(intermediateCopyComparison.sameText, true);
  assert.equal(intermediateCopyComparison.sameVersion, true);
  assert.equal(intermediateCopyComparison.saved.status, "present");
  assert.equal(intermediateCopyComparison.imported.status, "present");
  assert.deepEqual(intermediateCopyComparison.differences, []);
  assert.equal(intermediateMetadataDelta.status, "same");
  assert.deepEqual(intermediateMetadataDelta.differences, []);
  assert.equal(
    intermediateMetadataDelta.saved.text,
    intermediateCopyComparison.saved.text,
  );
  assert.equal(
    intermediateMetadataDelta.imported.text,
    intermediateCopyComparison.imported.text,
  );

  // Original saved selection sees a same-version revision in place.
  const returnTracker = createLibraryCopyRevisionReturn(
    initialSaved.entry,
    intermediateLibrary,
  );
  const intermediateObservation = await returnTracker.observe();
  assert.equal(intermediateObservation.selection.status, "revised");
  assert.equal(intermediateObservation.comparison, undefined);
  assert.equal(
    intermediateObservation.selection.entry.id,
    initialSaved.entry.id,
  );
  assert.equal(intermediateObservation.selection.entry.origin, "saved");
  assert.equal(intermediateObservation.selection.entry.text, textB);
  assert.deepEqual(intermediateObservation.selection.differences, {
    text: true,
    version: false,
    origin: false,
  });
  assert.equal(returnTracker.selected.text, textA);
  assert.equal(returnTracker.selected.origin, "saved");

  // Replace the imported copy with A and reopen again; contents have traded places.
  const replacedImported = await intermediateLibrary.replaceIfUnchanged(
    initialImported.entry.id,
    textB,
    textA,
    "imported",
  );
  assert.equal(replacedImported.status, "stored");

  const reversedLibrary = open();
  const savedAfterSecond = await reversedLibrary.get(initialSaved.entry.id);
  const importedAfterSecond = await reversedLibrary.get(
    initialImported.entry.id,
  );
  assert.ok(savedAfterSecond);
  assert.ok(importedAfterSecond);

  const savedDisk3 = await readDiskRecord(root, savedAfterSecond.id, "saved");
  const importedDisk3 = await readDiskRecord(
    root,
    importedAfterSecond.id,
    "imported",
  );
  assert.equal(savedDisk3.raw.text, textB);
  assert.equal(importedDisk3.raw.text, textA);

  const reversedCopyComparison = await compareLibraryOriginCopies(
    reversedLibrary,
    BELT_NAME,
  );
  const reversedMetadataDelta = compareLibraryOriginMetadataDelta(
    savedAfterSecond,
    importedAfterSecond,
  );
  assertDirectionalDifference({
    copyComparison: reversedCopyComparison,
    metadataDelta: reversedMetadataDelta,
    savedId: initialSaved.entry.id,
    importedId: initialImported.entry.id,
    savedParsed: savedDisk3.belt,
    importedParsed: importedDisk3.belt,
  });

  // Verify the direction flipped relative to the initial comparison.
  const initialCopyDiffs = diffByField(initialCopyComparison.differences);
  const reversedCopyDiffs = diffByField(reversedCopyComparison.differences);
  assert.deepEqual(
    reversedCopyDiffs.get("tasks")?.saved,
    initialCopyDiffs.get("tasks")?.imported,
  );
  assert.deepEqual(
    reversedCopyDiffs.get("tasks")?.imported,
    initialCopyDiffs.get("tasks")?.saved,
  );
  assert.equal(
    reversedCopyDiffs.get(`items[${TOOL_ID}].package`)?.saved,
    initialCopyDiffs.get(`items[${TOOL_ID}].package`)?.imported,
  );
  assert.equal(
    reversedCopyDiffs.get(`items[${TOOL_ID}].package`)?.imported,
    initialCopyDiffs.get(`items[${TOOL_ID}].package`)?.saved,
  );
  assert.equal(
    reversedCopyDiffs.get(`items[${TOOL_ID}].tools["check_links"].fingerprint`)
      ?.saved,
    initialCopyDiffs.get(`items[${TOOL_ID}].tools["check_links"].fingerprint`)
      ?.imported,
  );
  const initialMetaDiffs = diffByField(initialMetadataDelta.differences);
  const reversedMetaDiffs = diffByField(reversedMetadataDelta.differences);
  assert.deepEqual(
    reversedMetaDiffs.get(`skills[${SKILL_KEY}].found_on`)?.added,
    initialMetaDiffs.get(`skills[${SKILL_KEY}].found_on`)?.removed,
  );
  assert.deepEqual(
    reversedMetaDiffs.get(`skills[${SKILL_KEY}].found_on`)?.removed,
    initialMetaDiffs.get(`skills[${SKILL_KEY}].found_on`)?.added,
  );

  // Removing the selected saved copy yields incomplete (missing), distinct from exact-match,
  // and revision return reports the remaining imported copy as an alternative.
  await rm(join(root, `${initialSaved.entry.id}.json`));
  const missingLibrary = open();
  const missingComparison = await compareLibraryOriginCopies(
    missingLibrary,
    BELT_NAME,
  );
  assert.equal(missingComparison.status, "incomplete");
  assert.notEqual(missingComparison.status, intermediateCopyComparison.status);
  assert.equal(missingComparison.sameText, false);
  assert.equal(missingComparison.sameVersion, false);
  assert.equal(missingComparison.saved.status, "missing");
  assert.equal(missingComparison.imported.status, "present");
  assert.deepEqual(missingComparison.differences, []);

  const missingTracker = createLibraryCopyRevisionReturn(
    initialSaved.entry,
    missingLibrary,
  );
  const missingObservation = await missingTracker.observe();
  assert.equal(missingObservation.selection.status, "alternative");
  assert.equal(
    missingObservation.selection.alternative.id,
    initialImported.entry.id,
  );
  assert.equal(missingObservation.comparison?.status, "exact-match");
  assert.equal(missingObservation.comparison?.saved.id, initialSaved.entry.id);
  assert.equal(
    missingObservation.comparison?.imported.id,
    initialImported.entry.id,
  );
  assert.equal(missingTracker.selected.id, initialSaved.entry.id);
  assert.equal(missingTracker.selected.origin, "saved");
  assert.equal(missingTracker.selected.text, textA);
});
