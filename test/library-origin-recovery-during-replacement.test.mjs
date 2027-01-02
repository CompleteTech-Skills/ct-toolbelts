import assert from "node:assert/strict";
import {
  mkdtemp,
  open as openFile,
  readdir,
  readFile,
  realpath,
  rename as renameFile,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const SHARED_NAME = "shared-recovery-belt";

const COMMITS = {
  savedOriginal: "1".repeat(40),
  savedNext: "2".repeat(40),
  importedOriginal: "3".repeat(40),
  importedNext: "4".repeat(40),
};

const FINGERPRINTS = {
  savedOriginal: `sha256:${"a".repeat(64)}`,
  savedNext: `sha256:${"b".repeat(64)}`,
  importedOriginal: `sha256:${"c".repeat(64)}`,
  importedNext: `sha256:${"d".repeat(64)}`,
};

function makeBeltText(origin, version, commit, fingerprint, description) {
  return `${JSON.stringify(
    {
      format_version: 1,
      name: SHARED_NAME,
      version,
      description,
      license: "CC-BY-4.0",
      tasks: [
        origin === "saved"
          ? "verify local recovery"
          : "verify imported recovery",
      ],
      category: "testing-and-quality",
      items: [
        {
          kind: "skill",
          name: "recovery-check",
          repo: "github.com/example-org/recovery-skills",
          path: "skills/recovery-check",
          commit,
        },
        {
          kind: "tool",
          server:
            origin === "saved"
              ? "local-recovery-tools"
              : "portable-recovery-tools",
          ...(origin === "imported"
            ? { package: "npm:@example-org/portable-recovery-tools@1.0.0" }
            : {}),
          tools: [{ name: "check_pin", fingerprint }],
        },
      ],
    },
    null,
    2,
  )}\n`;
}

const readForOrigin = (text, origin) =>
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
    await mkdtemp(join(await realpath(tmpdir()), "library-origin-recovery-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function openHandle(root, timestamp, fs) {
  return openBeltLibrary({
    root,
    read: readForOrigin,
    now: () => new Date(timestamp),
    ...(fs ? { fs } : {}),
  });
}

function stripText(entry) {
  const { text: _text, ...summary } = entry;
  return summary;
}

function sortByNameThenId(entries) {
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

function interruptingFs(stage, reached, release) {
  let triggered = false;
  const pauseAndFail = async () => {
    if (!triggered) {
      triggered = true;
      reached.resolve();
      await release.promise;
      throw new Error(`interrupted ${stage}`);
    }
  };
  return {
    open: async (...args) => {
      const handle = await openFile(...args);
      return {
        async writeFile(data) {
          if (stage === "writeFile") {
            const partial = data.slice(
              0,
              Math.max(1, Math.floor(data.length / 2)),
            );
            await handle.writeFile(partial);
            await pauseAndFail();
          }
          return handle.writeFile(data);
        },
        async sync() {
          if (stage === "sync") await pauseAndFail();
          return handle.sync();
        },
        async close() {
          await handle.close();
          if (stage === "close") await pauseAndFail();
        },
      };
    },
    rename: async (...args) => {
      if (stage === "rename") await pauseAndFail();
      return renameFile(...args);
    },
  };
}

async function assertCommittedState(root, handle, expectedEntries, label) {
  const sorted = sortByNameThenId(expectedEntries);
  const detailed = await handle.listDetailed();
  assert.deepEqual(detailed.unreadable, [], `${label}: detailed unreadable`);
  assert.deepEqual(detailed.rejected, [], `${label}: detailed rejected`);
  assert.deepEqual(
    detailed.entries,
    sorted.map(stripText),
    `${label}: detailed entries`,
  );

  const listing = await handle.list();
  assert.deepEqual(listing.unreadable, [], `${label}: list unreadable`);
  assert.deepEqual(listing.entries, sorted, `${label}: list entries`);

  for (const expected of sorted) {
    assert.deepEqual(
      await handle.get(expected.id),
      expected,
      `${label}: get ${expected.origin}`,
    );
    assert.deepEqual(
      await handle.readOrThrow(expected.id),
      expected,
      `${label}: readOrThrow ${expected.origin}`,
    );
    const raw = await readFile(join(root, `${expected.id}.json`), "utf8");
    const record = JSON.parse(raw);
    assert.equal(record.format, 1, `${label}: disk format ${expected.origin}`);
    assert.equal(
      record.origin,
      expected.origin,
      `${label}: disk origin ${expected.origin}`,
    );
    assert.equal(
      record.storedAt,
      expected.storedAt,
      `${label}: disk storedAt ${expected.origin}`,
    );
    assert.equal(
      record.text,
      expected.text,
      `${label}: disk text ${expected.origin}`,
    );
    const parsed = readForOrigin(record.text, record.origin);
    assert.equal(parsed.ok, true, `${label}: disk parse ${expected.origin}`);
    assert.equal(parsed.belt.name, expected.name);
    assert.equal(parsed.belt.version, expected.version);
  }
}

async function assertOnlyEntryFiles(root, entries, label) {
  const files = (await readdir(root)).sort();
  assert.deepEqual(
    files,
    entries.map((entry) => `${entry.id}.json`).sort(),
    `${label}: unexpected files in library root`,
  );
}

for (const stage of ["writeFile", "sync", "close", "rename"]) {
  test(`interrupted saved replacement at ${stage} preserves concurrent imported write and rejects stale retry`, async (t) => {
    const root = await makeRoot(t);
    const seed = openHandle(root, "2027-01-01T10:00:00.000Z");

    const savedOriginalText = makeBeltText(
      "saved",
      "1.0.0",
      COMMITS.savedOriginal,
      FINGERPRINTS.savedOriginal,
      "Original saved pin.",
    );
    const savedNextText = makeBeltText(
      "saved",
      "1.1.0",
      COMMITS.savedNext,
      FINGERPRINTS.savedNext,
      "Retried saved pin.",
    );
    const importedOriginalText = makeBeltText(
      "imported",
      "1.0.0",
      COMMITS.importedOriginal,
      FINGERPRINTS.importedOriginal,
      "Original imported pin.",
    );
    const importedNextText = makeBeltText(
      "imported",
      "2.0.0",
      COMMITS.importedNext,
      FINGERPRINTS.importedNext,
      "Committed imported pin.",
    );

    const savedPut = await seed.put(savedOriginalText, "saved");
    const importedPut = await seed.put(importedOriginalText, "imported");
    assert.equal(savedPut.status, "stored");
    assert.equal(importedPut.status, "stored");
    assert.equal(savedPut.entry.name, importedPut.entry.name);
    assert.notEqual(savedPut.entry.id, importedPut.entry.id);

    const originalSaved = savedPut.entry;
    const originalImported = importedPut.entry;

    const reached = deferred();
    const release = deferred();
    const handleA = openHandle(
      root,
      "2027-01-01T10:01:00.000Z",
      interruptingFs(stage, reached, release),
    );
    const handleB = openHandle(root, "2027-01-01T10:02:00.000Z");
    const observer = openHandle(root, "2027-01-01T10:03:00.000Z");

    const interruptedSaved = handleA.replaceIfUnchanged(
      originalSaved.id,
      originalSaved.text,
      savedNextText,
      "saved",
    );
    await reached.promise;

    await assertCommittedState(
      root,
      observer,
      [originalSaved, originalImported],
      `${stage} barrier before other write`,
    );

    const importedReplace = await handleB.replaceIfUnchanged(
      originalImported.id,
      originalImported.text,
      importedNextText,
      "imported",
    );
    assert.equal(importedReplace.status, "stored");
    assert.equal(importedReplace.entry.id, originalImported.id);
    assert.equal(importedReplace.entry.origin, "imported");
    assert.equal(importedReplace.entry.version, "2.0.0");
    assert.equal(importedReplace.entry.text, importedNextText);
    const committedImported = importedReplace.entry;

    await assertCommittedState(
      root,
      observer,
      [originalSaved, committedImported],
      `${stage} barrier after imported write`,
    );

    const staleDuringBarrier = await observer.replaceIfUnchanged(
      originalImported.id,
      originalImported.text,
      importedOriginalText,
      "imported",
    );
    assert.deepEqual(staleDuringBarrier, { status: "changed" });

    release.resolve();
    await assert.rejects(interruptedSaved, new RegExp(`interrupted ${stage}`));

    await assertOnlyEntryFiles(
      root,
      [originalSaved, committedImported],
      `${stage} after failure`,
    );
    await assertCommittedState(
      root,
      observer,
      [originalSaved, committedImported],
      `${stage} after failure`,
    );

    const reopened = openHandle(root, "2027-01-01T10:04:00.000Z");
    await assertCommittedState(
      root,
      reopened,
      [originalSaved, committedImported],
      `${stage} on reopen`,
    );

    const staleImportedRetry = await reopened.replaceIfUnchanged(
      originalImported.id,
      originalImported.text,
      makeBeltText(
        "imported",
        "1.0.1",
        COMMITS.importedOriginal,
        FINGERPRINTS.importedOriginal,
        "Stale imported retry.",
      ),
      "imported",
    );
    assert.deepEqual(staleImportedRetry, { status: "changed" });

    const crossOriginWrite = await reopened.replaceIfUnchanged(
      originalImported.id,
      originalImported.text,
      savedNextText,
      "saved",
    );
    assert.deepEqual(crossOriginWrite, { status: "changed" });

    const crossOriginReverse = await reopened.replaceIfUnchanged(
      originalSaved.id,
      originalSaved.text,
      importedNextText,
      "imported",
    );
    assert.deepEqual(crossOriginReverse, { status: "changed" });

    const savedRetry = await reopened.replaceIfUnchanged(
      originalSaved.id,
      originalSaved.text,
      savedNextText,
      "saved",
    );
    assert.equal(savedRetry.status, "stored");
    assert.equal(savedRetry.entry.id, originalSaved.id);
    assert.equal(savedRetry.entry.origin, "saved");
    assert.equal(savedRetry.entry.version, "1.1.0");
    assert.equal(savedRetry.entry.text, savedNextText);

    const staleSavedRetry = await reopened.replaceIfUnchanged(
      originalSaved.id,
      originalSaved.text,
      makeBeltText(
        "saved",
        "1.2.0",
        COMMITS.savedOriginal,
        FINGERPRINTS.savedOriginal,
        "Stale saved retry.",
      ),
      "saved",
    );
    assert.deepEqual(staleSavedRetry, { status: "changed" });

    const finalReader = openHandle(root, "2027-01-01T10:05:00.000Z");
    await assertCommittedState(
      root,
      finalReader,
      [savedRetry.entry, committedImported],
      `${stage} after recovery`,
    );
    await assertOnlyEntryFiles(
      root,
      [savedRetry.entry, committedImported],
      `${stage} final`,
    );
  });
}

test("interrupted imported replacement preserves concurrent saved write and rejects stale retry", async (t) => {
  const root = await makeRoot(t);
  const seed = openHandle(root, "2027-01-01T11:00:00.000Z");

  const savedOriginalText = makeBeltText(
    "saved",
    "1.0.0",
    COMMITS.savedOriginal,
    FINGERPRINTS.savedOriginal,
    "Original saved pin.",
  );
  const savedNextText = makeBeltText(
    "saved",
    "2.0.0",
    COMMITS.savedNext,
    FINGERPRINTS.savedNext,
    "Committed saved pin.",
  );
  const importedOriginalText = makeBeltText(
    "imported",
    "1.0.0",
    COMMITS.importedOriginal,
    FINGERPRINTS.importedOriginal,
    "Original imported pin.",
  );
  const importedNextText = makeBeltText(
    "imported",
    "1.1.0",
    COMMITS.importedNext,
    FINGERPRINTS.importedNext,
    "Retried imported pin.",
  );

  const savedPut = await seed.put(savedOriginalText, "saved");
  const importedPut = await seed.put(importedOriginalText, "imported");
  assert.equal(savedPut.status, "stored");
  assert.equal(importedPut.status, "stored");
  assert.equal(savedPut.entry.name, importedPut.entry.name);
  assert.notEqual(savedPut.entry.id, importedPut.entry.id);

  const originalSaved = savedPut.entry;
  const originalImported = importedPut.entry;

  const reached = deferred();
  const release = deferred();
  const handleA = openHandle(
    root,
    "2027-01-01T11:01:00.000Z",
    interruptingFs("sync", reached, release),
  );
  const handleB = openHandle(root, "2027-01-01T11:02:00.000Z");
  const observer = openHandle(root, "2027-01-01T11:03:00.000Z");

  const interruptedImported = handleA.replaceIfUnchanged(
    originalImported.id,
    originalImported.text,
    importedNextText,
    "imported",
  );
  await reached.promise;

  const savedReplace = await handleB.replaceIfUnchanged(
    originalSaved.id,
    originalSaved.text,
    savedNextText,
    "saved",
  );
  assert.equal(savedReplace.status, "stored");
  const committedSaved = savedReplace.entry;

  await assertCommittedState(
    root,
    observer,
    [committedSaved, originalImported],
    "imported sync barrier after saved write",
  );

  release.resolve();
  await assert.rejects(interruptedImported, /interrupted sync/);

  const reopened = openHandle(root, "2027-01-01T11:04:00.000Z");
  assert.deepEqual(
    await reopened.replaceIfUnchanged(
      originalSaved.id,
      originalSaved.text,
      savedOriginalText,
      "saved",
    ),
    { status: "changed" },
  );

  const importedRetry = await reopened.replaceIfUnchanged(
    originalImported.id,
    originalImported.text,
    importedNextText,
    "imported",
  );
  assert.equal(importedRetry.status, "stored");
  assert.equal(importedRetry.entry.text, importedNextText);

  await assertCommittedState(
    root,
    reopened,
    [committedSaved, importedRetry.entry],
    "imported after recovery",
  );
  await assertOnlyEntryFiles(
    root,
    [committedSaved, importedRetry.entry],
    "imported final",
  );
});
