import assert from "node:assert/strict";
import { mkdtemp, readdir, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const FINGERPRINT_A = `sha256:${"a".repeat(64)}`;
const FINGERPRINT_B = `sha256:${"b".repeat(64)}`;

async function sandbox(t, prefix) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), prefix)));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function makeClock(timestamps) {
  let index = 0;
  const calls = [];
  const now = () => {
    const iso = timestamps[Math.min(index, timestamps.length - 1)];
    index += 1;
    calls.push(iso);
    return new Date(iso);
  };
  return { now, calls };
}

function makeReader(label) {
  const calls = [];
  const read = (text, origin) => {
    calls.push({ label, origin });
    return readBelt(text, origin === "saved" ? "local" : "portable");
  };
  return { read, calls };
}

function makeLocalBelt({
  name,
  version,
  description,
  fingerprint,
  eol = "\r\n",
}) {
  return (
    [
      "format_version: 1",
      `name: ${name}`,
      `version: ${version}`,
      `description: ${JSON.stringify(description)}`,
      "category: testing-and-quality",
      "tasks:",
      '  - "check local belt"',
      "items:",
      "  - kind: tool",
      "    server: local-tools",
      "    tools:",
      "      - name: check_item",
      `        fingerprint: ${fingerprint}`,
    ].join(eol) + eol
  );
}

function makePortableBelt({
  name,
  version,
  description,
  skillName,
  eol = "\n",
}) {
  return (
    [
      "format_version: 1",
      `name: ${name}`,
      `version: ${version}`,
      `description: ${JSON.stringify(description)}`,
      "category: testing-and-quality",
      "tasks:",
      '  - "check portable belt"',
      "items:",
      "  - kind: skill",
      `    name: ${skillName}`,
      "    repo: github.com/example-org/sample-skills",
      `    path: skills/${skillName}`,
      `    commit: ${COMMIT}`,
    ].join(eol) + eol
  );
}

