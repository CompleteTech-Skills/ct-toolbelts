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
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { prioritizeLibraryRejectionRepairs } from "../packages/core/src/library-rejection-repair-priority.ts";

const FIXED_TIME = "2026-12-30T12:00:00.000Z";
const DESC_FIX = "Quote description as a non-empty string.";
const CAT_FIX = "Use a supported category value.";

function makeBelt({ name, version = "1.0.0", description, category }) {
  return [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: ${description}`,
    `category: ${category}`,
    "items:",
    "  - kind: skill",
    "    name: sample",
    "",
  ].join("\n");
}

function parseField(text, field) {
  const lines = text.split(/\r?\n/);
  const matches = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.startsWith(`${field}:`)) {
      matches.push({
        line: i + 1,
        value: line.slice(field.length + 1).trim(),
      });
    }
  }
  return matches;
}

function createPermissiveReader() {
  return (text) => {
    const name = parseField(text, "name")[0]?.value;
    const version = parseField(text, "version")[0]?.value;
    if (!name || !version) {
      return {
        ok: false,
        problems: [{ field: "name", line: 2, message: "Missing identity." }],
      };
    }
    return { ok: true, belt: { name, version } };
  };
}

function createStrictReader() {
  return (text) => {
    const name = parseField(text, "name")[0]?.value;
    const version = parseField(text, "version")[0]?.value;
    const problems = [];

    for (const entry of parseField(text, "description")) {
      if (entry.value === "UNQUOTED" || entry.value === "LEGACY") {
        problems.push({
          field: "description",
          line: entry.line,
          message: `Legacy description value: ${entry.value}`,
          fix: DESC_FIX,
        });
      }
    }

    for (const entry of parseField(text, "category")) {
      if (entry.value === "old-cat") {
        problems.push({
          field: "category",
          line: entry.line,
          message: "Deprecated category.",
          fix: CAT_FIX,
        });
      }
    }

    if (problems.length > 0) return { ok: false, problems };
    return { ok: true, belt: { name, version } };
  };
}

async function makeTempRoot(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "library-rejection-repair-priority-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function snapshotDirectory(root) {
  const files = (await readdir(root)).sort();
  const content = {};
  for (const file of files) {
    content[file] = await readFile(join(root, file));
  }
  return { files, content };
}

test("groups stricter reader rejections by field and fix while preserving good entries, unreadable files, and stored bytes", async (t) => {
  const root = await makeTempRoot(t);
  const seed = openBeltLibrary({
    root,
    read: createPermissiveReader(),
    now: () => new Date(FIXED_TIME),
  });

  // One good belt that remains valid under the stricter reader.
  const good = await seed.put(
    makeBelt({
      name: "still-good",
      description: '"Valid description"',
      category: "testing-and-quality",
    }),
    "saved",
  );
  assert.equal(good.status, "stored");

  // Saved belt with TWO description occurrences on different lines plus a category issue.
  const multiSavedText = [
    "format_version: 1",
    "name: multi-saved",
    "version: 1.0.0",
    "description: UNQUOTED",
    "category: old-cat",
    "description: LEGACY",
    "items:",
    "  - kind: skill",
    "    name: sample",
    "",
  ].join("\n");
  const multiSaved = await seed.put(multiSavedText, "saved");
  assert.equal(multiSaved.status, "stored");

  // Imported belt with the same description field/fix.
  const importedDesc = await seed.put(
    makeBelt({
      name: "imported-desc",
      description: "LEGACY",
      category: "documents-and-files",
    }),
    "imported",
  );
  assert.equal(importedDesc.status, "stored");

  // Corrupt unreadable envelope kept separate from validation failures.
  const unreadableFile = `${"a".repeat(64)}.json`;
  await writeFile(join(root, unreadableFile), "{truncated", "utf8");

  const before = await snapshotDirectory(root);

  const strictLibrary = openBeltLibrary({
    root,
    read: createStrictReader(),
    now: () => new Date(FIXED_TIME),
  });
  const listing = await strictLibrary.listDetailed();
  const priority = prioritizeLibraryRejectionRepairs(listing);

  // Review must never rewrite stored files.
  const after = await snapshotDirectory(root);
  assert.deepEqual(after.files, before.files);
  for (const file of before.files) {
    assert.deepEqual(after.content[file], before.content[file]);
  }

  // Good entry remains discoverable.
  assert.deepEqual(
    priority.entries.map((entry) => entry.id),
    [good.entry.id],
  );

  // Unreadable files are kept strictly apart from validation failures.
  assert.equal(priority.unreadableFileCount, 1);
  assert.deepEqual(priority.unreadable, [{ file: unreadableFile }]);
  assert.equal(priority.rejectedFileCount, 2);

  // Groups are prioritized by distinct affected files, then occurrence count.
  assert.equal(priority.groups.length, 2);

  const [descGroup, catGroup] = priority.groups;
  assert.equal(descGroup.field, "description");
  assert.equal(descGroup.fix, DESC_FIX);
  assert.equal(descGroup.distinctFileCount, 2);
  assert.equal(descGroup.occurrenceCount, 3);
  assert.equal(descGroup.savedOccurrenceCount, 2);
  assert.equal(descGroup.importedOccurrenceCount, 1);

  const expectedMultiRecord = {
    id: multiSaved.entry.id,
    file: `${multiSaved.entry.id}.json`,
    origin: "saved",
    occurrences: [
      { line: 4, message: "Legacy description value: UNQUOTED" },
      { line: 6, message: "Legacy description value: LEGACY" },
    ],
  };
  const expectedImportedRecord = {
    id: importedDesc.entry.id,
    file: `${importedDesc.entry.id}.json`,
    origin: "imported",
    occurrences: [{ line: 4, message: "Legacy description value: LEGACY" }],
  };
  const expectedDescRecords = [
    expectedMultiRecord,
    expectedImportedRecord,
  ].sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
  assert.deepEqual(descGroup.records, expectedDescRecords);

  // No belt name is guessed from any rejected record filename.
  for (const group of priority.groups) {
    for (const record of group.records) {
      assert.equal("name" in record, false);
      assert.equal(typeof record.id, "string");
    }
  }

  assert.equal(catGroup.field, "category");
  assert.equal(catGroup.fix, CAT_FIX);
  assert.equal(catGroup.distinctFileCount, 1);
  assert.equal(catGroup.occurrenceCount, 1);
  assert.equal(catGroup.savedOccurrenceCount, 1);
  assert.equal(catGroup.importedOccurrenceCount, 0);
  assert.deepEqual(catGroup.records, [
    {
      id: multiSaved.entry.id,
      file: `${multiSaved.entry.id}.json`,
      origin: "saved",
      occurrences: [{ line: 5, message: "Deprecated category." }],
    },
  ]);

  // Correct the imported file and verify the next listing updates counts cleanly
  // while keeping the groupKey and remaining record back-references stable.
  const correctedImported = await strictLibrary.put(
    makeBelt({
      name: "imported-desc",
      version: "1.0.1",
      description: '"Fixed description"',
      category: "documents-and-files",
    }),
    "imported",
    { replace: true },
  );
  assert.equal(correctedImported.status, "stored");

  const nextPriority = prioritizeLibraryRejectionRepairs(
    await strictLibrary.listDetailed(),
  );
  assert.deepEqual(
    nextPriority.entries.map((entry) => entry.id).sort(),
    [good.entry.id, importedDesc.entry.id].sort(),
  );
  assert.equal(nextPriority.rejectedFileCount, 1);
  assert.equal(nextPriority.unreadableFileCount, 1);

  const nextDescGroup = nextPriority.groups.find(
    (group) => group.groupKey === descGroup.groupKey,
  );
  assert.ok(nextDescGroup);
  assert.equal(nextDescGroup.distinctFileCount, 1);
  assert.equal(nextDescGroup.occurrenceCount, 2);
  assert.equal(nextDescGroup.savedOccurrenceCount, 2);
  assert.equal(nextDescGroup.importedOccurrenceCount, 0);
  assert.deepEqual(nextDescGroup.records, [expectedMultiRecord]);

  const nextCatGroup = nextPriority.groups.find(
    (group) => group.groupKey === catGroup.groupKey,
  );
  assert.ok(nextCatGroup);
  assert.deepEqual(nextCatGroup, catGroup);
});

test("handles missing field/fix/line, non-canonical filenames, and does not mutate input", () => {
  const input = {
    entries: [
      {
        id: "1".repeat(64),
        origin: "saved",
        storedAt: FIXED_TIME,
        name: "readable",
        version: "1.0.0",
      },
    ],
    unreadable: [{ file: "bad-envelope.json", origin: "imported" }],
    rejected: [
      {
        file: "not-a-hash.json",
        origin: "saved",
        problems: [
          { message: "No field or fix or line" },
          { field: "", fix: "", line: 2, message: "Empty field and fix" },
        ],
      },
    ],
  };
  const snapshot = structuredClone(input);

  const result = prioritizeLibraryRejectionRepairs(input);
  assert.deepEqual(input, snapshot);
  assert.equal(result.groups.length, 2);

  const emptyFieldGroup = result.groups.find((group) => group.field === "");
  const missingFieldGroup = result.groups.find(
    (group) => group.field === undefined,
  );
  assert.ok(emptyFieldGroup);
  assert.ok(missingFieldGroup);
  assert.notEqual(emptyFieldGroup.groupKey, missingFieldGroup.groupKey);

  // Non-canonical filename has no synthesized id and no guessed name.
  assert.equal(emptyFieldGroup.records[0].id, undefined);
  assert.equal("name" in emptyFieldGroup.records[0], false);
  assert.equal(emptyFieldGroup.records[0].file, "not-a-hash.json");
  assert.deepEqual(emptyFieldGroup.records[0].occurrences, [
    { line: 2, message: "Empty field and fix" },
  ]);
  assert.deepEqual(missingFieldGroup.records[0].occurrences, [
    { message: "No field or fix or line" },
  ]);
});
