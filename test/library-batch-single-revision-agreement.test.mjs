import assert from "node:assert/strict";
import {
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { reopenLibraryBatch } from "../packages/core/src/library-batch-reopen.ts";
import { reconcileLibraryIndividualRead } from "../packages/core/src/library-individual-read-reconciliation.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";

function beltText({ name, version, description }) {
  return `${[
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: ${JSON.stringify(description)}`,
    "license: CC-BY-4.0",
    "tasks:",
    `  - ${JSON.stringify(`check ${name}`)}`,
    "category: testing-and-quality",
    "items:",
    "  - kind: skill",
    "    name: sample-skill",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/sample-skill",
    `    commit: ${COMMIT_A}`,
  ].join("\n")}\n`;
}

function makeLibrary(root, startMinute = 0) {
  let step = 0;
  return openBeltLibrary({
    root,
    read: (contents, origin) =>
      readBelt(contents, origin === "saved" ? "local" : "portable"),
    now: () => new Date(Date.UTC(2026, 6, 1, 12, startMinute, step++)),
  });
}

async function makeTempRoot(t, prefix) {
  const root = await realpath(
    await mkdtemp(join(await realpath(tmpdir()), prefix)),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function snapshotLibraryBytes(root) {
  const names = (await readdir(root)).sort();
  return Promise.all(
    names.map(async (name) => ({
      name,
      bytes: await readFile(join(root, name)),
    })),
  );
}

function assertNoOriginMetadataInBeltText(text) {
  assert.doesNotMatch(text, /(^|\r?\n)origin\s*:/m);
  assert.doesNotMatch(text, /(^|\r?\n)storedAt\s*:/m);
  assert.doesNotMatch(text, /\b(saved|imported)\b/);
}

async function assertAllFilesKeepOriginOutsideBelt(root) {
  const files = await snapshotLibraryBytes(root);
  for (const { name, bytes } of files) {
    assert.ok(name.endsWith(".json"), `expected JSON library record: ${name}`);
    const record = JSON.parse(bytes.toString("utf8"));
    assert.equal(record.format, 1);
    assert.ok(record.origin === "saved" || record.origin === "imported");
    assert.equal(typeof record.storedAt, "string");
    assert.equal(typeof record.text, "string");
    assertNoOriginMetadataInBeltText(record.text);
  }
}

function makeSnapshotReaders(snapshot) {
  let listCalls = 0;
  const byId = new Map(snapshot.entries.map((entry) => [entry.id, entry]));
  return {
    getListCalls: () => listCalls,
    batchReader: {
      async list() {
        listCalls += 1;
        return snapshot;
      },
    },
    individualReader: {
      async readOrThrow(id) {
        return byId.get(id);
      },
    },
  };
}

test("reopenLibraryBatch and reconcileLibraryIndividualRead agree against the same stable snapshot", async (t) => {
  const root = await makeTempRoot(t, "library-batch-single-agreement-");
  const writer = makeLibrary(root, 0);
  const reader = makeLibrary(root, 10);

  const originBeltText = beltText({
    name: "origin-shift",
    version: "1.0.0",
    description: "Belt whose origin changes without changing its contents.",
  });
  const sameVersionInitialText = beltText({
    name: "same-version",
    version: "1.0.0",
    description: "Initial revision at version one.",
  });
  const sameVersionUpdatedText = beltText({
    name: "same-version",
    version: "1.0.0",
    description: "Updated revision keeping version one.",
  });
  const removedBeltText = beltText({
    name: "removed-belt",
    version: "1.0.0",
    description: "Belt removed between snapshots.",
  });
  const untouchedBeltText = beltText({
    name: "untouched-belt",
    version: "1.0.0",
    description: "Belt left untouched between snapshots.",
  });

  const seededOrigin = await writer.put(originBeltText, "saved");
  const seededSameVersion = await writer.put(sameVersionInitialText, "saved");
  const seededRemoved = await writer.put(removedBeltText, "saved");
  const seededUntouched = await writer.put(untouchedBeltText, "saved");
  assert.equal(seededOrigin.status, "stored");
  assert.equal(seededSameVersion.status, "stored");
  assert.equal(seededRemoved.status, "stored");
  assert.equal(seededUntouched.status, "stored");

  const initialSnapshot = await reader.list();
  assert.deepEqual(initialSnapshot.unreadable, []);
  assert.equal(initialSnapshot.entries.length, 4);

  const findById = (id) => {
    const entry = initialSnapshot.entries.find((item) => item.id === id);
    assert.ok(entry, `missing entry ${id}`);
    return entry;
  };

  const selectedOrigin = findById(seededOrigin.entry.id);
  const selectedSameVersion = findById(seededSameVersion.entry.id);
  const selectedRemoved = findById(seededRemoved.entry.id);
  const selectedUntouched = findById(seededUntouched.entry.id);

  // Confirm initial snapshot agrees across all four selections before mutations.
  const initialBytes = await snapshotLibraryBytes(root);
  const initialReaders = makeSnapshotReaders(initialSnapshot);
  const initialOrder = [
    selectedOrigin,
    selectedSameVersion,
    selectedRemoved,
    selectedUntouched,
  ];
  const initialBatch = await reopenLibraryBatch(
    initialOrder,
    initialReaders.batchReader,
  );
  const initialIndividual = await Promise.all(
    initialOrder.map((entry) =>
      reconcileLibraryIndividualRead(entry, initialReaders.individualReader),
    ),
  );
  assert.equal(initialReaders.getListCalls(), 1);
  assert.deepEqual(
    initialBatch.map((row) => row.status),
    ["unchanged", "unchanged", "unchanged", "unchanged"],
  );
  assert.deepEqual(
    initialIndividual.map((row) => row.status),
    ["unchanged", "unchanged", "unchanged", "unchanged"],
  );
  for (let i = 0; i < initialOrder.length; i += 1) {
    assert.deepEqual(initialBatch[i].entry, initialOrder[i]);
    assert.deepEqual(initialIndividual[i].entry, initialOrder[i]);
  }
  assert.deepEqual(await snapshotLibraryBytes(root), initialBytes);

  // Between snapshots: change just the origin of one entry, replace another at
  // the same version, remove one, and leave one untouched.
  await rm(join(root, `${selectedOrigin.id}.json`));
  const reimportedOrigin = await writer.put(originBeltText, "imported");
  assert.equal(reimportedOrigin.status, "stored");
  assert.notEqual(reimportedOrigin.entry.id, selectedOrigin.id);
  assert.equal(reimportedOrigin.entry.name, selectedOrigin.name);
  assert.equal(reimportedOrigin.entry.version, selectedOrigin.version);
  assert.equal(reimportedOrigin.entry.text, selectedOrigin.text);
  assert.equal(reimportedOrigin.entry.origin, "imported");

  const replacedSameVersion = await writer.put(
    sameVersionUpdatedText,
    "saved",
    {
      replace: true,
    },
  );
  assert.equal(replacedSameVersion.status, "stored");
  assert.equal(replacedSameVersion.entry.id, selectedSameVersion.id);
  assert.equal(replacedSameVersion.entry.version, selectedSameVersion.version);
  assert.notEqual(replacedSameVersion.entry.text, selectedSameVersion.text);

  await rm(join(root, `${selectedRemoved.id}.json`));

  const afterMutationBytes = await snapshotLibraryBytes(root);
  await assertAllFilesKeepOriginOutsideBelt(root);

  // Capture a single stable snapshot after mutations.
  const nextSnapshot = await reader.list();
  assert.deepEqual(nextSnapshot.unreadable, []);
  assert.equal(nextSnapshot.entries.length, 3);

  const expectedBatchByKey = {
    origin: {
      status: "alternative",
      alternative: reimportedOrigin.entry,
    },
    sameVersion: {
      status: "revised",
      entry: replacedSameVersion.entry,
      differences: { text: true, version: false, origin: false },
    },
    removed: {
      status: "missing",
    },
    untouched: {
      status: "unchanged",
      entry: selectedUntouched,
      differences: { text: false, version: false, origin: false },
    },
  };
  const expectedIndividualByKey = {
    origin: {
      status: "missing",
    },
    sameVersion: {
      status: "different-text",
      entry: replacedSameVersion.entry,
    },
    removed: {
      status: "missing",
    },
    untouched: {
      status: "unchanged",
      entry: selectedUntouched,
    },
  };

  const entryByKey = {
    origin: selectedOrigin,
    sameVersion: selectedSameVersion,
    removed: selectedRemoved,
    untouched: selectedUntouched,
  };

  const orders = [
    ["origin", "sameVersion", "removed", "untouched", "sameVersion", "origin"],
    ["untouched", "origin", "removed", "sameVersion", "origin", "removed"],
  ];

  for (const keys of orders) {
    const selected = keys.map((key) => entryByKey[key]);
    const readers = makeSnapshotReaders(nextSnapshot);

    const batchRows = await reopenLibraryBatch(selected, readers.batchReader);
    const snapshotIndividualRows = await Promise.all(
      selected.map((entry) =>
        reconcileLibraryIndividualRead(entry, readers.individualReader),
      ),
    );
    const liveIndividualRows = await Promise.all(
      selected.map((entry) => reconcileLibraryIndividualRead(entry, reader)),
    );

    assert.equal(readers.getListCalls(), 1);
    assert.deepEqual(
      batchRows,
      keys.map((key) => expectedBatchByKey[key]),
    );
    assert.deepEqual(
      snapshotIndividualRows,
      keys.map((key) => expectedIndividualByKey[key]),
    );
    assert.deepEqual(liveIndividualRows, snapshotIndividualRows);

    // Confirm repeated selections agree at every position where they appear.
    for (let i = 0; i < keys.length; i += 1) {
      for (let j = i + 1; j < keys.length; j += 1) {
        if (keys[i] === keys[j]) {
          assert.deepEqual(batchRows[i], batchRows[j]);
          assert.deepEqual(
            snapshotIndividualRows[i],
            snapshotIndividualRows[j],
          );
        }
      }
    }
  }

  // Neither review may modify library bytes or inject origin metadata into a belt.
  assert.deepEqual(await snapshotLibraryBytes(root), afterMutationBytes);
  await assertAllFilesKeepOriginOutsideBelt(root);
});

test("unreadable records and failed reads are reported without modifying library bytes", async (t) => {
  const root = await makeTempRoot(t, "library-batch-single-unreadable-");
  const writer = makeLibrary(root, 0);
  const reader = makeLibrary(root, 10);

  const healthyResult = await writer.put(
    beltText({
      name: "healthy-belt",
      version: "1.0.0",
      description: "Readable belt kept intact.",
    }),
    "saved",
  );
  const brokenResult = await writer.put(
    beltText({
      name: "broken-belt",
      version: "1.0.0",
      description: "Belt corrupted before review.",
    }),
    "imported",
  );
  assert.equal(healthyResult.status, "stored");
  assert.equal(brokenResult.status, "stored");

  const brokenPath = join(root, `${brokenResult.entry.id}.json`);
  await writeFile(brokenPath, "{ truncated", "utf8");
  const bytesBeforeReview = await snapshotLibraryBytes(root);

  const selected = [
    healthyResult.entry,
    brokenResult.entry,
    healthyResult.entry,
  ];
  const batchRows = await reopenLibraryBatch(selected, reader);
  for (const row of batchRows) {
    assert.deepEqual(row, {
      status: "incomplete",
      reason: "unreadable-records",
      unreadable: [`${brokenResult.entry.id}.json`],
    });
  }

  const individualRows = await Promise.all(
    selected.map((entry) => reconcileLibraryIndividualRead(entry, reader)),
  );
  assert.deepEqual(individualRows, [
    { status: "unchanged", entry: healthyResult.entry },
    { status: "read-failed" },
    { status: "unchanged", entry: healthyResult.entry },
  ]);

  const failingReader = {
    async list() {
      throw new Error("read failure");
    },
    async readOrThrow() {
      throw new Error("read failure");
    },
  };
  assert.deepEqual(
    await reopenLibraryBatch(selected, failingReader),
    selected.map(() => ({
      status: "incomplete",
      reason: "read-failed",
      unreadable: [],
    })),
  );
  assert.deepEqual(
    await Promise.all(
      selected.map((entry) =>
        reconcileLibraryIndividualRead(entry, failingReader),
      ),
    ),
    selected.map(() => ({ status: "read-failed" })),
  );

  assert.deepEqual(await snapshotLibraryBytes(root), bytesBeforeReview);
  const healthyRaw = JSON.parse(
    await readFile(join(root, `${healthyResult.entry.id}.json`), "utf8"),
  );
  assert.equal(healthyRaw.origin, "saved");
  assertNoOriginMetadataInBeltText(healthyRaw.text);
});
