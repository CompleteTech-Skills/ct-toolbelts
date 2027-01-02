import assert from "node:assert/strict";
import {
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const FIXED_NOW = () => new Date("2026-12-30T12:00:00.000Z");

const INVALID_DESCRIPTION_MESSAGE =
  "Expected text; this scalar resolves as another YAML type.";
const INVALID_DESCRIPTION_FIX = "Quote this value to keep it as text.";

const EXPECTED_PROBLEMS = [
  {
    field: "description",
    line: 4,
    message: INVALID_DESCRIPTION_MESSAGE,
    fix: INVALID_DESCRIPTION_FIX,
  },
];

function beltText({ name, version = "1.0.0", description, lineEnding = "\n" }) {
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
  ].join(lineEnding);
}

function readByOrigin(text, origin) {
  return readBelt(text, origin === "saved" ? "local" : "portable");
}

function toSummary({ text: _text, ...summary }) {
  return summary;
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

function createTransientReader(root, failingPaths) {
  return openBeltLibrary({
    root,
    read: readByOrigin,
    now: FIXED_NOW,
    fs: {
      async readFile(path, encoding) {
        if (failingPaths.has(resolve(path))) {
          const error = new Error("Injected transient read failure");
          error.code = "EIO";
          throw error;
        }
        return readFile(path, encoding);
      },
    },
  });
}

async function setupDisposableLibrary(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "lib-list-rejection-recovery-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  const seeder = openBeltLibrary({
    root,
    read: readByOrigin,
    now: FIXED_NOW,
  });

  const savedText = beltText({
    name: "good-saved",
    version: "1.0.0",
    description: "Healthy saved belt",
    lineEnding: "\r\n",
  });
  const importedText = beltText({
    name: "good-imported",
    version: "1.0.0",
    description: "Healthy imported belt",
  });
  const unreadableText = beltText({
    name: "transient-unreadable",
    version: "1.0.0",
    description: "Temporarily unreadable belt",
  });
  const fixedInvalidText = beltText({
    name: "invalid-yaml-belt",
    version: "1.0.0",
    description: "Fixed valid YAML belt",
  });
  const brokenInvalidText = fixedInvalidText.replace(
    'description: "Fixed valid YAML belt"',
    "description: 7",
  );

  const savedPut = await seeder.put(savedText, "saved");
  const importedPut = await seeder.put(importedText, "imported");
  const unreadablePut = await seeder.put(unreadableText, "saved");
  const invalidPut = await seeder.put(fixedInvalidText, "imported");

  assert.equal(savedPut.status, "stored");
  assert.equal(importedPut.status, "stored");
  assert.equal(unreadablePut.status, "stored");
  assert.equal(invalidPut.status, "stored");

  const invalidPath = resolve(root, `${invalidPut.entry.id}.json`);
  const unreadablePath = resolve(root, `${unreadablePut.entry.id}.json`);

  const invalidRecord = JSON.parse(await readFile(invalidPath, "utf8"));
  invalidRecord.text = brokenInvalidText;
  await writeFile(invalidPath, JSON.stringify(invalidRecord));

  return {
    root,
    savedEntry: savedPut.entry,
    importedEntry: importedPut.entry,
    unreadableEntry: unreadablePut.entry,
    invalidEntry: invalidPut.entry,
    fixedInvalidText,
    brokenInvalidText,
    invalidPath,
    unreadablePath,
  };
}

function assertNoDiagnosticText(listing) {
  const serialized = JSON.stringify(listing);
  assert.equal(serialized.includes(INVALID_DESCRIPTION_MESSAGE), false);
  assert.equal(serialized.includes(INVALID_DESCRIPTION_FIX), false);
}

function assertNoStoredTextLeaked(listing, texts) {
  const serialized = JSON.stringify(listing);
  for (const text of texts) {
    assert.equal(serialized.includes(text), false);
  }
}

async function restoreInvalidYaml(fixture) {
  const record = JSON.parse(await readFile(fixture.invalidPath, "utf8"));
  record.text = fixture.fixedInvalidText;
  await writeFile(fixture.invalidPath, JSON.stringify(record));
}

