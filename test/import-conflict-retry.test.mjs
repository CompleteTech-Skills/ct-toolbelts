import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { previewImport } from "../packages/core/src/import-preview.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { storeReviewedImport } from "../packages/core/src/store-reviewed-import.ts";

const COMMIT_WINNER = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_LOSER = "abcdef0123456789abcdef0123456789abcdef01";

function makeBeltText({ name, version, skillName, commit }) {
  return [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    "items:",
    "  - kind: skill",
    `    name: ${skillName}`,
    "    repo: github.com/example/import-conflict",
    `    path: skills/${skillName}`,
    `    commit: ${commit}`,
    "",
  ].join("\n");
}

async function createTempRoot(t) {
  const created = await mkdtemp(join(tmpdir(), "import-conflict-retry-"));
  const root = await realpath(created);
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function openLibraryAt(root, timestamp = "2026-12-30T15:00:00.000Z") {
  return openBeltLibrary({
    root,
    read: (value, origin) =>
      readBelt(value, origin === "imported" ? "portable" : "local"),
    now: () => new Date(timestamp),
  });
}

function createTrackedReader(documents) {
  const readCounts = new Map();
  let fetchCalls = 0;

  return {
    readCounts,
    get fetchCalls() {
      return fetchCalls;
    },
    callsFor(path) {
      return readCounts.get(path) ?? 0;
    },
    totalReads() {
      let total = 0;
      for (const count of readCounts.values()) total += count;
      return total;
    },
    deps: {
      async openFile(path) {
        if (!Object.hasOwn(documents, path)) {
          throw new Error(`unexpected file path: ${path}`);
        }
        readCounts.set(path, (readCounts.get(path) ?? 0) + 1);
        const text = documents[path];
        return {
          isFile: true,
          chunks: (async function* () {
            yield new TextEncoder().encode(text);
          })(),
        };
      },
      async fetch() {
        fetchCalls++;
        throw new Error("unexpected fetch");
      },
    },
  };
}

test("conflict between two open previews preserves winner, supports cancel, and saves renamed re-preview from reviewed bytes", async (t) => {
  const root = await createTempRoot(t);
  const library = openLibraryAt(root);

  const winnerPath = "memory://shared-pack-winner.yaml";
  const loserPath = "memory://shared-pack-loser.yaml";
  const renamedPath = "memory://shared-pack-renamed.yaml";

  const winnerText = makeBeltText({
    name: "shared-pack",
    version: "1.0.0",
    skillName: "alpha-check",
    commit: COMMIT_WINNER,
  });
  const loserText = makeBeltText({
    name: "shared-pack",
    version: "2.0.0",
    skillName: "beta-check",
    commit: COMMIT_LOSER,
  });
  const renamedText = makeBeltText({
    name: "shared-pack-renamed",
    version: "2.0.0",
    skillName: "beta-check",
    commit: COMMIT_LOSER,
  });

  const reader = createTrackedReader({
    [winnerPath]: winnerText,
    [loserPath]: loserText,
    [renamedPath]: renamedText,
  });

  const winnerPreview = await previewImport(
    { kind: "file", path: winnerPath },
    reader.deps,
  );
  const loserPreview = await previewImport(
    { kind: "file", path: loserPath },
    reader.deps,
  );

  assert.equal(winnerPreview.status, "preview");
  assert.equal(loserPreview.status, "preview");
  assert.equal(reader.callsFor(winnerPath), 1);
  assert.equal(reader.callsFor(loserPath), 1);
  assert.equal(reader.fetchCalls, 0);

  const winnerSave = await storeReviewedImport({
    preview: winnerPreview,
    choice: "save",
    library,
  });
  assert.equal(winnerSave.status, "stored");
  if (winnerSave.status !== "stored") return;
  assert.equal(winnerSave.entry.origin, "imported");
  assert.equal(winnerSave.entry.name, "shared-pack");
  assert.equal(winnerSave.entry.version, "1.0.0");
  assert.equal(winnerSave.entry.text, winnerText);
  assert.equal(reader.callsFor(winnerPath), 1);
  assert.equal(reader.callsFor(loserPath), 1);
  assert.equal(reader.fetchCalls, 0);

  // Submit the still-open losing preview and confirm conflict reports the stored winner.
  const loserConflict = await storeReviewedImport({
    preview: loserPreview,
    choice: "save",
    library,
  });
  assert.equal(loserConflict.status, "conflict");
  if (loserConflict.status !== "conflict") return;
  assert.deepEqual(loserConflict.entry, winnerSave.entry);
  assert.equal(loserConflict.entry.version, "1.0.0");
  assert.equal(loserConflict.entry.text, winnerText);

  // Repeating the losing submission reuses the reviewed bytes without re-reading.
  const secondConflict = await storeReviewedImport({
    preview: loserPreview,
    choice: "save",
    library,
  });
  assert.equal(secondConflict.status, "conflict");
  if (secondConflict.status !== "conflict") return;
  assert.deepEqual(secondConflict.entry, winnerSave.entry);
  assert.equal(reader.callsFor(winnerPath), 1);
  assert.equal(reader.callsFor(loserPath), 1);
  assert.equal(reader.fetchCalls, 0);

  // Reopen the temporary library and confirm only the winner's exact text is stored.
  const reopenedAfterConflict = openLibraryAt(root);
  const afterConflictList = await reopenedAfterConflict.list();
  assert.equal(afterConflictList.entries.length, 1);
  assert.deepEqual(
    await reopenedAfterConflict.get(winnerSave.entry.id),
    winnerSave.entry,
  );
  assert.equal(
    (await reopenedAfterConflict.get(winnerSave.entry.id))?.text,
    winnerText,
  );

  // Cancelling the losing review makes no changes and performs no reader calls.
  const cancelled = await storeReviewedImport({
    preview: loserPreview,
    choice: "cancel",
    library: reopenedAfterConflict,
  });
  assert.equal(cancelled.status, "cancelled");
  assert.equal(reader.callsFor(winnerPath), 1);
  assert.equal(reader.callsFor(loserPath), 1);
  assert.equal(reader.fetchCalls, 0);

  const reopenedAfterCancel = openLibraryAt(root);
  const afterCancelList = await reopenedAfterCancel.list();
  assert.equal(afterCancelList.entries.length, 1);
  assert.deepEqual(
    await reopenedAfterCancel.get(winnerSave.entry.id),
    winnerSave.entry,
  );

  // Previewing a renamed document separately permits a fresh save.
  const renamedPreview = await previewImport(
    { kind: "file", path: renamedPath },
    reader.deps,
  );
  assert.equal(renamedPreview.status, "preview");
  assert.equal(reader.callsFor(renamedPath), 1);
  assert.equal(reader.totalReads(), 3);
  assert.equal(reader.fetchCalls, 0);

  const renamedSave = await storeReviewedImport({
    preview: renamedPreview,
    choice: "save",
    library: reopenedAfterCancel,
  });
  assert.equal(renamedSave.status, "stored");
  if (renamedSave.status !== "stored") return;
  assert.equal(renamedSave.entry.origin, "imported");
  assert.equal(renamedSave.entry.name, "shared-pack-renamed");
  assert.equal(renamedSave.entry.version, "2.0.0");
  assert.equal(renamedSave.entry.text, renamedText);
  assert.notEqual(renamedSave.entry.id, winnerSave.entry.id);
  assert.equal(reader.callsFor(winnerPath), 1);
  assert.equal(reader.callsFor(loserPath), 1);
  assert.equal(reader.callsFor(renamedPath), 1);
  assert.equal(reader.totalReads(), 3);
  assert.equal(reader.fetchCalls, 0);

  const reopenedFinal = openLibraryAt(root);
  const finalList = await reopenedFinal.list();
  assert.equal(finalList.entries.length, 2);
  assert.equal(
    (await reopenedFinal.get(winnerSave.entry.id))?.text,
    winnerText,
  );
  assert.equal(
    (await reopenedFinal.get(renamedSave.entry.id))?.text,
    renamedText,
  );
});

test("concurrent saves of two open previews with the same name elect one winner without re-reading", async (t) => {
  const root = await createTempRoot(t);
  const library = openLibraryAt(root);

  const pathA = "memory://race-pack-a.yaml";
  const pathB = "memory://race-pack-b.yaml";

  const textA = makeBeltText({
    name: "race-pack",
    version: "1.0.0",
    skillName: "skill-a",
    commit: COMMIT_WINNER,
  });
  const textB = makeBeltText({
    name: "race-pack",
    version: "2.0.0",
    skillName: "skill-b",
    commit: COMMIT_LOSER,
  });

  const reader = createTrackedReader({
    [pathA]: textA,
    [pathB]: textB,
  });

  const previewA = await previewImport(
    { kind: "file", path: pathA },
    reader.deps,
  );
  const previewB = await previewImport(
    { kind: "file", path: pathB },
    reader.deps,
  );

  assert.equal(previewA.status, "preview");
  assert.equal(previewB.status, "preview");
  assert.equal(reader.callsFor(pathA), 1);
  assert.equal(reader.callsFor(pathB), 1);
  assert.equal(reader.fetchCalls, 0);

  const [resultA, resultB] = await Promise.all([
    storeReviewedImport({ preview: previewA, choice: "save", library }),
    storeReviewedImport({ preview: previewB, choice: "save", library }),
  ]);

  const stored = [resultA, resultB].filter((r) => r.status === "stored");
  const conflicts = [resultA, resultB].filter((r) => r.status === "conflict");
  assert.equal(stored.length, 1);
  assert.equal(conflicts.length, 1);
  assert.deepEqual(conflicts[0].entry, stored[0].entry);

  const expectedWinnerText = resultA.status === "stored" ? textA : textB;
  assert.equal(stored[0].entry.text, expectedWinnerText);

  const reopened = openLibraryAt(root);
  const listed = await reopened.list();
  assert.equal(listed.entries.length, 1);
  assert.deepEqual(await reopened.get(stored[0].entry.id), stored[0].entry);
  assert.equal(
    (await reopened.get(stored[0].entry.id))?.text,
    expectedWinnerText,
  );

  assert.equal(reader.callsFor(pathA), 1);
  assert.equal(reader.callsFor(pathB), 1);
  assert.equal(reader.fetchCalls, 0);
});
