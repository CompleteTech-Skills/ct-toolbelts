import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { reopenLibraryBatch } from "../packages/core/src/library-batch-reopen.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const FINGERPRINT_A = `sha256:${"a".repeat(64)}`;
const FINGERPRINT_B = `sha256:${"b".repeat(64)}`;

function savedText({
  name,
  version,
  description,
  fingerprint = FINGERPRINT_A,
}) {
  return `${[
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: ${JSON.stringify(description)}`,
    "license: CC-BY-4.0",
    "tasks:",
    `  - ${JSON.stringify(`inspect ${name}`)}`,
    "category: testing-and-quality",
    "items:",
    "  - kind: tool",
    "    server: synthetic-tools",
    "    tools:",
    "      - name: inspect",
    `        fingerprint: ${fingerprint}`,
  ].join("\n")}\n`;
}

function importedText({ name, version, description }) {
  return `${[
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: ${JSON.stringify(description)}`,
    "license: CC-BY-4.0",
    "tasks:",
    `  - ${JSON.stringify(`review ${name}`)}`,
    "category: testing-and-quality",
    "items:",
    "  - kind: skill",
    "    name: review-notes",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/review-notes",
    `    commit: ${COMMIT_A}`,
  ].join("\n")}\n`;
}

function openLibrary(root, startMinute = 0) {
  let step = 0;
  return openBeltLibrary({
    root,
    read: (text, origin) =>
      readBelt(text, origin === "saved" ? "local" : "portable"),
    now: () => new Date(Date.UTC(2026, 11, 30, 12, startMinute, step++)),
  });
}

async function makeIsolatedRoot(t) {
  const root = await realpath(
    await mkdtemp(
      join(await realpath(tmpdir()), "library-batch-partial-repair-"),
    ),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function assertAllIncomplete(rows, expectedCount, expectedUnreadable) {
  assert.equal(rows.length, expectedCount);
  for (const row of rows) {
    assert.deepEqual(row, {
      status: "incomplete",
      reason: "unreadable-records",
      unreadable: expectedUnreadable,
    });
  }
}

test("reopenLibraryBatch stays incomplete across partial repairs then reports revised, unchanged, alternative, and repeated outcomes", async (t) => {
  const root = await makeIsolatedRoot(t);
  const writer = openLibrary(root, 0);
  const reader = openLibrary(root, 10);

  const revisedInitialText = savedText({
    name: "revised-belt",
    version: "1.0.0",
    description: "Initial saved copy before revision.",
    fingerprint: FINGERPRINT_A,
  });
  const revisedUpdatedText = savedText({
    name: "revised-belt",
    version: "2.0.0",
    description: "Revised saved copy written while incomplete.",
    fingerprint: FINGERPRINT_B,
  });
  const unchangedText = savedText({
    name: "unchanged-belt",
    version: "1.0.0",
    description: "Stable saved copy.",
    fingerprint: FINGERPRINT_A,
  });
  const replacedSavedText = savedText({
    name: "shared-belt",
    version: "1.0.0",
    description: "Original saved copy to be replaced.",
    fingerprint: FINGERPRINT_A,
  });
  const importedAlternativeText = importedText({
    name: "shared-belt",
    version: "1.1.0",
    description: "Same-name imported alternative.",
  });
  const companionText = savedText({
    name: "companion-belt",
    version: "1.0.0",
    description: "Valid record temporarily corrupted for repair.",
    fingerprint: FINGERPRINT_A,
  });

  const seededRevised = await writer.put(revisedInitialText, "saved");
  const seededUnchanged = await writer.put(unchangedText, "saved");
  const seededReplaced = await writer.put(replacedSavedText, "saved");
  const seededCompanion = await writer.put(companionText, "saved");

  assert.equal(seededRevised.status, "stored");
  assert.equal(seededUnchanged.status, "stored");
  assert.equal(seededReplaced.status, "stored");
  assert.equal(seededCompanion.status, "stored");

  // Capture selections from the second independent handle before corruption.
  const capturedRevised = await reader.get(seededRevised.entry.id);
  const capturedUnchanged = await reader.get(seededUnchanged.entry.id);
  const capturedReplaced = await reader.get(seededReplaced.entry.id);
  assert.ok(capturedRevised);
  assert.ok(capturedUnchanged);
  assert.ok(capturedReplaced);

  const selected = Object.freeze([
    capturedRevised,
    capturedUnchanged,
    capturedReplaced,
    capturedRevised,
  ]);

  // Introduce two unreadable records: a corrupted existing record and a stray broken file.
  const companionPath = join(root, `${seededCompanion.entry.id}.json`);
  const originalCompanionFile = await readFile(companionPath, "utf8");
  const strayBrokenName = "not-a-valid-record.json";
  const strayBrokenPath = join(root, strayBrokenName);
  const expectedBothUnreadable = [
    `${seededCompanion.entry.id}.json`,
    strayBrokenName,
  ].sort();

  await writeFile(companionPath, "{", "utf8");
  await writeFile(strayBrokenPath, "{", "utf8");

  assertAllIncomplete(
    await reopenLibraryBatch(selected, reader),
    selected.length,
    expectedBothUnreadable,
  );

  // While the listing is incomplete, revise one saved copy and replace another
  // with a same-name imported alternative via the writer handle.
  const revisionResult = await writer.put(revisedUpdatedText, "saved", {
    replace: true,
  });
  assert.equal(revisionResult.status, "stored");

  await rm(join(root, `${seededReplaced.entry.id}.json`), { force: true });
  const alternativeResult = await writer.put(
    importedAlternativeText,
    "imported",
  );
  assert.equal(alternativeResult.status, "stored");
  assert.notEqual(alternativeResult.entry.id, seededReplaced.entry.id);
  assert.equal(alternativeResult.entry.name, seededReplaced.entry.name);
  assert.equal(alternativeResult.entry.origin, "imported");

  // Every selection must still report incomplete while both unreadable records exist.
  assertAllIncomplete(
    await reopenLibraryBatch(selected, reader),
    selected.length,
    expectedBothUnreadable,
  );

  // Repair the first unreadable record; one remains so every selection stays incomplete.
  await rm(strayBrokenPath, { force: true });
  assertAllIncomplete(
    await reopenLibraryBatch(selected, reader),
    selected.length,
    [`${seededCompanion.entry.id}.json`],
  );

  // Repair the last unreadable record; outcomes must now reflect final state in request order.
  await writeFile(companionPath, originalCompanionFile, "utf8");
  const recovered = await reopenLibraryBatch(selected, reader);
  assert.equal(recovered.length, 4);

  assert.deepEqual(
    recovered.map((row) => row.status),
    ["revised", "unchanged", "alternative", "revised"],
  );

  for (const revisedRow of [recovered[0], recovered[3]]) {
    assert.equal(revisedRow.status, "revised");
    assert.deepEqual(revisedRow.differences, {
      text: true,
      version: true,
      origin: false,
    });
    assert.equal(revisedRow.entry.id, capturedRevised.id);
    assert.equal(revisedRow.entry.origin, "saved");
    assert.equal(revisedRow.entry.name, "revised-belt");
    assert.equal(revisedRow.entry.version, "2.0.0");
    assert.equal(revisedRow.entry.text, revisedUpdatedText);
  }
  assert.deepEqual(recovered[3], recovered[0]);

  assert.equal(recovered[1].status, "unchanged");
  assert.deepEqual(recovered[1].differences, {
    text: false,
    version: false,
    origin: false,
  });
  assert.equal(recovered[1].entry.id, capturedUnchanged.id);
  assert.equal(recovered[1].entry.origin, "saved");
  assert.equal(recovered[1].entry.name, "unchanged-belt");
  assert.equal(recovered[1].entry.version, "1.0.0");
  assert.equal(recovered[1].entry.text, unchangedText);

  assert.equal(recovered[2].status, "alternative");
  assert.equal(recovered[2].alternative.id, alternativeResult.entry.id);
  assert.equal(recovered[2].alternative.origin, "imported");
  assert.equal(recovered[2].alternative.name, "shared-belt");
  assert.equal(recovered[2].alternative.version, "1.1.0");
  assert.equal(recovered[2].alternative.text, importedAlternativeText);

  // Read the final library from a newly opened handle and compare text and origin.
  const freshHandle = openLibrary(root, 20);
  const finalListing = await freshHandle.list();
  assert.deepEqual(finalListing.unreadable, []);
  assert.deepEqual(
    finalListing.entries.map((entry) => ({
      name: entry.name,
      origin: entry.origin,
      text: entry.text,
    })),
    [
      {
        name: "companion-belt",
        origin: "saved",
        text: companionText,
      },
      {
        name: "revised-belt",
        origin: "saved",
        text: revisedUpdatedText,
      },
      {
        name: "shared-belt",
        origin: "imported",
        text: importedAlternativeText,
      },
      {
        name: "unchanged-belt",
        origin: "saved",
        text: unchangedText,
      },
    ],
  );
});
