import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { readLibrarySearchSnapshot } from "../packages/core/src/library-search-snapshot.ts";

const COMMIT_IMPORTED = "0123456789abcdef0123456789abcdef01234567";
const FINGERPRINT_A = `sha256:${"a".repeat(64)}`;
const FINGERPRINT_B = `sha256:${"b".repeat(64)}`;
const FINGERPRINT_C = `sha256:${"c".repeat(64)}`;

function readByOrigin(text, origin) {
  return readBelt(text, origin === "saved" ? "local" : "portable");
}

async function createTempRoot(t) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "lib-clock-ind-")));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function makeLocalBelt({
  name,
  version,
  description,
  category,
  tasks,
  server,
  toolName,
  fingerprint,
  eol = "\r\n",
}) {
  const lines = [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: ${JSON.stringify(description)}`,
    `category: ${category}`,
    "tasks:",
    ...tasks.map((task) => `  - ${JSON.stringify(task)}`),
    "items:",
    "  - kind: tool",
    `    server: ${server}`,
    "    tools:",
    `      - name: ${toolName}`,
    `        fingerprint: ${fingerprint}`,
  ];
  return `${lines.join(eol)}${eol}`;
}

function makePortableBelt({
  name,
  version,
  description,
  category,
  tasks,
  skillName,
  skillPath,
  commit,
  eol = "\n",
}) {
  const lines = [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: ${JSON.stringify(description)}`,
    `category: ${category}`,
    "tasks:",
    ...tasks.map((task) => `  - ${JSON.stringify(task)}`),
    "items:",
    "  - kind: skill",
    `    name: ${skillName}`,
    "    repo: github.com/example-org/sample-skills",
    `    path: ${skillPath}`,
    `    commit: ${commit}`,
  ];
  return `${lines.join(eol)}${eol}`;
}

function openHandle(root, clock) {
  return openBeltLibrary({
    root,
    read: readByOrigin,
    now: clock,
  });
}

function assertIsoTimestamp(value) {
  assert.equal(typeof value, "string");
  assert.equal(Number.isFinite(Date.parse(value)), true);
  assert.equal(new Date(value).toISOString(), value);
}

function snapshotById(snapshot) {
  return new Map(snapshot.candidates.map((c) => [c.entry.id, c]));
}

function assertSnapshotEntry(candidate, expected) {
  assert.ok(candidate, `expected candidate for ${expected.id}`);
  assert.equal(candidate.source, expected.origin);
  assert.equal(candidate.entry.id, expected.id);
  assert.equal(candidate.entry.name, expected.name);
  assert.equal(candidate.entry.version, expected.version);
  assert.equal(candidate.entry.description, expected.description);
  assert.equal(candidate.entry.private, true);
  assert.equal(candidate.entry.mayBeSaved, false);
  assert.deepEqual(candidate.entry.kind, { value: "belt", origin: "stated" });
  assert.deepEqual(candidate.entry.sources, {
    value: [expected.origin],
    origin: "stated",
  });
  assert.deepEqual(candidate.entry.category, {
    value: expected.category,
    origin: "stated",
  });
  assert.deepEqual(candidate.entry.tasks, {
    value: expected.tasks,
    origin: "stated",
  });
}