async function assertReopenedContents(fixture) {
  const reopened = openBeltLibrary({
    root: fixture.root,
    read: readByOrigin,
    now: FIXED_NOW,
  });

  const expectedEntries = sortEntries([
    fixture.savedEntry,
    fixture.importedEntry,
    fixture.unreadableEntry,
    fixture.invalidEntry,
  ]);

  const compatible = await reopened.list();
  assert.deepEqual(compatible.unreadable, []);
  assert.deepEqual(compatible.entries, expectedEntries);

  const detailed = await reopened.listDetailed();
  assert.deepEqual(detailed.unreadable, []);
  assert.deepEqual(detailed.rejected, []);
  assert.deepEqual(detailed.entries, expectedEntries.map(toSummary));
  assertNoDiagnosticText(detailed);

  for (const entry of expectedEntries) {
    const loaded = await reopened.get(entry.id);
    assert.deepEqual(loaded, entry);
    assert.equal(loaded.origin, entry.origin);
    assert.equal(loaded.text, entry.text);
  }

  const files = (await readdir(fixture.root)).sort();
  assert.deepEqual(
    files,
    expectedEntries.map((entry) => `${entry.id}.json`).sort(),
  );

  return detailed;
}

test("two readers converge across recovery orders (restore readability before fixing invalid YAML)", async (t) => {
  const fixture = await setupDisposableLibrary(t);
  const failingA = new Set([fixture.unreadablePath]);
  const failingB = new Set([fixture.unreadablePath]);
  const readerA = createTransientReader(fixture.root, failingA);
  const readerB = createTransientReader(fixture.root, failingB);

  const initialA = await readerA.listDetailed();
  const initialB = await readerB.listDetailed();
  assert.deepEqual(initialA, initialB);

  const baseEntries = sortEntries([
    fixture.savedEntry,
    fixture.importedEntry,
  ]).map(toSummary);
  assert.deepEqual(initialA.entries, baseEntries);
  assert.deepEqual(initialA.unreadable, [
    { file: `${fixture.unreadableEntry.id}.json` },
  ]);
  assert.deepEqual(initialA.rejected, [
    {
      file: `${fixture.invalidEntry.id}.json`,
      origin: "imported",
      problems: EXPECTED_PROBLEMS,
    },
  ]);
  assertNoStoredTextLeaked(initialA, [
    fixture.savedEntry.text,
    fixture.importedEntry.text,
    fixture.brokenInvalidText,
  ]);

  // Step 1: Restore readability on readerA first, then readerB; invalid YAML stays broken.
  failingA.delete(fixture.unreadablePath);
  const partialA = await readerA.listDetailed();
  const partialB = await readerB.listDetailed();
  assert.deepEqual(partialB, initialB);
  assert.deepEqual(
    partialA.entries,
    sortEntries([
      fixture.savedEntry,
      fixture.importedEntry,
      fixture.unreadableEntry,
    ]).map(toSummary),
  );
  assert.deepEqual(partialA.unreadable, []);
  assert.deepEqual(partialA.rejected, initialA.rejected);

  failingB.delete(fixture.unreadablePath);
  const afterReadableB = await readerB.listDetailed();
  assert.deepEqual(afterReadableB, partialA);

  // Step 2: Fix invalid YAML; both readers converge with no diagnostics left.
  await restoreInvalidYaml(fixture);
  const finalA = await readerA.listDetailed();
  const finalB = await readerB.listDetailed();
  assert.deepEqual(finalA, finalB);
  assert.deepEqual(
    finalA.entries,
    sortEntries([
      fixture.savedEntry,
      fixture.importedEntry,
      fixture.unreadableEntry,
      fixture.invalidEntry,
    ]).map(toSummary),
  );
  assert.deepEqual(finalA.unreadable, []);
  assert.deepEqual(finalA.rejected, []);
  assertNoDiagnosticText(finalA);

  const reopened = await assertReopenedContents(fixture);
  assert.deepEqual(reopened, finalA);
});

