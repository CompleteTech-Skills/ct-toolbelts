import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { createLibraryOriginVersionHistory } from "../packages/core/src/library-origin-version-history.ts";
import { createLibrarySelectionRecoveryWindow } from "../packages/core/src/library-selection-recovery-window.ts";

const NAME = "shared-name";
const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "89abcdef0123456789abcdef0123456789abcdef";
const FINGERPRINT_A = `sha256:${"a".repeat(64)}`;
const FINGERPRINT_B = `sha256:${"b".repeat(64)}`;
const FINGERPRINT_C = `sha256:${"c".repeat(64)}`;

function savedBeltText(version, description, fingerprint) {
  return `${[
    "format_version: 1",
    `name: ${NAME}`,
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

function importedBeltText(version, description, commit) {
  return `${[
    "format_version: 1",
    `name: ${NAME}`,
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

function byId(a, b) {
  return a.id.localeCompare(b.id);
}

async function createLibraryFixture(t) {
  const root = await realpath(
    await mkdtemp(join(await realpath(tmpdir()), "origin-exchange-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  let tick = 0;
  const open = (extra = {}) =>
    openBeltLibrary({
      root,
      read: (text, origin) =>
        readBelt(text, origin === "saved" ? "local" : "portable"),
      now: () => new Date(Date.UTC(2026, 11, 30, 12, 0, tick++)),
      ...extra,
    });
  return { root, open };
}

/** Drive history and recovery from the exact same library read or failure. */
async function driveBoth(history, recovery, reader) {
  let listing;
  let failure = null;
  const singleRead = {
    async list() {
      if (failure) throw failure;
      if (listing !== undefined) return listing;
      try {
        listing = await reader.list();
        return listing;
      } catch (error) {
        failure = error;
        throw error;
      }
    },
  };
  const recoveryResult = await recovery.check(singleRead);
  const historyChange = failure ? null : history.observe(listing);
  return { recoveryResult, historyChange, listing };
}

test("tracks a selected saved belt through outage, version swap, removal, and restore at its former version", async (t) => {
  const { root, open } = await createLibraryFixture(t);
  const writer = open();
  const independentReader = open();

  const savedV1Text = savedBeltText("1.0.0", "Saved initial", FINGERPRINT_A);
  const savedV2Text = savedBeltText("2.0.0", "Saved swapped", FINGERPRINT_B);
  const savedRestoredText = savedBeltText(
    "1.0.0",
    "Saved restored with changed content",
    FINGERPRINT_C,
  );
  const importedV2Text = importedBeltText(
    "2.0.0",
    "Imported initial",
    COMMIT_A,
  );
  const importedV1Text = importedBeltText(
    "1.0.0",
    "Imported takes saved old version",
    COMMIT_B,
  );

  const savedInitial = await writer.put(savedV1Text, "saved");
  const importedInitial = await writer.put(importedV2Text, "imported");
  assert.equal(savedInitial.status, "stored");
  assert.equal(importedInitial.status, "stored");
  assert.notEqual(savedInitial.entry.id, importedInitial.entry.id);

  const history = createLibraryOriginVersionHistory();
  const recovery = createLibrarySelectionRecoveryWindow(savedInitial.entry);

  // Baseline read establishes both history and recovery state.
  const baseline = await driveBoth(history, recovery, writer);
  assert.deepEqual(baseline.historyChange, {
    additions: [],
    removals: [],
    versionChanges: [],
    textEdits: [],
    unresolved: [],
  });
  assert.deepEqual(baseline.recoveryResult, {
    status: "unchanged",
    recovered: false,
    entry: savedInitial.entry,
    differences: { text: false, version: false, origin: false },
    lastConfirmed: savedInitial.entry,
    current: savedInitial.entry,
  });

  // Outage before the version exchange leaves lastConfirmed intact and current null.
  const outage = {
    async list() {
      throw new Error("temporary library outage");
    },
  };
  const duringOutage = await driveBoth(history, recovery, outage);
  assert.equal(duringOutage.historyChange, null);
  assert.deepEqual(duringOutage.recoveryResult, {
    status: "incomplete",
    recovered: false,
    reason: "read-failed",
    unreadable: [],
    lastConfirmed: savedInitial.entry,
    current: null,
  });
  assert.deepEqual(recovery.snapshot(), {
    lastConfirmed: savedInitial.entry,
    current: null,
    interrupted: true,
  });

  // Swap versions across origins while the reader is unavailable.
  const savedSwapped = await writer.replaceIfUnchanged(
    savedInitial.entry.id,
    savedV1Text,
    savedV2Text,
    "saved",
  );
  const importedSwapped = await writer.replaceIfUnchanged(
    importedInitial.entry.id,
    importedV2Text,
    importedV1Text,
    "imported",
  );
  assert.equal(savedSwapped.status, "stored");
  assert.equal(importedSwapped.status, "stored");

  // Recovery confirms both origin version changes and tracks the saved copy to 2.0.0.
  const afterSwap = await driveBoth(history, recovery, writer);
  const expectedVersionChanges = [
    {
      id: savedSwapped.entry.id,
      origin: "saved",
      name: NAME,
      fromVersion: "1.0.0",
      toVersion: "2.0.0",
    },
    {
      id: importedSwapped.entry.id,
      origin: "imported",
      name: NAME,
      fromVersion: "2.0.0",
      toVersion: "1.0.0",
    },
  ].sort(byId);
  assert.deepEqual(afterSwap.historyChange, {
    additions: [],
    removals: [],
    versionChanges: expectedVersionChanges,
    textEdits: [],
    unresolved: [],
  });
  assert.deepEqual(afterSwap.recoveryResult, {
    status: "revised",
    recovered: true,
    entry: savedSwapped.entry,
    differences: { text: true, version: true, origin: false },
    lastConfirmed: savedSwapped.entry,
    current: savedSwapped.entry,
  });

  // Single-record read failure preserves the swapped saved entry without making it current.
  const unreadableReader = open({
    fs: {
      async readFile(path, encoding) {
        if (path.endsWith(`${savedSwapped.entry.id}.json`)) {
          const error = new Error("selected record unreadable");
          error.code = "EIO";
          throw error;
        }
        return readFile(path, encoding);
      },
    },
  });
  const duringUnreadable = await driveBoth(history, recovery, unreadableReader);
  assert.deepEqual(duringUnreadable.historyChange, {
    additions: [],
    removals: [],
    versionChanges: [],
    textEdits: [],
    unresolved: [savedSwapped.entry.id],
  });
  assert.deepEqual(duringUnreadable.recoveryResult, {
    status: "incomplete",
    recovered: false,
    reason: "unreadable-records",
    unreadable: [`${savedSwapped.entry.id}.json`],
    lastConfirmed: savedSwapped.entry,
    current: null,
  });
  assert.deepEqual(recovery.snapshot(), {
    lastConfirmed: savedSwapped.entry,
    current: null,
    interrupted: true,
  });

  // Remove only the selected saved copy; the imported copy now holds the old version 1.0.0.
  await rm(join(root, `${savedSwapped.entry.id}.json`));
  const afterRemoval = await driveBoth(history, recovery, writer);
  assert.deepEqual(afterRemoval.historyChange, {
    additions: [],
    removals: [
      {
        id: savedSwapped.entry.id,
        origin: "saved",
        name: NAME,
        version: "2.0.0",
      },
    ],
    versionChanges: [],
    textEdits: [],
    unresolved: [],
  });
  assert.deepEqual(afterRemoval.recoveryResult, {
    status: "alternative",
    recovered: true,
    alternative: importedSwapped.entry,
    lastConfirmed: savedSwapped.entry,
    current: null,
  });
  assert.deepEqual(recovery.snapshot(), {
    lastConfirmed: savedSwapped.entry,
    current: null,
    interrupted: false,
  });

  // A second outage still preserves the swapped saved entry as lastConfirmed.
  const secondOutage = await driveBoth(history, recovery, outage);
  assert.equal(secondOutage.historyChange, null);
  assert.deepEqual(secondOutage.recoveryResult, {
    status: "incomplete",
    recovered: false,
    reason: "read-failed",
    unreadable: [],
    lastConfirmed: savedSwapped.entry,
    current: null,
  });

  // Restore the saved copy with changed content at its former version 1.0.0.
  const savedRestored = await writer.put(savedRestoredText, "saved");
  assert.equal(savedRestored.status, "stored");
  assert.equal(savedRestored.entry.id, savedInitial.entry.id);
  assert.equal(savedRestored.entry.version, "1.0.0");
  assert.notEqual(savedRestored.entry.text, savedInitial.entry.text);

  const afterRestore = await driveBoth(history, recovery, writer);
  assert.deepEqual(afterRestore.historyChange, {
    additions: [
      {
        id: savedRestored.entry.id,
        origin: "saved",
        name: NAME,
        version: "1.0.0",
      },
    ],
    removals: [],
    versionChanges: [],
    textEdits: [],
    unresolved: [],
  });
  assert.deepEqual(afterRestore.recoveryResult, {
    status: "revised",
    recovered: true,
    entry: savedRestored.entry,
    differences: { text: true, version: true, origin: false },
    lastConfirmed: savedRestored.entry,
    current: savedRestored.entry,
  });
  assert.deepEqual(recovery.snapshot(), {
    lastConfirmed: savedRestored.entry,
    current: savedRestored.entry,
    interrupted: false,
  });

  // An independent reader sees the exact same stored copies and no stray files.
  const expectedEntries = [importedSwapped.entry, savedRestored.entry].sort(
    byId,
  );
  const independentListing = await independentReader.list();
  assert.deepEqual(independentListing.unreadable, []);
  assert.deepEqual([...independentListing.entries].sort(byId), expectedEntries);
  assert.deepEqual(
    await independentReader.get(savedRestored.entry.id),
    savedRestored.entry,
  );
  assert.deepEqual(
    await independentReader.get(importedSwapped.entry.id),
    importedSwapped.entry,
  );
  assert.deepEqual(
    (await readdir(root)).sort(),
    expectedEntries.map((entry) => `${entry.id}.json`).sort(),
  );
});

test("reports a version return directly when removal and restore both happen during one outage", async (t) => {
  const { root, open } = await createLibraryFixture(t);
  const writer = open();
  const independentReader = open();

  const savedV1Text = savedBeltText("1.0.0", "Saved initial", FINGERPRINT_A);
  const savedV2Text = savedBeltText("2.0.0", "Saved swapped", FINGERPRINT_B);
  const savedRestoredText = savedBeltText(
    "1.0.0",
    "Saved restored during outage",
    FINGERPRINT_C,
  );
  const importedV2Text = importedBeltText(
    "2.0.0",
    "Imported initial",
    COMMIT_A,
  );
  const importedV1Text = importedBeltText(
    "1.0.0",
    "Imported swapped",
    COMMIT_B,
  );

  const savedInitial = await writer.put(savedV1Text, "saved");
  const importedInitial = await writer.put(importedV2Text, "imported");
  assert.equal(savedInitial.status, "stored");
  assert.equal(importedInitial.status, "stored");

  const history = createLibraryOriginVersionHistory();
  const recovery = createLibrarySelectionRecoveryWindow(savedInitial.entry);

  await driveBoth(history, recovery, writer);

  const savedSwapped = await writer.replaceIfUnchanged(
    savedInitial.entry.id,
    savedV1Text,
    savedV2Text,
    "saved",
  );
  const importedSwapped = await writer.replaceIfUnchanged(
    importedInitial.entry.id,
    importedV2Text,
    importedV1Text,
    "imported",
  );
  assert.equal(savedSwapped.status, "stored");
  assert.equal(importedSwapped.status, "stored");

  await driveBoth(history, recovery, writer);

  // Outage hides both the deletion and the re-creation of the selected saved copy.
  const outage = {
    async list() {
      throw new Error("outage during delete and restore");
    },
  };
  const duringOutage = await driveBoth(history, recovery, outage);
  assert.equal(duringOutage.historyChange, null);
  assert.equal(duringOutage.recoveryResult.status, "incomplete");
  assert.equal(duringOutage.recoveryResult.current, null);
  assert.deepEqual(
    duringOutage.recoveryResult.lastConfirmed,
    savedSwapped.entry,
  );

  await rm(join(root, `${savedSwapped.entry.id}.json`));
  const savedRestored = await writer.put(savedRestoredText, "saved");
  assert.equal(savedRestored.status, "stored");
  assert.equal(savedRestored.entry.id, savedInitial.entry.id);

  const afterRecovery = await driveBoth(history, recovery, writer);
  assert.deepEqual(afterRecovery.historyChange, {
    additions: [],
    removals: [],
    versionChanges: [
      {
        id: savedRestored.entry.id,
        origin: "saved",
        name: NAME,
        fromVersion: "2.0.0",
        toVersion: "1.0.0",
      },
    ],
    textEdits: [],
    unresolved: [],
  });
  assert.deepEqual(afterRecovery.recoveryResult, {
    status: "revised",
    recovered: true,
    entry: savedRestored.entry,
    differences: { text: true, version: true, origin: false },
    lastConfirmed: savedRestored.entry,
    current: savedRestored.entry,
  });

  const independentListing = await independentReader.list();
  assert.deepEqual(independentListing.unreadable, []);
  assert.deepEqual(
    [...independentListing.entries].sort(byId),
    [importedSwapped.entry, savedRestored.entry].sort(byId),
  );
});
