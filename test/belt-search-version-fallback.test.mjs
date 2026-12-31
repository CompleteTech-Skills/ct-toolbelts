import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { buildBeltList } from "../packages/core/src/belt-list.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { resolveBeltMatch } from "../packages/core/src/belt-result-resolution.ts";
import { discoverBelts } from "../packages/core/src/offline-belt-discovery.ts";
import { createPublicBeltIndex } from "../packages/core/src/public-belt-index.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";

const NOW = new Date("2026-12-31T12:00:00.000Z");
const SHARED_NAME = "fallback-kit";
const NEEDS = ["review contracts", "run checks"];

const MEMBERS = {
  savedV1: {
    name: "saved-v1-skill",
    repo: "github.com/example-org/saved-v1-skills",
    path: "skills/saved-v1",
    commit: "111111111111111111111111111111111111111a",
  },
  savedV1Partial: {
    name: "saved-partial-skill",
    repo: "github.com/example-org/saved-partial-skills",
    path: "skills/saved-partial",
    commit: "222222222222222222222222222222222222222b",
  },
  savedV1Restored: {
    name: "saved-restored-skill",
    repo: "github.com/example-org/saved-restored-skills",
    path: "skills/saved-restored",
    commit: "333333333333333333333333333333333333333c",
  },
  importedFull: {
    name: "imported-full-skill",
    repo: "github.com/example-org/imported-full-skills",
    path: "skills/imported-full",
    commit: "444444444444444444444444444444444444444d",
  },
  importedPartial: {
    name: "imported-partial-skill",
    repo: "github.com/example-org/imported-partial-skills",
    path: "skills/imported-partial",
    commit: "555555555555555555555555555555555555555e",
  },
  importedRestored: {
    name: "imported-restored-skill",
    repo: "github.com/example-org/imported-restored-skills",
    path: "skills/imported-restored",
    commit: "666666666666666666666666666666666666666f",
  },
  publicFull: {
    name: "public-full-skill",
    repo: "github.com/example-org/public-full-skills",
    path: "skills/public-full",
    commit: "77777777777777777777777777777777777777a7",
  },
};

function beltYaml({ version, tasks, member, description }) {
  return [
    "format_version: 1",
    `name: ${SHARED_NAME}`,
    `version: ${version}`,
    `description: ${description}`,
    "license: CC-BY-4.0",
    "tasks:",
    ...tasks.map((task) => `  - ${task}`),
    "category: testing-and-quality",
    "items:",
    "  - kind: skill",
    `    name: ${member.name}`,
    `    repo: ${member.repo}`,
    `    path: ${member.path}`,
    `    commit: ${member.commit}`,
    "",
  ].join("\n");
}

function memoryCache() {
  let value;
  return {
    async read() {
      return value;
    },
    async replace(next) {
      value = next;
    },
  };
}

function fixturePublicList() {
  const built = buildBeltList([
    {
      name: `${SHARED_NAME}.yaml`,
      text: beltYaml({
        version: "2.0.0",
        tasks: NEEDS,
        member: MEMBERS.publicFull,
        description: "Public fixture belt covering all required tasks.",
      }),
    },
  ]);
  assert.equal(built.ok, true);
  return built;
}

function expectedSkillItem(member) {
  return {
    kind: "skill",
    name: member.name,
    repo: member.repo,
    path: member.path,
    commit: member.commit,
  };
}

async function openTempLibrary(t) {
  const rawRoot = await mkdtemp(path.join(tmpdir(), "belt-version-fallback-"));
  const root = await realpath(rawRoot);
  t.after(() => rm(root, { recursive: true, force: true }));
  return openBeltLibrary({
    root,
    now: () => NOW,
    read: (text, origin) =>
      readBelt(text, origin === "saved" ? "local" : "portable"),
  });
}

