import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { compareLibraryOriginMetadataDelta } from "../packages/core/src/library-origin-metadata-delta.ts";

const BELT_NAME = "discovery-order-belt";
const VERSION = "1.0.0";
const REPO = "github.com/example-org/example-skills";
const ALPHA_PATH = "skills/alpha";
const BETA_PATH = "skills/beta";
const ALPHA_COMMIT = "0123456789abcdef0123456789abcdef01234567";
const BETA_COMMIT = "89abcdef0123456789abcdef0123456789abcdef";

const ALPHA_KEY = JSON.stringify([REPO, ALPHA_PATH, ALPHA_COMMIT]);
const BETA_KEY = JSON.stringify([REPO, BETA_PATH, BETA_COMMIT]);
const COMBINED_SITES = [
  "alpha.example",
  "beta.example",
  "delta.example",
  "gamma.example",
];

function readByOrigin(text, origin) {
  return readBelt(text, origin === "saved" ? "local" : "portable");
}

function makeBeltText({ alphaFoundOn, betaFoundOn, eol = "\n" }) {
  const lines = [
    "format_version: 1",
    `name: ${BELT_NAME}`,
    `version: ${VERSION}`,
    'description: "Synthetic belt for discovery order checks"',
    "items:",
    "  - kind: skill",
    "    name: alpha-skill",
    `    repo: ${REPO}`,
    `    path: ${ALPHA_PATH}`,
    `    commit: ${ALPHA_COMMIT}`,
    "    found_on:",
    ...alphaFoundOn.map((site) => `      - ${site}`),
    "  - kind: skill",
    "    name: beta-skill",
    `    repo: ${REPO}`,
    `    path: ${BETA_PATH}`,
    `    commit: ${BETA_COMMIT}`,
    "    found_on:",
    ...betaFoundOn.map((site) => `      - ${site}`),
    "",
  ];
  return lines.join(eol);
}

function open(root, now) {
  return openBeltLibrary({ root, read: readByOrigin, now: () => now });
}

