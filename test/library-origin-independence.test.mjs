import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { readLibrarySearchSnapshot } from "../packages/core/src/library-search-snapshot.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "89abcdef0123456789abcdef0123456789abcdef";
const FINGERPRINT_A = `sha256:${"a".repeat(64)}`;
const FINGERPRINT_B = `sha256:${"b".repeat(64)}`;
const SHARED_NAME = "shared-origin-belt";

function readByOrigin(text, origin) {
  return readBelt(text, origin === "saved" ? "local" : "portable");
}

async function createTempRoot(t) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "lib-origin-ind-")));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function makeLocalBelt({
  name = SHARED_NAME,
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
  name = SHARED_NAME,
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

function snapshotById(snapshot) {
  return new Map(snapshot.candidates.map((c) => [c.entry.id, c]));
}

function assertSnapshotEntry(candidate, expected) {
  assert.ok(candidate, `expected candidate for ${expected.id}`);
  assert.equal(candidate.source, expected.origin);
  assert.equal(candidate.entry.id, expected.id);
  assert.equal(candidate.entry.name, SHARED_NAME);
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

test("saved and imported belts with shared name and version remain independent across both creation orders and single-origin replacements", async (t) => {
  const savedV1Text = makeLocalBelt({
    version: "1.0.0",
    description: "Local workflow tools",
    category: "testing-and-quality",
    tasks: ["check local logs", "verify local ports"],
    server: "local-ops",
    toolName: "read_local_log",
    fingerprint: FINGERPRINT_A,
    eol: "\r\n",
  });
  const savedV2Text = makeLocalBelt({
    version: "1.1.0",
    description: "Updated local workflow tools",
    category: "security",
    tasks: ["audit local keys"],
    server: "local-audit",
    toolName: "scan_local_keys",
    fingerprint: FINGERPRINT_B,
    eol: "\r\n",
  });
  const importedV1Text = makePortableBelt({
    version: "1.0.0",
    description: "Portable research skill",
    category: "documents-and-files",
    tasks: ["summarize design notes", "draft release checklist"],
    skillName: "note-summarizer",
    skillPath: "skills/note-summarizer",
    commit: COMMIT_A,
    eol: "\n",
  });
  const importedV2Text = makePortableBelt({
    version: "2.0.0",
    description: "Updated portable skill",
    category: "testing-and-quality",
    tasks: ["review pull requests"],
    skillName: "pr-reviewer",
    skillPath: "skills/pr-reviewer",
    commit: COMMIT_B,
    eol: "\n",
  });

  // Confirm real readBelt validation enforces origin mode for the fixtures.
  assert.equal(readBelt(savedV1Text, "local").ok, true);
  assert.equal(readBelt(savedV1Text, "portable").ok, false);
  assert.equal(readBelt(importedV1Text, "portable").ok, true);
  assert.equal(readBelt(savedV2Text, "local").ok, true);
  assert.equal(readBelt(importedV2Text, "portable").ok, true);

  for (const order of ["saved-first", "imported-first"]) {
    await t.test(order, async (st) => {
      const root = await createTempRoot(st);
      const t1 = new Date("2026-07-01T10:00:00.000Z");
      const t2 = new Date("2026-07-01T11:00:00.000Z");
      const t3 = new Date("2026-07-01T12:00:00.000Z");
      const t4 = new Date("2026-07-01T13:00:00.000Z");

      const handleA = openHandle(root, () => t1);
      const handleB = openHandle(root, () => t2);

      let savedInitial;
      let importedInitial;
      if (order === "saved-first") {
        savedInitial = await handleA.put(savedV1Text, "saved");
        importedInitial = await handleB.put(importedV1Text, "imported");
      } else {
        importedInitial = await handleA.put(importedV1Text, "imported");
        savedInitial = await handleB.put(savedV1Text, "saved");
      }

      assert.equal(savedInitial.status, "stored");
      assert.equal(importedInitial.status, "stored");
      assert.notEqual(savedInitial.entry.id, importedInitial.entry.id);

      const savedId = savedInitial.entry.id;
      const importedId = importedInitial.entry.id;

      // Reject local-only text under imported origin without affecting either stored record.
      const rejected = await handleB.put(savedV1Text, "imported");
      assert.equal(rejected.status, "invalid");

      // Reopen and verify initial state, exact text, origin metadata, and snapshot task sets.
      const reopened1 = openHandle(root, () => t2);
      const list1 = await reopened1.list();
      assert.deepEqual(list1.unreadable, []);
      assert.equal(list1.entries.length, 2);
      assert.deepEqual(await reopened1.get(savedId), savedInitial.entry);
      assert.deepEqual(await reopened1.get(importedId), importedInitial.entry);
      assert.equal((await reopened1.get(savedId))?.text, savedV1Text);
      assert.equal((await reopened1.get(importedId))?.text, importedV1Text);
      assert.equal((await reopened1.get(savedId))?.origin, "saved");
      assert.equal((await reopened1.get(importedId))?.origin, "imported");
      assert.equal((await reopened1.get(savedId))?.version, "1.0.0");
      assert.equal((await reopened1.get(importedId))?.version, "1.0.0");

      // Origin metadata is stored outside the belt YAML text.
      const savedDisk = JSON.parse(
        await readFile(join(root, `${savedId}.json`), "utf8"),
      );
      const importedDisk = JSON.parse(
        await readFile(join(root, `${importedId}.json`), "utf8"),
      );
      assert.equal(savedDisk.origin, "saved");
      assert.equal(savedDisk.text, savedV1Text);
      assert.equal(importedDisk.origin, "imported");
      assert.equal(importedDisk.text, importedV1Text);

      const snap1 = await readLibrarySearchSnapshot(reopened1);
      assert.deepEqual(snap1.unreadable, []);
      assert.equal(snap1.candidates.length, 2);
      const map1 = snapshotById(snap1);
      assertSnapshotEntry(map1.get(savedId), {
        id: savedId,
        origin: "saved",
        version: "1.0.0",
        description: "Local workflow tools",
        category: "testing-and-quality",
        tasks: [
          { verb: "check", object: "local logs" },
          { verb: "verify", object: "local ports" },
        ],
      });
      assertSnapshotEntry(map1.get(importedId), {
        id: importedId,
        origin: "imported",
        version: "1.0.0",
        description: "Portable research skill",
        category: "documents-and-files",
        tasks: [
          { verb: "summarize", object: "design notes" },
          { verb: "draft", object: "release checklist" },
        ],
      });

      // Non-replace put reports exists and leaves both entries unchanged.
      const existsCheck = await handleB.put(savedV2Text, "saved");
      assert.equal(existsCheck.status, "exists");
      assert.deepEqual(existsCheck.entry, savedInitial.entry);

      // Replace only the saved origin via handleA.
      const saverHandle = openHandle(root, () => t3);
      const savedReplaced = await saverHandle.put(savedV2Text, "saved", {
        replace: true,
      });
      assert.equal(savedReplaced.status, "stored");
      assert.equal(savedReplaced.entry.id, savedId);
      assert.equal(savedReplaced.entry.version, "1.1.0");
      assert.equal(savedReplaced.entry.origin, "saved");
      assert.equal(savedReplaced.entry.storedAt, t3.toISOString());

      const reopened2 = openHandle(root, () => t3);
      const list2 = await reopened2.list();
      assert.deepEqual(list2.unreadable, []);
      assert.equal(list2.entries.length, 2);
      assert.deepEqual(await reopened2.get(savedId), savedReplaced.entry);
      assert.deepEqual(await reopened2.get(importedId), importedInitial.entry);

      const snap2 = await readLibrarySearchSnapshot(reopened2);
      assert.deepEqual(snap2.unreadable, []);
      assert.equal(snap2.candidates.length, 2);
      const map2 = snapshotById(snap2);
      assertSnapshotEntry(map2.get(savedId), {
        id: savedId,
        origin: "saved",
        version: "1.1.0",
        description: "Updated local workflow tools",
        category: "security",
        tasks: [{ verb: "audit", object: "local keys" }],
      });
      assertSnapshotEntry(map2.get(importedId), {
        id: importedId,
        origin: "imported",
        version: "1.0.0",
        description: "Portable research skill",
        category: "documents-and-files",
        tasks: [
          { verb: "summarize", object: "design notes" },
          { verb: "draft", object: "release checklist" },
        ],
      });

      // Replace only the imported origin via an independent handle.
      const importerHandle = openHandle(root, () => t4);
      const importedReplaced = await importerHandle.replaceIfUnchanged(
        importedId,
        importedV1Text,
        importedV2Text,
        "imported",
      );
      assert.equal(importedReplaced.status, "stored");
      assert.equal(importedReplaced.entry.id, importedId);
      assert.equal(importedReplaced.entry.version, "2.0.0");
      assert.equal(importedReplaced.entry.origin, "imported");
      assert.equal(importedReplaced.entry.storedAt, t4.toISOString());

      const reopened3 = openHandle(root, () => t4);
      const list3 = await reopened3.list();
      assert.deepEqual(list3.unreadable, []);
      assert.equal(list3.entries.length, 2);
      assert.deepEqual(await reopened3.get(savedId), savedReplaced.entry);
      assert.deepEqual(await reopened3.get(importedId), importedReplaced.entry);

      const snap3 = await readLibrarySearchSnapshot(reopened3);
      assert.deepEqual(snap3.unreadable, []);
      assert.equal(snap3.candidates.length, 2);
      const map3 = snapshotById(snap3);
      assertSnapshotEntry(map3.get(savedId), {
        id: savedId,
        origin: "saved",
        version: "1.1.0",
        description: "Updated local workflow tools",
        category: "security",
        tasks: [{ verb: "audit", object: "local keys" }],
      });
      assertSnapshotEntry(map3.get(importedId), {
        id: importedId,
        origin: "imported",
        version: "2.0.0",
        description: "Updated portable skill",
        category: "testing-and-quality",
        tasks: [{ verb: "review", object: "pull requests" }],
      });
    });
  }
});