function makeFixturePublicIndex(publicBuilt) {
  let fetches = 0;
  const publicIndex = createPublicBeltIndex({
    url: "https://example.test/belts/index.json",
    file: memoryCache(),
    now: () => NOW,
    keepMs: 60_000,
    parse: parsePublicBeltList,
    fetch: async () => {
      fetches += 1;
      return new Response(publicBuilt.text, { status: 200 });
    },
  });
  return { publicIndex, fetchCount: () => fetches };
}

function matchSummary(match) {
  return {
    source: match.candidate.source,
    name: match.candidate.entry.name,
    version: match.candidate.entry.version,
    covers: match.covers,
    matched: match.matched,
    missing: match.missing,
  };
}

test("falls back from a personal belt update to a same-name public belt and back on restore", async (t) => {
  const library = await openTempLibrary(t);
  const publicBuilt = fixturePublicList();
  const { publicIndex, fetchCount } = makeFixturePublicIndex(publicBuilt);
  const search = () => discoverBelts({ needs: NEEDS, library, publicIndex });

  const initialPut = await library.put(
    beltYaml({
      version: "1.0.0",
      tasks: NEEDS,
      member: MEMBERS.savedV1,
      description: "Saved belt covering all required tasks.",
    }),
    "saved",
  );
  assert.equal(initialPut.status, "stored");

  // Before the update: saved v1.0.0 covers all tasks and ranks ahead of public v2.0.0.
  const before = await search();
  assert.equal(before.next, "offer-belt");
  assert.equal(before.publicData.status, "download");
  assert.equal(fetchCount(), 1);
  assert.deepEqual(before.matches.map(matchSummary), [
    {
      source: "saved",
      name: SHARED_NAME,
      version: "1.0.0",
      covers: true,
      matched: NEEDS,
      missing: [],
    },
    {
      source: "public",
      name: SHARED_NAME,
      version: "2.0.0",
      covers: true,
      matched: NEEDS,
      missing: [],
    },
  ]);

  const beforeListing = await library.list();
  const resolvedBefore = resolveBeltMatch({
    match: before.matches[0],
    libraryEntries: beforeListing.entries,
    publicList: publicBuilt.list,
  });
  assert.equal(resolvedBefore.status, "resolved");
  assert.equal(resolvedBefore.source, "saved");
  assert.equal(resolvedBefore.version, "1.0.0");
  assert.deepEqual(resolvedBefore.belt.items, [
    expectedSkillItem(MEMBERS.savedV1),
  ]);

  // Update personal belt to v1.1.0, removing "run checks".
  const partialPut = await library.put(
    beltYaml({
      version: "1.1.0",
      tasks: ["review contracts"],
      member: MEMBERS.savedV1Partial,
      description: "Updated saved belt missing a required task.",
    }),
    "saved",
    { replace: true },
  );
  assert.equal(partialPut.status, "stored");

  // After the update: public v2.0.0 covers all tasks and is selected ahead of saved v1.1.0.
  const afterUpdate = await search();
  assert.equal(afterUpdate.next, "offer-belt");
  assert.equal(afterUpdate.publicData.status, "saved");
  assert.equal(fetchCount(), 1);
  assert.deepEqual(afterUpdate.matches.map(matchSummary), [
    {
      source: "public",
      name: SHARED_NAME,
      version: "2.0.0",
      covers: true,
      matched: NEEDS,
      missing: [],
    },
    {
      source: "saved",
      name: SHARED_NAME,
      version: "1.1.0",
      covers: false,
      matched: ["review contracts"],
      missing: ["run checks"],
    },
  ]);

  const afterUpdateListing = await library.list();

  // Choosing the public result resolves its own members, never the same-name local partial.
  const resolvedPublic = resolveBeltMatch({
    match: afterUpdate.matches[0],
    libraryEntries: afterUpdateListing.entries,
    publicList: publicBuilt.list,
  });
  assert.equal(resolvedPublic.status, "resolved");
  assert.equal(resolvedPublic.source, "public");
  assert.equal(resolvedPublic.version, "2.0.0");
  assert.deepEqual(resolvedPublic.belt.items, [
    expectedSkillItem(MEMBERS.publicFull),
  ]);
  assert.notEqual(
    resolvedPublic.belt.items[0].commit,
    MEMBERS.savedV1Partial.commit,
  );

  // The saved partial still resolves independently with its updated version and member.
  const resolvedSavedPartial = resolveBeltMatch({
    match: afterUpdate.matches[1],
    libraryEntries: afterUpdateListing.entries,
    publicList: publicBuilt.list,
  });
  assert.equal(resolvedSavedPartial.status, "resolved");
  assert.equal(resolvedSavedPartial.source, "saved");
  assert.equal(resolvedSavedPartial.version, "1.1.0");
  assert.deepEqual(resolvedSavedPartial.belt.items, [
    expectedSkillItem(MEMBERS.savedV1Partial),
  ]);

  // A stale pre-update saved match requires refresh instead of silently resolving v1.1.0.
  const staleSaved = resolveBeltMatch({
    match: before.matches[0],
    libraryEntries: afterUpdateListing.entries,
    publicList: publicBuilt.list,
  });
  assert.equal(staleSaved.status, "refresh-required");
  assert.equal(staleSaved.refreshRequired, true);
  assert.equal(staleSaved.reason, "changed");

  // Restore the removed task in saved v1.2.0.
  const restoredPut = await library.put(
    beltYaml({
      version: "1.2.0",
      tasks: NEEDS,
      member: MEMBERS.savedV1Restored,
      description: "Restored saved belt covering all required tasks again.",
    }),
    "saved",
    { replace: true },
  );
  assert.equal(restoredPut.status, "stored");

  // After restoring: saved v1.2.0 regains the top slot ahead of public v2.0.0.
  const afterRestore = await search();
  assert.equal(afterRestore.next, "offer-belt");
  assert.equal(afterRestore.publicData.status, "saved");
  assert.equal(fetchCount(), 1);
  assert.deepEqual(afterRestore.matches.map(matchSummary), [
    {
      source: "saved",
      name: SHARED_NAME,
      version: "1.2.0",
      covers: true,
      matched: NEEDS,
      missing: [],
    },
    {
      source: "public",
      name: SHARED_NAME,
      version: "2.0.0",
      covers: true,
      matched: NEEDS,
      missing: [],
    },
  ]);

  const afterRestoreListing = await library.list();
  const resolvedRestored = resolveBeltMatch({
    match: afterRestore.matches[0],
    libraryEntries: afterRestoreListing.entries,
    publicList: publicBuilt.list,
  });
  assert.equal(resolvedRestored.status, "resolved");
  assert.equal(resolvedRestored.source, "saved");
  assert.equal(resolvedRestored.version, "1.2.0");
  assert.deepEqual(resolvedRestored.belt.items, [
    expectedSkillItem(MEMBERS.savedV1Restored),
  ]);
});

