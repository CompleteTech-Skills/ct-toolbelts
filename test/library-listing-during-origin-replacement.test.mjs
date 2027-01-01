import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { reopenLibraryBatch } from "../packages/core/src/library-batch-reopen.ts";
import { reconcileLibraryIndividualRead } from "../packages/core/src/library-individual-read-reconciliation.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";

function beltText({ name, version, description }) {
  return `${[
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: ${JSON.stringify(description)}`,
    "license: CC-BY-4.0",
    "tasks:",
    `  - ${JSON.stringify(`check ${name}`)}`,
    "category: testing-and-quality",
    "items:",
    "  - kind: skill",
    "    name: sample-skill",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/sample-skill",
    `    commit: ${COMMIT_A}`,
  ].join("\n")}\n`;
}

function makeLibrary(root, startMinute = 0) {
  let step = 0;
  return openBeltLibrary({
    root,
    read: (contents, origin) =>
      readBelt(contents, origin === "saved" ? "local" : "portable"),
    now: () => new Date(Date.UTC(2026, 6, 1, 12, startMinute, step++)),
  });
}

async function makeTempRoot(t, prefix) {
  const root = await realpath(
    await mkdtemp(join(await realpath(tmpdir()), prefix)),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

const scenarios = [
  {
    title: "changed version",
    initialVersion: "1.0.0",
    initialDescription: "Initial saved revision before version bump.",
    replacementVersion: "2.0.0",
    replacementDescription: "Replaced saved revision at version two.",
    expectedVersionDiff: true,
    expectedIndividualStatus: "new-version",
  },
  {
    title: "same-version text edit",
    initialVersion: "1.0.0",
    initialDescription: "Initial saved revision before text edit.",
    replacementVersion: "1.0.0",
    replacementDescription: "Replaced saved revision keeping version one.",
    expectedVersionDiff: false,
    expectedIndividualStatus: "different-text",
  },
];

for (const scenario of scenarios) {
  test(`reopenLibraryBatch stays consistent when writer replaces saved origin during listing (${scenario.title})`, async (t) => {
    const root = await makeTempRoot(t, "library-listing-during-replace-");
    const writer = makeLibrary(root, 0);
    const reader = makeLibrary(root, 10);

    const sharedName = "shared-belt";
    const initialSavedText = beltText({
      name: sharedName,
      version: scenario.initialVersion,
      description: scenario.initialDescription,
    });
    const importedText = beltText({
      name: sharedName,
      version: "1.0.0",
      description: "Imported namesake that must remain untouched.",
    });
    const replacementSavedText = beltText({
      name: sharedName,
      version: scenario.replacementVersion,
      description: scenario.replacementDescription,
    });

    const seededSaved = await writer.put(initialSavedText, "saved");
    const seededImported = await writer.put(importedText, "imported");
    assert.equal(seededSaved.status, "stored");
    assert.equal(seededImported.status, "stored");

    const initialSaved = seededSaved.entry;
    const initialImported = seededImported.entry;
    assert.equal(initialSaved.name, initialImported.name);
    assert.notEqual(initialSaved.id, initialImported.id);
    assert.equal(initialSaved.origin, "saved");
    assert.equal(initialImported.origin, "imported");

    const selected = [initialSaved, initialImported, initialSaved];

    const listingCompleted = Promise.withResolvers();
    const releaseListing = Promise.withResolvers();
    let listCalls = 0;

    const guardedReader = {
      async list() {
        listCalls += 1;
        const snapshot = await reader.list();
        if (listCalls === 1) {
          listingCompleted.resolve(snapshot);
          await releaseListing.promise;
        }
        return snapshot;
      },
    };

    const inFlightBatch = reopenLibraryBatch(selected, guardedReader);
    const capturedSnapshot = await listingCompleted.promise;
    assert.equal(listCalls, 1);
    assert.deepEqual(capturedSnapshot.unreadable, []);
    assert.equal(capturedSnapshot.entries.length, 2);

    const replaced = await writer.put(replacementSavedText, "saved", {
      replace: true,
    });
    assert.equal(replaced.status, "stored");
    assert.equal(replaced.entry.id, initialSaved.id);
    assert.equal(replaced.entry.origin, "saved");
    assert.equal(replaced.entry.name, sharedName);
    assert.equal(replaced.entry.version, scenario.replacementVersion);
    assert.notEqual(replaced.entry.text, initialSaved.text);

    releaseListing.resolve();
    const firstBatch = await inFlightBatch;

    assert.equal(listCalls, 1);
    assert.deepEqual(firstBatch, [
      {
        status: "unchanged",
        entry: initialSaved,
        differences: { text: false, version: false, origin: false },
      },
      {
        status: "unchanged",
        entry: initialImported,
        differences: { text: false, version: false, origin: false },
      },
      {
        status: "unchanged",
        entry: initialSaved,
        differences: { text: false, version: false, origin: false },
      },
    ]);
    assert.deepEqual(firstBatch[0], firstBatch[2]);
    assert.deepEqual(
      firstBatch.map((row) => row.entry.id),
      [initialSaved.id, initialImported.id, initialSaved.id],
    );

    const freshSaved = await reader.readOrThrow(initialSaved.id);
    const freshImported = await reader.readOrThrow(initialImported.id);
    assert.deepEqual(freshSaved, replaced.entry);
    assert.deepEqual(freshImported, initialImported);

    const individualSaved = await reconcileLibraryIndividualRead(
      initialSaved,
      reader,
    );
    assert.deepEqual(individualSaved, {
      status: scenario.expectedIndividualStatus,
      entry: replaced.entry,
    });
    const individualImported = await reconcileLibraryIndividualRead(
      initialImported,
      reader,
    );
    assert.deepEqual(individualImported, {
      status: "unchanged",
      entry: initialImported,
    });

    const secondBatch = await reopenLibraryBatch(selected, guardedReader);
    assert.equal(listCalls, 2);
    assert.deepEqual(secondBatch, [
      {
        status: "revised",
        entry: replaced.entry,
        differences: {
          text: true,
          version: scenario.expectedVersionDiff,
          origin: false,
        },
      },
      {
        status: "unchanged",
        entry: initialImported,
        differences: { text: false, version: false, origin: false },
      },
      {
        status: "revised",
        entry: replaced.entry,
        differences: {
          text: true,
          version: scenario.expectedVersionDiff,
          origin: false,
        },
      },
    ]);
    assert.deepEqual(secondBatch[0], secondBatch[2]);
    assert.deepEqual(
      secondBatch.map((row) => row.entry.id),
      [initialSaved.id, initialImported.id, initialSaved.id],
    );
  });
}
