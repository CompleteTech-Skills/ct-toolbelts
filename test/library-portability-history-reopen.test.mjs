import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { createLibraryOriginVersionHistory } from "../packages/core/src/library-origin-version-history.ts";
import { reviewLibraryPortability } from "../packages/core/src/library-portability-review.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const NAME = "shared-belt";
const FINGERPRINT = `sha256:${"a".repeat(64)}`;

function belt(version, server, origin = {}) {
  return {
    format_version: 1,
    name: NAME,
    version,
    items: [
      {
        kind: "tool",
        server,
        ...origin,
        tools: [{ name: "check_links", fingerprint: FINGERPRINT }],
      },
    ],
  };
}

function serialize(value) {
  return `${JSON.stringify(value, null, 2)}\n`;
}

const readByOrigin = (text, origin) =>
  readBelt(text, origin === "saved" ? "local" : "portable");

async function sandbox(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "portability-history-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test("keeps same-named library identity, history, and portability aligned after reopening", async (t) => {
  const root = await sandbox(t);
  let tick = 0;
  const options = {
    root,
    read: readByOrigin,
    now: () => new Date(Date.UTC(2026, 11, 30, 12, 0, tick++)),
  };
  const writer = openBeltLibrary(options);
  const observer = openBeltLibrary(options);

  const savedText = serialize(belt("1.0.0", "local-tools"));
  const importedText = serialize(
    belt("1.0.0", "npm-tools", {
      package: "npm:@example-org/tools@1.2.3",
    }),
  );
  const saved = (await writer.put(savedText, "saved")).entry;
  const imported = (await writer.put(importedText, "imported")).entry;
  assert.notEqual(saved.id, imported.id);
  assert.equal(saved.name, imported.name);

  const history = createLibraryOriginVersionHistory();
  const initialListing = await observer.list();
  assert.deepEqual(history.observe(initialListing), {
    additions: [],
    removals: [],
    versionChanges: [],
    textEdits: [],
    unresolved: [],
  });
  const initialReview = await reviewLibraryPortability(observer);
  const initialSaved = initialReview.byOrigin.saved.find(
    (entry) => entry.id === saved.id,
  );
  const initialImported = initialReview.byOrigin.imported.find(
    (entry) => entry.id === imported.id,
  );
  assert.equal(initialSaved?.needsEditing, true);
  assert.equal(initialSaved?.formatPortable, false);
  assert.equal(initialSaved?.portableOnlyProblems[0]?.field, "items[0]");
  assert.equal(initialImported?.needsEditing, false);
  assert.deepEqual(initialImported?.portableOnlyProblems, []);

  const correctedSavedText = serialize(
    belt("1.0.0", "local-tools", {
      package: "npm:@example-org/local-tools@1.0.0",
    }),
  );
  const corrected = await writer.replaceIfUnchanged(
    saved.id,
    savedText,
    correctedSavedText,
    "saved",
  );
  assert.equal(corrected.status, "stored");
  assert.equal(corrected.entry.id, saved.id);
  assert.equal(corrected.entry.version, saved.version);

  const importedV2Text = serialize(
    belt("2.0.0", "npm-tools", {
      package: "npm:@example-org/tools@1.2.3",
    }),
  );
  const advanced = await observer.replaceIfUnchanged(
    imported.id,
    importedText,
    importedV2Text,
    "imported",
  );
  assert.equal(advanced.status, "stored");
  assert.equal(advanced.entry.id, imported.id);

  const reopened = openBeltLibrary(options);
  const reopenedListing = await reopened.list();
  assert.deepEqual(history.observe(reopenedListing), {
    additions: [],
    removals: [],
    versionChanges: [
      {
        id: imported.id,
        origin: "imported",
        name: NAME,
        fromVersion: "1.0.0",
        toVersion: "2.0.0",
      },
    ],
    textEdits: [
      { id: saved.id, origin: "saved", name: NAME, version: "1.0.0" },
    ],
    unresolved: [],
  });

  const reopenedReview = await reviewLibraryPortability(reopened);
  const reviewedSaved = reopenedReview.byOrigin.saved.find(
    (entry) => entry.id === saved.id,
  );
  const reviewedImported = reopenedReview.byOrigin.imported.find(
    (entry) => entry.id === imported.id,
  );
  assert.equal(reviewedSaved?.origin, "saved");
  assert.equal(reviewedSaved?.version, "1.0.0");
  assert.equal(reviewedSaved?.formatPortable, true);
  assert.deepEqual(reviewedSaved?.portableOnlyProblems, []);
  assert.equal(reviewedImported?.origin, "imported");
  assert.equal(reviewedImported?.version, "2.0.0");
  assert.equal(reviewedImported?.formatPortable, true);
  assert.deepEqual(reviewedImported?.portableOnlyProblems, []);

  const survivingListing = {
    ...reopenedListing,
    entries: reopenedListing.entries.filter(
      (entry) => entry.id === imported.id,
    ),
  };
  assert.deepEqual(history.observe(survivingListing), {
    additions: [],
    removals: [{ id: saved.id, origin: "saved", name: NAME, version: "1.0.0" }],
    versionChanges: [],
    textEdits: [],
    unresolved: [],
  });
  const survivingReview = await reviewLibraryPortability({
    async list() {
      return survivingListing;
    },
  });
  assert.equal(survivingReview.entries.length, 1);
  assert.equal(survivingReview.entries[0].id, imported.id);
  assert.equal(survivingReview.entries[0].origin, "imported");
  assert.equal(survivingReview.entries[0].version, "2.0.0");
  assert.equal(survivingReview.entries[0].formatPortable, true);
  assert.deepEqual(survivingReview.entries[0].portableOnlyProblems, []);
});