test("earlier-clock conditional replacement wins over a stale writer with a newer clock", async (t) => {
  const root = await createTempRoot(t);

  const savedV1 = makeLocalBelt({
    name: "clock-skew-belt",
    version: "1.0.0",
    description: "Initial saved revision",
    category: "testing-and-quality",
    tasks: ["check initial logs"],
    server: "local-ops",
    toolName: "read_log",
    fingerprint: FINGERPRINT_A,
    eol: "\r\n",
  });
  const savedV2 = makeLocalBelt({
    name: "clock-skew-belt",
    version: "1.1.0",
    description: "Replacement from earlier clock",
    category: "security",
    tasks: ["audit active tokens", "verify local ports"],
    server: "local-audit",
    toolName: "scan_tokens",
    fingerprint: FINGERPRINT_B,
    eol: "\r\n",
  });
  const savedV3Stale = makeLocalBelt({
    name: "clock-skew-belt",
    version: "1.2.0",
    description: "Stale edit with newer clock",
    category: "documents-and-files",
    tasks: ["overwrite newer state"],
    server: "local-stale",
    toolName: "write_stale",
    fingerprint: FINGERPRINT_C,
    eol: "\r\n",
  });
  const importedCopy = makePortableBelt({
    name: "unrelated-imported-belt",
    version: "2.0.0",
    description: "Unrelated imported copy",
    category: "documents-and-files",
    tasks: ["summarize release notes"],
    skillName: "note-summarizer",
    skillPath: "skills/note-summarizer",
    commit: COMMIT_IMPORTED,
    eol: "\n",
  });

  let handleATime = new Date("2026-08-01T12:00:00.000Z");
  const handleA = openHandle(root, () => handleATime);
  const handleB = openHandle(root, () => new Date("2026-08-01T08:00:00.000Z"));
  const importer = openHandle(root, () => new Date("2026-08-01T09:00:00.000Z"));

  const initial = await handleA.put(savedV1, "saved");
  assert.equal(initial.status, "stored");
  assert.equal(initial.entry.storedAt, "2026-08-01T12:00:00.000Z");
  assertIsoTimestamp(initial.entry.storedAt);

  const imported = await importer.put(importedCopy, "imported");
  assert.equal(imported.status, "stored");
  assert.equal(imported.entry.origin, "imported");
  assert.equal(imported.entry.storedAt, "2026-08-01T09:00:00.000Z");
  assertIsoTimestamp(imported.entry.storedAt);
  assert.notEqual(imported.entry.id, initial.entry.id);

  // Another handle reporting an earlier timestamp replaces the committed text.
  const replaced = await handleB.replaceIfUnchanged(
    initial.entry.id,
    savedV1,
    savedV2,
    "saved",
  );
  assert.equal(replaced.status, "stored");
  assert.equal(replaced.entry.id, initial.entry.id);
  assert.equal(replaced.entry.origin, "saved");
  assert.equal(replaced.entry.version, "1.1.0");
  assert.equal(replaced.entry.storedAt, "2026-08-01T08:00:00.000Z");
  assert.equal(replaced.entry.text, savedV2);
  assertIsoTimestamp(replaced.entry.storedAt);

  // First handle advances to a newer timestamp but still supplies stale expected text.
  handleATime = new Date("2026-08-01T18:00:00.000Z");
  const stale = await handleA.replaceIfUnchanged(
    initial.entry.id,
    savedV1,
    savedV3Stale,
    "saved",
  );
  assert.deepEqual(stale, { status: "changed" });

  // Non-replace put with a newer clock also leaves the committed entry intact.
  const exists = await handleA.put(savedV3Stale, "saved");
  assert.equal(exists.status, "exists");
  assert.deepEqual(exists.entry, replaced.entry);

  // Reopen with an unrelated earlier clock and verify disk state, readBelt, and snapshot.
  const reopened = openHandle(root, () => new Date("2026-08-01T01:00:00.000Z"));
  const savedEntry = await reopened.get(initial.entry.id);
  const importedEntry = await reopened.get(imported.entry.id);
  assert.deepEqual(savedEntry, replaced.entry);
  assert.deepEqual(importedEntry, imported.entry);

  const savedDisk = JSON.parse(
    await readFile(join(root, `${initial.entry.id}.json`), "utf8"),
  );
  assert.equal(savedDisk.format, 1);
  assert.equal(savedDisk.origin, "saved");
  assert.equal(savedDisk.storedAt, "2026-08-01T08:00:00.000Z");
  assert.equal(savedDisk.text, savedV2);

  const importedDisk = JSON.parse(
    await readFile(join(root, `${imported.entry.id}.json`), "utf8"),
  );
  assert.equal(importedDisk.format, 1);
  assert.equal(importedDisk.origin, "imported");
  assert.equal(importedDisk.storedAt, "2026-08-01T09:00:00.000Z");
  assert.equal(importedDisk.text, importedCopy);

  const parsedSaved = readBelt(savedEntry.text, "local");
  assert.equal(parsedSaved.ok, true);
  assert.equal(parsedSaved.belt.version, "1.1.0");
  assert.deepEqual(parsedSaved.belt.tasks, [
    "audit active tokens",
    "verify local ports",
  ]);

  const parsedImported = readBelt(importedEntry.text, "portable");
  assert.equal(parsedImported.ok, true);
  assert.equal(parsedImported.belt.version, "2.0.0");
  assert.deepEqual(parsedImported.belt.tasks, ["summarize release notes"]);

  const snapshot = await readLibrarySearchSnapshot(reopened);
  assert.deepEqual(snapshot.unreadable, []);
  assert.equal(snapshot.candidates.length, 2);
  const byId = snapshotById(snapshot);

  assertSnapshotEntry(byId.get(initial.entry.id), {
    id: initial.entry.id,
    origin: "saved",
    name: "clock-skew-belt",
    version: "1.1.0",
    description: "Replacement from earlier clock",
    category: "security",
    tasks: [
      { verb: "audit", object: "active tokens" },
      { verb: "verify", object: "local ports" },
    ],
  });
  assertSnapshotEntry(byId.get(imported.entry.id), {
    id: imported.entry.id,
    origin: "imported",
    name: "unrelated-imported-belt",
    version: "2.0.0",
    description: "Unrelated imported copy",
    category: "documents-and-files",
    tasks: [{ verb: "summarize", object: "release notes" }],
  });

  assert.deepEqual(
    (await readdir(root)).sort(),
    [`${initial.entry.id}.json`, `${imported.entry.id}.json`].sort(),
  );
});

