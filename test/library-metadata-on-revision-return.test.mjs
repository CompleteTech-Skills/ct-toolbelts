import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { createLibraryCopyRevisionReturn } from "../packages/core/src/library-copy-revision-return.ts";
import { compareLibraryOriginMetadataDelta } from "../packages/core/src/library-origin-metadata-delta.ts";

const NAME = "revision-metadata-reader";
const VERSION = "1.0.0";
const REPO = "github.com/example-org/revision-skills";
const SKILL_PATH = "skills/revision-check";
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const STAMP = new Date("2026-12-31T12:00:00.000Z");
const KEY = JSON.stringify([REPO, SKILL_PATH, COMMIT]);

function beltText({ foundOn, license = "MIT" }) {
  return [
    "format_version: 1",
    `name: ${NAME}`,
    `version: ${VERSION}`,
    'description: "Review a local revision"',
    ...(license === null ? [] : [`license: ${license}`]),
    "items:",
    "  - kind: skill",
    "    name: revision-check",
    `    repo: ${REPO}`,
    `    path: ${SKILL_PATH}`,
    `    commit: ${COMMIT}`,
    ...(foundOn === undefined
      ? []
      : ["    found_on:", ...foundOn.map((site) => `      - ${site}`)]),
    "",
  ].join("\n");
}

const readForOrigin = (text, origin) =>
  readBelt(text, origin === "saved" ? "local" : "portable");

async function makeRoot(t) {
  const root = await realpath(
    await mkdtemp(join(await realpath(tmpdir()), "revision-metadata-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function reader(root, shouldFailImportedRead = () => false) {
  return openBeltLibrary({
    root,
    read: readForOrigin,
    now: () => STAMP,
    fs: {
      async readFile(path, encoding) {
        if (shouldFailImportedRead(path)) {
          const error = new Error("temporary imported record read failure");
          error.code = "EIO";
          throw error;
        }
        return readFile(path, encoding);
      },
    },
  });
}

function entryByOrigin(listing, origin) {
  const entry = listing.entries.find(
    (candidate) => candidate.origin === origin,
  );
  assert.ok(entry, `expected ${origin} entry`);
  return entry;
}

function fields(delta) {
  return new Map(
    delta.differences.map((difference) => [difference.field, difference]),
  );
}

test("a reopened reader observes imported metadata revisions, read failure, and recovery", async (t) => {
  const root = await makeRoot(t);
  let failImportedRead = false;
  let importedId = "";
  const writer = reader(root);
  const originalText = beltText({ foundOn: ["skills.sh", "catalog.example"] });
  const savedPut = await writer.put(originalText, "saved");
  const importedPut = await writer.put(originalText, "imported");
  assert.equal(savedPut.status, "stored");
  assert.equal(importedPut.status, "stored");
  importedId = importedPut.entry.id;
  assert.notEqual(savedPut.entry.id, importedId);
  assert.equal(savedPut.entry.name, importedPut.entry.name);
  assert.equal(savedPut.entry.version, importedPut.entry.version);

  const saved = savedPut.entry;
  const selected = importedPut.entry;
  const observe = async () => {
    const reopened = reader(
      root,
      (path) => failImportedRead && path.endsWith(`${importedId}.json`),
    );
    const revision = await createLibraryCopyRevisionReturn(
      selected,
      reopened,
    ).observe();
    const listing = await reopened.list();
    return { revision, listing };
  };
  const compareCurrent = ({ listing }) =>
    compareLibraryOriginMetadataDelta(
      entryByOrigin(listing, "saved"),
      entryByOrigin(listing, "imported"),
    );

  const baseline = await observe();
  assert.equal(baseline.revision.selection.status, "unchanged");
  const initialDelta = compareCurrent(baseline);
  assert.equal(initialDelta.status, "same");
  assert.deepEqual(initialDelta.differences, []);

  const reorderedText = beltText({ foundOn: ["catalog.example", "skills.sh"] });
  const reorderedWrite = await writer.replaceIfUnchanged(
    importedId,
    originalText,
    reorderedText,
    "imported",
  );
  assert.equal(reorderedWrite.status, "stored");
  const reordered = await observe();
  assert.equal(reordered.revision.selection.status, "revised");
  assert.deepEqual(reordered.revision.selection.differences, {
    text: true,
    version: false,
    origin: false,
  });
  assert.deepEqual(reordered.listing.unreadable, []);
  const reorderedDelta = compareCurrent(reordered);
  assert.equal(reorderedDelta.status, "different");
  assert.deepEqual(
    [...fields(reorderedDelta).keys()],
    [`skills[${KEY}].found_on`],
  );
  assert.deepEqual(fields(reorderedDelta).get(`skills[${KEY}].found_on`), {
    field: `skills[${KEY}].found_on`,
    kind: "reordered",
    savedPresent: true,
    importedPresent: true,
    saved: ["skills.sh", "catalog.example"],
    imported: ["catalog.example", "skills.sh"],
    added: [],
    removed: [],
  });

  const removedText = beltText({
    foundOn: ["catalog.example", "skills.sh"],
    license: null,
  });
  const removedWrite = await writer.replaceIfUnchanged(
    importedId,
    reorderedText,
    removedText,
    "imported",
  );
  assert.equal(removedWrite.status, "stored");
  const removed = await observe();
  assert.equal(removed.revision.selection.status, "revised");
  const removedDelta = compareCurrent(removed);
  assert.equal(removedDelta.status, "different");
  assert.deepEqual(
    [...fields(removedDelta).keys()],
    ["license", `skills[${KEY}].found_on`],
  );
  assert.deepEqual(fields(removedDelta).get("license"), {
    field: "license",
    kind: "removed",
    savedPresent: true,
    importedPresent: false,
    saved: "MIT",
  });
  assert.equal(
    fields(removedDelta).get(`skills[${KEY}].found_on`).kind,
    "reordered",
  );

  // A failed reopened read stays incomplete and does not erase earlier snapshots.
  failImportedRead = true;
  const failed = await observe();
  assert.equal(failed.revision.selection.status, "incomplete");
  assert.equal(failed.revision.selection.reason, "unreadable-records");
  assert.deepEqual(failed.listing.unreadable, [`${importedId}.json`]);
  failImportedRead = false;
  const recovered = await observe();
  assert.equal(recovered.revision.selection.status, "revised");
  assert.deepEqual(recovered.listing.unreadable, []);
  assert.deepEqual(
    compareCurrent(recovered).differences,
    removedDelta.differences,
  );

  const restoredText = beltText({ foundOn: ["skills.sh", "catalog.example"] });
  const restoredWrite = await writer.replaceIfUnchanged(
    importedId,
    removedText,
    restoredText,
    "imported",
  );
  assert.equal(restoredWrite.status, "stored");
  const restored = await observe();
  assert.equal(restored.revision.selection.status, "unchanged");
  assert.deepEqual(restored.revision.selection.differences, {
    text: false,
    version: false,
    origin: false,
  });
  const restoredDelta = compareCurrent(restored);
  assert.equal(restoredDelta.status, "same");
  assert.deepEqual(restoredDelta.differences, []);
  assert.equal(entryByOrigin(restored.listing, "saved").text, saved.text);

  // Later writes and reopening do not mutate observations already returned.
  assert.equal(compareCurrent(reordered).status, "different");
  assert.deepEqual(
    compareCurrent(reordered).differences,
    reorderedDelta.differences,
  );
  assert.deepEqual(
    compareCurrent(removed).differences,
    removedDelta.differences,
  );
  assert.deepEqual(initialDelta.differences, []);
});
