import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { reopenLibraryBatch } from "../packages/core/src/library-batch-reopen.ts";
import { reconcileLibraryRevisionSelection } from "../packages/core/src/library-revision-selection.ts";
import { readLibrarySearchSnapshot } from "../packages/core/src/library-search-snapshot.ts";

const COMMIT_OLD = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_NEW = "fedcba9876543210fedcba9876543210fedcba98";

function readForLibrary(text, origin) {
  return readBelt(text, origin === "saved" ? "local" : "portable");
}

function makeBelt({ name, version, description, task, commit = COMMIT_OLD }) {
  return [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: ${JSON.stringify(description)}`,
    "tasks:",
    `  - ${JSON.stringify(task)}`,
    "items:",
    "  - kind: skill",
    "    name: sample-skill",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/sample-skill",
    `    commit: ${commit}`,
    "",
  ].join("\n");
}

async function createTempLibrary(t, prefix) {
  const root = await realpath(await mkdtemp(join(tmpdir(), prefix)));
  t.after(() => rm(root, { recursive: true, force: true }));
  let tick = 0;
  const open = () =>
    openBeltLibrary({
      root,
      read: readForLibrary,
      now: () =>
        new Date(Date.parse("2026-06-01T12:00:00.000Z") + tick++ * 1000),
    });
  return { root, open, writer: open(), readerA: open(), readerB: open() };
}

function mapSnapshotByOriginAndName(snapshot) {
  assert.deepEqual(snapshot.unreadable, []);
  return new Map(
    snapshot.candidates.map(({ source, entry }) => [
      `${source}:${entry.name}`,
      entry,
    ]),
  );
}

test("two readers preserve identity and status when saved and imported copies move in opposite version directions", async (t) => {
  const { open, writer, readerA, readerB } = await createTempLibrary(
    t,
    "opposite-origin-rollback-swap-",
  );

  const savedInitialText = makeBelt({
    name: "release-checklist",
    version: "1.0.0",
    description: "Saved initial v1",
    task: "check saved-initial",
    commit: COMMIT_OLD,
  });
  const importedInitialText = makeBelt({
    name: "release-checklist",
    version: "2.0.0",
    description: "Imported initial v2",
    task: "check imported-initial",
    commit: COMMIT_NEW,
  });
  const siblingInitialText = makeBelt({
    name: "sibling-guide",
    version: "1.5.0",
    description: "Unchanged sibling guide",
    task: "review sibling",
    commit: COMMIT_OLD,
  });

  const savedPut = await writer.put(savedInitialText, "saved");
  const importedPut = await writer.put(importedInitialText, "imported");
  const siblingPut = await writer.put(siblingInitialText, "saved");
  assert.equal(savedPut.status, "stored");
  assert.equal(importedPut.status, "stored");
  assert.equal(siblingPut.status, "stored");
  assert.notEqual(savedPut.entry.id, importedPut.entry.id);

  // Capture initial selections from both readers before writes occur.
  const initialSnapshotA = await readLibrarySearchSnapshot(readerA);
  const initialSnapshotB = await readLibrarySearchSnapshot(readerB);
  assert.deepEqual(initialSnapshotA, initialSnapshotB);
  const initialByKey = mapSnapshotByOriginAndName(initialSnapshotA);
  assert.deepEqual([...initialByKey.keys()].sort(), [
    "imported:release-checklist",
    "saved:release-checklist",
    "saved:sibling-guide",
  ]);

  const savedCaptured = await readerA.get(
    initialByKey.get("saved:release-checklist").id,
  );
  const importedCaptured = await readerA.get(
    initialByKey.get("imported:release-checklist").id,
  );
  const siblingCaptured = await readerA.get(
    initialByKey.get("saved:sibling-guide").id,
  );
  assert.ok(savedCaptured && importedCaptured && siblingCaptured);
  assert.equal(savedCaptured.origin, "saved");
  assert.equal(importedCaptured.origin, "imported");
  assert.equal(siblingCaptured.origin, "saved");

  // Move saved forward (1.0.0 -> 2.0.0) and roll imported back (2.0.0 -> 1.0.0).
  const savedLaterText = makeBelt({
    name: "release-checklist",
    version: "2.0.0",
    description: "Saved upgraded v2",
    task: "audit saved-upgraded",
    commit: COMMIT_NEW,
  });
  const importedOlderText = makeBelt({
    name: "release-checklist",
    version: "1.0.0",
    description: "Imported restored v1",
    task: "audit imported-restored",
    commit: COMMIT_OLD,
  });

  const savedReplace = await writer.replaceIfUnchanged(
    savedCaptured.id,
    savedCaptured.text,
    savedLaterText,
    "saved",
  );
  const importedRestore = await writer.replaceIfUnchanged(
    importedCaptured.id,
    importedCaptured.text,
    importedOlderText,
    "imported",
  );
  assert.equal(savedReplace.status, "stored");
  assert.equal(importedRestore.status, "stored");

  // Reopen original selections in interleaved order with repeated requests.
  const selected = [
    savedCaptured,
    importedCaptured,
    siblingCaptured,
    importedCaptured,
    savedCaptured,
    siblingCaptured,
  ];
  const batchFromA = await reopenLibraryBatch(selected, readerA);

  assert.deepEqual(
    batchFromA.map((row) => row.status),
    ["revised", "revised", "unchanged", "revised", "revised", "unchanged"],
  );
  assert.deepEqual(
    batchFromA.map((row) => row.entry.id),
    selected.map((entry) => entry.id),
  );
  assert.deepEqual(
    batchFromA.map((row) => row.entry.origin),
    ["saved", "imported", "saved", "imported", "saved", "saved"],
  );
  assert.deepEqual(batchFromA[0].differences, {
    text: true,
    version: true,
    origin: false,
  });
  assert.deepEqual(batchFromA[1].differences, {
    text: true,
    version: true,
    origin: false,
  });
  assert.deepEqual(batchFromA[2].differences, {
    text: false,
    version: false,
    origin: false,
  });
  assert.equal(batchFromA[0].entry.version, "2.0.0");
  assert.equal(batchFromA[0].entry.text, savedLaterText);
  assert.equal(batchFromA[1].entry.version, "1.0.0");
  assert.equal(batchFromA[1].entry.text, importedOlderText);
  assert.equal(batchFromA[2].entry.version, "1.5.0");
  assert.equal(batchFromA[2].entry.text, siblingInitialText);
  assert.deepEqual(batchFromA[0], batchFromA[4]);
  assert.deepEqual(batchFromA[1], batchFromA[3]);
  assert.deepEqual(batchFromA[2], batchFromA[5]);

  // Compare with individual reads and reconciliation from the second handle.
  const individualFromB = await Promise.all(
    selected.map((entry) => reconcileLibraryRevisionSelection(entry, readerB)),
  );
  assert.deepEqual(batchFromA, individualFromB);
  assert.deepEqual(await readerB.get(savedCaptured.id), batchFromA[0].entry);
  assert.deepEqual(await readerB.get(importedCaptured.id), batchFromA[1].entry);
  assert.deepEqual(await readerB.get(siblingCaptured.id), batchFromA[2].entry);

  // Compare with readLibrarySearchSnapshot from the second handle.
  const snapshotFromB = await readLibrarySearchSnapshot(readerB);
  const byKeyB = mapSnapshotByOriginAndName(snapshotFromB);
  assert.deepEqual([...byKeyB.keys()].sort(), [
    "imported:release-checklist",
    "saved:release-checklist",
    "saved:sibling-guide",
  ]);
  assert.equal(byKeyB.get("saved:release-checklist").id, savedCaptured.id);
  assert.equal(byKeyB.get("saved:release-checklist").version, "2.0.0");
  assert.equal(
    byKeyB.get("saved:release-checklist").description,
    "Saved upgraded v2",
  );
  assert.deepEqual(byKeyB.get("saved:release-checklist").sources.value, [
    "saved",
  ]);
  assert.deepEqual(byKeyB.get("saved:release-checklist").tasks.value, [
    { verb: "audit", object: "saved-upgraded" },
  ]);

  assert.equal(
    byKeyB.get("imported:release-checklist").id,
    importedCaptured.id,
  );
  assert.equal(byKeyB.get("imported:release-checklist").version, "1.0.0");
  assert.equal(
    byKeyB.get("imported:release-checklist").description,
    "Imported restored v1",
  );
  assert.deepEqual(byKeyB.get("imported:release-checklist").sources.value, [
    "imported",
  ]);
  assert.deepEqual(byKeyB.get("imported:release-checklist").tasks.value, [
    { verb: "audit", object: "imported-restored" },
  ]);

  assert.equal(byKeyB.get("saved:sibling-guide").id, siblingCaptured.id);
  assert.equal(byKeyB.get("saved:sibling-guide").version, "1.5.0");
  assert.equal(
    byKeyB.get("saved:sibling-guide").description,
    "Unchanged sibling guide",
  );

  // Original snapshot captured before the writes remains unaltered.
  assert.equal(initialByKey.get("saved:release-checklist").version, "1.0.0");
  assert.equal(
    initialByKey.get("saved:release-checklist").description,
    "Saved initial v1",
  );
  assert.equal(initialByKey.get("imported:release-checklist").version, "2.0.0");
  assert.equal(
    initialByKey.get("imported:release-checklist").description,
    "Imported initial v2",
  );

  // Fresh reopen handle after both writes agrees with both existing readers.
  const freshReader = open();
  assert.deepEqual(await reopenLibraryBatch(selected, freshReader), batchFromA);
  assert.deepEqual(await readLibrarySearchSnapshot(freshReader), snapshotFromB);
});

test("coinciding version strings keep distinct origins, contents, and version-difference flags", async (t) => {
  const { open, writer, readerA, readerB } = await createTempLibrary(
    t,
    "opposite-origin-rollback-coincide-",
  );

  const savedInitialText = makeBelt({
    name: "shared-belt",
    version: "1.0.0",
    description: "Saved v1 before upgrade",
    task: "inspect saved-v1",
    commit: COMMIT_OLD,
  });
  const importedInitialText = makeBelt({
    name: "shared-belt",
    version: "2.0.0",
    description: "Imported v2 newer draft",
    task: "inspect imported-v2-new",
    commit: COMMIT_NEW,
  });
  const siblingInitialText = makeBelt({
    name: "imported-sibling",
    version: "2.0.0",
    description: "Imported sibling unchanged",
    task: "review imported-sibling",
    commit: COMMIT_OLD,
  });

  const savedPut = await writer.put(savedInitialText, "saved");
  const importedPut = await writer.put(importedInitialText, "imported");
  const siblingPut = await writer.put(siblingInitialText, "imported");
  assert.equal(savedPut.status, "stored");
  assert.equal(importedPut.status, "stored");
  assert.equal(siblingPut.status, "stored");
  assert.notEqual(savedPut.entry.id, importedPut.entry.id);

  const savedCaptured = await readerA.get(savedPut.entry.id);
  const importedCaptured = await readerB.get(importedPut.entry.id);
  const siblingCaptured = await readerA.get(siblingPut.entry.id);
  assert.ok(savedCaptured && importedCaptured && siblingCaptured);

  // Upgrade saved from 1.0.0 -> 2.0.0 and roll imported back to older valid 2.0.0 contents.
  const savedV2Text = makeBelt({
    name: "shared-belt",
    version: "2.0.0",
    description: "Saved v2 upgraded contents",
    task: "verify saved-v2",
    commit: COMMIT_NEW,
  });
  const importedOlderV2Text = makeBelt({
    name: "shared-belt",
    version: "2.0.0",
    description: "Imported v2 restored older contents",
    task: "verify imported-v2-old",
    commit: COMMIT_OLD,
  });

  assert.equal(
    (
      await writer.replaceIfUnchanged(
        savedCaptured.id,
        savedCaptured.text,
        savedV2Text,
        "saved",
      )
    ).status,
    "stored",
  );
  assert.equal(
    (await writer.put(importedOlderV2Text, "imported", { replace: true }))
      .status,
    "stored",
  );

  const selected = [
    importedCaptured,
    savedCaptured,
    siblingCaptured,
    savedCaptured,
    importedCaptured,
    siblingCaptured,
  ];
  const batchFromA = await reopenLibraryBatch(selected, readerA);
  const individualFromB = await Promise.all(
    selected.map((entry) => reconcileLibraryRevisionSelection(entry, readerB)),
  );
  assert.deepEqual(batchFromA, individualFromB);

  assert.deepEqual(
    batchFromA.map((row) => row.status),
    ["revised", "revised", "unchanged", "revised", "revised", "unchanged"],
  );
  assert.deepEqual(
    batchFromA.map((row) => row.entry.version),
    ["2.0.0", "2.0.0", "2.0.0", "2.0.0", "2.0.0", "2.0.0"],
  );
  assert.deepEqual(
    batchFromA.map((row) => row.entry.origin),
    ["imported", "saved", "imported", "saved", "imported", "imported"],
  );
  // Imported stayed on version 2.0.0 with restored older text; saved moved from 1.0.0 to 2.0.0.
  assert.deepEqual(batchFromA[0].differences, {
    text: true,
    version: false,
    origin: false,
  });
  assert.deepEqual(batchFromA[1].differences, {
    text: true,
    version: true,
    origin: false,
  });
  assert.deepEqual(batchFromA[2].differences, {
    text: false,
    version: false,
    origin: false,
  });
  assert.equal(batchFromA[0].entry.id, importedCaptured.id);
  assert.equal(batchFromA[0].entry.text, importedOlderV2Text);
  assert.equal(batchFromA[1].entry.id, savedCaptured.id);
  assert.equal(batchFromA[1].entry.text, savedV2Text);
  assert.deepEqual(batchFromA[0], batchFromA[4]);
  assert.deepEqual(batchFromA[1], batchFromA[3]);
  assert.deepEqual(batchFromA[2], batchFromA[5]);

  const snapshotFromB = await readLibrarySearchSnapshot(readerB);
  const byKey = mapSnapshotByOriginAndName(snapshotFromB);
  assert.equal(byKey.get("saved:shared-belt").id, savedCaptured.id);
  assert.equal(byKey.get("saved:shared-belt").version, "2.0.0");
  assert.equal(
    byKey.get("saved:shared-belt").description,
    "Saved v2 upgraded contents",
  );
  assert.equal(byKey.get("imported:shared-belt").id, importedCaptured.id);
  assert.equal(byKey.get("imported:shared-belt").version, "2.0.0");
  assert.equal(
    byKey.get("imported:shared-belt").description,
    "Imported v2 restored older contents",
  );
  assert.equal(byKey.get("imported:imported-sibling").id, siblingCaptured.id);
  assert.equal(
    byKey.get("imported:imported-sibling").description,
    "Imported sibling unchanged",
  );

  // Fresh reopen handle confirms identical outcomes after both writes.
  const freshReader = open();
  assert.deepEqual(await reopenLibraryBatch(selected, freshReader), batchFromA);
  assert.deepEqual(await readLibrarySearchSnapshot(freshReader), snapshotFromB);
  assert.deepEqual(
    await freshReader.get(importedCaptured.id),
    batchFromA[0].entry,
  );
  assert.deepEqual(
    await freshReader.get(savedCaptured.id),
    batchFromA[1].entry,
  );
  assert.deepEqual(
    await freshReader.get(siblingCaptured.id),
    batchFromA[2].entry,
  );
});
