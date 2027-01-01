import assert from "node:assert/strict";
import {
  mkdtemp,
  readFile,
  realpath,
  readdir,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const SHARED_NAME = "shared-origin-repair-belt";
const FIXED_NOW = "2026-12-30T12:00:00.000Z";
const SKILL_COMMIT = "a".repeat(40);
const TOOL_FINGERPRINT = `sha256:${"b".repeat(64)}`;

function beltText({
  origin,
  version = "1.0.0",
  description,
  task,
  rawDescription,
}) {
  const descriptionLine =
    rawDescription !== undefined
      ? `description: ${rawDescription}`
      : `description: ${JSON.stringify(description)}`;
  const items =
    origin === "imported"
      ? [
          "  - kind: skill",
          "    name: shared-repair-skill",
          "    repo: github.com/example-org/sample-skills",
          "    path: skills/shared-repair-skill",
          `    commit: ${SKILL_COMMIT}`,
        ]
      : [
          "  - kind: tool",
          "    server: local-repair-tools",
          "    tools:",
          "      - name: inspect_local_belt",
          `        fingerprint: ${TOOL_FINGERPRINT}`,
        ];
  return [
    "format_version: 1",
    `name: ${SHARED_NAME}`,
    `version: ${version}`,
    descriptionLine,
    "license: CC-BY-4.0",
    "tasks:",
    `  - ${JSON.stringify(task)}`,
    "category: testing-and-quality",
    "items:",
    ...items,
    "",
  ].join("\n");
}

const readForOrigin = (text, origin) =>
  readBelt(text, origin === "imported" ? "portable" : "local");

function deferred() {
  let resolvePromise;
  const promise = new Promise((done) => {
    resolvePromise = done;
  });
  return { promise, resolve: resolvePromise };
}

function pauseRenameAt(targetPath, { failAfterRelease } = {}) {
  const normalizedTarget = resolve(targetPath);
  const reached = deferred();
  const release = deferred();
  let paused = false;
  return {
    reached: reached.promise,
    release: () => release.resolve(),
    fs: {
      async rename(oldPath, newPath) {
        if (!paused && resolve(newPath) === normalizedTarget) {
          paused = true;
          reached.resolve();
          await release.promise;
          if (failAfterRelease) {
            throw failAfterRelease;
          }
        }
        return rename(oldPath, newPath);
      },
    },
  };
}

async function makeRoot(t) {
  const root = await realpath(
    await mkdtemp(
      join(await realpath(tmpdir()), "library-two-writers-origin-repair-"),
    ),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function libraryOptions(root, extra = {}) {
  return {
    root,
    read: readForOrigin,
    now: () => new Date(FIXED_NOW),
    ...extra,
  };
}

async function damageEntry(root, entry, damagedText) {
  const entryPath = join(root, `${entry.id}.json`);
  const record = JSON.parse(await readFile(entryPath, "utf8"));
  record.text = damagedText;
  await writeFile(entryPath, JSON.stringify(record), "utf8");
}

async function assertEntryMatchesOnDisk(root, entry, expectedText) {
  const parsed = readForOrigin(expectedText, entry.origin);
  assert.equal(parsed.ok, true);
  assert.equal(expectedText.includes("origin:"), false);

  const raw = JSON.parse(
    await readFile(join(root, `${entry.id}.json`), "utf8"),
  );
  assert.deepEqual(raw, {
    format: 1,
    origin: entry.origin,
    storedAt: entry.storedAt,
    text: expectedText,
  });
}

async function assertHealthyState(root, expectedEntries) {
  const reader = openBeltLibrary(libraryOptions(root));
  const detailed = await reader.listDetailed();
  assert.deepEqual(detailed.unreadable, []);
  assert.deepEqual(detailed.rejected, []);

  const sortedExpected = [...expectedEntries].sort((a, b) =>
    a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
  );
  assert.deepEqual(
    detailed.entries,
    sortedExpected.map(({ id, origin, storedAt, name, version }) => ({
      id,
      origin,
      storedAt,
      name,
      version,
    })),
  );

  for (const expected of sortedExpected) {
    const individual = await reader.get(expected.id);
    assert.deepEqual(individual, expected);
    await assertEntryMatchesOnDisk(root, expected, expected.text);
  }

  assert.deepEqual(
    (await readdir(root)).sort(),
    sortedExpected.map(({ id }) => `${id}.json`).sort(),
  );
}

async function assertDamagedRepairAndEditedCopy(
  root,
  damagedId,
  repairOrigin,
  editedEntry,
  { checkCleanDirectory = true } = {},
) {
  const reader = openBeltLibrary(libraryOptions(root));
  const detailed = await reader.listDetailed();
  assert.deepEqual(detailed.unreadable, []);
  assert.deepEqual(detailed.entries, [
    {
      id: editedEntry.id,
      origin: editedEntry.origin,
      storedAt: editedEntry.storedAt,
      name: editedEntry.name,
      version: editedEntry.version,
    },
  ]);
  assert.deepEqual(
    detailed.rejected.map(({ file, origin }) => ({ file, origin })),
    [{ file: `${damagedId}.json`, origin: repairOrigin }],
  );
  assert.equal(detailed.rejected[0].problems.length > 0, true);
  assert.deepEqual(await reader.get(editedEntry.id), editedEntry);
  assert.equal(await reader.get(damagedId), undefined);
  await assertEntryMatchesOnDisk(root, editedEntry, editedEntry.text);
  if (checkCleanDirectory) {
    assert.deepEqual(
      (await readdir(root)).sort(),
      [`${damagedId}.json`, `${editedEntry.id}.json`].sort(),
    );
  }
}

async function seedSharedNamePair(root, repairOrigin, editOrigin) {
  const initialEditText = beltText({
    origin: editOrigin,
    version: "1.0.0",
    description: `Initial ${editOrigin} copy.`,
    task: `inspect initial ${editOrigin} copy`,
  });
  const newerEditText = beltText({
    origin: editOrigin,
    version: "2.0.0",
    description: `Newer ${editOrigin} edit that must survive.`,
    task: `inspect newer ${editOrigin} copy`,
  });
  const staleEditText = beltText({
    origin: editOrigin,
    version: "1.5.0",
    description: `Stale ${editOrigin} edit that must be rejected.`,
    task: `inspect stale ${editOrigin} copy`,
  });
  const repairedText = beltText({
    origin: repairOrigin,
    version: "1.0.0",
    description: `Repaired ${repairOrigin} copy.`,
    task: `inspect repaired ${repairOrigin} copy`,
  });
  const damagedText = beltText({
    origin: repairOrigin,
    version: "1.0.0",
    rawDescription: "7",
    task: `inspect repaired ${repairOrigin} copy`,
  });

  const seeder = openBeltLibrary(libraryOptions(root));
  const seededEdit = await seeder.put(initialEditText, editOrigin);
  const seededRepair = await seeder.put(repairedText, repairOrigin);
  assert.equal(seededEdit.status, "stored");
  assert.equal(seededRepair.status, "stored");
  assert.equal(seededEdit.entry.name, SHARED_NAME);
  assert.equal(seededRepair.entry.name, SHARED_NAME);
  assert.notEqual(seededEdit.entry.id, seededRepair.entry.id);

  await damageEntry(root, seededRepair.entry, damagedText);

  return {
    editEntry: seededEdit.entry,
    repairEntry: seededRepair.entry,
    initialEditText,
    newerEditText,
    staleEditText,
    repairedText,
  };
}

for (const { repairOrigin, editOrigin } of [
  { repairOrigin: "imported", editOrigin: "saved" },
  { repairOrigin: "saved", editOrigin: "imported" },
]) {
  test(`stale conditional ${editOrigin} edit yields to newer content while ${repairOrigin} repair pauses`, async (t) => {
    const root = await makeRoot(t);
    const pair = await seedSharedNamePair(root, repairOrigin, editOrigin);

    const repairTarget = join(root, `${pair.repairEntry.id}.json`);
    const editTarget = join(root, `${pair.editEntry.id}.json`);

    const repairBarrier = pauseRenameAt(repairTarget);
    const editBarrier = pauseRenameAt(editTarget);

    const repairHandle = openBeltLibrary(
      libraryOptions(root, { fs: repairBarrier.fs }),
    );
    const newerEditHandle = openBeltLibrary(
      libraryOptions(root, { fs: editBarrier.fs }),
    );
    const staleEditHandle = openBeltLibrary(libraryOptions(root));

    const repairPromise = repairHandle.put(pair.repairedText, repairOrigin, {
      replace: true,
    });
    await repairBarrier.reached;

    await assertDamagedRepairAndEditedCopy(
      root,
      pair.repairEntry.id,
      repairOrigin,
      pair.editEntry,
      { checkCleanDirectory: false },
    );

    const newerEditPromise = newerEditHandle.replaceIfUnchanged(
      pair.editEntry.id,
      pair.initialEditText,
      pair.newerEditText,
      editOrigin,
    );
    await editBarrier.reached;

    const staleEditPromise = staleEditHandle.replaceIfUnchanged(
      pair.editEntry.id,
      pair.initialEditText,
      pair.staleEditText,
      editOrigin,
    );
    await new Promise((done) => setImmediate(done));

    // Neither paused publication is visible yet.
    const midReader = openBeltLibrary(libraryOptions(root));
    assert.deepEqual(await midReader.get(pair.editEntry.id), pair.editEntry);
    assert.equal(await midReader.get(pair.repairEntry.id), undefined);

    editBarrier.release();

    const newerResult = await newerEditPromise;
    assert.equal(newerResult.status, "stored");
    assert.equal(newerResult.entry.id, pair.editEntry.id);
    assert.equal(newerResult.entry.origin, editOrigin);
    assert.equal(newerResult.entry.text, pair.newerEditText);

    const staleResult = await staleEditPromise;
    assert.deepEqual(staleResult, { status: "changed" });

    // Newer edit survived while repair is still paused.
    await assertDamagedRepairAndEditedCopy(
      root,
      pair.repairEntry.id,
      repairOrigin,
      newerResult.entry,
      { checkCleanDirectory: false },
    );

    repairBarrier.release();

    const repairResult = await repairPromise;
    assert.equal(repairResult.status, "stored");
    assert.equal(repairResult.entry.id, pair.repairEntry.id);
    assert.equal(repairResult.entry.origin, repairOrigin);
    assert.equal(repairResult.entry.text, pair.repairedText);

    await assertHealthyState(root, [repairResult.entry, newerResult.entry]);
  });

  test(`interrupted ${repairOrigin} repair and clean retry preserve newer ${editOrigin} content`, async (t) => {
    const root = await makeRoot(t);
    const pair = await seedSharedNamePair(root, repairOrigin, editOrigin);

    const repairTarget = join(root, `${pair.repairEntry.id}.json`);
    const editTarget = join(root, `${pair.editEntry.id}.json`);

    const repairBarrier = pauseRenameAt(repairTarget, {
      failAfterRelease: new Error("injected repair publication failure"),
    });
    const editBarrier = pauseRenameAt(editTarget);

    const failingRepairHandle = openBeltLibrary(
      libraryOptions(root, { fs: repairBarrier.fs }),
    );
    const newerEditHandle = openBeltLibrary(
      libraryOptions(root, { fs: editBarrier.fs }),
    );
    const staleEditHandle = openBeltLibrary(libraryOptions(root));

    const failingRepairPromise = failingRepairHandle.put(
      pair.repairedText,
      repairOrigin,
      { replace: true },
    );
    await repairBarrier.reached;

    const newerEditPromise = newerEditHandle.replaceIfUnchanged(
      pair.editEntry.id,
      pair.initialEditText,
      pair.newerEditText,
      editOrigin,
    );
    await editBarrier.reached;

    const staleEditPromise = staleEditHandle.replaceIfUnchanged(
      pair.editEntry.id,
      pair.initialEditText,
      pair.staleEditText,
      editOrigin,
    );
    await new Promise((done) => setImmediate(done));

    editBarrier.release();

    const newerResult = await newerEditPromise;
    assert.equal(newerResult.status, "stored");
    assert.equal(newerResult.entry.text, pair.newerEditText);

    const staleResult = await staleEditPromise;
    assert.deepEqual(staleResult, { status: "changed" });

    repairBarrier.release();
    await assert.rejects(
      failingRepairPromise,
      /injected repair publication failure/,
    );

    await assertDamagedRepairAndEditedCopy(
      root,
      pair.repairEntry.id,
      repairOrigin,
      newerResult.entry,
    );

    const cleanRepairHandle = openBeltLibrary(libraryOptions(root));
    const retryResult = await cleanRepairHandle.put(
      pair.repairedText,
      repairOrigin,
      { replace: true },
    );
    assert.equal(retryResult.status, "stored");
    assert.equal(retryResult.entry.id, pair.repairEntry.id);
    assert.equal(retryResult.entry.origin, repairOrigin);
    assert.equal(retryResult.entry.text, pair.repairedText);

    await assertHealthyState(root, [retryResult.entry, newerResult.entry]);
  });
}