test("uses an imported full match as intermediate fallback before same-name public belt", async (t) => {
  const library = await openTempLibrary(t);
  const publicBuilt = fixturePublicList();
  const { publicIndex, fetchCount } = makeFixturePublicIndex(publicBuilt);
  const search = () => discoverBelts({ needs: NEEDS, library, publicIndex });

  const savedInit = await library.put(
    beltYaml({
      version: "1.0.0",
      tasks: NEEDS,
      member: MEMBERS.savedV1,
      description: "Saved belt covering all required tasks.",
    }),
    "saved",
  );
  assert.equal(savedInit.status, "stored");

  const importedInit = await library.put(
    beltYaml({
      version: "1.5.0",
      tasks: NEEDS,
      member: MEMBERS.importedFull,
      description: "Imported belt covering all required tasks.",
    }),
    "imported",
  );
  assert.equal(importedInit.status, "stored");

  // Stage 1: all three cover the job; order is saved -> imported -> public.
  const stage1 = await search();
  assert.equal(stage1.next, "offer-belt");
  assert.equal(stage1.publicData.status, "download");
  assert.equal(fetchCount(), 1);
  assert.deepEqual(stage1.matches.map(matchSummary), [
    {
      source: "saved",
      name: SHARED_NAME,
      version: "1.0.0",
      covers: true,
      matched: NEEDS,
      missing: [],
    },
    {
      source: "imported",
      name: SHARED_NAME,
      version: "1.5.0",
      covers: true,
      matched: NEEDS,
      missing: [],
    },
    {
      source: "public",
      name: SHARED_NAME,
      version: "2.0.0",
      covers: true,
      matched: NEEDS,
      missing: [],
    },
  ]);

  // Stage 2: saved drops "run checks"; imported v1.5.0 becomes the selected fallback.
  const savedPartial = await library.put(
    beltYaml({
      version: "1.1.0",
      tasks: ["review contracts"],
      member: MEMBERS.savedV1Partial,
      description: "Updated saved belt missing a required task.",
    }),
    "saved",
    { replace: true },
  );
  assert.equal(savedPartial.status, "stored");

  const stage2 = await search();
  assert.equal(stage2.next, "offer-belt");
  assert.equal(stage2.publicData.status, "saved");
  assert.equal(fetchCount(), 1);
  assert.deepEqual(stage2.matches.map(matchSummary), [
    {
      source: "imported",
      name: SHARED_NAME,
      version: "1.5.0",
      covers: true,
      matched: NEEDS,
      missing: [],
    },
    {
      source: "public",
      name: SHARED_NAME,
      version: "2.0.0",
      covers: true,
      matched: NEEDS,
      missing: [],
    },
    {
      source: "saved",
      name: SHARED_NAME,
      version: "1.1.0",
      covers: false,
      matched: ["review contracts"],
      missing: ["run checks"],
    },
  ]);

  const stage2Listing = await library.list();
  const resolvedStage2Imported = resolveBeltMatch({
    match: stage2.matches[0],
    libraryEntries: stage2Listing.entries,
    publicList: publicBuilt.list,
  });
  assert.equal(resolvedStage2Imported.status, "resolved");
  assert.equal(resolvedStage2Imported.source, "imported");
  assert.equal(resolvedStage2Imported.version, "1.5.0");
  assert.deepEqual(resolvedStage2Imported.belt.items, [
    expectedSkillItem(MEMBERS.importedFull),
  ]);

  const resolvedStage2Public = resolveBeltMatch({
    match: stage2.matches[1],
    libraryEntries: stage2Listing.entries,
    publicList: publicBuilt.list,
  });
  assert.equal(resolvedStage2Public.status, "resolved");
  assert.equal(resolvedStage2Public.source, "public");
  assert.equal(resolvedStage2Public.version, "2.0.0");
  assert.deepEqual(resolvedStage2Public.belt.items, [
    expectedSkillItem(MEMBERS.publicFull),
  ]);

  // Stage 3: imported also drops "run checks"; public v2.0.0 becomes the selected match.
  const importedPartial = await library.put(
    beltYaml({
      version: "1.6.0",
      tasks: ["review contracts"],
      member: MEMBERS.importedPartial,
      description: "Updated imported belt missing a required task.",
    }),
    "imported",
    { replace: true },
  );
  assert.equal(importedPartial.status, "stored");

  const stage3 = await search();
  assert.equal(stage3.next, "offer-belt");
  assert.equal(stage3.publicData.status, "saved");
  assert.equal(fetchCount(), 1);
  assert.deepEqual(stage3.matches.map(matchSummary), [
    {
      source: "public",
      name: SHARED_NAME,
      version: "2.0.0",
      covers: true,
      matched: NEEDS,
      missing: [],
    },
    {
      source: "saved",
      name: SHARED_NAME,
      version: "1.1.0",
      covers: false,
      matched: ["review contracts"],
      missing: ["run checks"],
    },
    {
      source: "imported",
      name: SHARED_NAME,
      version: "1.6.0",
      covers: false,
      matched: ["review contracts"],
      missing: ["run checks"],
    },
  ]);

  const stage3Listing = await library.list();
  const resolvedStage3Public = resolveBeltMatch({
    match: stage3.matches[0],
    libraryEntries: stage3Listing.entries,
    publicList: publicBuilt.list,
  });
  assert.equal(resolvedStage3Public.status, "resolved");
  assert.equal(resolvedStage3Public.source, "public");
  assert.equal(resolvedStage3Public.version, "2.0.0");
  assert.deepEqual(resolvedStage3Public.belt.items, [
    expectedSkillItem(MEMBERS.publicFull),
  ]);
  assert.notEqual(
    resolvedStage3Public.belt.items[0].commit,
    MEMBERS.savedV1Partial.commit,
  );
  assert.notEqual(
    resolvedStage3Public.belt.items[0].commit,
    MEMBERS.importedPartial.commit,
  );

  // Stage 4: restoring saved returns saved to the top ahead of public and partial imported.
  const savedRestored = await library.put(
    beltYaml({
      version: "1.2.0",
      tasks: NEEDS,
      member: MEMBERS.savedV1Restored,
      description: "Restored saved belt covering all required tasks.",
    }),
    "saved",
    { replace: true },
  );
  assert.equal(savedRestored.status, "stored");

  const stage4 = await search();
  assert.equal(stage4.next, "offer-belt");
  assert.equal(stage4.publicData.status, "saved");
  assert.equal(fetchCount(), 1);
  assert.deepEqual(stage4.matches.map(matchSummary), [
    {
      source: "saved",
      name: SHARED_NAME,
      version: "1.2.0",
      covers: true,
      matched: NEEDS,
      missing: [],
    },
    {
      source: "public",
      name: SHARED_NAME,
      version: "2.0.0",
      covers: true,
      matched: NEEDS,
      missing: [],
    },
    {
      source: "imported",
      name: SHARED_NAME,
      version: "1.6.0",
      covers: false,
      matched: ["review contracts"],
      missing: ["run checks"],
    },
  ]);

  const stage4Listing = await library.list();
  const resolvedStage4Saved = resolveBeltMatch({
    match: stage4.matches[0],
    libraryEntries: stage4Listing.entries,
    publicList: publicBuilt.list,
  });
  assert.equal(resolvedStage4Saved.status, "resolved");
  assert.equal(resolvedStage4Saved.source, "saved");
  assert.equal(resolvedStage4Saved.version, "1.2.0");
  assert.deepEqual(resolvedStage4Saved.belt.items, [
    expectedSkillItem(MEMBERS.savedV1Restored),
  ]);

  // Stage 5: restoring imported puts it back between saved and public.
  const importedRestored = await library.put(
    beltYaml({
      version: "1.7.0",
      tasks: NEEDS,
      member: MEMBERS.importedRestored,
      description: "Restored imported belt covering all required tasks.",
    }),
    "imported",
    { replace: true },
  );
  assert.equal(importedRestored.status, "stored");

  const stage5 = await search();
  assert.equal(stage5.next, "offer-belt");
  assert.equal(stage5.publicData.status, "saved");
  assert.equal(fetchCount(), 1);
  assert.deepEqual(stage5.matches.map(matchSummary), [
    {
      source: "saved",
      name: SHARED_NAME,
      version: "1.2.0",
      covers: true,
      matched: NEEDS,
      missing: [],
    },
    {
      source: "imported",
      name: SHARED_NAME,
      version: "1.7.0",
      covers: true,
      matched: NEEDS,
      missing: [],
    },
    {
      source: "public",
      name: SHARED_NAME,
      version: "2.0.0",
      covers: true,
      matched: NEEDS,
      missing: [],
    },
  ]);

  const stage5Listing = await library.list();
  const resolvedStage5Imported = resolveBeltMatch({
    match: stage5.matches[1],
    libraryEntries: stage5Listing.entries,
    publicList: publicBuilt.list,
  });
  assert.equal(resolvedStage5Imported.status, "resolved");
  assert.equal(resolvedStage5Imported.source, "imported");
  assert.equal(resolvedStage5Imported.version, "1.7.0");
  assert.deepEqual(resolvedStage5Imported.belt.items, [
    expectedSkillItem(MEMBERS.importedRestored),
  ]);
});
