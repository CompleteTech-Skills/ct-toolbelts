import assert from "node:assert/strict";
import {
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  open as fsOpen,
  rename as fsRename,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { reopenLibraryBatch } from "../packages/core/src/library-batch-reopen.ts";
import { reconcileLibraryIndividualRead } from "../packages/core/src/library-individual-read-reconciliation.ts";
import { reconcileLibraryRevisionSelection } from "../packages/core/src/library-revision-selection.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";

function beltText(name, version, description) {
  return [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: ${JSON.stringify(description)}`,
    "items:",
    "  - kind: skill",
    "    name: sample-skill",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/sample-skill",
    `    commit: ${COMMIT}`,
    "",
  ].join("\n");
}

async function readStoredEnvelope(root, id) {
  const raw = await readFile(join(root, `${id}.json`), "utf8");
  return JSON.parse(raw);
}

function expectedIndividualStatus(selection) {
  if (selection.status === "unchanged") return "unchanged";
  if (selection.status === "revised") {
    return selection.differences.version ? "new-version" : "different-text";
  }
  return selection.status;
}

async function makeFixture(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "library-reopen-origin-roundtrip-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  let currentTime = new Date("2026-06-01T12:00:00.000Z");
  let failNextWrite = false;
  let failNextRename = false;

  const writer = openBeltLibrary({
    root,
    read: (text, origin) =>
      readBelt(text, origin === "saved" ? "local" : "portable"),
    now: () => currentTime,
    fs: {
      async open(path, flags, mode) {
        const handle = await fsOpen(path, flags, mode);
        if (!failNextWrite) return handle;
        return {
          async writeFile(data) {
            await handle.writeFile(data.slice(0, Math.floor(data.length / 2)));
            failNextWrite = false;
            throw new Error("injected partial write failure");
          },
          sync: () => handle.sync(),
          close: () => handle.close(),
        };
      },
      async rename(oldPath, newPath) {
        if (failNextRename) {
          failNextRename = false;
          throw new Error("injected rename failure");
        }
        return fsRename(oldPath, newPath);
      },
    },
  });

  const reader = openBeltLibrary({
    root,
    read: (text, origin) =>
      readBelt(text, origin === "saved" ? "local" : "portable"),
    now: () => currentTime,
  });

  const independent = openBeltLibrary({
    root,
    read: (text, origin) =>
      readBelt(text, origin === "saved" ? "local" : "portable"),
    now: () => currentTime,
  });

  return {
    root,
    writer,
    reader,
    independent,
    setTime(iso) {
      currentTime = new Date(iso);
    },
    armWriteFailure() {
      failNextWrite = true;
    },
    armRenameFailure() {
      failNextRename = true;
    },
  };
}

async function verifyReaderState({
  root,
  reader,
  independent,
  selected,
  expected,
}) {
  const freshBefore = await independent.list();
  assert.deepEqual(freshBefore.unreadable, []);

  const names = (await readdir(root)).sort();
  const expectedFiles = Object.values(expected)
    .map((item) => `${item.id}.json`)
    .sort();
  assert.deepEqual(names, expectedFiles);

  let batchListCalls = 0;
  const countedReader = {
    async list() {
      batchListCalls += 1;
      return reader.list();
    },
  };
  const batch = await reopenLibraryBatch(selected, countedReader);
  assert.equal(batchListCalls, 1);

  const freshReader = { list: () => independent.list() };
  const individualSelections = await Promise.all(
    selected.map((entry) =>
      reconcileLibraryRevisionSelection(entry, freshReader),
    ),
  );
  assert.deepEqual(batch, individualSelections);

  const individualReads = await Promise.all(
    selected.map((entry) => reconcileLibraryIndividualRead(entry, reader)),
  );

  for (let i = 0; i < selected.length; i += 1) {
    const initial = selected[i];
    const row = batch[i];
    const exp = expected[initial.origin];
    const single = individualReads[i];

    assert.equal(row.status, exp.status);
    assert.deepEqual(row.differences, exp.differences);
    assert.equal(row.entry.id, exp.id);
    assert.equal(row.entry.origin, initial.origin);
    assert.equal(row.entry.name, initial.name);
    assert.equal(row.entry.version, exp.version);
    assert.equal(row.entry.storedAt, exp.storedAt);
    assert.equal(row.entry.text, exp.text);

    assert.equal(single.status, expectedIndividualStatus(row));
    assert.deepEqual(single.entry, row.entry);

    const envelope = await readStoredEnvelope(root, exp.id);
    assert.equal(envelope.format, 1);
    assert.equal(envelope.origin, initial.origin);
    assert.equal(envelope.storedAt, exp.storedAt);
    assert.equal(envelope.text, exp.text);
  }

  // Repeated selection at index 2 must match the first occurrence at index 0.
  assert.deepEqual(batch[2], batch[0]);
  assert.deepEqual(individualReads[2], individualReads[0]);
}

test("second reader tracks saved and imported copies through divergent revisions, failed replacement, and matching return", async (t) => {
  const { root, writer, reader, independent, setTime, armWriteFailure } =
    await makeFixture(t);

  const name = "roundtrip-belt";
  const initialText = beltText(name, "1.0.0", "Initial belt");
  const savedIntermediate = beltText(
    name,
    "1.1.0",
    "Saved intermediate revision",
  );
  const failedSavedText = beltText(name, "1.2.0", "Failed partial replacement");
  const importedIntermediate = beltText(
    name,
    "2.0.0",
    "Imported intermediate revision",
  );

  // Initial writes: identical belt bytes under distinct origins.
  setTime("2026-06-01T12:00:00.000Z");
  const savedInitialPut = await writer.put(initialText, "saved");
  assert.equal(savedInitialPut.status, "stored");

  setTime("2026-06-01T12:01:00.000Z");
  const importedInitialPut = await writer.put(initialText, "imported");
  assert.equal(importedInitialPut.status, "stored");

  const savedInitial = Object.freeze({ ...savedInitialPut.entry });
  const importedInitial = Object.freeze({ ...importedInitialPut.entry });
  assert.notEqual(savedInitial.id, importedInitial.id);
  assert.equal(savedInitial.text, importedInitial.text);
  assert.notEqual(savedInitial.storedAt, importedInitial.storedAt);

  const selected = Object.freeze([savedInitial, importedInitial, savedInitial]);

  // Step 0: Both match retained selections.
  await verifyReaderState({
    root,
    reader,
    independent,
    selected,
    expected: {
      saved: {
        id: savedInitial.id,
        status: "unchanged",
        differences: { text: false, version: false, origin: false },
        version: "1.0.0",
        storedAt: "2026-06-01T12:00:00.000Z",
        text: initialText,
      },
      imported: {
        id: importedInitial.id,
        status: "unchanged",
        differences: { text: false, version: false, origin: false },
        version: "1.0.0",
        storedAt: "2026-06-01T12:01:00.000Z",
        text: initialText,
      },
    },
  });

  // Step 1: Saved copy advances to an intermediate revision.
  setTime("2026-06-01T12:05:00.000Z");
  const savedStep1 = await writer.replaceIfUnchanged(
    savedInitial.id,
    initialText,
    savedIntermediate,
    "saved",
  );
  assert.equal(savedStep1.status, "stored");

  await verifyReaderState({
    root,
    reader,
    independent,
    selected,
    expected: {
      saved: {
        id: savedInitial.id,
        status: "revised",
        differences: { text: true, version: true, origin: false },
        version: "1.1.0",
        storedAt: "2026-06-01T12:05:00.000Z",
        text: savedIntermediate,
      },
      imported: {
        id: importedInitial.id,
        status: "unchanged",
        differences: { text: false, version: false, origin: false },
        version: "1.0.0",
        storedAt: "2026-06-01T12:01:00.000Z",
        text: initialText,
      },
    },
  });

  // Step 2: Failed partial replacement of saved copy leaves only complete entries.
  const savedBytesBeforeFailure = await readFile(
    join(root, `${savedInitial.id}.json`),
    "utf8",
  );
  setTime("2026-06-01T12:08:00.000Z");
  armWriteFailure();
  await assert.rejects(
    () =>
      writer.replaceIfUnchanged(
        savedInitial.id,
        savedIntermediate,
        failedSavedText,
        "saved",
      ),
    /injected partial write failure/,
  );
  assert.equal(
    await readFile(join(root, `${savedInitial.id}.json`), "utf8"),
    savedBytesBeforeFailure,
  );

  await verifyReaderState({
    root,
    reader,
    independent,
    selected,
    expected: {
      saved: {
        id: savedInitial.id,
        status: "revised",
        differences: { text: true, version: true, origin: false },
        version: "1.1.0",
        storedAt: "2026-06-01T12:05:00.000Z",
        text: savedIntermediate,
      },
      imported: {
        id: importedInitial.id,
        status: "unchanged",
        differences: { text: false, version: false, origin: false },
        version: "1.0.0",
        storedAt: "2026-06-01T12:01:00.000Z",
        text: initialText,
      },
    },
  });

  // Step 3: Imported copy moves to a different intermediate revision.
  setTime("2026-06-01T12:12:00.000Z");
  const importedStep3 = await writer.replaceIfUnchanged(
    importedInitial.id,
    initialText,
    importedIntermediate,
    "imported",
  );
  assert.equal(importedStep3.status, "stored");

  await verifyReaderState({
    root,
    reader,
    independent,
    selected,
    expected: {
      saved: {
        id: savedInitial.id,
        status: "revised",
        differences: { text: true, version: true, origin: false },
        version: "1.1.0",
        storedAt: "2026-06-01T12:05:00.000Z",
        text: savedIntermediate,
      },
      imported: {
        id: importedInitial.id,
        status: "revised",
        differences: { text: true, version: true, origin: false },
        version: "2.0.0",
        storedAt: "2026-06-01T12:12:00.000Z",
        text: importedIntermediate,
      },
    },
  });

  // Step 4: Saved copy returns to the initial belt bytes while imported is still diverged.
  setTime("2026-06-01T12:15:00.000Z");
  const savedReturn = await writer.replaceIfUnchanged(
    savedInitial.id,
    savedIntermediate,
    initialText,
    "saved",
  );
  assert.equal(savedReturn.status, "stored");

  await verifyReaderState({
    root,
    reader,
    independent,
    selected,
    expected: {
      saved: {
        id: savedInitial.id,
        status: "unchanged",
        differences: { text: false, version: false, origin: false },
        version: "1.0.0",
        storedAt: "2026-06-01T12:15:00.000Z",
        text: initialText,
      },
      imported: {
        id: importedInitial.id,
        status: "revised",
        differences: { text: true, version: true, origin: false },
        version: "2.0.0",
        storedAt: "2026-06-01T12:12:00.000Z",
        text: importedIntermediate,
      },
    },
  });

  // Step 5: Imported copy also returns to the initial belt bytes.
  // Belt bytes match again, while origin, id, and storedAt remain distinct.
  setTime("2026-06-01T12:20:00.000Z");
  const importedReturn = await writer.replaceIfUnchanged(
    importedInitial.id,
    importedIntermediate,
    initialText,
    "imported",
  );
  assert.equal(importedReturn.status, "stored");

  await verifyReaderState({
    root,
    reader,
    independent,
    selected,
    expected: {
      saved: {
        id: savedInitial.id,
        status: "unchanged",
        differences: { text: false, version: false, origin: false },
        version: "1.0.0",
        storedAt: "2026-06-01T12:15:00.000Z",
        text: initialText,
      },
      imported: {
        id: importedInitial.id,
        status: "unchanged",
        differences: { text: false, version: false, origin: false },
        version: "1.0.0",
        storedAt: "2026-06-01T12:20:00.000Z",
        text: initialText,
      },
    },
  });

  // Retained initial selections keep their original storedAt metadata.
  assert.equal(savedInitial.storedAt, "2026-06-01T12:00:00.000Z");
  assert.equal(importedInitial.storedAt, "2026-06-01T12:01:00.000Z");
});

test("failed rename replacement between writes leaves the other reader with complete entries and no temp files", async (t) => {
  const { root, writer, reader, independent, setTime, armRenameFailure } =
    await makeFixture(t);

  const name = "rename-roundtrip";
  const initialText = beltText(name, "1.0.0", "Original");
  const sameVersionEdit = beltText(name, "1.0.0", "Edited at same version");
  const failedText = beltText(name, "1.0.0", "Should never appear");

  setTime("2026-06-02T09:00:00.000Z");
  const savedPut = await writer.put(initialText, "saved");
  const importedPut = await writer.put(initialText, "imported");
  assert.equal(savedPut.status, "stored");
  assert.equal(importedPut.status, "stored");

  const savedInitial = Object.freeze({ ...savedPut.entry });
  const importedInitial = Object.freeze({ ...importedPut.entry });
  const selected = Object.freeze([
    importedInitial,
    savedInitial,
    importedInitial,
  ]);

  setTime("2026-06-02T09:05:00.000Z");
  const edited = await writer.replaceIfUnchanged(
    importedInitial.id,
    initialText,
    sameVersionEdit,
    "imported",
  );
  assert.equal(edited.status, "stored");

  setTime("2026-06-02T09:07:00.000Z");
  armRenameFailure();
  await assert.rejects(
    () =>
      writer.replaceIfUnchanged(
        importedInitial.id,
        sameVersionEdit,
        failedText,
        "imported",
      ),
    /injected rename failure/,
  );

  await verifyReaderState({
    root,
    reader,
    independent,
    selected,
    expected: {
      saved: {
        id: savedInitial.id,
        status: "unchanged",
        differences: { text: false, version: false, origin: false },
        version: "1.0.0",
        storedAt: "2026-06-02T09:00:00.000Z",
        text: initialText,
      },
      imported: {
        id: importedInitial.id,
        status: "revised",
        differences: { text: true, version: false, origin: false },
        version: "1.0.0",
        storedAt: "2026-06-02T09:05:00.000Z",
        text: sameVersionEdit,
      },
    },
  });

  setTime("2026-06-02T09:10:00.000Z");
  const returned = await writer.replaceIfUnchanged(
    importedInitial.id,
    sameVersionEdit,
    initialText,
    "imported",
  );
  assert.equal(returned.status, "stored");

  await verifyReaderState({
    root,
    reader,
    independent,
    selected,
    expected: {
      saved: {
        id: savedInitial.id,
        status: "unchanged",
        differences: { text: false, version: false, origin: false },
        version: "1.0.0",
        storedAt: "2026-06-02T09:00:00.000Z",
        text: initialText,
      },
      imported: {
        id: importedInitial.id,
        status: "unchanged",
        differences: { text: false, version: false, origin: false },
        version: "1.0.0",
        storedAt: "2026-06-02T09:10:00.000Z",
        text: initialText,
      },
    },
  });
});
