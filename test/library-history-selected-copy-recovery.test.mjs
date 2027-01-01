import assert from "node:assert/strict";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { createLibraryCopyRevisionReturn } from "../packages/core/src/library-copy-revision-return.ts";
import { createLibraryOriginVersionHistory } from "../packages/core/src/library-origin-version-history.ts";

const NAME = "selected-copy-recovery";
const STAMP = "2026-12-30T12:00:00.000Z";

function belt(version, commit) {
  return `${JSON.stringify(
    {
      format_version: 1,
      name: NAME,
      version,
      items: [
        {
          kind: "skill",
          name: "sample-skill",
          repo: "github.com/example-org/sample-skills",
          path: "skills/sample-skill",
          commit,
        },
      ],
    },
    null,
    2,
  )}\n`;
}

const read = (text, origin) =>
  readBelt(text, origin === "saved" ? "local" : "portable");

async function fixture(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "selected-copy-recovery-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const options = { root, read, now: () => new Date(STAMP) };
  return { root, openReader: () => openBeltLibrary(options) };
}

test("keeps selected identity and last readable history through unreadable recovery", async (t) => {
  const { root, openReader } = await fixture(t);
  const firstReader = openReader();
  const savedText = belt("1.0.0", "a".repeat(40));
  const importedText = belt("1.0.0", "b".repeat(40));
  const saved = await firstReader.put(savedText, "saved");
  const imported = await firstReader.put(importedText, "imported");
  assert.equal(saved.status, "stored");
  assert.equal(imported.status, "stored");
  assert.notEqual(saved.entry.id, imported.entry.id);
  assert.equal(saved.entry.name, imported.entry.name);

  const history = createLibraryOriginVersionHistory();
  const initialHistory = history.observe(await firstReader.list());
  assert.deepEqual(initialHistory, {
    additions: [],
    removals: [],
    versionChanges: [],
    textEdits: [],
    unresolved: [],
  });
  const selected = saved.entry;
  const firstReturn = createLibraryCopyRevisionReturn(selected, firstReader);
  assert.equal((await firstReturn.observe()).selection.status, "unchanged");

  await writeFile(join(root, `${saved.entry.id}.json`), "unreadable record");
  const secondReader = openReader();
  const secondReturn = createLibraryCopyRevisionReturn(selected, secondReader);

  const revisedImportedText = belt("2.0.0", "c".repeat(40));
  const importedRevision = await secondReader.replaceIfUnchanged(
    imported.entry.id,
    importedText,
    revisedImportedText,
    "imported",
  );
  assert.equal(importedRevision.status, "stored");
  const firstInterruptedListing = await firstReader.list();
  const firstInterruptedHistory = history.observe(firstInterruptedListing);
  assert.deepEqual(firstInterruptedHistory, {
    additions: [],
    removals: [],
    versionChanges: [
      {
        id: imported.entry.id,
        origin: "imported",
        name: NAME,
        fromVersion: "1.0.0",
        toVersion: "2.0.0",
      },
    ],
    textEdits: [],
    unresolved: [saved.entry.id],
  });
  for (const tracker of [firstReturn, secondReturn]) {
    const observation = await tracker.observe();
    assert.equal(observation.selection.status, "incomplete");
    assert.equal(observation.selection.reason, "unreadable-records");
    assert.deepEqual(observation.selection.unreadable, [
      `${saved.entry.id}.json`,
    ]);
    assert.equal(observation.comparison.status, "incomplete");
    assert.equal(observation.comparison.saved.status, "unreadable");
    assert.equal(observation.comparison.imported.status, "present");
    assert.equal(observation.comparison.imported.id, imported.entry.id);
    assert.equal(observation.comparison.imported.text, revisedImportedText);
    assert.equal(tracker.selected.id, saved.entry.id);
    assert.equal(tracker.selected.origin, "saved");
  }

  const finalImportedText = belt("3.0.0", "d".repeat(40));
  const finalImportedRevision = await secondReader.replaceIfUnchanged(
    imported.entry.id,
    revisedImportedText,
    finalImportedText,
    "imported",
  );
  assert.equal(finalImportedRevision.status, "stored");
  const secondInterruptedHistory = history.observe(await secondReader.list());
  assert.deepEqual(secondInterruptedHistory, {
    additions: [],
    removals: [],
    versionChanges: [
      {
        id: imported.entry.id,
        origin: "imported",
        name: NAME,
        fromVersion: "2.0.0",
        toVersion: "3.0.0",
      },
    ],
    textEdits: [],
    unresolved: [saved.entry.id],
  });

  const restoredText = belt("1.0.0", "e".repeat(40));
  const restored = await secondReader.put(restoredText, "saved", {
    replace: true,
  });
  assert.equal(restored.status, "stored");
  assert.equal(restored.entry.id, saved.entry.id);
  assert.equal(restored.entry.version, "1.0.0");
  assert.equal(restored.entry.text, restoredText);
  assert.notEqual(restored.entry.text, selected.text);

  const reopenedReader = openReader();
  const recoveredListing = await reopenedReader.list();
  const recoveredHistory = history.observe(recoveredListing);
  assert.deepEqual(recoveredHistory, {
    additions: [],
    removals: [],
    versionChanges: [],
    textEdits: [
      {
        id: saved.entry.id,
        origin: "saved",
        name: NAME,
        version: "1.0.0",
      },
    ],
    unresolved: [],
  });
  assert.equal(
    recoveredListing.entries.find((entry) => entry.id === imported.entry.id)
      ?.text,
    finalImportedText,
  );

  for (const tracker of [firstReturn, secondReturn]) {
    const observation = await tracker.observe();
    assert.equal(observation.selection.status, "revised");
    assert.equal(observation.selection.entry.id, saved.entry.id);
    assert.equal(observation.selection.entry.origin, "saved");
    assert.equal(observation.selection.entry.text, restoredText);
    assert.deepEqual(observation.selection.differences, {
      text: true,
      version: false,
      origin: false,
    });
    assert.equal(tracker.selected.id, saved.entry.id);
    assert.equal(tracker.selected.text, savedText);
  }

  const reopenedReturn = createLibraryCopyRevisionReturn(
    selected,
    reopenedReader,
  );
  const reopenedRecovery = await reopenedReturn.observe();
  assert.equal(reopenedRecovery.selection.status, "revised");
  assert.equal(reopenedRecovery.selection.entry.id, saved.entry.id);
  assert.equal(reopenedRecovery.selection.entry.origin, "saved");
  assert.equal(reopenedRecovery.selection.entry.text, restoredText);
  assert.notEqual(reopenedRecovery.selection.entry.id, imported.entry.id);
});
