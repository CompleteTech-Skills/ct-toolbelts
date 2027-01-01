import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";

function beltId(origin, name) {
  return createHash("sha256").update(`${origin}\0${name}`).digest("hex");
}

async function sandbox(t, prefix) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), prefix)));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function makeClock(timestamps) {
  let index = 0;
  return () => {
    const iso = timestamps[Math.min(index, timestamps.length - 1)];
    index += 1;
    return new Date(iso);
  };
}

function makeReader(label) {
  const calls = [];
  const read = (text, origin) => {
    calls.push({ label, origin });
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      return {
        ok: false,
        problems: [
          {
            field: "text",
            line: 1,
            message: `${label}: invalid JSON`,
            fix: "Fix syntax",
          },
        ],
      };
    }
    if (data.crash === true) {
      throw new Error(`${label}: reader crashed`);
    }
    if (data.rejectFor === label || data.rejectFor === "all") {
      return {
        ok: false,
        problems: [
          {
            field: "version",
            line: 3,
            message: `${label}: rejected ${data.name} (${origin})`,
            fix: `Update for ${label}`,
            extra: "ignored-by-projection",
          },
        ],
      };
    }
    if (typeof data.name !== "string" || typeof data.version !== "string") {
      return {
        ok: false,
        problems: [
          {
            field: "name",
            message: `${label}: missing identity`,
          },
        ],
      };
    }
    return {
      ok: true,
      belt: { name: data.name, version: data.version },
    };
  };
  return { read, calls };
}

function beltText(payload, eol = "\n") {
  return JSON.stringify(payload) + eol;
}

async function writeRawRecord(root, filename, content) {
  await writeFile(join(root, filename), content, "utf8");
}

function sortByFile(items) {
  return [...items].sort((a, b) =>
    a.file < b.file ? -1 : a.file > b.file ? 1 : 0,
  );
}

