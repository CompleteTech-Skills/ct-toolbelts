import assert from "node:assert/strict";
import { mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { compareLibraryOriginMetadataDelta } from "../packages/core/src/library-origin-metadata-delta.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { reconcileLibraryRevisionSelection } from "../packages/core/src/library-revision-selection.ts";

const COMMIT_ONE = "0123456789abcdef0123456789abcdef01234567";
const SKILL_FIELD = `skills[${JSON.stringify([
  "github.com/example-org/sample-skills",
  "skills/sample-skill",
  COMMIT_ONE,
])}]`;

function renderBelt({ category, tasks, foundOn, version = "1.0.0" }) {
  const lines = [
    "format_version: 1",
    "name: shared-belt",
    `version: ${version}`,
    `category: ${category}`,
    "tasks:",
    ...tasks.map((task) => `  - ${task}`),
    "items:",
    "  - kind: skill",
    "    name: sample-skill",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/sample-skill",
    `    commit: ${COMMIT_ONE}`,
    "    found_on:",
    ...foundOn.map((site) => `      - ${site}`),
    "",
  ];
  return lines.join("\n");
}

function reopenLibrary(root, isoTime) {
  return openBeltLibrary({
    root,
    read: (contents, origin) =>
      readBelt(contents, origin === "saved" ? "local" : "portable"),
    now: () => new Date(isoTime),
  });
}

async function createTempRoot(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "library-selection-metadata-exchange-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function deltaByField(result) {
  return new Map(result.differences.map((entry) => [entry.field, entry]));
}

test("reconciles exchanged descriptive metadata across reopened handles without changing versions or pins", async (t) => {
  const root = await createTempRoot(t);

  const metadataA = {
    category: "testing-and-quality",
    tasks: ["build a site", "check links"],
    foundOn: ["skills.sh", "catalog.example"],
  };
  const metadataB = {
    category: "developer-tools",
    tasks: ["check links", "build a site"],
    foundOn: ["catalog.example", "registry.example"],
  };
  const textA = renderBelt(metadataA);
  const textB = renderBelt(metadataB);

  const savedWrite = await reopenLibrary(root, "2026-06-01T10:00:00.000Z").put(
    textA,
    "saved",
  );
  assert.equal(savedWrite.status, "stored");

  const importedWrite = await reopenLibrary(
    root,
    "2026-06-01T10:01:00.000Z",
  ).put(textB, "imported");
  assert.equal(importedWrite.status, "stored");

  // Preserve the original selection objects for later comparison.
  const originalSaved = Object.freeze({ ...savedWrite.entry });
  const originalImported = Object.freeze({ ...importedWrite.entry });
  const originalSavedSnapshot = structuredClone(savedWrite.entry);
  const originalImportedSnapshot = structuredClone(importedWrite.entry);

  assert.notEqual(originalSaved.id, originalImported.id);
  assert.equal(originalSaved.origin, "saved");
  assert.equal(originalImported.origin, "imported");
  assert.equal(originalSaved.version, originalImported.version);

  const initialFiles = (await readdir(root)).sort();
  assert.deepEqual(
    initialFiles,
    [`${originalImported.id}.json`, `${originalSaved.id}.json`].sort(),
  );

  // Baseline comparison before exchanging metadata.
  const initialReader = reopenLibrary(root, "2026-06-01T10:02:00.000Z");
  const initialSavedCheck = await reconcileLibraryRevisionSelection(
    originalSaved,
    initialReader,
  );
  const initialImportedCheck = await reconcileLibraryRevisionSelection(
    originalImported,
    initialReader,
  );
  assert.deepEqual(initialSavedCheck, {
    status: "unchanged",
    entry: originalSavedSnapshot,
    differences: { text: false, version: false, origin: false },
  });
  assert.deepEqual(initialImportedCheck, {
    status: "unchanged",
    entry: originalImportedSnapshot,
    differences: { text: false, version: false, origin: false },
  });

  const initialDelta = compareLibraryOriginMetadataDelta(
    originalSaved,
    originalImported,
  );
  assert.equal(initialDelta.status, "different");
  assert.deepEqual(initialDelta.ambiguousSkills, []);
  const initialFields = deltaByField(initialDelta);
  assert.equal(initialFields.size, 3);
  assert.equal(initialFields.get("tasks").kind, "reordered");
  assert.deepEqual(initialFields.get("tasks").added, []);
  assert.deepEqual(initialFields.get("tasks").removed, []);
  assert.equal(initialFields.get("category").kind, "changed");
  assert.equal(initialFields.get("category").saved, "testing-and-quality");
  assert.equal(initialFields.get("category").imported, "developer-tools");
  assert.equal(initialFields.get(`${SKILL_FIELD}.found_on`).kind, "changed");
  assert.deepEqual(initialFields.get(`${SKILL_FIELD}.found_on`).removed, [
    "skills.sh",
  ]);
  assert.deepEqual(initialFields.get(`${SKILL_FIELD}.found_on`).added, [
    "registry.example",
  ]);

  // First half of exchange: imported adopts saved's original metadata.
  const importedUpdated = await reopenLibrary(
    root,
    "2026-06-01T10:03:00.000Z",
  ).replaceIfUnchanged(
    originalImported.id,
    originalImported.text,
    textA,
    "imported",
  );
  assert.equal(importedUpdated.status, "stored");

  const afterHalfReader = reopenLibrary(root, "2026-06-01T10:04:00.000Z");
  const savedAfterHalf = await reconcileLibraryRevisionSelection(
    originalSaved,
    afterHalfReader,
  );
  const importedAfterHalf = await reconcileLibraryRevisionSelection(
    originalImported,
    afterHalfReader,
  );
  assert.deepEqual(savedAfterHalf, {
    status: "unchanged",
    entry: originalSavedSnapshot,
    differences: { text: false, version: false, origin: false },
  });
  assert.equal(importedAfterHalf.status, "revised");
  assert.equal(importedAfterHalf.entry.id, originalImported.id);
  assert.equal(importedAfterHalf.entry.origin, "imported");
  assert.deepEqual(importedAfterHalf.differences, {
    text: true,
    version: false,
    origin: false,
  });

  const halfDelta = compareLibraryOriginMetadataDelta(
    savedAfterHalf.entry,
    importedAfterHalf.entry,
  );
  assert.equal(halfDelta.status, "same");
  assert.deepEqual(halfDelta.differences, []);
  assert.deepEqual(halfDelta.ambiguousSkills, []);

  // Second half of exchange: saved adopts imported's original metadata.
  const savedUpdated = await reopenLibrary(
    root,
    "2026-06-01T10:05:00.000Z",
  ).replaceIfUnchanged(originalSaved.id, originalSaved.text, textB, "saved");
  assert.equal(savedUpdated.status, "stored");

  const afterExchangeReader = reopenLibrary(root, "2026-06-01T10:06:00.000Z");
  const savedAfterExchange = await reconcileLibraryRevisionSelection(
    originalSaved,
    afterExchangeReader,
  );
  const importedAfterExchange = await reconcileLibraryRevisionSelection(
    originalImported,
    afterExchangeReader,
  );

  // Both copies changed text, neither changed version or origin identity.
  assert.equal(savedAfterExchange.status, "revised");
  assert.equal(savedAfterExchange.entry.id, originalSaved.id);
  assert.equal(savedAfterExchange.entry.origin, "saved");
  assert.deepEqual(savedAfterExchange.differences, {
    text: true,
    version: false,
    origin: false,
  });

  assert.equal(importedAfterExchange.status, "revised");
  assert.equal(importedAfterExchange.entry.id, originalImported.id);
  assert.equal(importedAfterExchange.entry.origin, "imported");
  assert.deepEqual(importedAfterExchange.differences, {
    text: true,
    version: false,
    origin: false,
  });

  // Cross-checking against the preserved originals proves the metadata exchanged cleanly.
  assert.deepEqual(
    compareLibraryOriginMetadataDelta(
      originalSaved,
      importedAfterExchange.entry,
    ).status,
    "same",
  );
  assert.deepEqual(
    compareLibraryOriginMetadataDelta(
      savedAfterExchange.entry,
      originalImported,
    ).status,
    "same",
  );

  // Comparing the two current entries shows the swapped deltas with constant pins.
  const exchangedDelta = compareLibraryOriginMetadataDelta(
    savedAfterExchange.entry,
    importedAfterExchange.entry,
  );
  assert.equal(exchangedDelta.status, "different");
  assert.deepEqual(exchangedDelta.ambiguousSkills, []);
  const exchangedFields = deltaByField(exchangedDelta);
  assert.equal(exchangedFields.size, 3);
  assert.equal(exchangedFields.get("tasks").kind, "reordered");
  assert.deepEqual(exchangedFields.get("tasks").saved, [
    "check links",
    "build a site",
  ]);
  assert.deepEqual(exchangedFields.get("tasks").imported, [
    "build a site",
    "check links",
  ]);
  assert.deepEqual(exchangedFields.get("tasks").added, []);
  assert.deepEqual(exchangedFields.get("tasks").removed, []);
  assert.equal(exchangedFields.get("category").kind, "changed");
  assert.equal(exchangedFields.get("category").saved, "developer-tools");
  assert.equal(exchangedFields.get("category").imported, "testing-and-quality");
  assert.equal(exchangedFields.get(`${SKILL_FIELD}.found_on`).kind, "changed");
  assert.deepEqual(exchangedFields.get(`${SKILL_FIELD}.found_on`).removed, [
    "registry.example",
  ]);
  assert.deepEqual(exchangedFields.get(`${SKILL_FIELD}.found_on`).added, [
    "skills.sh",
  ]);

  // Storage format and directory contents stayed confined to the two belt JSON records.
  assert.deepEqual((await readdir(root)).sort(), initialFiles);

  // Original selection objects remain untouched.
  assert.deepEqual(originalSaved, originalSavedSnapshot);
  assert.deepEqual(originalImported, originalImportedSnapshot);
});

test("treats the remaining imported copy as an alternative after removing the selected saved copy", async (t) => {
  const root = await createTempRoot(t);

  const savedText = renderBelt({
    category: "testing-and-quality",
    tasks: ["build a site", "check links"],
    foundOn: ["skills.sh", "catalog.example"],
  });
  const importedText = renderBelt({
    category: "developer-tools",
    tasks: ["check links", "build a site"],
    foundOn: ["catalog.example", "registry.example"],
  });

  const savedWrite = await reopenLibrary(root, "2026-06-02T09:00:00.000Z").put(
    savedText,
    "saved",
  );
  const importedWrite = await reopenLibrary(
    root,
    "2026-06-02T09:01:00.000Z",
  ).put(importedText, "imported");
  assert.equal(savedWrite.status, "stored");
  assert.equal(importedWrite.status, "stored");

  const originalSaved = Object.freeze({ ...savedWrite.entry });
  const originalSavedSnapshot = structuredClone(savedWrite.entry);
  const originalImported = Object.freeze({ ...importedWrite.entry });

  // Remove the selected saved copy and reopen the library.
  await rm(join(root, `${originalSaved.id}.json`));
  const afterRemove = reopenLibrary(root, "2026-06-02T09:02:00.000Z");

  assert.deepEqual(await readdir(root), [`${originalImported.id}.json`]);

  const savedReconciled = await reconcileLibraryRevisionSelection(
    originalSaved,
    afterRemove,
  );
  assert.deepEqual(savedReconciled, {
    status: "alternative",
    alternative: originalImported,
  });
  assert.notEqual(savedReconciled.alternative.id, originalSaved.id);
  assert.equal(savedReconciled.alternative.origin, "imported");
  assert.equal(savedReconciled.alternative.name, originalSaved.name);
  assert.equal(savedReconciled.alternative.version, originalSaved.version);

  // The imported copy itself still resolves as unchanged under its own origin.
  const importedReconciled = await reconcileLibraryRevisionSelection(
    originalImported,
    afterRemove,
  );
  assert.deepEqual(importedReconciled, {
    status: "unchanged",
    entry: originalImported,
    differences: { text: false, version: false, origin: false },
  });

  // Comparing the preserved saved selection against the alternative shows the same delta.
  const delta = compareLibraryOriginMetadataDelta(
    originalSaved,
    savedReconciled.alternative,
  );
  assert.equal(delta.status, "different");
  assert.deepEqual(delta.ambiguousSkills, []);
  const byField = deltaByField(delta);
  assert.equal(byField.get("tasks").kind, "reordered");
  assert.deepEqual(byField.get("tasks").added, []);
  assert.deepEqual(byField.get("tasks").removed, []);
  assert.equal(byField.get("category").kind, "changed");
  assert.equal(byField.get(`${SKILL_FIELD}.found_on`).kind, "changed");
  assert.deepEqual(byField.get(`${SKILL_FIELD}.found_on`).removed, [
    "skills.sh",
  ]);
  assert.deepEqual(byField.get(`${SKILL_FIELD}.found_on`).added, [
    "registry.example",
  ]);

  assert.deepEqual(originalSaved, originalSavedSnapshot);
});

test("distinguishes pure ordering edits from category and discovery-site replacements", async (t) => {
  const root = await createTempRoot(t);

  const baselineText = renderBelt({
    category: "testing-and-quality",
    tasks: ["build a site", "check links"],
    foundOn: ["skills.sh", "catalog.example"],
  });
  const reorderedOnlyText = renderBelt({
    category: "testing-and-quality",
    tasks: ["check links", "build a site"],
    foundOn: ["catalog.example", "skills.sh"],
  });

  const savedWrite = await reopenLibrary(root, "2026-06-03T08:00:00.000Z").put(
    baselineText,
    "saved",
  );
  const importedWrite = await reopenLibrary(
    root,
    "2026-06-03T08:01:00.000Z",
  ).put(reorderedOnlyText, "imported");
  assert.equal(savedWrite.status, "stored");
  assert.equal(importedWrite.status, "stored");

  const originalSaved = Object.freeze({ ...savedWrite.entry });
  const originalSavedSnapshot = structuredClone(savedWrite.entry);

  // Rewrite saved with the reordered-only metadata and reopen.
  const updated = await reopenLibrary(
    root,
    "2026-06-03T08:02:00.000Z",
  ).replaceIfUnchanged(
    originalSaved.id,
    originalSaved.text,
    reorderedOnlyText,
    "saved",
  );
  assert.equal(updated.status, "stored");

  const reader = reopenLibrary(root, "2026-06-03T08:03:00.000Z");
  const reconciled = await reconcileLibraryRevisionSelection(
    originalSaved,
    reader,
  );
  assert.equal(reconciled.status, "revised");
  assert.equal(reconciled.entry.origin, "saved");
  assert.deepEqual(reconciled.differences, {
    text: true,
    version: false,
    origin: false,
  });

  // Ordering-only differences report kind "reordered" with no added or removed members.
  const orderDelta = compareLibraryOriginMetadataDelta(
    originalSaved,
    importedWrite.entry,
  );
  assert.equal(orderDelta.status, "different");
  assert.deepEqual(orderDelta.ambiguousSkills, []);
  assert.equal(
    orderDelta.differences.every((entry) => entry.kind === "reordered"),
    true,
  );
  const byField = deltaByField(orderDelta);
  assert.equal(byField.size, 2);
  assert.deepEqual(byField.get("tasks").added, []);
  assert.deepEqual(byField.get("tasks").removed, []);
  assert.deepEqual(byField.get(`${SKILL_FIELD}.found_on`).added, []);
  assert.deepEqual(byField.get(`${SKILL_FIELD}.found_on`).removed, []);

  assert.deepEqual(originalSaved, originalSavedSnapshot);
});
