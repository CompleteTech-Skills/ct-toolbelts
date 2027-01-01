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
import { compareLibraryOriginMetadataDelta } from "../packages/core/src/library-origin-metadata-delta.ts";

const commit = "a".repeat(40);
const skillKey = JSON.stringify([
  "github.com/example/skills",
  "skills/one",
  commit,
]);

function makeBeltText({ description, tasks, foundOn, name = "shared-belt" }) {
  const taskLines = tasks.map((task) => `  - ${task}`).join("\n");
  const foundOnLines = foundOn.map((site) => `      - ${site}`).join("\n");
  return [
    "format_version: 1",
    `name: ${name}`,
    "version: 1.0.0",
    `description: ${description}`,
    "tasks:",
    taskLines,
    "items:",
    "  - kind: skill",
    "    name: shared-skill",
    "    repo: github.com/example/skills",
    "    path: skills/one",
    `    commit: ${commit}`,
    "    found_on:",
    foundOnLines,
    "",
  ].join("\n");
}

const initialSavedText = makeBeltText({
  description: "Saved description",
  tasks: ["build a site", "check links"],
  foundOn: ["skills.sh", "catalog.example"],
});

const initialImportedText = makeBeltText({
  description: "Imported description",
  tasks: ["build a site", "check links"],
  foundOn: ["skills.sh", "catalog.example"],
});

const updatedImportedText = makeBeltText({
  description: "Imported description",
  tasks: ["check links", "build a site"],
  foundOn: ["catalog.example", "new-registry.example"],
});

const expectedDifferences = [
  {
    field: "description",
    kind: "changed",
    savedPresent: true,
    importedPresent: true,
    saved: "Saved description",
    imported: "Imported description",
  },
  {
    field: "tasks",
    kind: "reordered",
    savedPresent: true,
    importedPresent: true,
    saved: ["build a site", "check links"],
    imported: ["check links", "build a site"],
    added: [],
    removed: [],
  },
  {
    field: `skills[${skillKey}].found_on`,
    kind: "changed",
    savedPresent: true,
    importedPresent: true,
    saved: ["skills.sh", "catalog.example"],
    imported: ["catalog.example", "new-registry.example"],
    added: ["new-registry.example"],
    removed: ["skills.sh"],
  },
];

function createClock(startIso = "2026-06-01T12:00:00.000Z") {
  let step = 0;
  const start = Date.parse(startIso);
  return () => new Date(start + step++ * 1000);
}

async function createTempRoot(t) {
  const dir = await realpath(
    await mkdtemp(join(tmpdir(), "ct-reopened-origin-deltas-")),
  );
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  return dir;
}

function readForLibrary(text, origin) {
  return readBelt(text, origin === "saved" ? "local" : "portable");
}

function countReads(library) {
  let reads = 0;
  return {
    get reads() {
      return reads;
    },
    async list() {
      reads += 1;
      return library.list();
    },
  };
}

async function setupUpdatedFixture(t) {
  const root = await createTempRoot(t);
  const now = createClock();
  const writer = openBeltLibrary({ root, read: readForLibrary, now });
  const reader = openBeltLibrary({ root, read: readForLibrary, now });

  const savedPut = await writer.put(initialSavedText, "saved");
  const importedPut = await writer.put(initialImportedText, "imported");
  assert.equal(savedPut.status, "stored");
  assert.equal(importedPut.status, "stored");

  const initialListing = await reader.list();
  assert.deepEqual(initialListing.unreadable, []);
  const initialSaved = initialListing.entries.find(
    (entry) => entry.origin === "saved",
  );
  const initialImported = initialListing.entries.find(
    (entry) => entry.origin === "imported",
  );
  assert.ok(initialSaved);
  assert.ok(initialImported);
  assert.equal(initialSaved.name, initialImported.name);
  assert.equal(initialSaved.version, initialImported.version);

  const replaced = await writer.replaceIfUnchanged(
    initialImported.id,
    initialImported.text,
    updatedImportedText,
    "imported",
  );
  assert.equal(replaced.status, "stored");

  return { root, writer, reader, initialSaved, initialImported };
}