test("listDetailed stays bound to open-time root and reader when options are reused before listing", async (t) => {
  const rootA = await sandbox(t, "belt-det-a-");
  const rootB = await sandbox(t, "belt-det-b-");
  const poisonRoot = join(
    await sandbox(t, "belt-det-poison-"),
    "never-created",
  );

  const readerA = makeReader("A");
  const readerB = makeReader("B");
  const poisonCalls = [];
  const poisonRead = () => {
    poisonCalls.push("read");
    throw new Error("poison reader must never be called");
  };

  const options = {
    root: rootA,
    read: readerA.read,
    now: makeClock([
      "2026-01-01T00:00:01.000Z",
      "2026-01-01T00:00:02.000Z",
      "2026-01-01T00:00:03.000Z",
    ]),
    fs: undefined,
  };
  const handleA = openBeltLibrary(options);

  options.root = rootB;
  options.read = readerB.read;
  options.now = makeClock([
    "2026-02-01T00:00:01.000Z",
    "2026-02-01T00:00:02.000Z",
    "2026-02-01T00:00:03.000Z",
  ]);
  const handleB = openBeltLibrary(options);

  // Poison the shared options object before any operation runs.
  options.root = poisonRoot;
  options.read = poisonRead;
  options.now = () => new Date("2099-01-01T00:00:00.000Z");
  options.fs = {
    readdir: async () => {
      throw new Error("poison fs must never be called");
    },
  };

  // Seed accepted belts with overlapping names across distinct origins.
  const aSharedSavedText = beltText(
    { name: "shared-belt", version: "1.0.0", owner: "A" },
    "\r\n",
  );
  const aSharedImportedText = beltText({
    name: "shared-belt",
    version: "1.1.0",
    owner: "A",
  });
  const aOnlyText = beltText({
    name: "alpha-only",
    version: "0.9.0",
    owner: "A",
  });

  const bSharedSavedText = beltText({
    name: "shared-belt",
    version: "2.0.0",
    owner: "B",
  });
  const bSharedImportedText = beltText({
    name: "shared-belt",
    version: "2.1.0",
    owner: "B",
  });
  const bOnlyText = beltText({
    name: "zeta-only",
    version: "3.0.0",
    owner: "B",
  });

  const putA1 = await handleA.put(aSharedSavedText, "saved");
  const putA2 = await handleA.put(aSharedImportedText, "imported");
  const putA3 = await handleA.put(aOnlyText, "saved");
  const putB1 = await handleB.put(bSharedSavedText, "saved");
  const putB2 = await handleB.put(bSharedImportedText, "imported");
  const putB3 = await handleB.put(bOnlyText, "imported");

  assert.equal(putA1.status, "stored");
  assert.equal(putA2.status, "stored");
  assert.equal(putA3.status, "stored");
  assert.equal(putB1.status, "stored");
  assert.equal(putB2.status, "stored");
  assert.equal(putB3.status, "stored");

  // Add a rejected record in each root that only that handle's reader rejects.
  const rejectedAId = beltId("imported", "reject-me-a");
  const rejectedAFile = `${rejectedAId}.json`;
  await writeRawRecord(
    rootA,
    rejectedAFile,
    JSON.stringify({
      format: 1,
      origin: "imported",
      storedAt: "2026-01-02T00:00:00.000Z",
      text: beltText({ name: "reject-me-a", version: "0.1.0", rejectFor: "A" }),
    }),
  );

  const rejectedBId = beltId("saved", "reject-me-b");
  const rejectedBFile = `${rejectedBId}.json`;
  await writeRawRecord(
    rootB,
    rejectedBFile,
    JSON.stringify({
      format: 1,
      origin: "saved",
      storedAt: "2026-02-02T00:00:00.000Z",
      text: beltText({ name: "reject-me-b", version: "0.2.0", rejectFor: "B" }),
    }),
  );

  // Add unreadable records covering distinct failure classifications.
  const badJsonFileA = `${"a".repeat(64)}.json`;
  const badFormatFileA = `${"b".repeat(64)}.json`;
  const throwFileA = `${"c".repeat(64)}.json`;
  const badNameFileA = "not-an-id.json";

  await writeRawRecord(rootA, badJsonFileA, "{not json");
  await writeRawRecord(
    rootA,
    badFormatFileA,
    JSON.stringify({
      format: 2,
      origin: "imported",
      storedAt: "2026-01-03T00:00:00.000Z",
      text: "{}",
    }),
  );
  await writeRawRecord(
    rootA,
    throwFileA,
    JSON.stringify({
      format: 1,
      origin: "saved",
      storedAt: "2026-01-03T00:00:01.000Z",
      text: beltText({ name: "boom-a", version: "1.0.0", crash: true }),
    }),
  );
  await writeRawRecord(rootA, badNameFileA, "{}");

  const mismatchFileB = `${"d".repeat(64)}.json`;
  const badJsonFileB = `${"e".repeat(64)}.json`;
  await writeRawRecord(
    rootB,
    mismatchFileB,
    JSON.stringify({
      format: 1,
      origin: "saved",
      storedAt: "2026-02-03T00:00:00.000Z",
      text: beltText({ name: "wrong-hash-b", version: "1.0.0" }),
    }),
  );
  await writeRawRecord(rootB, badJsonFileB, "corrupt");

  // Non-JSON file should be ignored by both list() and listDetailed().
  await writeRawRecord(rootA, "ignore.txt", "notes");
  await writeRawRecord(rootB, "ignore.txt", "notes");

  const [detailedA, listA, detailedB, listB] = await Promise.all([
    handleA.listDetailed(),
    handleA.list(),
    handleB.listDetailed(),
    handleB.list(),
  ]);

  // Verify entry ordering (name, then id) and agreement with ordinary reads.
  const expectedAEntries = [putA3.entry, putA1.entry, putA2.entry]
    .sort((a, b) =>
      a.name < b.name
        ? -1
        : a.name > b.name
          ? 1
          : a.id < b.id
            ? -1
            : a.id > b.id
              ? 1
              : 0,
    )
    .map(({ text: _text, ...meta }) => meta);

  const expectedBEntries = [putB1.entry, putB2.entry, putB3.entry]
    .sort((a, b) =>
      a.name < b.name
        ? -1
        : a.name > b.name
          ? 1
          : a.id < b.id
            ? -1
            : a.id > b.id
              ? 1
              : 0,
    )
    .map(({ text: _text, ...meta }) => meta);

  assert.deepEqual(detailedA.entries, expectedAEntries);
  assert.deepEqual(
    detailedA.entries,
    listA.entries.map(({ text: _text, ...meta }) => meta),
  );
  assert.deepEqual(detailedB.entries, expectedBEntries);
  assert.deepEqual(
    detailedB.entries,
    listB.entries.map(({ text: _text, ...meta }) => meta),
  );

  for (const entry of detailedA.entries) {
    assert.equal("text" in entry, false);
    const individual = await handleA.get(entry.id);
    assert.ok(individual);
    assert.equal(individual.id, entry.id);
    assert.equal(individual.origin, entry.origin);
    assert.equal(individual.storedAt, entry.storedAt);
    assert.equal(individual.name, entry.name);
    assert.equal(individual.version, entry.version);
  }
  for (const entry of detailedB.entries) {
    assert.equal("text" in entry, false);
    const individual = await handleB.get(entry.id);
    assert.ok(individual);
    assert.equal(individual.id, entry.id);
    assert.equal(individual.origin, entry.origin);
    assert.equal(individual.storedAt, entry.storedAt);
    assert.equal(individual.name, entry.name);
    assert.equal(individual.version, entry.version);
  }

  // Verify rejected diagnostics come from each handle's own reader.
  assert.deepEqual(detailedA.rejected, [
    {
      file: rejectedAFile,
      origin: "imported",
      problems: [
        {
          field: "version",
          line: 3,
          message: "A: rejected reject-me-a (imported)",
          fix: "Update for A",
        },
      ],
    },
  ]);
  assert.deepEqual(detailedB.rejected, [
    {
      file: rejectedBFile,
      origin: "saved",
      problems: [
        {
          field: "version",
          line: 3,
          message: "B: rejected reject-me-b (saved)",
          fix: "Update for B",
        },
      ],
    },
  ]);

  // Verify unreadable ordering and origin classification.
  assert.deepEqual(
    detailedA.unreadable,
    sortByFile([
      { file: badJsonFileA },
      { file: badFormatFileA, origin: "imported" },
      { file: throwFileA, origin: "saved" },
      { file: badNameFileA },
    ]),
  );
  assert.deepEqual(
    detailedB.unreadable,
    sortByFile([
      { file: mismatchFileB, origin: "saved" },
      { file: badJsonFileB },
    ]),
  );

  // Storage format preserved on disk for accepted belts.
  const rawStoredA = JSON.parse(
    await readFile(join(rootA, `${putA1.entry.id}.json`), "utf8"),
  );
  assert.deepEqual(rawStoredA, {
    format: 1,
    origin: "saved",
    storedAt: "2026-01-01T00:00:01.000Z",
    text: aSharedSavedText,
  });

  // Poison reader and poison root were never touched.
  assert.deepEqual(poisonCalls, []);
  await assert.rejects(stat(poisonRoot), { code: "ENOENT" });
  assert.ok(readerA.calls.every((call) => call.label === "A"));
  assert.ok(readerB.calls.every((call) => call.label === "B"));
});