async function makeRoot(t) {
  const root = await realpath(
    await mkdtemp(join(await realpath(tmpdir()), "lib-origin-order-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function parsedSkillsByKey(entry) {
  const parsed = readByOrigin(entry.text, entry.origin);
  assert.equal(parsed.ok, true);
  const byKey = new Map();
  for (const item of parsed.belt.items) {
    assert.equal(item.kind, "skill");
    const key = JSON.stringify([item.repo, item.path, item.commit]);
    byKey.set(key, item);
  }
  return byKey;
}

function combinedSiteSet(entry) {
  const sites = new Set();
  for (const item of parsedSkillsByKey(entry).values()) {
    for (const site of item.found_on ?? []) {
      sites.add(site);
    }
  }
  return [...sites].sort();
}

function deltaByField(result) {
  return new Map(result.differences.map((entry) => [entry.field, entry]));
}

function assertPublicReads(library, expectedSaved, expectedImported) {
  return Promise.all([
    library.get(expectedSaved.id),
    library.get(expectedImported.id),
    library.readOrThrow(expectedSaved.id),
    library.readOrThrow(expectedImported.id),
    library.list(),
    library.listDetailed(),
  ]).then(
    ([
      savedGet,
      importedGet,
      savedRead,
      importedRead,
      listing,
      detailedListing,
    ]) => {
      assert.deepEqual(savedGet, expectedSaved);
      assert.deepEqual(importedGet, expectedImported);
      assert.deepEqual(savedRead, expectedSaved);
      assert.deepEqual(importedRead, expectedImported);
      assert.deepEqual(listing.unreadable, []);
      assert.equal(listing.entries.length, 2);
      const listedById = new Map(listing.entries.map((e) => [e.id, e]));
      assert.deepEqual(listedById.get(expectedSaved.id), expectedSaved);
      assert.deepEqual(listedById.get(expectedImported.id), expectedImported);
      assert.deepEqual(detailedListing.unreadable, []);
      assert.deepEqual(detailedListing.rejected, []);
      assert.equal(detailedListing.entries.length, 2);
      const detailedById = new Map(
        detailedListing.entries.map((e) => [e.id, e]),
      );
      for (const expected of [expectedSaved, expectedImported]) {
        const { text: _text, ...summary } = expected;
        assert.deepEqual(detailedById.get(expected.id), summary);
      }
    },
  );
}

test("distinguishes discovery order from membership when stale replacements compete in one origin", async (t) => {
  const root = await makeRoot(t);
  const importedText = makeBeltText({
    alphaFoundOn: ["beta.example", "alpha.example"],
    betaFoundOn: ["delta.example", "gamma.example"],
  });
  const savedInitialText = makeBeltText({
    alphaFoundOn: ["alpha.example", "beta.example"],
    betaFoundOn: ["gamma.example", "delta.example"],
  });
  const savedReorderedText = makeBeltText({
    alphaFoundOn: ["beta.example", "alpha.example"],
    betaFoundOn: ["gamma.example", "delta.example"],
  });
  const savedMovedText = makeBeltText({
    alphaFoundOn: ["alpha.example"],
    betaFoundOn: ["gamma.example", "delta.example", "beta.example"],
  });

  const t0 = new Date("2026-12-31T10:00:00.000Z");
  const initialWriter = open(root, t0);
  const savedPut = await initialWriter.put(savedInitialText, "saved");
  const importedPut = await initialWriter.put(importedText, "imported");
  assert.equal(savedPut.status, "stored");
  assert.equal(importedPut.status, "stored");
  assert.equal(savedPut.entry.name, importedPut.entry.name);
  assert.equal(savedPut.entry.version, importedPut.entry.version);
  assert.notEqual(savedPut.entry.id, importedPut.entry.id);

  const importedPath = join(root, `${importedPut.entry.id}.json`);
  const importedBytes = await readFile(importedPath);
  const savedId = savedPut.entry.id;

  // Step 0: Initial state has identical per-folder membership with different orderings.
  const reopen0 = open(root, t0);
  await assertPublicReads(reopen0, savedPut.entry, importedPut.entry);
  assert.deepEqual(combinedSiteSet(savedPut.entry), COMBINED_SITES);
  assert.deepEqual(combinedSiteSet(importedPut.entry), COMBINED_SITES);
  const initialDelta = compareLibraryOriginMetadataDelta(
    savedPut.entry,
    importedPut.entry,
  );
  assert.equal(initialDelta.status, "different");
  assert.deepEqual(initialDelta.ambiguousSkills, []);
  const initialFields = deltaByField(initialDelta);
  assert.equal(initialFields.size, 2);
  assert.deepEqual(initialFields.get(`skills[${ALPHA_KEY}].found_on`), {
    field: `skills[${ALPHA_KEY}].found_on`,
    kind: "reordered",
    savedPresent: true,
    importedPresent: true,
    saved: ["alpha.example", "beta.example"],
    imported: ["beta.example", "alpha.example"],
    added: [],
    removed: [],
  });
  assert.deepEqual(initialFields.get(`skills[${BETA_KEY}].found_on`), {
    field: `skills[${BETA_KEY}].found_on`,
    kind: "reordered",
    savedPresent: true,
    importedPresent: true,
    saved: ["gamma.example", "delta.example"],
    imported: ["delta.example", "gamma.example"],
    added: [],
    removed: [],
  });

  // Step 1: Order-only replacement in saved origin.
  const t1 = new Date("2026-12-31T11:00:00.000Z");
  const reorderResult = await open(root, t1).replaceIfUnchanged(
    savedId,
    savedInitialText,
    savedReorderedText,
    "saved",
  );
  assert.equal(reorderResult.status, "stored");
  assert.equal(reorderResult.entry.id, savedId);
  assert.equal(reorderResult.entry.origin, "saved");
  assert.equal(reorderResult.entry.text, savedReorderedText);

  const reopen1 = open(root, t1);
  await assertPublicReads(reopen1, reorderResult.entry, importedPut.entry);
  assert.deepEqual(await readFile(importedPath), importedBytes);
  assert.deepEqual(combinedSiteSet(reorderResult.entry), COMBINED_SITES);
  assert.deepEqual(
    parsedSkillsByKey(reorderResult.entry).get(ALPHA_KEY).found_on,
    ["beta.example", "alpha.example"],
  );
  assert.deepEqual(
    parsedSkillsByKey(reorderResult.entry).get(BETA_KEY).found_on,
    ["gamma.example", "delta.example"],
  );

  const afterReorderDelta = compareLibraryOriginMetadataDelta(
    reorderResult.entry,
    importedPut.entry,
  );
  assert.equal(afterReorderDelta.status, "different");
  assert.deepEqual(afterReorderDelta.ambiguousSkills, []);
  const afterReorderFields = deltaByField(afterReorderDelta);
  assert.equal(afterReorderFields.size, 1);
  assert.deepEqual(afterReorderFields.get(`skills[${BETA_KEY}].found_on`), {
    field: `skills[${BETA_KEY}].found_on`,
    kind: "reordered",
    savedPresent: true,
    importedPresent: true,
    saved: ["gamma.example", "delta.example"],
    imported: ["delta.example", "gamma.example"],
    added: [],
    removed: [],
  });

  // Step 2: Stale replacement using pre-reorder text is refused even though sites are unchanged.
  const t2 = new Date("2026-12-31T12:00:00.000Z");
  const staleAfterReorder = await open(root, t2).replaceIfUnchanged(
    savedId,
    savedInitialText,
    savedMovedText,
    "saved",
  );
  assert.deepEqual(staleAfterReorder, { status: "changed" });

  const reopen2 = open(root, t2);
  await assertPublicReads(reopen2, reorderResult.entry, importedPut.entry);
  assert.deepEqual(await readFile(importedPath), importedBytes);

  // Step 3: Current edit moves beta.example from alpha to beta while combined sites stay fixed.
  const t3 = new Date("2026-12-31T13:00:00.000Z");
  const moveResult = await open(root, t3).replaceIfUnchanged(
    savedId,
    savedReorderedText,
    savedMovedText,
    "saved",
  );
  assert.equal(moveResult.status, "stored");
  assert.equal(moveResult.entry.id, savedId);
  assert.equal(moveResult.entry.origin, "saved");
  assert.equal(moveResult.entry.text, savedMovedText);

  const reopen3 = open(root, t3);
  await assertPublicReads(reopen3, moveResult.entry, importedPut.entry);
  assert.deepEqual(await readFile(importedPath), importedBytes);
  assert.deepEqual(combinedSiteSet(moveResult.entry), COMBINED_SITES);
  assert.deepEqual(
    parsedSkillsByKey(moveResult.entry).get(ALPHA_KEY).found_on,
    ["alpha.example"],
  );
  assert.deepEqual(parsedSkillsByKey(moveResult.entry).get(BETA_KEY).found_on, [
    "gamma.example",
    "delta.example",
    "beta.example",
  ]);

  const afterMoveDelta = compareLibraryOriginMetadataDelta(
    moveResult.entry,
    importedPut.entry,
  );
  assert.equal(afterMoveDelta.status, "different");
  assert.deepEqual(afterMoveDelta.ambiguousSkills, []);
  const afterMoveFields = deltaByField(afterMoveDelta);
  assert.equal(afterMoveFields.size, 2);
  assert.deepEqual(afterMoveFields.get(`skills[${ALPHA_KEY}].found_on`), {
    field: `skills[${ALPHA_KEY}].found_on`,
    kind: "changed",
    savedPresent: true,
    importedPresent: true,
    saved: ["alpha.example"],
    imported: ["beta.example", "alpha.example"],
    added: ["beta.example"],
    removed: [],
  });
  assert.deepEqual(afterMoveFields.get(`skills[${BETA_KEY}].found_on`), {
    field: `skills[${BETA_KEY}].found_on`,
    kind: "changed",
    savedPresent: true,
    importedPresent: true,
    saved: ["gamma.example", "delta.example", "beta.example"],
    imported: ["delta.example", "gamma.example"],
    added: [],
    removed: ["beta.example"],
  });

  // Step 4: Stale edit with pre-reorder text is still refused after the folder move.
  const t4 = new Date("2026-12-31T14:00:00.000Z");
  const staleAfterMove = await open(root, t4).replaceIfUnchanged(
    savedId,
    savedInitialText,
    savedReorderedText,
    "saved",
  );
  assert.deepEqual(staleAfterMove, { status: "changed" });

  const reopen4 = open(root, t4);
  await assertPublicReads(reopen4, moveResult.entry, importedPut.entry);
  assert.deepEqual(await readFile(importedPath), importedBytes);

  // Step 5: Restore the original order using the current text.
  const t5 = new Date("2026-12-31T15:00:00.000Z");
  const restoreResult = await open(root, t5).replaceIfUnchanged(
    savedId,
    savedMovedText,
    savedInitialText,
    "saved",
  );
  assert.equal(restoreResult.status, "stored");
  assert.equal(restoreResult.entry.id, savedId);
  assert.equal(restoreResult.entry.origin, "saved");
  assert.equal(restoreResult.entry.text, savedInitialText);

  const reopen5 = open(root, t5);
  await assertPublicReads(reopen5, restoreResult.entry, importedPut.entry);
  assert.deepEqual(await readFile(importedPath), importedBytes);
  assert.deepEqual(combinedSiteSet(restoreResult.entry), COMBINED_SITES);
  assert.deepEqual(
    parsedSkillsByKey(restoreResult.entry).get(ALPHA_KEY).found_on,
    ["alpha.example", "beta.example"],
  );
  assert.deepEqual(
    parsedSkillsByKey(restoreResult.entry).get(BETA_KEY).found_on,
    ["gamma.example", "delta.example"],
  );

  const restoredDelta = compareLibraryOriginMetadataDelta(
    restoreResult.entry,
    importedPut.entry,
  );
  assert.equal(restoredDelta.status, "different");
  assert.deepEqual(restoredDelta.ambiguousSkills, []);
  const restoredFields = deltaByField(restoredDelta);
  assert.equal(restoredFields.size, 2);
  assert.deepEqual(restoredFields.get(`skills[${ALPHA_KEY}].found_on`), {
    field: `skills[${ALPHA_KEY}].found_on`,
    kind: "reordered",
    savedPresent: true,
    importedPresent: true,
    saved: ["alpha.example", "beta.example"],
    imported: ["beta.example", "alpha.example"],
    added: [],
    removed: [],
  });
  assert.deepEqual(restoredFields.get(`skills[${BETA_KEY}].found_on`), {
    field: `skills[${BETA_KEY}].found_on`,
    kind: "reordered",
    savedPresent: true,
    importedPresent: true,
    saved: ["gamma.example", "delta.example"],
    imported: ["delta.example", "gamma.example"],
    added: [],
    removed: [],
  });
});