test("identical timestamps still require the committed text to replace a revision", async (t) => {
  const root = await createTempRoot(t);
  const SAME_TIMESTAMP = "2026-08-02T10:30:00.000Z";
  const sameClock = () => new Date(SAME_TIMESTAMP);

  const rev1 = makeLocalBelt({
    name: "equal-clock-belt",
    version: "1.0.0",
    description: "First revision at shared timestamp",
    category: "testing-and-quality",
    tasks: ["check baseline output"],
    server: "local-base",
    toolName: "read_baseline",
    fingerprint: FINGERPRINT_A,
    eol: "\r\n",
  });
  const rev2 = makeLocalBelt({
    name: "equal-clock-belt",
    version: "1.1.0",
    description: "Second revision at shared timestamp",
    category: "security",
    tasks: ["inspect rotated credentials"],
    server: "local-rotate",
    toolName: "check_rotation",
    fingerprint: FINGERPRINT_B,
    eol: "\r\n",
  });
  const rev3Stale = makeLocalBelt({
    name: "equal-clock-belt",
    version: "1.2.0",
    description: "Conflicting revision based on stale text",
    category: "documents-and-files",
    tasks: ["replace stale text"],
    server: "local-stale",
    toolName: "write_stale",
    fingerprint: FINGERPRINT_C,
    eol: "\r\n",
  });
  const rev3Committed = makeLocalBelt({
    name: "equal-clock-belt",
    version: "1.2.1",
    description: "Third revision matching committed text",
    category: "testing-and-quality",
    tasks: ["verify final build", "confirm clean state"],
    server: "local-final",
    toolName: "verify_final",
    fingerprint: FINGERPRINT_C,
    eol: "\r\n",
  });
  const importedCopy = makePortableBelt({
    name: "equal-clock-imported",
    version: "3.0.0",
    description: "Unrelated imported belt",
    category: "security",
    tasks: ["review dependency pins"],
    skillName: "pin-reviewer",
    skillPath: "skills/pin-reviewer",
    commit: COMMIT_IMPORTED,
    eol: "\n",
  });

  const handleA = openHandle(root, sameClock);
  const handleB = openHandle(root, sameClock);
  const importer = openHandle(root, sameClock);

  const initial = await handleA.put(rev1, "saved");
  assert.equal(initial.status, "stored");
  assert.equal(initial.entry.storedAt, SAME_TIMESTAMP);
  assertIsoTimestamp(initial.entry.storedAt);

  const imported = await importer.put(importedCopy, "imported");
  assert.equal(imported.status, "stored");
  assert.equal(imported.entry.storedAt, SAME_TIMESTAMP);
  assert.equal(imported.entry.origin, "imported");

  const second = await handleB.replaceIfUnchanged(
    initial.entry.id,
    rev1,
    rev2,
    "saved",
  );
  assert.equal(second.status, "stored");
  assert.equal(second.entry.storedAt, SAME_TIMESTAMP);
  assert.equal(second.entry.text, rev2);

  // Same timestamp with stale expected text is rejected.
  const stale = await handleA.replaceIfUnchanged(
    initial.entry.id,
    rev1,
    rev3Stale,
    "saved",
  );
  assert.deepEqual(stale, { status: "changed" });

  // Same timestamp with the committed text succeeds.
  const third = await handleA.replaceIfUnchanged(
    initial.entry.id,
    rev2,
    rev3Committed,
    "saved",
  );
  assert.equal(third.status, "stored");
  assert.equal(third.entry.storedAt, SAME_TIMESTAMP);
  assert.equal(third.entry.text, rev3Committed);

  const reopened = openHandle(root, sameClock);
  const savedEntry = await reopened.get(initial.entry.id);
  const importedEntry = await reopened.get(imported.entry.id);
  assert.deepEqual(savedEntry, third.entry);
  assert.deepEqual(importedEntry, imported.entry);

  const parsedSaved = readBelt(savedEntry.text, "local");
  assert.equal(parsedSaved.ok, true);
  assert.equal(parsedSaved.belt.version, "1.2.1");
  assert.deepEqual(parsedSaved.belt.tasks, [
    "verify final build",
    "confirm clean state",
  ]);

  const parsedImported = readBelt(importedEntry.text, "portable");
  assert.equal(parsedImported.ok, true);
  assert.equal(parsedImported.belt.version, "3.0.0");
  assert.deepEqual(parsedImported.belt.tasks, ["review dependency pins"]);

  const snapshot = await readLibrarySearchSnapshot(reopened);
  assert.deepEqual(snapshot.unreadable, []);
  assert.equal(snapshot.candidates.length, 2);
  const byId = snapshotById(snapshot);

  assertSnapshotEntry(byId.get(initial.entry.id), {
    id: initial.entry.id,
    origin: "saved",
    name: "equal-clock-belt",
    version: "1.2.1",
    description: "Third revision matching committed text",
    category: "testing-and-quality",
    tasks: [
      { verb: "verify", object: "final build" },
      { verb: "confirm", object: "clean state" },
    ],
  });
  assertSnapshotEntry(byId.get(imported.entry.id), {
    id: imported.entry.id,
    origin: "imported",
    name: "equal-clock-imported",
    version: "3.0.0",
    description: "Unrelated imported belt",
    category: "security",
    tasks: [{ verb: "review", object: "dependency pins" }],
  });

  assert.deepEqual(
    (await readdir(root)).sort(),
    [`${initial.entry.id}.json`, `${imported.entry.id}.json`].sort(),
  );
});