test("second reader sees exact metadata deltas after another reader edits one copy", async (t) => {
  const { root, reader, initialSaved, initialImported } =
    await setupUpdatedFixture(t);

  const files = (await readdir(root))
    .filter((name) => name.endsWith(".json"))
    .sort();
  assert.equal(files.length, 2);
  const storedByOrigin = new Map();
  for (const name of files) {
    const raw = await readFile(join(root, name), "utf8");
    const record = JSON.parse(raw);
    assert.equal(record.format, 1);
    assert.equal(
      record.origin === "saved" || record.origin === "imported",
      true,
    );
    assert.equal(/^\s*origin\s*:/m.test(record.text), false);
    storedByOrigin.set(record.origin, record);
  }
  assert.equal(storedByOrigin.get("saved").text, initialSavedText);
  assert.equal(storedByOrigin.get("imported").text, updatedImportedText);

  const counting = countReads(reader);
  const reopened = await reopenLibraryBatch(
    [initialSaved, initialImported],
    counting,
  );
  assert.equal(counting.reads, 1);
  assert.equal(reopened.length, 2);

  const [savedResult, importedResult] = reopened;
  assert.equal(savedResult.status, "unchanged");
  assert.deepEqual(savedResult.differences, {
    text: false,
    version: false,
    origin: false,
  });
  assert.equal(savedResult.entry.origin, "saved");
  assert.equal(savedResult.entry.text, initialSavedText);

  assert.equal(importedResult.status, "revised");
  assert.deepEqual(importedResult.differences, {
    text: true,
    version: false,
    origin: false,
  });
  assert.equal(importedResult.entry.origin, "imported");
  assert.equal(importedResult.entry.text, updatedImportedText);

  const delta = compareLibraryOriginMetadataDelta(
    savedResult.entry,
    importedResult.entry,
  );
  assert.equal(delta.status, "different");
  assert.deepEqual(delta.readable, { saved: true, imported: true });
  assert.deepEqual(delta.problems, { saved: [], imported: [] });
  assert.deepEqual(delta.ambiguousSkills, []);
  assert.deepEqual(delta.differences, expectedDifferences);
});

test("reversed and repeated selections resolve from one listing with identical deltas", async (t) => {
  const { reader, initialSaved, initialImported } =
    await setupUpdatedFixture(t);

  const reversedReader = countReads(reader);
  const reversed = await reopenLibraryBatch(
    [initialImported, initialSaved],
    reversedReader,
  );
  assert.equal(reversedReader.reads, 1);
  assert.deepEqual(
    reversed.map((row) => row.status),
    ["revised", "unchanged"],
  );
  assert.equal(reversed[0].entry.origin, "imported");
  assert.equal(reversed[1].entry.origin, "saved");
  const reversedDelta = compareLibraryOriginMetadataDelta(
    reversed[1].entry,
    reversed[0].entry,
  );
  assert.equal(reversedDelta.status, "different");
  assert.deepEqual(reversedDelta.differences, expectedDifferences);

  const repeatedReader = countReads(reader);
  const repeated = await reopenLibraryBatch(
    [initialSaved, initialImported, initialSaved, initialImported],
    repeatedReader,
  );
  assert.equal(repeatedReader.reads, 1);
  assert.deepEqual(
    repeated.map((row) => row.status),
    ["unchanged", "revised", "unchanged", "revised"],
  );
  const firstPair = compareLibraryOriginMetadataDelta(
    repeated[0].entry,
    repeated[1].entry,
  );
  const secondPair = compareLibraryOriginMetadataDelta(
    repeated[2].entry,
    repeated[3].entry,
  );
  assert.deepEqual(firstPair.differences, expectedDifferences);
  assert.deepEqual(secondPair.differences, expectedDifferences);
});

test("missing copy and same-name alternative stay distinct from unchanged", async (t) => {
  const { root, reader, initialSaved, initialImported } =
    await setupUpdatedFixture(t);
  const missingOther = {
    ...initialSaved,
    id: "0".repeat(64),
    name: "absent-belt",
  };

  await rm(join(root, `${initialImported.id}.json`));

  const counting = countReads(reader);
  const reopened = await reopenLibraryBatch(
    [initialSaved, initialImported, missingOther],
    counting,
  );
  assert.equal(counting.reads, 1);
  assert.equal(reopened[0].status, "unchanged");
  assert.equal(reopened[0].entry.origin, "saved");
  assert.equal(reopened[1].status, "alternative");
  assert.equal(reopened[1].alternative.id, initialSaved.id);
  assert.equal(reopened[1].alternative.origin, "saved");
  assert.notEqual(reopened[1].status, "unchanged");
  assert.deepEqual(reopened[2], { status: "missing" });
  assert.notEqual(reopened[2].status, "unchanged");
});

test("failed listing and unreadable record stay distinguishable from unchanged", async (t) => {
  const { root, reader, initialSaved, initialImported } =
    await setupUpdatedFixture(t);

  let failedReads = 0;
  const failingReader = {
    async list() {
      failedReads += 1;
      throw new Error("listing unavailable");
    },
  };
  const failed = await reopenLibraryBatch(
    [initialSaved, initialImported],
    failingReader,
  );
  assert.equal(failedReads, 1);
  for (const row of failed) {
    assert.deepEqual(row, {
      status: "incomplete",
      reason: "read-failed",
      unreadable: [],
    });
    assert.notEqual(row.status, "unchanged");
    assert.equal("entry" in row, false);
  }

  await writeFile(join(root, "broken.json"), "{not json", "utf8");
  const counting = countReads(reader);
  const unreadable = await reopenLibraryBatch(
    [initialSaved, initialImported],
    counting,
  );
  assert.equal(counting.reads, 1);
  for (const row of unreadable) {
    assert.deepEqual(row, {
      status: "incomplete",
      reason: "unreadable-records",
      unreadable: ["broken.json"],
    });
    assert.notEqual(row.status, "unchanged");
    assert.equal("entry" in row, false);
  }
});
