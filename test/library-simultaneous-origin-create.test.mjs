import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { readLibrarySearchSnapshot } from "../packages/core/src/library-search-snapshot.ts";

const NAME = "simultaneous-origin-belt";
const COMMIT_IMPORTED_A = "89abcdef0123456789abcdef0123456789abcdef";
const COMMIT_IMPORTED_B = "fedcba9876543210fedcba9876543210fedcba98";
const FINGERPRINT_SAVED = `sha256:${"a".repeat(64)}`;

function savedText({ description, task, fingerprint = FINGERPRINT_SAVED }) {
  return [
    "format_version: 1",
    `name: ${NAME}`,
    "version: 1.0.0",
    `description: ${JSON.stringify(description)}`,
    "license: CC-BY-4.0",
    "tasks:",
    `  - ${JSON.stringify(task)}`,
    "category: testing-and-quality",
    "items:",
    "  - kind: tool",
    "    server: local-synthetic-server",
    "    tools:",
    "      - name: inspect_saved_state",
    `        fingerprint: ${fingerprint}`,
    "",
  ].join("\n");
}

function importedText({ description, task, commit }) {
  return [
    "format_version: 1",
    `name: ${NAME}`,
    "version: 1.0.0",
    `description: ${JSON.stringify(description)}`,
    "license: CC-BY-4.0",
    "tasks:",
    `  - ${JSON.stringify(task)}`,
    "category: testing-and-quality",
    "items:",
    "  - kind: skill",
    "    name: inspect_imported_state",
    "    repo: github.com/example-org/synthetic-skills",
    "    path: skills/inspect-imported-state",
    `    commit: ${commit}`,
    "",
  ].join("\n");
}

function readByOrigin(text, origin) {
  return readBelt(text, origin === "saved" ? "local" : "portable");
}

async function rootFor(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "library-simultaneous-origin-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function coordinatedInitializationFs() {
  let calls = 0;
  let release;
  const bothCalled = new Promise((resolve) => {
    release = resolve;
  });
  return {
    async mkdir(path, options) {
      await mkdir(path, options);
      calls += 1;
      if (calls === 2) release();
      await bothCalled;
    },
  };
}

function openHandle(root, fs) {
  return openBeltLibrary({
    root,
    read: readByOrigin,
    now: () => new Date("2026-12-30T12:00:00.000Z"),
    fs,
  });
}

test("separate origins publish together during first library initialization", async (t) => {
  const root = await rootFor(t);
  const saved = savedText({
    description: "Saved local workflow",
    task: "inspect local state",
  });
  const imported = importedText({
    description: "Imported portable workflow",
    task: "inspect portable state",
    commit: COMMIT_IMPORTED_A,
  });
  assert.equal(readBelt(saved, "local").ok, true);
  assert.equal(readBelt(saved, "portable").ok, false);
  assert.equal(readBelt(imported, "portable").ok, true);

  const fs = coordinatedInitializationFs();
  const savedHandle = openHandle(root, fs);
  const importedHandle = openHandle(root, fs);
  const [savedResult, importedResult] = await Promise.all([
    savedHandle.put(saved, "saved"),
    importedHandle.put(imported, "imported"),
  ]);

  assert.equal(savedResult.status, "stored");
  assert.equal(importedResult.status, "stored");
  assert.notEqual(savedResult.entry.id, importedResult.entry.id);
  assert.equal(savedResult.entry.origin, "saved");
  assert.equal(savedResult.entry.text, saved);
  assert.equal(importedResult.entry.origin, "imported");
  assert.equal(importedResult.entry.text, imported);

  const thirdHandle = openHandle(root);
  const listed = await thirdHandle.list();
  assert.deepEqual(listed.unreadable, []);
  assert.deepEqual(
    listed.entries.map(({ id, origin, text }) => ({ id, origin, text })),
    [savedResult.entry, importedResult.entry]
      .map(({ id, origin, text }) => ({ id, origin, text }))
      .sort((a, b) => a.id.localeCompare(b.id)),
  );
  assert.deepEqual(
    await thirdHandle.get(savedResult.entry.id),
    savedResult.entry,
  );
  assert.deepEqual(
    await thirdHandle.get(importedResult.entry.id),
    importedResult.entry,
  );

  const snapshot = await readLibrarySearchSnapshot(thirdHandle);
  assert.deepEqual(snapshot.unreadable, []);
  assert.deepEqual(
    snapshot.candidates.map(({ source, entry }) => ({
      source,
      name: entry.name,
      version: entry.version,
      tasks: entry.tasks?.value,
    })),
    [
      {
        source: "imported",
        name: NAME,
        version: "1.0.0",
        tasks: [{ verb: "inspect", object: "portable state" }],
      },
      {
        source: "saved",
        name: NAME,
        version: "1.0.0",
        tasks: [{ verb: "inspect", object: "local state" }],
      },
    ],
  );
});

test("same-origin first-write competitors cannot overwrite the published entry", async (t) => {
  const root = await rootFor(t);
  const firstText = importedText({
    description: "First imported contender",
    task: "inspect first candidate",
    commit: COMMIT_IMPORTED_A,
  });
  const secondText = importedText({
    description: "Second imported contender",
    task: "inspect second candidate",
    commit: COMMIT_IMPORTED_B,
  });
  assert.equal(readBelt(firstText, "portable").ok, true);
  assert.equal(readBelt(secondText, "portable").ok, true);

  const fs = coordinatedInitializationFs();
  const firstHandle = openHandle(root, fs);
  const secondHandle = openHandle(root, fs);
  const results = await Promise.all([
    firstHandle.put(firstText, "imported"),
    secondHandle.put(secondText, "imported"),
  ]);
  const stored = results.filter((result) => result.status === "stored");
  const existing = results.filter((result) => result.status === "exists");
  assert.equal(stored.length, 1);
  assert.equal(existing.length, 1);
  assert.deepEqual(existing[0].entry, stored[0].entry);
  assert.ok([firstText, secondText].includes(stored[0].entry.text));

  const thirdHandle = openHandle(root);
  const listed = await thirdHandle.list();
  assert.deepEqual(listed.unreadable, []);
  assert.deepEqual(listed.entries, [stored[0].entry]);
  assert.deepEqual(await thirdHandle.get(stored[0].entry.id), stored[0].entry);
  const snapshot = await readLibrarySearchSnapshot(thirdHandle);
  assert.deepEqual(snapshot.unreadable, []);
  assert.equal(snapshot.candidates.length, 1);
  assert.equal(snapshot.candidates[0].source, "imported");
  assert.equal(snapshot.candidates[0].entry.name, NAME);
  assert.deepEqual(snapshot.candidates[0].entry.tasks, {
    value:
      stored[0].entry.text === firstText
        ? [{ verb: "inspect", object: "first candidate" }]
        : [{ verb: "inspect", object: "second candidate" }],
    origin: "stated",
  });
});
