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
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { previewImport } from "../packages/core/src/import-preview.ts";
import { readLibrarySearchSnapshot } from "../packages/core/src/library-search-snapshot.ts";
import {
  importPreviewLibraryOverlapView,
  projectImportPreviewLibraryOverlap,
} from "../packages/picker/src/import-preview-library-overlap.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const SHARED_SKILL = {
  kind: "skill",
  name: "check-docs",
  repo: "github.com/example-org/sample-skills",
  path: "skills/check-docs",
};

const EXACT_COMMIT = "a".repeat(40);
const OTHER_COMMIT = "b".repeat(40);
const RESTORED_COMMIT = "c".repeat(40);

function makeBeltText({ name, version = "1.0.0", description, commit }) {
  return [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: "${description}"`,
    "category: documents-and-files",
    "tasks:",
    '  - "check documentation"',
    "items:",
    "  - kind: skill",
    `    name: ${SHARED_SKILL.name}`,
    `    repo: ${SHARED_SKILL.repo}`,
    `    path: ${SHARED_SKILL.path}`,
    `    commit: "${commit}"`,
    "",
  ].join("\n");
}

function libraryOptions(root, timestamp = "2026-12-30T12:00:00.000Z") {
  return {
    root,
    read: (text, origin) =>
      readBelt(text, origin === "saved" ? "local" : "portable"),
    now: () => new Date(timestamp),
  };
}

async function createTempRoot(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "library-overlap-search-recovery-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function createPreview(commit) {
  const text = JSON.stringify({
    format_version: 1,
    name: "incoming-docs-check",
    version: "1.0.0",
    description: "Check documentation before release",
    tasks: ["check documentation"],
    license: "MIT",
    category: "documents-and-files",
    items: [{ ...SHARED_SKILL, commit }],
  });
  const result = await previewImport(
    { kind: "file", path: "incoming-docs-check.json" },
    {
      async openFile() {
        return {
          isFile: true,
          chunks: (async function* () {
            yield new TextEncoder().encode(text);
          })(),
        };
      },
      fetch: () => assert.fail("unexpected fetch"),
    },
  );
  assert.equal(result.status, "preview");
  return result;
}

function matchedIds(overlap) {
  const ids = new Set();
  for (const row of overlap.rows) {
    for (const match of row.exactMatches) ids.add(match.id);
    for (const match of row.otherVersions) ids.add(match.id);
  }
  return [...ids].sort();
}

function matchOriginsById(overlap) {
  const pairs = [];
  for (const row of overlap.rows) {
    for (const match of [...row.exactMatches, ...row.otherVersions]) {
      pairs.push({ id: match.id, origin: match.origin });
    }
  }
  return pairs.sort((a, b) => a.id.localeCompare(b.id));
}

function snapshotOriginsById(snapshot) {
  return snapshot.candidates
    .map(({ source, entry }) => ({ id: entry.id, origin: source }))
    .sort((a, b) => a.id.localeCompare(b.id));
}

test("unreadable saved copy is excluded from search and overlap review until restored with a changed pin", async (t) => {
  const root = await createTempRoot(t);
  const preview = await createPreview(EXACT_COMMIT);

  const savedInitial = makeBeltText({
    name: "shared-docs-saved",
    description: "Saved copy at the exact commit",
    commit: EXACT_COMMIT,
  });
  const importedInitial = makeBeltText({
    name: "shared-docs-imported",
    description: "Imported copy at another commit",
    commit: OTHER_COMMIT,
  });

  const seed = openBeltLibrary(libraryOptions(root));
  const saved = await seed.put(savedInitial, "saved");
  const imported = await seed.put(importedInitial, "imported");
  assert.equal(saved.status, "stored");
  assert.equal(imported.status, "stored");
  assert.notEqual(saved.entry.id, imported.entry.id);

  // Confirm initial agreement before damage.
  const initialListing = await seed.list();
  assert.deepEqual(initialListing.unreadable, []);
  const initialSnapshot = await readLibrarySearchSnapshot(seed);
  const initialOverlap = projectImportPreviewLibraryOverlap(
    preview,
    initialListing.entries,
  );
  assert.deepEqual(initialSnapshot.unreadable, []);
  assert.equal(initialOverlap.unreadableCount, 0);
  assert.deepEqual(
    initialOverlap.rows[0].exactMatches.map((m) => ({
      id: m.id,
      origin: m.origin,
      pin: m.pin,
    })),
    [{ id: saved.entry.id, origin: "saved", pin: EXACT_COMMIT }],
  );
  assert.deepEqual(
    initialOverlap.rows[0].otherVersions.map((m) => ({
      id: m.id,
      origin: m.origin,
      pin: m.pin,
    })),
    [{ id: imported.entry.id, origin: "imported", pin: OTHER_COMMIT }],
  );
  assert.deepEqual(
    snapshotOriginsById(initialSnapshot),
    matchOriginsById(initialOverlap),
  );

  // Damage the saved record envelope on disk so it cannot be parsed.
  const savedPath = join(root, `${saved.entry.id}.json`);
  await writeFile(savedPath, '{"format":1,"origin":"saved","text":');

  const damagedReopen = openBeltLibrary(libraryOptions(root));
  const damagedListing = await damagedReopen.list();
  assert.deepEqual(damagedListing.unreadable, [`${saved.entry.id}.json`]);
  assert.deepEqual(
    damagedListing.entries.map((entry) => entry.id),
    [imported.entry.id],
  );
  assert.equal(await damagedReopen.get(saved.entry.id), undefined);

  const damagedSnapshot = await readLibrarySearchSnapshot(damagedReopen);
  const damagedOverlap = projectImportPreviewLibraryOverlap(
    preview,
    damagedListing.entries,
  );

  assert.deepEqual(damagedSnapshot.unreadable, [
    { kind: "library", name: `${saved.entry.id}.json` },
  ]);
  assert.equal(damagedOverlap.unreadableCount, 0);
  assert.deepEqual(
    snapshotOriginsById(damagedSnapshot),
    matchOriginsById(damagedOverlap),
  );
  assert.deepEqual(matchedIds(damagedOverlap), [imported.entry.id]);
  assert.deepEqual(damagedOverlap.rows[0].exactMatches, []);
  assert.deepEqual(
    damagedOverlap.rows[0].otherVersions.map((m) => ({
      id: m.id,
      origin: m.origin,
      name: m.name,
      version: m.version,
      pin: m.pin,
    })),
    [
      {
        id: imported.entry.id,
        origin: "imported",
        name: "shared-docs-imported",
        version: "1.0.0",
        pin: OTHER_COMMIT,
      },
    ],
  );

  const damagedViewHtml = renderNodes(
    importPreviewLibraryOverlapView(preview, damagedListing.entries).body,
  );
  assert.doesNotMatch(damagedViewHtml, /shared-docs-saved/);
  assert.match(damagedViewHtml, /shared-docs-imported/);

  // Restore the damaged saved copy with a changed commit pin.
  const savedRestored = makeBeltText({
    name: "shared-docs-saved",
    description: "Restored saved copy at a changed commit",
    commit: RESTORED_COMMIT,
  });
  const restoreWriter = openBeltLibrary(
    libraryOptions(root, "2026-12-30T13:00:00.000Z"),
  );
  const restored = await restoreWriter.put(savedRestored, "saved", {
    replace: true,
  });
  assert.equal(restored.status, "stored");
  assert.equal(restored.entry.id, saved.entry.id);
  assert.equal(restored.entry.origin, "saved");
  assert.equal(restored.entry.text, savedRestored);

  const restoredReopen = openBeltLibrary(
    libraryOptions(root, "2026-12-30T13:00:00.000Z"),
  );
  const restoredListing = await restoredReopen.list();
  assert.deepEqual(restoredListing.unreadable, []);

  const restoredSnapshot = await readLibrarySearchSnapshot(restoredReopen);
  const restoredOverlap = projectImportPreviewLibraryOverlap(
    preview,
    restoredListing.entries,
  );

  assert.deepEqual(restoredSnapshot.unreadable, []);
  assert.equal(restoredOverlap.unreadableCount, 0);
  assert.deepEqual(
    snapshotOriginsById(restoredSnapshot),
    matchOriginsById(restoredOverlap),
  );
  assert.deepEqual(restoredOverlap.rows[0].exactMatches, []);
  assert.deepEqual(
    restoredOverlap.rows[0].otherVersions
      .map((m) => ({
        id: m.id,
        origin: m.origin,
        name: m.name,
        version: m.version,
        pin: m.pin,
      }))
      .sort((a, b) => a.id.localeCompare(b.id)),
    [
      {
        id: imported.entry.id,
        origin: "imported",
        name: "shared-docs-imported",
        version: "1.0.0",
        pin: OTHER_COMMIT,
      },
      {
        id: saved.entry.id,
        origin: "saved",
        name: "shared-docs-saved",
        version: "1.0.0",
        pin: RESTORED_COMMIT,
      },
    ].sort((a, b) => a.id.localeCompare(b.id)),
  );

  // Confirm no stale exact-commit match remains under the saved library ID.
  const allMatchesForSaved = [
    ...restoredOverlap.rows[0].exactMatches,
    ...restoredOverlap.rows[0].otherVersions,
  ].filter((m) => m.id === saved.entry.id);
  assert.equal(allMatchesForSaved.length, 1);
  assert.equal(allMatchesForSaved[0].pin, RESTORED_COMMIT);
  assert.notEqual(allMatchesForSaved[0].pin, EXACT_COMMIT);

  assert.deepEqual(
    (await readdir(root)).sort(),
    [`${imported.entry.id}.json`, `${saved.entry.id}.json`].sort(),
  );
});

test("unreadable imported copy with corrupt belt text recovers into exact matches without stale pins", async (t) => {
  const root = await createTempRoot(t);
  const preview = await createPreview(EXACT_COMMIT);

  const savedText = makeBeltText({
    name: "shared-docs-saved",
    description: "Healthy saved copy",
    commit: EXACT_COMMIT,
  });
  const importedOther = makeBeltText({
    name: "shared-docs-imported",
    description: "Imported copy at another commit",
    commit: OTHER_COMMIT,
  });

  const seed = openBeltLibrary(libraryOptions(root));
  const saved = await seed.put(savedText, "saved");
  const imported = await seed.put(importedOther, "imported");
  assert.equal(saved.status, "stored");
  assert.equal(imported.status, "stored");

  // Damage the imported record's YAML belt text while keeping valid JSON framing.
  const importedPath = join(root, `${imported.entry.id}.json`);
  const record = JSON.parse(await readFile(importedPath, "utf8"));
  record.text = importedOther.replace(
    `description: "Imported copy at another commit"`,
    "description: 42",
  );
  await writeFile(importedPath, JSON.stringify(record));

  const damagedReopen = openBeltLibrary(libraryOptions(root));
  const damagedListing = await damagedReopen.list();
  assert.deepEqual(damagedListing.unreadable, [`${imported.entry.id}.json`]);
  assert.deepEqual(
    damagedListing.entries.map((entry) => entry.id),
    [saved.entry.id],
  );

  const damagedSnapshot = await readLibrarySearchSnapshot(damagedReopen);
  const damagedOverlap = projectImportPreviewLibraryOverlap(
    preview,
    damagedListing.entries,
  );
  assert.deepEqual(damagedSnapshot.unreadable, [
    { kind: "library", name: `${imported.entry.id}.json` },
  ]);
  assert.equal(damagedOverlap.unreadableCount, 0);
  assert.deepEqual(
    snapshotOriginsById(damagedSnapshot),
    matchOriginsById(damagedOverlap),
  );
  assert.deepEqual(matchedIds(damagedOverlap), [saved.entry.id]);
  assert.deepEqual(damagedOverlap.rows[0].otherVersions, []);
  assert.deepEqual(
    damagedOverlap.rows[0].exactMatches.map((m) => ({
      id: m.id,
      origin: m.origin,
      pin: m.pin,
    })),
    [{ id: saved.entry.id, origin: "saved", pin: EXACT_COMMIT }],
  );

  // Restore the imported copy with the exact commit pin.
  const importedRestored = makeBeltText({
    name: "shared-docs-imported",
    description: "Restored imported copy at the exact commit",
    commit: EXACT_COMMIT,
  });
  const restoreWriter = openBeltLibrary(
    libraryOptions(root, "2026-12-30T14:00:00.000Z"),
  );
  const restored = await restoreWriter.put(importedRestored, "imported", {
    replace: true,
  });
  assert.equal(restored.status, "stored");
  assert.equal(restored.entry.id, imported.entry.id);
  assert.equal(restored.entry.origin, "imported");

  const restoredReopen = openBeltLibrary(
    libraryOptions(root, "2026-12-30T14:00:00.000Z"),
  );
  const restoredListing = await restoredReopen.list();
  assert.deepEqual(restoredListing.unreadable, []);

  const restoredSnapshot = await readLibrarySearchSnapshot(restoredReopen);
  const restoredOverlap = projectImportPreviewLibraryOverlap(
    preview,
    restoredListing.entries,
  );

  assert.deepEqual(restoredSnapshot.unreadable, []);
  assert.equal(restoredOverlap.unreadableCount, 0);
  assert.deepEqual(
    snapshotOriginsById(restoredSnapshot),
    matchOriginsById(restoredOverlap),
  );
  assert.deepEqual(restoredOverlap.rows[0].otherVersions, []);
  assert.deepEqual(
    restoredOverlap.rows[0].exactMatches
      .map((m) => ({
        id: m.id,
        origin: m.origin,
        pin: m.pin,
      }))
      .sort((a, b) => a.id.localeCompare(b.id)),
    [
      { id: imported.entry.id, origin: "imported", pin: EXACT_COMMIT },
      { id: saved.entry.id, origin: "saved", pin: EXACT_COMMIT },
    ].sort((a, b) => a.id.localeCompare(b.id)),
  );

  const storedEnvelope = JSON.parse(await readFile(importedPath, "utf8"));
  assert.equal(storedEnvelope.origin, "imported");
  assert.equal(importedRestored.includes("origin:"), false);
  assert.deepEqual(
    (await readdir(root)).sort(),
    [`${imported.entry.id}.json`, `${saved.entry.id}.json`].sort(),
  );
});
