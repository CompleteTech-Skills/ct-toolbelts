import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { reviewLibraryPortability } from "../packages/core/src/library-portability-review.ts";
import { reconcileLibraryRevisionSelection } from "../packages/core/src/library-revision-selection.ts";

const fingerprint = `sha256:${"d".repeat(64)}`;
const name = "revision-portability-twin";

function belt({ repo, path, server, url }) {
  return {
    format_version: 1,
    name,
    version: "1.0.0",
    items: [
      {
        kind: "skill",
        name: "inspect-site",
        repo,
        path,
        commit: "0123456789abcdef0123456789abcdef01234567",
      },
      {
        kind: "tool",
        server,
        ...(url ? { url } : {}),
        tools: [{ name: "inspect", fingerprint }],
      },
    ],
  };
}

const serialize = (value) => `${JSON.stringify(value, null, 2)}\n`;
const readByOrigin = (text, origin) =>
  readBelt(text, origin === "saved" ? "local" : "portable");

async function snapshot(root) {
  const files = new Map();
  for (const file of (await readdir(root)).sort()) {
    files.set(file, await readFile(join(root, file), "utf8"));
  }
  return files;
}

function assertSnapshot(actual, expected) {
  assert.deepEqual(actual, expected);
}

test("keeps portability reasons with the selected same-version library copy across correction and reopen", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "revision-portability-switch-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const options = {
    root,
    read: readByOrigin,
    now: () => new Date("2027-01-01T12:00:00.000Z"),
  };
  const writer = openBeltLibrary(options);
  const savedText = serialize(
    belt({
      repo: "github.com/example-org/saved-skills",
      path: "skills/saved-inspector",
      server: "saved-tools",
    }),
  );
  const importedText = serialize(
    belt({
      repo: "github.com/example-org/imported-skills",
      path: "skills/imported-inspector",
      server: "imported-tools",
      url: "https://imported.example.org/mcp",
    }),
  );
  const saved = await writer.put(savedText, "saved");
  const imported = await writer.put(importedText, "imported");
  assert.equal(saved.status, "stored");
  assert.equal(imported.status, "stored");
  assert.notEqual(saved.entry.id, imported.entry.id);
  assert.equal(saved.entry.version, imported.entry.version);

  const initialSnapshot = await snapshot(root);
  assert.equal(
    JSON.parse(initialSnapshot.get(`${saved.entry.id}.json`)).text,
    savedText,
  );
  assert.equal(
    JSON.parse(initialSnapshot.get(`${imported.entry.id}.json`)).text,
    importedText,
  );
  assert.equal(
    JSON.parse(initialSnapshot.get(`${saved.entry.id}.json`)).origin,
    "saved",
  );
  assert.equal(
    JSON.parse(initialSnapshot.get(`${imported.entry.id}.json`)).origin,
    "imported",
  );
  const initialReview = await reviewLibraryPortability(
    openBeltLibrary(options),
  );
  assertSnapshot(await snapshot(root), initialSnapshot);
  assert.equal(initialReview.byOrigin.saved[0].id, saved.entry.id);
  assert.equal(initialReview.byOrigin.saved[0].origin, "saved");
  assert.equal(initialReview.byOrigin.saved[0].version, "1.0.0");
  assert.equal(initialReview.byOrigin.saved[0].formatPortable, false);
  assert.deepEqual(initialReview.byOrigin.saved[0].localOnlyProblems, []);
  assert.equal(
    initialReview.byOrigin.saved[0].portableOnlyProblems[0]?.field,
    "items[1]",
  );
  assert.equal(initialReview.byOrigin.imported[0].id, imported.entry.id);
  assert.equal(initialReview.byOrigin.imported[0].origin, "imported");
  assert.equal(initialReview.byOrigin.imported[0].formatPortable, true);
  assert.deepEqual(initialReview.byOrigin.imported[0].portableOnlyProblems, []);

  const selectedImportedSnapshot = await snapshot(root);
  const selectedImported = await reconcileLibraryRevisionSelection(
    imported.entry,
    openBeltLibrary(options),
  );
  assertSnapshot(await snapshot(root), selectedImportedSnapshot);
  assert.equal(selectedImported.status, "unchanged");
  assert.equal(selectedImported.entry.origin, "imported");
  assert.equal(selectedImported.entry.text, importedText);

  const correctedSavedText = serialize(
    belt({
      repo: "github.com/example-org/saved-skills",
      path: "skills/saved-inspector",
      server: "saved-tools",
      url: "https://saved.example.org/mcp",
    }),
  );
  const correction = await writer.replaceIfUnchanged(
    saved.entry.id,
    savedText,
    correctedSavedText,
    "saved",
  );
  assert.equal(correction.status, "stored");
  assert.equal(correction.entry.version, "1.0.0");
  assert.equal(correction.entry.origin, "saved");

  const staleSelectionSnapshot = await snapshot(root);
  const staleImportedSelection = await reconcileLibraryRevisionSelection(
    imported.entry,
    openBeltLibrary(options),
  );
  assertSnapshot(await snapshot(root), staleSelectionSnapshot);
  assert.equal(staleImportedSelection.status, "unchanged");
  assert.equal(staleImportedSelection.entry.id, imported.entry.id);
  assert.equal(staleImportedSelection.entry.text, importedText);

  const afterCorrectionSnapshot = await snapshot(root);
  const afterCorrection = await reviewLibraryPortability(
    openBeltLibrary(options),
  );
  assertSnapshot(await snapshot(root), afterCorrectionSnapshot);
  assert.equal(
    JSON.parse(afterCorrectionSnapshot.get(`${saved.entry.id}.json`)).text,
    correctedSavedText,
  );
  assert.equal(
    JSON.parse(afterCorrectionSnapshot.get(`${imported.entry.id}.json`)).text,
    importedText,
  );
  assert.equal(afterCorrection.byOrigin.saved[0].id, saved.entry.id);
  assert.equal(afterCorrection.byOrigin.saved[0].version, "1.0.0");
  assert.equal(afterCorrection.byOrigin.saved[0].formatPortable, true);
  assert.deepEqual(afterCorrection.byOrigin.saved[0].portableOnlyProblems, []);
  assert.equal(afterCorrection.byOrigin.imported[0].id, imported.entry.id);
  assert.equal(afterCorrection.byOrigin.imported[0].origin, "imported");
  assert.equal(afterCorrection.byOrigin.imported[0].formatPortable, true);
  assert.deepEqual(
    afterCorrection.byOrigin.imported[0].portableOnlyProblems,
    [],
  );

  const savedReconcileSnapshot = await snapshot(root);
  const currentSaved = await reconcileLibraryRevisionSelection(
    saved.entry,
    openBeltLibrary(options),
  );
  assertSnapshot(await snapshot(root), savedReconcileSnapshot);
  assert.equal(currentSaved.status, "revised");
  assert.deepEqual(currentSaved.differences, {
    text: true,
    version: false,
    origin: false,
  });
  assert.equal(currentSaved.entry.text, correctedSavedText);

  const reopened = openBeltLibrary(options);
  const switchSnapshot = await snapshot(root);
  const reopenedListing = await reopened.list();
  assertSnapshot(await snapshot(root), switchSnapshot);
  const deliberatelySelectedImported = reopenedListing.entries.find(
    (entry) => entry.id === imported.entry.id,
  );
  assert.ok(deliberatelySelectedImported);
  assert.equal(deliberatelySelectedImported.origin, "imported");
  assert.equal(deliberatelySelectedImported.text, importedText);
  const switched = await reconcileLibraryRevisionSelection(
    deliberatelySelectedImported,
    reopened,
  );
  assertSnapshot(await snapshot(root), switchSnapshot);
  assert.equal(switched.status, "unchanged");
  assert.equal(switched.entry.id, imported.entry.id);
  assert.equal(switched.entry.origin, "imported");
  assert.equal(switched.entry.text, importedText);

  const reopenedReviewSnapshot = await snapshot(root);
  const reopenedReview = await reviewLibraryPortability(reopened);
  assertSnapshot(await snapshot(root), reopenedReviewSnapshot);
  assert.equal(
    JSON.parse(reopenedReviewSnapshot.get(`${saved.entry.id}.json`)).text,
    correctedSavedText,
  );
  assert.equal(
    JSON.parse(reopenedReviewSnapshot.get(`${imported.entry.id}.json`)).text,
    importedText,
  );
  assert.equal(reopenedReview.byOrigin.saved[0].origin, "saved");
  assert.equal(reopenedReview.byOrigin.saved[0].id, saved.entry.id);
  assert.deepEqual(reopenedReview.byOrigin.saved[0].portableOnlyProblems, []);
  assert.equal(reopenedReview.byOrigin.imported[0].origin, "imported");
  assert.equal(reopenedReview.byOrigin.imported[0].id, imported.entry.id);
  assert.deepEqual(
    reopenedReview.byOrigin.imported[0].portableOnlyProblems,
    [],
  );
});
