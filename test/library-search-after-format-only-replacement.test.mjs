import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { readLibrarySearchSnapshot } from "../packages/core/src/library-search-snapshot.ts";

const SAVED_COMMIT_INITIAL = "1111111111111111111111111111111111111111";
const SAVED_COMMIT_UPDATED = "2222222222222222222222222222222222222222";
const IMPORTED_COMMIT = "3333333333333333333333333333333333333333";

function readForLibrary(text, origin) {
  return readBelt(text, origin === "saved" ? "local" : "portable");
}

function makeYamlBelt({
  name,
  version,
  description,
  category,
  task,
  skillName,
  repo,
  path,
  commit,
  eol = "\n",
  comment,
}) {
  const lines = [];
  if (comment) {
    lines.push(`# ${comment}`);
  }
  lines.push(
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: ${JSON.stringify(description)}`,
    `category: ${category}`,
    "tasks:",
    `  - ${JSON.stringify(task)}`,
    "items:",
    "  - kind: skill",
    `    name: ${skillName}`,
    `    repo: ${repo}`,
    `    path: ${path}`,
    `    commit: "${commit}"`,
  );
  return `${lines.join(eol)}${eol}`;
}

async function createTempRoot(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "search-format-only-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function openHandle(root, clock) {
  return openBeltLibrary({
    root,
    read: readForLibrary,
    now: () => new Date(clock.current),
  });
}

function sortFiles(files) {
  return [...files].sort();
}

function mapSnapshotByOrigin(snapshot) {
  assert.deepEqual(snapshot.unreadable, []);
  return new Map(
    snapshot.candidates.map((candidate) => [candidate.source, candidate]),
  );
}

function mapDetailedByOrigin(listing) {
  assert.deepEqual(listing.unreadable, []);
  assert.deepEqual(listing.rejected, []);
  return new Map(listing.entries.map((entry) => [entry.origin, entry]));
}

async function readStoredFile(root, id) {
  const raw = await readFile(join(root, `${id}.json`), "utf8");
  return { raw, record: JSON.parse(raw) };
}

function parsePin(text, origin) {
  const parsed = readForLibrary(text, origin);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.belt.items.length, 1);
  return parsed.belt.items[0];
}

test("format-only replacement blocks stale writer and preserves namesake origins across reopen", async (t) => {
  const root = await createTempRoot(t);
  const clockA = { current: "2026-06-01T12:00:00.000Z" };
  const clockB = { current: "2026-06-01T12:00:05.000Z" };
  const clockRead = { current: "2026-06-01T12:00:10.000Z" };

  const writerA = openHandle(root, clockA);
  const writerB = openHandle(root, clockB);
  const reader = openHandle(root, clockRead);

  const sharedName = "shared-check";
  const savedInitialText = makeYamlBelt({
    name: sharedName,
    version: "1.0.0",
    description: "Saved release check",
    category: "testing-and-quality",
    task: "verify saved release",
    skillName: "saved-skill",
    repo: "github.com/example-org/saved-skills",
    path: "skills/saved-check",
    commit: SAVED_COMMIT_INITIAL,
  });
  const importedText = makeYamlBelt({
    name: sharedName,
    version: "1.0.0",
    description: "Imported release check",
    category: "security",
    task: "audit imported release",
    skillName: "imported-skill",
    repo: "github.com/example-org/imported-skills",
    path: "skills/imported-check",
    commit: IMPORTED_COMMIT,
  });

  const savedPut = await writerA.put(savedInitialText, "saved");
  const importedPut = await writerA.put(importedText, "imported");
  assert.equal(savedPut.status, "stored");
  assert.equal(importedPut.status, "stored");

  const savedId = savedPut.entry.id;
  const importedId = importedPut.entry.id;
  assert.notEqual(savedId, importedId);

  const expectedFiles = sortFiles([`${savedId}.json`, `${importedId}.json`]);
  assert.deepEqual(sortFiles(await readdir(root)), expectedFiles);

  // Capture the original saved text on the independent second writer handle.
  const staleHeld = await writerB.get(savedId);
  assert.ok(staleHeld);
  assert.equal(staleHeld.text, savedInitialText);

  const importedInitialBytes = await readStoredFile(root, importedId);
  const savedInitialBytes = await readStoredFile(root, savedId);
  assert.deepEqual(savedInitialBytes.record, {
    format: 1,
    origin: "saved",
    storedAt: "2026-06-01T12:00:00.000Z",
    text: savedInitialText,
  });
  assert.deepEqual(importedInitialBytes.record, {
    format: 1,
    origin: "imported",
    storedAt: "2026-06-01T12:00:00.000Z",
    text: importedText,
  });

  // Initial snapshot and detailed listing agree on both namesake origins.
  const initialSnapshot = mapSnapshotByOrigin(
    await readLibrarySearchSnapshot(reader),
  );
  const initialDetailed = mapDetailedByOrigin(await reader.listDetailed());
  assert.deepEqual(sortFiles([...initialSnapshot.keys()]), [
    "imported",
    "saved",
  ]);
  assert.deepEqual(sortFiles([...initialDetailed.keys()]), [
    "imported",
    "saved",
  ]);
  assert.equal(initialSnapshot.get("saved").entry.id, savedId);
  assert.equal(initialSnapshot.get("imported").entry.id, importedId);
  assert.deepEqual(initialSnapshot.get("saved").entry.tasks, {
    value: [{ verb: "verify", object: "saved release" }],
    origin: "stated",
  });
  assert.deepEqual(initialSnapshot.get("imported").entry.tasks, {
    value: [{ verb: "audit", object: "imported release" }],
    origin: "stated",
  });
  assert.deepEqual(initialDetailed.get("saved"), {
    id: savedId,
    origin: "saved",
    storedAt: "2026-06-01T12:00:00.000Z",
    name: sharedName,
    version: "1.0.0",
  });
  assert.deepEqual(initialDetailed.get("imported"), {
    id: importedId,
    origin: "imported",
    storedAt: "2026-06-01T12:00:00.000Z",
    name: sharedName,
    version: "1.0.0",
  });

  // Step 1: writerA reformats the saved belt without changing version or parsed content.
  const savedReformattedText = makeYamlBelt({
    name: sharedName,
    version: "1.0.0",
    description: "Saved release check",
    category: "testing-and-quality",
    task: "verify saved release",
    skillName: "saved-skill",
    repo: "github.com/example-org/saved-skills",
    path: "skills/saved-check",
    commit: SAVED_COMMIT_INITIAL,
    eol: "\r\n",
    comment: "reformatted without changing version or items",
  });
  assert.notEqual(savedReformattedText, savedInitialText);
  const parsedBefore = readForLibrary(savedInitialText, "saved");
  const parsedAfterFormat = readForLibrary(savedReformattedText, "saved");
  assert.equal(parsedBefore.ok, true);
  assert.equal(parsedAfterFormat.ok, true);
  assert.deepEqual(parsedAfterFormat.belt, parsedBefore.belt);

  clockA.current = "2026-06-01T12:01:00.000Z";
  const formatReplace = await writerA.replaceIfUnchanged(
    savedId,
    savedInitialText,
    savedReformattedText,
    "saved",
  );
  assert.equal(formatReplace.status, "stored");
  assert.equal(formatReplace.entry.version, "1.0.0");
  assert.equal(formatReplace.entry.text, savedReformattedText);
  assert.equal(formatReplace.entry.storedAt, "2026-06-01T12:01:00.000Z");

  assert.deepEqual(sortFiles(await readdir(root)), expectedFiles);
  const savedAfterFormatBytes = await readStoredFile(root, savedId);
  const importedAfterFormatBytes = await readStoredFile(root, importedId);
  assert.notEqual(savedAfterFormatBytes.raw, savedInitialBytes.raw);
  assert.deepEqual(savedAfterFormatBytes.record, {
    format: 1,
    origin: "saved",
    storedAt: "2026-06-01T12:01:00.000Z",
    text: savedReformattedText,
  });
  assert.equal(importedAfterFormatBytes.raw, importedInitialBytes.raw);

  const afterFormatSnapshot = mapSnapshotByOrigin(
    await readLibrarySearchSnapshot(reader),
  );
  const afterFormatDetailed = mapDetailedByOrigin(await reader.listDetailed());
  assert.deepEqual(
    afterFormatSnapshot.get("saved").entry,
    initialSnapshot.get("saved").entry,
  );
  assert.deepEqual(
    afterFormatSnapshot.get("imported").entry,
    initialSnapshot.get("imported").entry,
  );
  assert.deepEqual(afterFormatDetailed.get("saved"), {
    id: savedId,
    origin: "saved",
    storedAt: "2026-06-01T12:01:00.000Z",
    name: sharedName,
    version: "1.0.0",
  });
  assert.deepEqual(afterFormatDetailed.get("imported"), {
    id: importedId,
    origin: "imported",
    storedAt: "2026-06-01T12:00:00.000Z",
    name: sharedName,
    version: "1.0.0",
  });

  // Step 2: stale writerB holding the original text cannot overwrite the reformatted belt.
  const staleAttemptText = makeYamlBelt({
    name: sharedName,
    version: "1.1.0",
    description: "Stale overwrite attempt",
    category: "testing-and-quality",
    task: "replace stale release",
    skillName: "saved-skill",
    repo: "github.com/example-org/saved-skills",
    path: "skills/saved-check",
    commit: SAVED_COMMIT_UPDATED,
  });
  clockB.current = "2026-06-01T12:02:00.000Z";
  const staleResult = await writerB.replaceIfUnchanged(
    savedId,
    staleHeld.text,
    staleAttemptText,
    "saved",
  );
  assert.deepEqual(staleResult, { status: "changed" });

  // No side effects on disk, detailed listing, or search snapshot.
  assert.deepEqual(sortFiles(await readdir(root)), expectedFiles);
  assert.equal(
    (await readStoredFile(root, savedId)).raw,
    savedAfterFormatBytes.raw,
  );
  assert.equal(
    (await readStoredFile(root, importedId)).raw,
    importedInitialBytes.raw,
  );
  const afterStaleSnapshot = mapSnapshotByOrigin(
    await readLibrarySearchSnapshot(reader),
  );
  const afterStaleDetailed = mapDetailedByOrigin(await reader.listDetailed());
  assert.deepEqual(
    afterStaleSnapshot.get("saved").entry,
    afterFormatSnapshot.get("saved").entry,
  );
  assert.deepEqual(
    afterStaleSnapshot.get("imported").entry,
    afterFormatSnapshot.get("imported").entry,
  );
  assert.deepEqual(
    afterStaleDetailed.get("saved"),
    afterFormatDetailed.get("saved"),
  );
  assert.deepEqual(
    afterStaleDetailed.get("imported"),
    afterFormatDetailed.get("imported"),
  );

  // Step 3: fresh retry on writerB publishes a real item pin change.
  const refreshed = await writerB.get(savedId);
  assert.ok(refreshed);
  assert.equal(refreshed.text, savedReformattedText);

  const realUpdateText = makeYamlBelt({
    name: sharedName,
    version: "1.1.0",
    description: "Updated saved release check",
    category: "testing-and-quality",
    task: "verify updated saved release",
    skillName: "saved-skill",
    repo: "github.com/example-org/saved-skills",
    path: "skills/saved-check",
    commit: SAVED_COMMIT_UPDATED,
  });
  clockB.current = "2026-06-01T12:03:00.000Z";
  const retryResult = await writerB.replaceIfUnchanged(
    savedId,
    refreshed.text,
    realUpdateText,
    "saved",
  );
  assert.equal(retryResult.status, "stored");
  assert.equal(retryResult.entry.id, savedId);
  assert.equal(retryResult.entry.origin, "saved");
  assert.equal(retryResult.entry.version, "1.1.0");
  assert.equal(retryResult.entry.text, realUpdateText);
  assert.equal(retryResult.entry.storedAt, "2026-06-01T12:03:00.000Z");

  assert.deepEqual(sortFiles(await readdir(root)), expectedFiles);
  const savedAfterUpdateBytes = await readStoredFile(root, savedId);
  const importedAfterUpdateBytes = await readStoredFile(root, importedId);
  assert.deepEqual(savedAfterUpdateBytes.record, {
    format: 1,
    origin: "saved",
    storedAt: "2026-06-01T12:03:00.000Z",
    text: realUpdateText,
  });
  assert.equal(importedAfterUpdateBytes.raw, importedInitialBytes.raw);

  // Step 4: reopen with a brand-new handle and verify separate discovery, tasks, and pins.
  const reopened = openHandle(root, { current: "2026-06-01T12:04:00.000Z" });
  const reopenedSnapshot = mapSnapshotByOrigin(
    await readLibrarySearchSnapshot(reopened),
  );
  const reopenedDetailed = mapDetailedByOrigin(await reopened.listDetailed());
  assert.deepEqual(sortFiles([...reopenedSnapshot.keys()]), [
    "imported",
    "saved",
  ]);
  assert.deepEqual(sortFiles([...reopenedDetailed.keys()]), [
    "imported",
    "saved",
  ]);

  const savedCandidate = reopenedSnapshot.get("saved");
  const importedCandidate = reopenedSnapshot.get("imported");
  assert.equal(savedCandidate.entry.id, savedId);
  assert.equal(savedCandidate.entry.name, sharedName);
  assert.equal(savedCandidate.entry.version, "1.1.0");
  assert.equal(savedCandidate.entry.description, "Updated saved release check");
  assert.deepEqual(savedCandidate.entry.sources, {
    value: ["saved"],
    origin: "stated",
  });
  assert.deepEqual(savedCandidate.entry.category, {
    value: "testing-and-quality",
    origin: "stated",
  });
  assert.deepEqual(savedCandidate.entry.tasks, {
    value: [{ verb: "verify", object: "updated saved release" }],
    origin: "stated",
  });

  assert.equal(importedCandidate.entry.id, importedId);
  assert.equal(importedCandidate.entry.name, sharedName);
  assert.equal(importedCandidate.entry.version, "1.0.0");
  assert.equal(importedCandidate.entry.description, "Imported release check");
  assert.deepEqual(importedCandidate.entry.sources, {
    value: ["imported"],
    origin: "stated",
  });
  assert.deepEqual(importedCandidate.entry.category, {
    value: "security",
    origin: "stated",
  });
  assert.deepEqual(importedCandidate.entry.tasks, {
    value: [{ verb: "audit", object: "imported release" }],
    origin: "stated",
  });

  assert.deepEqual(reopenedDetailed.get("saved"), {
    id: savedId,
    origin: "saved",
    storedAt: "2026-06-01T12:03:00.000Z",
    name: sharedName,
    version: "1.1.0",
  });
  assert.deepEqual(reopenedDetailed.get("imported"), {
    id: importedId,
    origin: "imported",
    storedAt: "2026-06-01T12:00:00.000Z",
    name: sharedName,
    version: "1.0.0",
  });

  const reopenedSaved = await reopened.get(savedId);
  const reopenedImported = await reopened.get(importedId);
  assert.ok(reopenedSaved);
  assert.ok(reopenedImported);
  assert.equal(reopenedSaved.text, realUpdateText);
  assert.equal(reopenedImported.text, importedText);
  assert.deepEqual(parsePin(reopenedSaved.text, "saved"), {
    kind: "skill",
    name: "saved-skill",
    repo: "github.com/example-org/saved-skills",
    path: "skills/saved-check",
    commit: SAVED_COMMIT_UPDATED,
  });
  assert.deepEqual(parsePin(reopenedImported.text, "imported"), {
    kind: "skill",
    name: "imported-skill",
    repo: "github.com/example-org/imported-skills",
    path: "skills/imported-check",
    commit: IMPORTED_COMMIT,
  });
});
