import assert from "node:assert/strict";
import { mkdtemp, realpath, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { readLibrarySearchSnapshot } from "../packages/core/src/library-search-snapshot.ts";

const NAME = "crash-isolated-origin-belt";
const FINGERPRINT = `sha256:${"a".repeat(64)}`;
const COMMIT_OLD = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_NEW = "89abcdef0123456789abcdef0123456789abcdef";

function savedText({ version, description, task, fingerprint = FINGERPRINT }) {
  return [
    "format_version: 1",
    `name: ${NAME}`,
    `version: ${version}`,
    `description: ${JSON.stringify(description)}`,
    "license: CC-BY-4.0",
    "tasks:",
    `  - ${JSON.stringify(task)}`,
    "category: testing-and-quality",
    "items:",
    "  - kind: tool",
    "    server: local-synthetic-tools",
    "    tools:",
    "      - name: inspect_local_state",
    `        fingerprint: ${fingerprint}`,
    "",
  ].join("\n");
}

function importedText({ version, description, task, commit }) {
  return [
    "format_version: 1",
    `name: ${NAME}`,
    `version: ${version}`,
    `description: ${JSON.stringify(description)}`,
    "license: CC-BY-4.0",
    "tasks:",
    `  - ${JSON.stringify(task)}`,
    "category: documents-and-files",
    "items:",
    "  - kind: skill",
    "    name: inspect_portable_state",
    "    repo: github.com/example-org/synthetic-skills",
    "    path: skills/inspect-portable-state",
    `    commit: ${commit}`,
    "",
  ].join("\n");
}

const readForLibrary = (text, origin) =>
  readBelt(text, origin === "saved" ? "local" : "portable");

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function makeRoot(t) {
  const root = await realpath(
    await mkdtemp(join(await realpath(tmpdir()), "library-origin-crash-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function openHandle(root, fs) {
  return openBeltLibrary({
    root,
    read: readForLibrary,
    now: () => new Date("2026-12-30T12:00:00.000Z"),
    fs,
  });
}

function savedReplacementFailure(savedId) {
  const reached = deferred();
  const release = deferred();
  let failed = false;
  return {
    reached: reached.promise,
    release: () => release.resolve(),
    fs: {
      async rename(source, target) {
        if (basename(target) === `${savedId}.json` && !failed) {
          failed = true;
          reached.resolve();
          await release.promise;
          throw new Error("synthetic saved replacement failure");
        }
        return rename(source, target);
      },
    },
  };
}

function assertSnapshot(snapshot, savedEntry, importedEntry) {
  assert.deepEqual(snapshot.unreadable, []);
  assert.equal(snapshot.candidates.length, 2);
  const bySource = new Map(
    snapshot.candidates.map((candidate) => [candidate.source, candidate]),
  );
  for (const entry of [savedEntry, importedEntry]) {
    const candidate = bySource.get(entry.origin);
    assert.ok(candidate);
    assert.equal(candidate.entry.id, entry.id);
    assert.equal(candidate.entry.name, NAME);
    assert.equal(candidate.entry.version, entry.version);
    assert.equal(
      candidate.entry.description,
      readForLibrary(entry.text, entry.origin).belt.description,
    );
  }
}

test("failed saved replacement cannot disturb a concurrent imported update", async (t) => {
  const root = await makeRoot(t);
  const initialSavedText = savedText({
    version: "1.0.0",
    description: "Original saved copy.",
    task: "inspect original local state",
  });
  const nextSavedText = savedText({
    version: "2.0.0",
    description: "Replacement saved copy.",
    task: "inspect revised local state",
    fingerprint: `sha256:${"b".repeat(64)}`,
  });
  const initialImportedText = importedText({
    version: "1.0.0",
    description: "Original imported copy.",
    task: "inspect original portable state",
    commit: COMMIT_OLD,
  });
  const nextImportedText = importedText({
    version: "2.0.0",
    description: "Replacement imported copy.",
    task: "inspect revised portable state",
    commit: COMMIT_NEW,
  });
  for (const [text, origin] of [
    [initialSavedText, "saved"],
    [nextSavedText, "saved"],
    [initialImportedText, "imported"],
    [nextImportedText, "imported"],
  ]) {
    assert.equal(readForLibrary(text, origin).ok, true);
    assert.equal(/\borigin\s*:/.test(text), false);
  }

  const seed = openHandle(root);
  const originalSaved = await seed.put(initialSavedText, "saved");
  const originalImported = await seed.put(initialImportedText, "imported");
  assert.equal(originalSaved.status, "stored");
  assert.equal(originalImported.status, "stored");
  assert.notEqual(originalSaved.entry.id, originalImported.entry.id);
  assert.equal(originalSaved.entry.name, originalImported.entry.name);

  const barrier = savedReplacementFailure(originalSaved.entry.id);
  const savedHandle = openHandle(root, barrier.fs);
  const importedHandle = openHandle(root);
  const savedWrite = savedHandle.put(nextSavedText, "saved", {
    replace: true,
  });
  await barrier.reached;

  const importedUpdate = await importedHandle.put(
    nextImportedText,
    "imported",
    { replace: true },
  );
  assert.equal(importedUpdate.status, "stored");
  assert.equal(importedUpdate.entry.id, originalImported.entry.id);
  assert.equal(importedUpdate.entry.origin, "imported");
  assert.equal(importedUpdate.entry.text, nextImportedText);
  barrier.release();
  await assert.rejects(savedWrite, /synthetic saved replacement failure/);

  const reopened = openHandle(root);
  const oldSaved = await reopened.get(originalSaved.entry.id);
  const newImported = await reopened.get(originalImported.entry.id);
  assert.ok(oldSaved);
  assert.ok(newImported);
  assert.equal(oldSaved.origin, "saved");
  assert.equal(oldSaved.text, initialSavedText);
  assert.equal(oldSaved.version, "1.0.0");
  assert.equal(newImported.origin, "imported");
  assert.equal(newImported.text, nextImportedText);
  assert.equal(newImported.version, "2.0.0");
  assertSnapshot(
    await readLibrarySearchSnapshot(reopened),
    oldSaved,
    newImported,
  );

  const retried = await reopened.replaceIfUnchanged(
    originalSaved.entry.id,
    initialSavedText,
    nextSavedText,
    "saved",
  );
  assert.equal(retried.status, "stored");
  assert.equal(retried.entry.origin, "saved");
  assert.equal(retried.entry.text, nextSavedText);

  const afterRetry = openHandle(root);
  const finalSaved = await afterRetry.get(originalSaved.entry.id);
  const finalImported = await afterRetry.get(originalImported.entry.id);
  assert.ok(finalSaved);
  assert.ok(finalImported);
  assert.equal(finalSaved.origin, "saved");
  assert.equal(finalSaved.text, nextSavedText);
  assert.equal(finalSaved.version, "2.0.0");
  assert.equal(finalImported.origin, "imported");
  assert.equal(finalImported.text, nextImportedText);
  assert.equal(finalImported.version, "2.0.0");
  assertSnapshot(
    await readLibrarySearchSnapshot(afterRetry),
    finalSaved,
    finalImported,
  );
  assert.equal(/\borigin\s*:/.test(finalSaved.text), false);
  assert.equal(/\borigin\s*:/.test(finalImported.text), false);
});
