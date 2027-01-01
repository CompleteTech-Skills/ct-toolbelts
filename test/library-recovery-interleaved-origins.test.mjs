import assert from "node:assert/strict";
import { mkdtemp, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { createLibrarySelectionRecoveryWindow } from "../packages/core/src/library-selection-recovery-window.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "89abcdef0123456789abcdef0123456789abcdef";
const COMMIT_C = "fedcba9876543210fedcba9876543210fedcba98";
const FINGERPRINT_A = `sha256:${"a".repeat(64)}`;
const FINGERPRINT_B = `sha256:${"b".repeat(64)}`;
const FINGERPRINT_C = `sha256:${"c".repeat(64)}`;

function savedBeltText(name, version, description, fingerprint) {
  return `${[
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: ${JSON.stringify(description)}`,
    "license: CC-BY-4.0",
    "tasks:",
    '  - "check a local tool"',
    "category: testing-and-quality",
    "items:",
    "  - kind: tool",
    "    server: local-tools",
    "    tools:",
    "      - name: inspect",
    `        fingerprint: ${fingerprint}`,
  ].join("\n")}\n`;
}

function importedBeltText(name, version, description, commit) {
  return `${[
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: ${JSON.stringify(description)}`,
    "license: CC-BY-4.0",
    "tasks:",
    '  - "review an imported skill"',
    "category: testing-and-quality",
    "items:",
    "  - kind: skill",
    "    name: sample-skill",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/sample-skill",
    `    commit: ${commit}`,
  ].join("\n")}\n`;
}

function createGate() {
  let enteredResolve;
  let releaseResolve;
  const entered = new Promise((resolve) => {
    enteredResolve = resolve;
  });
  const wait = new Promise((resolve) => {
    releaseResolve = resolve;
  });
  return {
    entered,
    wait,
    markEntered() {
      enteredResolve();
    },
    release() {
      releaseResolve();
    },
  };
}

function createGatedReader(library, gate, action = "read") {
  return {
    async list() {
      gate.markEntered();
      await gate.wait;
      if (action === "fail") {
        throw new Error("gated temporary read failure");
      }
      return library.list();
    },
  };
}

async function createLibraryFixture(t, prefix) {
  const root = await realpath(
    await mkdtemp(join(await realpath(tmpdir()), prefix)),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  let tick = 0;
  const open = () =>
    openBeltLibrary({
      root,
      read: (text, origin) =>
        readBelt(text, origin === "saved" ? "local" : "portable"),
      now: () => new Date(Date.UTC(2026, 6, 1, 9, 0, tick++)),
    });
  return { root, open, writer: open(), reader: open() };
}

async function assertMatchesDiskAndReopen(open, id, snapshot) {
  const live = open();
  const reopened = open();
  const liveEntry = await live.get(id);
  const reopenedEntry = await reopened.get(id);
  assert.deepEqual(reopenedEntry, liveEntry);

  if (snapshot.current !== null) {
    assert.equal(snapshot.interrupted, false);
    assert.deepEqual(snapshot.current, snapshot.lastConfirmed);
    assert.deepEqual(snapshot.current, liveEntry);
    assert.deepEqual(snapshot.current, reopenedEntry);
  }
  return { liveEntry, reopenedEntry, reopened };
}

test("interleaved saved interruption, equal-version imported replacement, and saved restore with new version", async (t) => {
  const { root, open, writer, reader } = await createLibraryFixture(
    t,
    "recovery-interleaved-saved-",
  );

  const savedV1Text = savedBeltText(
    "shared-recovery",
    "1.0.0",
    "Saved initial",
    FINGERPRINT_A,
  );
  const savedV2Text = savedBeltText(
    "shared-recovery",
    "2.0.0",
    "Saved restored with new version",
    FINGERPRINT_B,
  );
  const importedV1Text = importedBeltText(
    "shared-recovery",
    "1.0.0",
    "Imported initial",
    COMMIT_A,
  );
  const importedV1RevisedText = importedBeltText(
    "shared-recovery",
    "1.0.0",
    "Imported replaced at same version",
    COMMIT_B,
  );

  const savedV1 = await writer.put(savedV1Text, "saved");
  const importedV1 = await writer.put(importedV1Text, "imported");
  assert.equal(savedV1.status, "stored");
  assert.equal(importedV1.status, "stored");
  assert.equal(savedV1.entry.name, importedV1.entry.name);
  assert.notEqual(savedV1.entry.id, importedV1.entry.id);

  const savedWindow = createLibrarySelectionRecoveryWindow(savedV1.entry);
  const importedWindow = createLibrarySelectionRecoveryWindow(importedV1.entry);

  await assertMatchesDiskAndReopen(
    open,
    savedV1.entry.id,
    savedWindow.snapshot(),
  );
  await assertMatchesDiskAndReopen(
    open,
    importedV1.entry.id,
    importedWindow.snapshot(),
  );

  // Start a gated read that will fail on the saved window.
  const failGate = createGate();
  const savedFailPromise = savedWindow.check(
    createGatedReader(reader, failGate, "fail"),
  );
  await failGate.entered;

  // While saved is interrupted in flight, replace imported with equal version
  // and different text, and settle the imported window independently.
  const importedReplaced = await writer.replaceIfUnchanged(
    importedV1.entry.id,
    importedV1Text,
    importedV1RevisedText,
    "imported",
  );
  assert.equal(importedReplaced.status, "stored");
  assert.equal(importedReplaced.entry.id, importedV1.entry.id);
  assert.equal(importedReplaced.entry.version, importedV1.entry.version);
  assert.notEqual(importedReplaced.entry.text, importedV1.entry.text);

  const importedRevised = await importedWindow.check(reader);
  assert.deepEqual(importedRevised, {
    status: "revised",
    recovered: false,
    entry: importedReplaced.entry,
    differences: { text: true, version: false, origin: false },
    lastConfirmed: importedReplaced.entry,
    current: importedReplaced.entry,
  });
  await assertMatchesDiskAndReopen(
    open,
    importedV1.entry.id,
    importedWindow.snapshot(),
  );

  // Release the failing saved read and confirm it preserves savedV1 without
  // adopting importedV1Revised.
  failGate.release();
  const savedFail = await savedFailPromise;
  assert.deepEqual(savedFail, {
    status: "incomplete",
    recovered: false,
    reason: "read-failed",
    unreadable: [],
    lastConfirmed: savedV1.entry,
    current: null,
  });
  assert.deepEqual(savedWindow.snapshot(), {
    lastConfirmed: savedV1.entry,
    current: null,
    interrupted: true,
  });
  const savedDuringFail = await assertMatchesDiskAndReopen(
    open,
    savedV1.entry.id,
    savedWindow.snapshot(),
  );
  assert.deepEqual(savedDuringFail.reopenedEntry, savedV1.entry);

  // Remove the saved record while also leaving an unreadable file: the
  // incomplete read must NOT establish removal or report an alternative.
  const damagedPath = join(root, "unreadable-record.json");
  await rm(join(root, `${savedV1.entry.id}.json`));
  await writeFile(damagedPath, "{not valid json");

  const unreadableGap = await savedWindow.check(reader);
  assert.deepEqual(unreadableGap, {
    status: "incomplete",
    recovered: false,
    reason: "unreadable-records",
    unreadable: ["unreadable-record.json"],
    lastConfirmed: savedV1.entry,
    current: null,
  });
  assert.deepEqual(savedWindow.snapshot(), {
    lastConfirmed: savedV1.entry,
    current: null,
    interrupted: true,
  });
  const savedDuringUnreadable = await assertMatchesDiskAndReopen(
    open,
    savedV1.entry.id,
    savedWindow.snapshot(),
  );
  assert.equal(savedDuringUnreadable.reopenedEntry, undefined);

  // Remove the unreadable artifact while saved is still absent: now the
  // same-name imported copy is reported strictly as an alternative, never current.
  await rm(damagedPath);
  const savedAlternative = await savedWindow.check(reader);
  assert.deepEqual(savedAlternative, {
    status: "alternative",
    recovered: true,
    alternative: importedReplaced.entry,
    lastConfirmed: savedV1.entry,
    current: null,
  });
  assert.deepEqual(savedWindow.snapshot(), {
    lastConfirmed: savedV1.entry,
    current: null,
    interrupted: false,
  });
  const savedDuringAlt = await assertMatchesDiskAndReopen(
    open,
    savedV1.entry.id,
    savedWindow.snapshot(),
  );
  assert.equal(savedDuringAlt.reopenedEntry, undefined);

  // Imported window remains unaffected and still confirms its revised copy.
  const importedStillCurrent = await importedWindow.check(reader);
  assert.deepEqual(importedStillCurrent, {
    status: "unchanged",
    recovered: false,
    entry: importedReplaced.entry,
    differences: { text: false, version: false, origin: false },
    lastConfirmed: importedReplaced.entry,
    current: importedReplaced.entry,
  });
  await assertMatchesDiskAndReopen(
    open,
    importedV1.entry.id,
    importedWindow.snapshot(),
  );

  // Restore saved under its original ID with a new version.
  const savedV2 = await writer.put(savedV2Text, "saved");
  assert.equal(savedV2.status, "stored");
  assert.equal(savedV2.entry.id, savedV1.entry.id);
  assert.equal(savedV2.entry.version, "2.0.0");

  const savedRestored = await savedWindow.check(reader);
  assert.deepEqual(savedRestored, {
    status: "revised",
    recovered: false,
    entry: savedV2.entry,
    differences: { text: true, version: true, origin: false },
    lastConfirmed: savedV2.entry,
    current: savedV2.entry,
  });
  await assertMatchesDiskAndReopen(
    open,
    savedV1.entry.id,
    savedWindow.snapshot(),
  );

  // Reopened imported lookup is still the equal-version replaced imported copy.
  const importedAfterSavedRestore = await importedWindow.check(reader);
  assert.deepEqual(importedAfterSavedRestore, {
    status: "unchanged",
    recovered: false,
    entry: importedReplaced.entry,
    differences: { text: false, version: false, origin: false },
    lastConfirmed: importedReplaced.entry,
    current: importedReplaced.entry,
  });
  await assertMatchesDiskAndReopen(
    open,
    importedV1.entry.id,
    importedWindow.snapshot(),
  );

  const finalFiles = (await readdir(root)).sort();
  assert.deepEqual(
    finalFiles,
    [`${importedV1.entry.id}.json`, `${savedV1.entry.id}.json`].sort(),
  );
});

test("queued checks across both origins preserve each window's last confirmed entry", async (t) => {
  const { root, open, writer, reader } = await createLibraryFixture(
    t,
    "recovery-interleaved-queued-",
  );

  const savedV1Text = savedBeltText(
    "queued-shared",
    "1.0.0",
    "Saved v1",
    FINGERPRINT_A,
  );
  const savedV1RevisedText = savedBeltText(
    "queued-shared",
    "1.0.0",
    "Saved v1 revised",
    FINGERPRINT_C,
  );
  const importedV1Text = importedBeltText(
    "queued-shared",
    "1.0.0",
    "Imported v1",
    COMMIT_A,
  );
  const importedV2Text = importedBeltText(
    "queued-shared",
    "2.0.0",
    "Imported v2 restored",
    COMMIT_C,
  );

  const savedV1 = await writer.put(savedV1Text, "saved");
  const importedV1 = await writer.put(importedV1Text, "imported");
  assert.equal(savedV1.status, "stored");
  assert.equal(importedV1.status, "stored");

  const savedWindow = createLibrarySelectionRecoveryWindow(savedV1.entry);
  const importedWindow = createLibrarySelectionRecoveryWindow(importedV1.entry);

  // Queue three gated checks on imported and two on saved simultaneously.
  const impGate1 = createGate();
  const impGate2 = createGate();
  const impGate3 = createGate();
  const savGate1 = createGate();
  const savGate2 = createGate();

  const impCheck1 = importedWindow.check(
    createGatedReader(reader, impGate1, "fail"),
  );
  const impCheck2 = importedWindow.check(
    createGatedReader(reader, impGate2, "read"),
  );
  const impCheck3 = importedWindow.check(
    createGatedReader(reader, impGate3, "read"),
  );
  const savCheck1 = savedWindow.check(
    createGatedReader(reader, savGate1, "read"),
  );
  const savCheck2 = savedWindow.check(
    createGatedReader(reader, savGate2, "read"),
  );

  // First check on each window enters its gate; later queued checks must wait.
  await Promise.all([impGate1.entered, savGate1.entered]);

  // Replace saved with equal version and different text before releasing savGate1.
  const savedReplaced = await writer.replaceIfUnchanged(
    savedV1.entry.id,
    savedV1Text,
    savedV1RevisedText,
    "saved",
  );
  assert.equal(savedReplaced.status, "stored");

  savGate1.release();
  const savResult1 = await savCheck1;
  assert.deepEqual(savResult1, {
    status: "revised",
    recovered: false,
    entry: savedReplaced.entry,
    differences: { text: true, version: false, origin: false },
    lastConfirmed: savedReplaced.entry,
    current: savedReplaced.entry,
  });
  await assertMatchesDiskAndReopen(
    open,
    savedV1.entry.id,
    savedWindow.snapshot(),
  );

  // Release impGate1: imported is interrupted while saved is already revised.
  impGate1.release();
  const impResult1 = await impCheck1;
  assert.deepEqual(impResult1, {
    status: "incomplete",
    recovered: false,
    reason: "read-failed",
    unreadable: [],
    lastConfirmed: importedV1.entry,
    current: null,
  });
  await assertMatchesDiskAndReopen(
    open,
    importedV1.entry.id,
    importedWindow.snapshot(),
  );

  // Now impCheck2 starts. Remove imported record while it is waiting, so when
  // impGate2 is released only the revised saved copy exists.
  await impGate2.entered;
  await rm(join(root, `${importedV1.entry.id}.json`));
  impGate2.release();

  const impResult2 = await impCheck2;
  assert.deepEqual(impResult2, {
    status: "alternative",
    recovered: true,
    alternative: savedReplaced.entry,
    lastConfirmed: importedV1.entry,
    current: null,
  });
  assert.equal(importedWindow.snapshot().current, null);
  assert.deepEqual(importedWindow.snapshot().lastConfirmed, importedV1.entry);
  const importedCheckAfterAlt = await assertMatchesDiskAndReopen(
    open,
    importedV1.entry.id,
    importedWindow.snapshot(),
  );
  assert.equal(importedCheckAfterAlt.reopenedEntry, undefined);

  // Restore imported under its original ID with version 2.0.0 before impGate3 runs.
  await impGate3.entered;
  const importedV2 = await writer.put(importedV2Text, "imported");
  assert.equal(importedV2.status, "stored");
  assert.equal(importedV2.entry.id, importedV1.entry.id);
  impGate3.release();

  const impResult3 = await impCheck3;
  assert.deepEqual(impResult3, {
    status: "revised",
    recovered: false,
    entry: importedV2.entry,
    differences: { text: true, version: true, origin: false },
    lastConfirmed: importedV2.entry,
    current: importedV2.entry,
  });
  await assertMatchesDiskAndReopen(
    open,
    importedV1.entry.id,
    importedWindow.snapshot(),
  );

  // Release savCheck2: saved window preserved its own revised entry throughout.
  await savGate2.entered;
  savGate2.release();
  const savResult2 = await savCheck2;
  assert.deepEqual(savResult2, {
    status: "unchanged",
    recovered: false,
    entry: savedReplaced.entry,
    differences: { text: false, version: false, origin: false },
    lastConfirmed: savedReplaced.entry,
    current: savedReplaced.entry,
  });
  await assertMatchesDiskAndReopen(
    open,
    savedV1.entry.id,
    savedWindow.snapshot(),
  );

  // Fresh reopened listing contains both origins with their distinct IDs.
  const reopenedListing = await open().list();
  assert.deepEqual(reopenedListing.unreadable, []);
  assert.equal(reopenedListing.entries.length, 2);
  assert.deepEqual(
    reopenedListing.entries.map((entry) => entry.id).sort(),
    [importedV1.entry.id, savedV1.entry.id].sort(),
  );
});