function deferred() {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

test("reusing one options object keeps handles bound to open-time root, reader, live clock, and fs", async (t) => {
  const rootA = await sandbox(t, "belt-bind-a-");
  const rootB = await sandbox(t, "belt-bind-b-");
  const poisonRoot = join(
    await sandbox(t, "belt-bind-poison-"),
    "never-created",
  );

  const clockA = makeClock([
    "2026-01-01T00:00:01.000Z",
    "2026-01-01T00:00:02.000Z",
    "2026-01-01T00:00:03.000Z",
    "2026-01-01T00:00:04.000Z",
  ]);
  const clockB = makeClock([
    "2026-06-01T00:00:01.000Z",
    "2026-06-01T00:00:02.000Z",
    "2026-06-01T00:00:03.000Z",
    "2026-06-01T00:00:04.000Z",
  ]);
  const clockPoison = makeClock(["2099-01-01T00:00:00.000Z"]);

  const readerA = makeReader("A");
  const readerB = makeReader("B");
  const poisonReader = {
    read: () => {
      throw new Error("poison reader must never be called");
    },
  };

  // Single mutable options object reused for both handles and then poisoned.
  const options = {
    root: rootA,
    read: readerA.read,
    now: clockA.now,
    fs: undefined,
  };
  const handleA = openBeltLibrary(options);

  options.root = rootB;
  options.read = readerB.read;
  options.now = clockB.now;
  options.fs = {
    readdir: async () => {
      throw new Error("must not leak to handleA");
    },
  };
  // Open handleB with working default fs after verifying handleA didn't pick up mutated fs.
  options.fs = undefined;
  const handleB = openBeltLibrary(options);

  // Poison the shared options object before any operation runs.
  options.root = poisonRoot;
  options.read = poisonReader.read;
  options.now = clockPoison.now;
  options.fs = {
    mkdir: async () => {
      throw new Error("poison fs must never be called");
    },
  };

  const savedV1A = makeLocalBelt({
    name: "twin-belt",
    version: "1.0.0",
    description: "A saved v1",
    fingerprint: FINGERPRINT_A,
  });
  const savedV2A = makeLocalBelt({
    name: "twin-belt",
    version: "2.0.0",
    description: "A saved v2",
    fingerprint: FINGERPRINT_B,
  });
  const importedV1A = makePortableBelt({
    name: "twin-belt",
    version: "1.0.0",
    description: "A imported v1",
    skillName: "skill-a",
  });

  const savedV1B = makeLocalBelt({
    name: "twin-belt",
    version: "1.0.0",
    description: "B saved v1",
    fingerprint: FINGERPRINT_B,
  });
  const importedV1B = makePortableBelt({
    name: "twin-belt",
    version: "1.0.0",
    description: "B imported v1",
    skillName: "skill-b-one",
  });
  const importedV2B = makePortableBelt({
    name: "twin-belt",
    version: "2.0.0",
    description: "B imported v2",
    skillName: "skill-b-two",
  });

  // Interleaved first writes for saved and imported twins.
  const putSavedA = await handleA.put(savedV1A, "saved");
  const putSavedB = await handleB.put(savedV1B, "saved");
  const putImportedA = await handleA.put(importedV1A, "imported");
  const putImportedB = await handleB.put(importedV1B, "imported");

  assert.equal(putSavedA.status, "stored");
  assert.equal(putSavedB.status, "stored");
  assert.equal(putImportedA.status, "stored");
  assert.equal(putImportedB.status, "stored");

  assert.equal(putSavedA.entry.storedAt, "2026-01-01T00:00:01.000Z");
  assert.equal(putSavedB.entry.storedAt, "2026-06-01T00:00:01.000Z");
  assert.equal(putImportedA.entry.storedAt, "2026-01-01T00:00:02.000Z");
  assert.equal(putImportedB.entry.storedAt, "2026-06-01T00:00:02.000Z");

  // Origin boundary: portable validator rejects local-only belt for imported origin.
  assert.equal((await handleA.put(savedV1A, "imported")).status, "invalid");
  assert.equal((await handleB.put(savedV1B, "imported")).status, "invalid");

  // Interleaved reads stay isolated to each handle's root.
  const [listA, listB] = await Promise.all([handleA.list(), handleB.list()]);
  assert.deepEqual(listA.unreadable, []);
  assert.deepEqual(listB.unreadable, []);
  assert.equal(listA.entries.length, 2);
  assert.equal(listB.entries.length, 2);
  assert.equal((await handleA.get(putSavedA.entry.id))?.text, savedV1A);
  assert.equal((await handleB.get(putSavedB.entry.id))?.text, savedV1B);

  // Interleaved conditional replacements: mutate options between calls as well.
  options.root = rootB;
  options.read = readerB.read;
  options.now = clockB.now;
  const replaceSavedA = await handleA.replaceIfUnchanged(
    putSavedA.entry.id,
    savedV1A,
    savedV2A,
    "saved",
  );

  options.root = rootA;
  options.read = readerA.read;
  options.now = clockA.now;
  const replaceImportedB = await handleB.replaceIfUnchanged(
    putImportedB.entry.id,
    importedV1B,
    importedV2B,
    "imported",
  );

  // Mismatched origin and stale expectedText are refused with no side effects.
  const wrongOrigin = await handleA.replaceIfUnchanged(
    putSavedA.entry.id,
    savedV2A,
    importedV1A,
    "imported",
  );
  const staleText = await handleB.replaceIfUnchanged(
    putImportedB.entry.id,
    importedV1B,
    importedV1A,
    "imported",
  );

  assert.equal(replaceSavedA.status, "stored");
  assert.equal(replaceSavedA.entry.storedAt, "2026-01-01T00:00:03.000Z");
  assert.equal(replaceImportedB.status, "stored");
  assert.equal(replaceImportedB.entry.storedAt, "2026-06-01T00:00:03.000Z");
  assert.equal(wrongOrigin.status, "changed");
  assert.equal(staleText.status, "changed");

  // Clocks stayed live and bound to the right handle.
  assert.deepEqual(clockA.calls, [
    "2026-01-01T00:00:01.000Z",
    "2026-01-01T00:00:02.000Z",
    "2026-01-01T00:00:03.000Z",
  ]);
  assert.deepEqual(clockB.calls, [
    "2026-06-01T00:00:01.000Z",
    "2026-06-01T00:00:02.000Z",
    "2026-06-01T00:00:03.000Z",
  ]);
  assert.deepEqual(clockPoison.calls, []);

  // Verify final state through fresh handles against rootA and rootB.
  const freshA = openBeltLibrary({
    root: rootA,
    read: makeReader("freshA").read,
    now: () => new Date("2026-12-31T00:00:00.000Z"),
  });
  const freshB = openBeltLibrary({
    root: rootB,
    read: makeReader("freshB").read,
    now: () => new Date("2026-12-31T00:00:00.000Z"),
  });

  const finalA = await freshA.list();
  const finalB = await freshB.list();
  assert.deepEqual(finalA.unreadable, []);
  assert.deepEqual(finalB.unreadable, []);
  assert.deepEqual(finalA.entries.length, 2);
  assert.deepEqual(finalB.entries.length, 2);

  assert.deepEqual(await freshA.get(putSavedA.entry.id), replaceSavedA.entry);
  assert.deepEqual(await freshA.get(putImportedA.entry.id), putImportedA.entry);
  assert.deepEqual(await freshB.get(putSavedB.entry.id), putSavedB.entry);
  assert.deepEqual(
    await freshB.get(putImportedB.entry.id),
    replaceImportedB.entry,
  );

  // Poison root was never created; no stray temp files in either real root.
  await assert.rejects(stat(poisonRoot), { code: "ENOENT" });
  assert.equal((await readdir(rootA)).length, 2);
  assert.equal((await readdir(rootB)).length, 2);
});

test("mutating options mid-operation across async steps does not redirect listing, staging, or replacement", async (t) => {
  const rootA = await sandbox(t, "belt-async-a-");
  const poisonRoot = join(await sandbox(t, "belt-async-poison-"), "never");
  const clockA = makeClock([
    "2026-03-01T10:00:01.000Z",
    "2026-03-01T10:00:02.000Z",
  ]);
  const clockPoison = makeClock(["2099-09-09T09:09:09.000Z"]);
  const readerA = makeReader("asyncA");

  const readdirEntered = deferred();
  const readdirRelease = deferred();
  const lstatEntered = deferred();
  const lstatRelease = deferred();
  const nodeFs = await import("node:fs/promises");

  const options = {
    root: rootA,
    read: readerA.read,
    now: clockA.now,
    fs: {
      readdir: async (path) => {
        readdirEntered.resolve(path);
        await readdirRelease.promise;
        return nodeFs.readdir(path);
      },
      lstat: async (path) => {
        lstatEntered.resolve(path);
        await lstatRelease.promise;
        return nodeFs.lstat(path);
      },
    },
  };

  const handleA = openBeltLibrary(options);

  const v1 = makeLocalBelt({
    name: "async-belt",
    version: "1.0.0",
    description: "v1",
    fingerprint: FINGERPRINT_A,
  });
  const v2 = makeLocalBelt({
    name: "async-belt",
    version: "2.0.0",
    description: "v2",
    fingerprint: FINGERPRINT_B,
  });

  // Seed via an unpaused handle.
  const seeder = openBeltLibrary({
    root: rootA,
    read: makeReader("seed").read,
    now: clockA.now,
  });
  const seeded = await seeder.put(v1, "saved");
  assert.equal(seeded.status, "stored");

  // Start list() and pause inside readdir; mutate options before releasing.
  const listPromise = handleA.list();
  const seenListRoot = await readdirEntered.promise;
  assert.equal(seenListRoot, rootA);

  options.root = poisonRoot;
  options.read = () => {
    throw new Error("mutated reader called during list");
  };
  options.now = clockPoison.now;

  readdirRelease.resolve();
  // Release lstat entered by list() reading the entry.
  await lstatEntered.promise;
  lstatRelease.resolve();
  const resolvedList = await listPromise;
  assert.deepEqual(resolvedList.unreadable, []);
  assert.equal(resolvedList.entries.length, 1);
  assert.equal(resolvedList.entries[0].text, v1);

  // Run conditional replacement while options are still poisoned.
  const replaced = await handleA.replaceIfUnchanged(
    seeded.entry.id,
    v1,
    v2,
    "saved",
  );
  assert.equal(replaced.status, "stored");
  assert.equal(replaced.entry.storedAt, "2026-03-01T10:00:02.000Z");
  assert.deepEqual(clockPoison.calls, []);
  await assert.rejects(stat(poisonRoot), { code: "ENOENT" });

  // Verify on disk with a fresh handle.
  const fresh = openBeltLibrary({
    root: rootA,
    read: makeReader("verify").read,
    now: () => new Date("2026-12-31T00:00:00.000Z"),
  });
  assert.deepEqual(await fresh.get(seeded.entry.id), replaced.entry);
});