test("reusing options during a delayed listDetailed does not redirect directory enumeration or validation", async (t) => {
  const rootA = await sandbox(t, "belt-det-delay-a-");
  const rootB = await sandbox(t, "belt-det-delay-b-");
  const poisonRoot = join(
    await sandbox(t, "belt-det-delay-poison-"),
    "never-created",
  );

  const readerA = makeReader("delayA");
  const readerB = makeReader("delayB");

  const readdirEntered = deferred();
  const readdirRelease = deferred();
  let pauseNextReaddir = true;

  const options = {
    root: rootA,
    read: readerA.read,
    now: makeClock(["2026-04-01T00:00:01.000Z"]),
    fs: {
      readdir: async (path) => {
        if (pauseNextReaddir) {
          pauseNextReaddir = false;
          readdirEntered.resolve(path);
          await readdirRelease.promise;
        }
        return readdir(path);
      },
    },
  };

  const handleA = openBeltLibrary(options);

  // Seed rootA and rootB with overlapping name, distinct versions and origins.
  const seedA = await openBeltLibrary({
    root: rootA,
    read: makeReader("seedA").read,
    now: makeClock(["2026-04-01T00:00:01.000Z"]),
  }).put(beltText({ name: "overlap", version: "1.0.0" }), "saved");
  assert.equal(seedA.status, "stored");

  const rejectedAFile = `${beltId("saved", "overlap-bad")}.json`;
  await writeRawRecord(
    rootA,
    rejectedAFile,
    JSON.stringify({
      format: 1,
      origin: "saved",
      storedAt: "2026-04-01T00:00:02.000Z",
      text: beltText({
        name: "overlap-bad",
        version: "0.1.0",
        rejectFor: "delayA",
      }),
    }),
  );

  // Start handleA.listDetailed() and pause before readdir returns.
  const pendingA = handleA.listDetailed();
  const seenRoot = await readdirEntered.promise;
  assert.equal(seenRoot, rootA);

  // Reuse options for handleB while handleA.listDetailed() is suspended.
  options.root = rootB;
  options.read = readerB.read;
  options.now = makeClock(["2026-05-01T00:00:01.000Z"]);
  options.fs = undefined;
  const handleB = openBeltLibrary(options);

  const seedB = await handleB.put(
    beltText({ name: "overlap", version: "9.0.0" }),
    "imported",
  );
  assert.equal(seedB.status, "stored");
  const unreadableBFile = `${"f".repeat(64)}.json`;
  await writeRawRecord(rootB, unreadableBFile, "broken");

  // Poison options before releasing handleA's delayed listing.
  options.root = poisonRoot;
  options.read = () => {
    throw new Error("mutated reader must not validate handleA entries");
  };
  options.now = () => new Date("2099-01-01T00:00:00.000Z");

  const resultB = await handleB.listDetailed();
  readdirRelease.resolve();
  const resultA = await pendingA;

  // Each handle sees only its own root's entries and diagnostics.
  assert.deepEqual(resultA.entries, [
    {
      id: seedA.entry.id,
      origin: "saved",
      storedAt: "2026-04-01T00:00:01.000Z",
      name: "overlap",
      version: "1.0.0",
    },
  ]);
  assert.deepEqual(resultA.rejected, [
    {
      file: rejectedAFile,
      origin: "saved",
      problems: [
        {
          field: "version",
          line: 3,
          message: "delayA: rejected overlap-bad (saved)",
          fix: "Update for delayA",
        },
      ],
    },
  ]);
  assert.deepEqual(resultA.unreadable, []);

  assert.deepEqual(resultB.entries, [
    {
      id: seedB.entry.id,
      origin: "imported",
      storedAt: "2026-05-01T00:00:01.000Z",
      name: "overlap",
      version: "9.0.0",
    },
  ]);
  assert.deepEqual(resultB.rejected, []);
  assert.deepEqual(resultB.unreadable, [{ file: unreadableBFile }]);

  // Ordinary reads agree with detailed listings on accepted belts.
  assert.deepEqual(await handleA.get(seedA.entry.id), seedA.entry);
  assert.deepEqual(await handleB.get(seedB.entry.id), seedB.entry);
  await assert.rejects(stat(poisonRoot), { code: "ENOENT" });
});
