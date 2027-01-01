import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { createLibraryOriginVersionHistory } from "../packages/core/src/library-origin-version-history.ts";
import {
  EXPORT_CLEARANCE_NOTICE,
  reviewLibraryPortability,
} from "../packages/core/src/library-portability-review.ts";

const fingerprint = `sha256:${"c".repeat(64)}`;
const readForOrigin = (text, origin) =>
  readBelt(text, origin === "saved" ? "local" : "portable");
const beltText = (version, address) =>
  `${JSON.stringify(
    {
      format_version: 1,
      name: "origin-turnover",
      version,
      items: [
        {
          kind: "tool",
          server: "turnover-tools",
          ...(address ? { url: address } : {}),
          tools: [{ name: "inspect", fingerprint }],
        },
      ],
    },
    null,
    2,
  )}\n`;

async function rootFor(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "origin-portability-turnover-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

const open = (root, extra = {}) =>
  openBeltLibrary({
    root,
    read: readForOrigin,
    now: () => new Date("2026-12-30T12:00:00.000Z"),
    ...extra,
  });

test("second handle tracks saved origin portability turnover without changing its imported namesake", async (t) => {
  const root = await rootFor(t);
  const writer = open(root);
  const reader = open(root);
  const firstText = beltText("1.0.0", "https://tools.example.org/mcp");
  const importedText = beltText("1.0.0", "https://tools.example.org/mcp");
  const firstSaved = await writer.put(firstText, "saved");
  const imported = await writer.put(importedText, "imported");
  assert.equal(firstSaved.status, "stored");
  assert.equal(imported.status, "stored");
  assert.notEqual(firstSaved.entry.id, imported.entry.id);

  const history = createLibraryOriginVersionHistory();
  assert.deepEqual(history.observe(await reader.list()), {
    additions: [],
    removals: [],
    versionChanges: [],
    textEdits: [],
    unresolved: [],
  });
  const importedBefore = await reader.get(imported.entry.id);
  assert.ok(importedBefore);
  const importedRawBefore = await readFile(
    join(root, `${imported.entry.id}.json`),
    "utf8",
  );

  const missingAddressText = beltText("1.1.0", undefined);
  const missingAddressWrite = await writer.replaceIfUnchanged(
    firstSaved.entry.id,
    firstText,
    missingAddressText,
    "saved",
  );
  assert.equal(missingAddressWrite.status, "stored");
  const missingAddressListing = await reader.list();
  assert.deepEqual(history.observe(missingAddressListing).versionChanges, [
    {
      id: firstSaved.entry.id,
      origin: "saved",
      name: "origin-turnover",
      fromVersion: "1.0.0",
      toVersion: "1.1.0",
    },
  ]);

  const missingAddressReview = await reviewLibraryPortability(reader);
  const savedWarning = missingAddressReview.byOrigin.saved[0];
  const importedReview = missingAddressReview.byOrigin.imported[0];
  assert.equal(savedWarning.id, firstSaved.entry.id);
  assert.equal(savedWarning.version, "1.1.0");
  assert.equal(savedWarning.formatPortable, false);
  assert.equal(savedWarning.needsEditing, true);
  assert.deepEqual(savedWarning.localOnlyProblems, []);
  assert.equal(savedWarning.portableOnlyProblems.length, 1);
  assert.equal(savedWarning.portableOnlyProblems[0].field, "items[0]");
  assert.equal(importedReview.id, imported.entry.id);
  assert.equal(importedReview.version, "1.0.0");
  assert.equal(importedReview.formatPortable, true);
  assert.deepEqual(importedReview.localOnlyProblems, []);
  assert.deepEqual(importedReview.portableOnlyProblems, []);
  assert.equal(missingAddressReview.exportCleared, false);
  assert.equal(missingAddressReview.notice, EXPORT_CLEARANCE_NOTICE);

  const returnAddressText = beltText("1.2.0", "https://tools.example.org/mcp");
  const failingWriter = open(root, {
    fs: {
      async rename() {
        throw new Error("synthetic replacement failure");
      },
    },
  });
  await assert.rejects(
    failingWriter.replaceIfUnchanged(
      firstSaved.entry.id,
      missingAddressText,
      returnAddressText,
      "saved",
    ),
    /synthetic replacement failure/,
  );
  const afterFailure = open(root);
  const retainedSaved = await afterFailure.get(firstSaved.entry.id);
  assert.ok(retainedSaved);
  assert.equal(retainedSaved.text, missingAddressText);
  assert.equal(retainedSaved.version, "1.1.0");
  assert.deepEqual(
    history.observe(await afterFailure.list()).versionChanges,
    [],
  );

  const returned = await afterFailure.replaceIfUnchanged(
    firstSaved.entry.id,
    missingAddressText,
    returnAddressText,
    "saved",
  );
  assert.equal(returned.status, "stored");
  const reopened = open(root);
  const finalListing = await reopened.list();
  assert.deepEqual(history.observe(finalListing).versionChanges, [
    {
      id: firstSaved.entry.id,
      origin: "saved",
      name: "origin-turnover",
      fromVersion: "1.1.0",
      toVersion: "1.2.0",
    },
  ]);
  const finalReview = await reviewLibraryPortability(reopened);
  const finalImportedEntry = await reopened.get(imported.entry.id);
  const finalSaved = finalReview.byOrigin.saved[0];
  const finalImported = finalReview.byOrigin.imported[0];
  assert.ok(finalImportedEntry);
  assert.equal(finalSaved.id, firstSaved.entry.id);
  assert.equal(finalSaved.version, "1.2.0");
  assert.equal(finalSaved.formatPortable, true);
  assert.equal(finalSaved.needsEditing, false);
  assert.deepEqual(finalSaved.localOnlyProblems, []);
  assert.deepEqual(finalSaved.portableOnlyProblems, []);
  assert.equal(finalImported.id, imported.entry.id);
  assert.equal(finalImported.version, importedBefore.version);
  assert.equal(finalImportedEntry.version, importedBefore.version);
  assert.equal(finalImportedEntry.text, importedBefore.text);
  assert.equal(
    await readFile(join(root, `${imported.entry.id}.json`), "utf8"),
    importedRawBefore,
  );
  assert.equal(finalReview.exportCleared, false);
  assert.equal(finalReview.notice, EXPORT_CLEARANCE_NOTICE);

  const savedRaw = JSON.parse(
    await readFile(join(root, `${firstSaved.entry.id}.json`), "utf8"),
  );
  assert.equal(savedRaw.origin, "saved");
  assert.equal(savedRaw.text, returnAddressText);
  assert.equal(JSON.parse(savedRaw.text).origin, undefined);
  assert.equal(JSON.parse(importedBefore.text).origin, undefined);
});