test("two readers converge across recovery orders (fix invalid YAML before restoring readability)", async (t) => {
  const fixture = await setupDisposableLibrary(t);
  const failingA = new Set([fixture.unreadablePath]);
  const failingB = new Set([fixture.unreadablePath]);
  const readerA = createTransientReader(fixture.root, failingA);
  const readerB = createTransientReader(fixture.root, failingB);

  const initialA = await readerA.listDetailed();
  const initialB = await readerB.listDetailed();
  assert.deepEqual(initialA, initialB);
  assert.deepEqual(initialA.unreadable, [
    { file: `${fixture.unreadableEntry.id}.json` },
  ]);
  assert.deepEqual(initialA.rejected, [
    {
      file: `${fixture.invalidEntry.id}.json`,
      origin: "imported",
      problems: EXPECTED_PROBLEMS,
    },
  ]);

  // Step 1: Fix invalid YAML first while readability is still failing.
  await restoreInvalidYaml(fixture);
  const afterYamlA = await readerA.listDetailed();
  const afterYamlB = await readerB.listDetailed();
  assert.deepEqual(afterYamlA, afterYamlB);
  assert.deepEqual(
    afterYamlA.entries,
    sortEntries([
      fixture.savedEntry,
      fixture.importedEntry,
      fixture.invalidEntry,
    ]).map(toSummary),
  );
  assert.deepEqual(afterYamlA.unreadable, [
    { file: `${fixture.unreadableEntry.id}.json` },
  ]);
  assert.deepEqual(afterYamlA.rejected, []);
  assertNoDiagnosticText(afterYamlA);

  // Step 2: Restore readability on readerB first, then readerA.
  failingB.delete(fixture.unreadablePath);
  const partialB = await readerB.listDetailed();
  const partialA = await readerA.listDetailed();
  assert.deepEqual(partialA, afterYamlA);
  assert.deepEqual(
    partialB.entries,
    sortEntries([
      fixture.savedEntry,
      fixture.importedEntry,
      fixture.unreadableEntry,
      fixture.invalidEntry,
    ]).map(toSummary),
  );
  assert.deepEqual(partialB.unreadable, []);
  assert.deepEqual(partialB.rejected, []);
  assertNoDiagnosticText(partialB);

  failingA.delete(fixture.unreadablePath);
  const finalA = await readerA.listDetailed();
  assert.deepEqual(finalA, partialB);

  const reopened = await assertReopenedContents(fixture);
  assert.deepEqual(reopened, finalA);
});

test("both correction orders converge to the same detailed listing state", async (t) => {
  async function runOrder(readabilityFirst) {
    const fixture = await setupDisposableLibrary(t);
    const failing = new Set([fixture.unreadablePath]);
    const readerA = createTransientReader(fixture.root, failing);
    const readerB = createTransientReader(fixture.root, failing);

    const before = await readerA.listDetailed();
    assert.deepEqual(before, await readerB.listDetailed());
    assert.equal(before.entries.length, 2);
    assert.equal(before.unreadable.length, 1);
    assert.equal(before.rejected.length, 1);

    if (readabilityFirst) {
      failing.delete(fixture.unreadablePath);
      const mid = await readerA.listDetailed();
      assert.deepEqual(mid, await readerB.listDetailed());
      assert.deepEqual(mid.unreadable, []);
      assert.equal(mid.rejected.length, 1);

      await restoreInvalidYaml(fixture);
    } else {
      await restoreInvalidYaml(fixture);
      const mid = await readerA.listDetailed();
      assert.deepEqual(mid, await readerB.listDetailed());
      assert.equal(mid.unreadable.length, 1);
      assert.deepEqual(mid.rejected, []);
      assertNoDiagnosticText(mid);

      failing.delete(fixture.unreadablePath);
    }

    const afterA = await readerA.listDetailed();
    const afterB = await readerB.listDetailed();
    assert.deepEqual(afterA, afterB);
    assertNoDiagnosticText(afterA);
    return afterA;
  }

  const orderOne = await runOrder(true);
  const orderTwo = await runOrder(false);
  assert.deepEqual(orderOne, orderTwo);
});
