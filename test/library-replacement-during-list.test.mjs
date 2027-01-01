import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const SHARED_NAME = "shared-race-belt";
const UNRELATED_NAME = "unrelated-alpha-belt";

const readByOrigin = (text, origin) =>
  readBelt(text, origin === "saved" ? "local" : "portable");

function textFor(name, origin, version, detail, digestChar) {
  const lines = [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: ${JSON.stringify(detail)}`,
    "license: CC-BY-4.0",
    "tasks:",
    `  - ${JSON.stringify(`check ${detail}`)}`,
    "category: testing-and-quality",
    "items:",
    "  - kind: tool",
    "    server: synthetic-server",
    ...(origin === "imported"
      ? ["    package: npm:@example/synthetic-server@1.0.0"]
      : []),
    "    tools:",
    "      - name: inspect",
    `        fingerprint: sha256:${digestChar.repeat(64)}`,
  ];
  return `${lines.join("\n")}\n`;
}

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function rootFor(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "library-list-race-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function makeClock(isoTimes) {
  let index = 0;
  return () => {
    const value = isoTimes[Math.min(index, isoTimes.length - 1)];
    index += 1;
    return new Date(value);
  };
}

function createListPauseFs(orderedFileNames) {
  const allReadsStarted = deferred();
  const firstReadDone = deferred();
  const pausedAfterFirst = deferred();
  const resume = deferred();
  let reads = 0;
  const readOrder = [];
  const started = new Set();

  return {
    allReadsStarted: allReadsStarted.promise,
    releaseFirst: () => pausedAfterFirst.resolve(),
    firstReadDone: firstReadDone.promise,
    resume: () => resume.resolve(),
    readOrder,
    fs: {
      async readdir(path) {
        const actual = await readdir(path);
        assert.deepEqual(
          new Set(actual),
          new Set(orderedFileNames),
          "directory should contain the expected belt records before listing",
        );
        return [...orderedFileNames];
      },
      async readFile(path, encoding) {
        const name = basename(path);
        started.add(name);
        if (started.size === orderedFileNames.length) {
          allReadsStarted.resolve();
        }
        if (name === orderedFileNames[0]) {
          await pausedAfterFirst.promise;
        } else {
          await resume.promise;
        }
        const content = await readFile(path, encoding);
        reads += 1;
        readOrder.push(name);
        if (reads === 1) firstReadDone.resolve();
        return content;
      },
    },
  };
}

function assertMatchesOneSnapshot(entry, allowedById, label) {
  const allowed = allowedById.get(entry.id);
  assert.ok(allowed, `${label}: unexpected entry id ${entry.id}`);
  const match = allowed.find(
    (candidate) =>
      candidate.id === entry.id &&
      candidate.name === entry.name &&
      candidate.origin === entry.origin &&
      candidate.version === entry.version &&
      candidate.storedAt === entry.storedAt &&
      candidate.text === entry.text,
  );
  assert.ok(
    match,
    `${label}: entry fields do not belong to a single complete snapshot for ${entry.id}`,
  );
  return match;
}

function sortEntries(entries) {
  return [...entries].sort((a, b) =>
    a.name < b.name
      ? -1
      : a.name > b.name
        ? 1
        : a.id < b.id
          ? -1
          : a.id > b.id
            ? 1
            : 0,
  );
}

async function assertFreshListMatchesGets(reader, expectedIds) {
  const fresh = await reader.list();
  assert.deepEqual(fresh.unreadable, []);
  const direct = [];
  for (const id of expectedIds) {
    const entry = await reader.get(id);
    assert.ok(entry, `direct get should find entry ${id}`);
    direct.push(entry);
  }
  assert.deepEqual(fresh.entries, sortEntries(direct));
  return fresh.entries;
}

test("list paused after one record returns coherent per-entry tuples across concurrent same-name replacements", async (t) => {
  for (const firstOrigin of ["saved", "imported"]) {
    await t.test(`first record read is ${firstOrigin}`, async (t) => {
      const root = await rootFor(t);
      const t1Saved = "2026-12-30T10:00:01.000Z";
      const t1Imported = "2026-12-30T10:00:02.000Z";
      const t2Saved = "2026-12-30T10:01:01.000Z";
      const t2Imported = "2026-12-30T10:01:02.000Z";
      const t3Saved = "2026-12-30T10:02:01.000Z";
      const t3Imported = "2026-12-30T10:02:02.000Z";

      const savedV1 = textFor(SHARED_NAME, "saved", "1.0.0", "saved v1", "a");
      const importedV1 = textFor(
        SHARED_NAME,
        "imported",
        "1.0.0",
        "imported v1",
        "b",
      );
      const savedV2 = textFor(SHARED_NAME, "saved", "2.0.0", "saved v2", "c");
      const importedV2 = textFor(
        SHARED_NAME,
        "imported",
        "2.0.0",
        "imported v2",
        "d",
      );
      const savedV3 = textFor(SHARED_NAME, "saved", "3.0.0", "saved v3", "e");
      const importedV3 = textFor(
        SHARED_NAME,
        "imported",
        "3.0.0",
        "imported v3",
        "f",
      );

      const writer = openBeltLibrary({
        root,
        read: readByOrigin,
        now: makeClock([
          t1Saved,
          t1Imported,
          t2Saved,
          t2Imported,
          t3Saved,
          t3Imported,
        ]),
      });

      const initSaved = await writer.put(savedV1, "saved");
      const initImported = await writer.put(importedV1, "imported");
      assert.equal(initSaved.status, "stored");
      assert.equal(initImported.status, "stored");
      assert.equal(initSaved.entry.name, initImported.entry.name);
      assert.notEqual(initSaved.entry.id, initImported.entry.id);

      const savedId = initSaved.entry.id;
      const importedId = initImported.entry.id;
      const orderedFiles =
        firstOrigin === "saved"
          ? [`${savedId}.json`, `${importedId}.json`]
          : [`${importedId}.json`, `${savedId}.json`];

      const pause = createListPauseFs(orderedFiles);
      const pausedReader = openBeltLibrary({
        root,
        read: readByOrigin,
        now: makeClock(["2026-12-30T10:59:00.000Z"]),
        fs: pause.fs,
      });

      const listPromise = pausedReader.list();
      await pause.allReadsStarted;
      pause.releaseFirst();
      await pause.firstReadDone;

      // Second handle replaces both the saved belt and the same-named import while list() is paused.
      const nextSaved = await writer.put(savedV2, "saved", { replace: true });
      const nextImported = await writer.put(importedV2, "imported", {
        replace: true,
      });
      assert.equal(nextSaved.status, "stored");
      assert.equal(nextImported.status, "stored");
      assert.equal(nextSaved.entry.id, savedId);
      assert.equal(nextImported.entry.id, importedId);

      pause.resume();
      const raced = await listPromise;

      assert.deepEqual(new Set(pause.readOrder), new Set(orderedFiles));
      assert.deepEqual(raced.unreadable, []);
      assert.equal(raced.entries.length, 2);

      const allowedById = new Map([
        [savedId, [initSaved.entry, nextSaved.entry]],
        [importedId, [initImported.entry, nextImported.entry]],
      ]);

      for (const entry of raced.entries) {
        assertMatchesOneSnapshot(entry, allowedById, "raced list");
      }

      const byOrigin = new Map(raced.entries.map((e) => [e.origin, e]));
      const secondOrigin = firstOrigin === "saved" ? "imported" : "saved";
      const firstInit =
        firstOrigin === "saved" ? initSaved.entry : initImported.entry;
      const secondNext =
        secondOrigin === "saved" ? nextSaved.entry : nextImported.entry;

      // Different entries are allowed to reflect different instants.
      assert.deepEqual(byOrigin.get(firstOrigin), firstInit);
      assert.deepEqual(byOrigin.get(secondOrigin), secondNext);

      // Each returned text works as a conditional replacement expectation only while current.
      const candidateV3ByOrigin = { saved: savedV3, imported: importedV3 };
      const currentV2ById = new Map([
        [savedId, nextSaved.entry],
        [importedId, nextImported.entry],
      ]);
      const expectedFinalById = new Map(currentV2ById);

      for (const entry of raced.entries) {
        const result = await writer.replaceIfUnchanged(
          entry.id,
          entry.text,
          candidateV3ByOrigin[entry.origin],
          entry.origin,
        );
        if (entry.origin === firstOrigin) {
          assert.equal(result.status, "changed");
          assert.deepEqual(
            await writer.get(entry.id),
            currentV2ById.get(entry.id),
          );
        } else {
          assert.equal(result.status, "stored");
          assert.equal(result.entry.id, entry.id);
          assert.equal(result.entry.origin, entry.origin);
          assert.equal(result.entry.version, "3.0.0");
          assert.equal(result.entry.text, candidateV3ByOrigin[entry.origin]);
          expectedFinalById.set(entry.id, result.entry);
        }
      }

      // A later fresh listing agrees with direct reads.
      const freshReader = openBeltLibrary({
        root,
        read: readByOrigin,
        now: makeClock(["2026-12-30T11:00:00.000Z"]),
      });
      const freshEntries = await assertFreshListMatchesGets(freshReader, [
        savedId,
        importedId,
      ]);
      assert.deepEqual(
        freshEntries,
        sortEntries([...expectedFinalById.values()]),
      );

      // No stray temp files remain after concurrent replacements and listing.
      assert.deepEqual(
        new Set(await readdir(root)),
        new Set([`${savedId}.json`, `${importedId}.json`]),
      );
    });
  }
});

test("list paused after an unrelated record observes updated saved and same-named imported entries without mixed fields", async (t) => {
  const root = await rootFor(t);
  const t1Unrelated = "2026-12-30T12:00:01.000Z";
  const t1Saved = "2026-12-30T12:00:02.000Z";
  const t1Imported = "2026-12-30T12:00:03.000Z";
  const t2Unrelated = "2026-12-30T12:01:01.000Z";
  const t2Saved = "2026-12-30T12:01:02.000Z";
  const t2Imported = "2026-12-30T12:01:03.000Z";
  const t3Saved = "2026-12-30T12:02:02.000Z";
  const t3Imported = "2026-12-30T12:02:03.000Z";

  const unrelatedV1 = textFor(
    UNRELATED_NAME,
    "saved",
    "1.0.0",
    "unrelated v1",
    "1",
  );
  const unrelatedV2 = textFor(
    UNRELATED_NAME,
    "saved",
    "2.0.0",
    "unrelated v2",
    "2",
  );
  const unrelatedV3 = textFor(
    UNRELATED_NAME,
    "saved",
    "3.0.0",
    "unrelated v3",
    "3",
  );
  const savedV1 = textFor(
    SHARED_NAME,
    "saved",
    "1.0.0",
    "shared saved v1",
    "4",
  );
  const savedV2 = textFor(
    SHARED_NAME,
    "saved",
    "2.0.0",
    "shared saved v2",
    "5",
  );
  const savedV3 = textFor(
    SHARED_NAME,
    "saved",
    "3.0.0",
    "shared saved v3",
    "6",
  );
  const importedV1 = textFor(
    SHARED_NAME,
    "imported",
    "1.0.0",
    "shared imported v1",
    "7",
  );
  const importedV2 = textFor(
    SHARED_NAME,
    "imported",
    "2.0.0",
    "shared imported v2",
    "8",
  );
  const importedV3 = textFor(
    SHARED_NAME,
    "imported",
    "3.0.0",
    "shared imported v3",
    "9",
  );

  const writer = openBeltLibrary({
    root,
    read: readByOrigin,
    now: makeClock([
      t1Unrelated,
      t1Saved,
      t1Imported,
      t2Unrelated,
      t2Saved,
      t2Imported,
      t3Saved,
      t3Imported,
    ]),
  });

  const initUnrelated = await writer.put(unrelatedV1, "saved");
  const initSaved = await writer.put(savedV1, "saved");
  const initImported = await writer.put(importedV1, "imported");
  assert.equal(initUnrelated.status, "stored");
  assert.equal(initSaved.status, "stored");
  assert.equal(initImported.status, "stored");

  const ids = [
    initUnrelated.entry.id,
    initSaved.entry.id,
    initImported.entry.id,
  ];
  const orderedFiles = ids.map((id) => `${id}.json`);
  const pause = createListPauseFs(orderedFiles);
  const pausedReader = openBeltLibrary({
    root,
    read: readByOrigin,
    now: makeClock(["2026-12-30T12:59:00.000Z"]),
    fs: pause.fs,
  });

  const listPromise = pausedReader.list();
  await pause.allReadsStarted;
  pause.releaseFirst();
  await pause.firstReadDone;

  const nextUnrelated = await writer.put(unrelatedV2, "saved", {
    replace: true,
  });
  const nextSaved = await writer.put(savedV2, "saved", { replace: true });
  const nextImported = await writer.put(importedV2, "imported", {
    replace: true,
  });
  assert.equal(nextUnrelated.status, "stored");
  assert.equal(nextSaved.status, "stored");
  assert.equal(nextImported.status, "stored");

  pause.resume();
  const raced = await listPromise;

  assert.deepEqual(new Set(pause.readOrder), new Set(orderedFiles));
  assert.deepEqual(raced.unreadable, []);
  assert.equal(raced.entries.length, 3);

  const allowedById = new Map([
    [initUnrelated.entry.id, [initUnrelated.entry, nextUnrelated.entry]],
    [initSaved.entry.id, [initSaved.entry, nextSaved.entry]],
    [initImported.entry.id, [initImported.entry, nextImported.entry]],
  ]);
  for (const entry of raced.entries) {
    assertMatchesOneSnapshot(entry, allowedById, "three-entry raced list");
  }

  const byId = new Map(raced.entries.map((entry) => [entry.id, entry]));
  assert.deepEqual(byId.get(initUnrelated.entry.id), initUnrelated.entry);
  assert.deepEqual(byId.get(initSaved.entry.id), nextSaved.entry);
  assert.deepEqual(byId.get(initImported.entry.id), nextImported.entry);

  const staleUnrelated = await writer.replaceIfUnchanged(
    initUnrelated.entry.id,
    byId.get(initUnrelated.entry.id).text,
    unrelatedV3,
    "saved",
  );
  assert.equal(staleUnrelated.status, "changed");
  assert.deepEqual(
    await writer.get(initUnrelated.entry.id),
    nextUnrelated.entry,
  );

  const currentSaved = await writer.replaceIfUnchanged(
    initSaved.entry.id,
    byId.get(initSaved.entry.id).text,
    savedV3,
    "saved",
  );
  const currentImported = await writer.replaceIfUnchanged(
    initImported.entry.id,
    byId.get(initImported.entry.id).text,
    importedV3,
    "imported",
  );
  assert.equal(currentSaved.status, "stored");
  assert.equal(currentImported.status, "stored");

  const freshReader = openBeltLibrary({
    root,
    read: readByOrigin,
    now: makeClock(["2026-12-30T13:00:00.000Z"]),
  });
  const freshEntries = await assertFreshListMatchesGets(freshReader, ids);
  assert.deepEqual(
    freshEntries,
    sortEntries([
      nextUnrelated.entry,
      currentSaved.entry,
      currentImported.entry,
    ]),
  );

  assert.deepEqual(new Set(await readdir(root)), new Set(orderedFiles));
});
