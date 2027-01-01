import assert from "node:assert/strict";
import test from "node:test";
import { CrossPageListings } from "../packages/core/src/cross-page-listings.ts";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { resolveMergedSkillOrigin } from "../packages/core/src/merged-skill-origin.ts";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";
import { continueSourcePages } from "../packages/core/src/source-page-continuation.ts";

const REPO = "github.com/example-org/seam-skills";
const ALT_REPO = "github.com/example-org/seam-extra";

function makeListing(source, name, repo, path, extra = {}) {
  const urlPath = path === "." ? "root" : path;
  return {
    source,
    name,
    listingUrl: `https://${source}.example/${urlPath}/${name}`,
    repo,
    path,
    scores: [],
    ...extra,
  };
}

function uniqueByListingUrl(listings) {
  const seen = new Set();
  const out = [];
  for (const item of listings) {
    if (seen.has(item.listingUrl)) continue;
    seen.add(item.listingUrl);
    out.push(item);
  }
  return out;
}

function projectGroup(group) {
  return {
    name: group.name,
    origin: group.origin,
    foundOn: group.foundOn,
    selectableOrigin: resolveMergedSkillOrigin(group),
    distinctListingUrls: [
      ...new Set(group.listings.map((entry) => entry.listingUrl)),
    ].sort(),
  };
}

function buildSourceData() {
  // Primary source repeats the last three records across page seams and has a
  // completely repeated middle page before a final page with one new entry.
  const alphaCatalog = {
    skillA: makeListing("alpha", "alpha-tool", REPO, "skills/alpha-tool"),
    skillB: makeListing("alpha", "beta-tool", REPO, "skills/beta-tool"),
    skillC: makeListing("alpha", "gamma-tool", REPO, "skills/gamma-tool"),
    sharedOne: makeListing(
      "alpha",
      "shared-name",
      REPO,
      "skills/folder-one/shared-name",
    ),
    sharedTwo: makeListing(
      "alpha",
      "shared-name",
      REPO,
      "skills/folder-two/shared-name",
    ),
    skillD: makeListing("alpha", "delta-tool", REPO, "skills/delta-tool"),
    finalEntry: makeListing(
      "alpha",
      "final-entry",
      ALT_REPO,
      "skills/final-entry",
    ),
  };

  // Second source reports the overlapping skills in reverse order, with its own
  // overlapping seam and a different repository casing to verify canonicalization.
  const betaRepo = "github.com/Example-Org/Seam-Skills";
  const betaAltRepo = "github.com/Example-Org/Seam-Extra";
  const betaCatalog = {
    finalEntry: makeListing(
      "beta",
      "final-entry",
      betaAltRepo,
      "skills/final-entry",
    ),
    skillD: makeListing("beta", "delta-tool", betaRepo, "skills/delta-tool"),
    sharedTwo: makeListing(
      "beta",
      "shared-name",
      betaRepo,
      "skills/folder-two/shared-name",
    ),
    sharedOne: makeListing(
      "beta",
      "shared-name",
      betaRepo,
      "skills/folder-one/shared-name",
    ),
    skillC: makeListing("beta", "gamma-tool", betaRepo, "skills/gamma-tool"),
    skillB: makeListing("beta", "beta-tool", betaRepo, "skills/beta-tool"),
    skillA: makeListing("beta", "alpha-tool", betaRepo, "skills/alpha-tool"),
  };

  const pagesBySource = {
    alpha: [
      {
        results: [
          alphaCatalog.skillA,
          alphaCatalog.skillB,
          alphaCatalog.skillC,
          alphaCatalog.sharedOne,
        ],
        more: true,
      },
      // Repeats last 3 records from page 1 and adds two new entries.
      {
        results: [
          alphaCatalog.skillB,
          alphaCatalog.skillC,
          alphaCatalog.sharedOne,
          alphaCatalog.sharedTwo,
          alphaCatalog.skillD,
        ],
        more: true,
      },
      // Completely repeated middle page (same records as page 2).
      {
        results: [
          alphaCatalog.skillB,
          alphaCatalog.skillC,
          alphaCatalog.sharedOne,
          alphaCatalog.sharedTwo,
          alphaCatalog.skillD,
        ],
        more: true,
      },
      // Repeats seam records and appends the final new entry.
      {
        results: [
          alphaCatalog.sharedOne,
          alphaCatalog.sharedTwo,
          alphaCatalog.skillD,
          alphaCatalog.finalEntry,
        ],
        more: false,
      },
    ],
    beta: [
      {
        results: [
          betaCatalog.finalEntry,
          betaCatalog.skillD,
          betaCatalog.sharedTwo,
          betaCatalog.sharedOne,
        ],
        more: true,
      },
      // Repeats seam records in reverse order before the remaining skills.
      {
        results: [
          betaCatalog.sharedTwo,
          betaCatalog.sharedOne,
          betaCatalog.skillC,
          betaCatalog.skillB,
          betaCatalog.skillA,
        ],
        more: true,
      },
      // Completely repeated page for the second source as well.
      {
        results: [
          betaCatalog.sharedTwo,
          betaCatalog.sharedOne,
          betaCatalog.skillC,
          betaCatalog.skillB,
          betaCatalog.skillA,
        ],
        more: false,
      },
      {
        results: [],
        more: false,
      },
    ],
  };

  const distinctListings = [
    ...Object.values(alphaCatalog),
    ...Object.values(betaCatalog),
  ];

  return { alphaCatalog, betaCatalog, pagesBySource, distinctListings };
}

function makeInMemorySources(pagesBySource, order) {
  return order.map((source) => ({
    source,
    async search(input) {
      const page = pagesBySource[source][input.page - 1];
      assert.ok(page, `unexpected ${source} page ${input.page}`);
      return {
        ok: true,
        results: page.results.map((item) => structuredClone(item)),
        more: page.more,
      };
    },
  }));
}

async function runContinuation(pagesBySource, order) {
  const sources = makeInMemorySources(pagesBySource, order);
  const input = { text: "seam", page: 1 };
  const initial = await searchAllSources(sources, input, { timeLimitMs: 100 });
  let state = {
    ...initial,
    progress: initial.found.map((entry) => ({ page: 1, ...entry })),
  };
  const accumulator = new CrossPageListings();
  const snapshots = [accumulator.add(state)];

  while (state.progress.some((entry) => entry.more)) {
    state = await continueSourcePages(sources, input, state, {
      timeLimitMs: 100,
    });
    snapshots.push(accumulator.add(state));
  }

  return { state, snapshots };
}

test("raw overlapping cumulative pages preserve source credit, separation, origins, and order independence", async () => {
  const { pagesBySource, distinctListings } = buildSourceData();
  const singlePass = mergeListings(distinctListings);
  assert.equal(singlePass.length, 7);

  const forward = await runContinuation(pagesBySource, ["alpha", "beta"]);
  const reverse = await runContinuation(pagesBySource, ["beta", "alpha"]);

  assert.equal(forward.snapshots.length, 4);
  assert.equal(reverse.snapshots.length, 4);

  const finalForward = forward.snapshots.at(-1);
  const finalReverse = reverse.snapshots.at(-1);
  assert.deepEqual(finalForward, finalReverse);
  assert.deepEqual(finalForward.moreSources, []);
  assert.deepEqual(finalForward.skipped, []);

  // Identical group count, names, complete source credit, selectable origins,
  // and distinct listings compared with a single pass over distinct listings.
  assert.deepEqual(
    finalForward.results.map(projectGroup),
    singlePass.map(projectGroup),
  );

  // Two identically named skills in different folders remain separate.
  const sameNameGroups = finalForward.results.filter(
    (group) => group.name === "shared-name",
  );
  assert.equal(sameNameGroups.length, 2);
  assert.deepEqual(sameNameGroups.map((group) => group.origin?.path).sort(), [
    "skills/folder-one/shared-name",
    "skills/folder-two/shared-name",
  ]);
  assert.notEqual(sameNameGroups[0].id, sameNameGroups[1].id);
  for (const group of sameNameGroups) {
    assert.deepEqual(group.foundOn, ["alpha", "beta"]);
  }

  // Final new entry is present with both sources and canonicalized repo origin.
  const finalGroup = finalForward.results.find(
    (group) => group.name === "final-entry",
  );
  assert.ok(finalGroup);
  assert.deepEqual(finalGroup.foundOn, ["alpha", "beta"]);
  assert.deepEqual(finalGroup.origin, {
    repo: ALT_REPO,
    path: "skills/final-entry",
  });
  assert.deepEqual(resolveMergedSkillOrigin(finalGroup), {
    status: "resolved",
    repo: ALT_REPO,
    path: "skills/final-entry",
    foundOn: ["alpha", "beta"],
  });

  // Document current mergeListings contract for raw repeated records:
  // duplicate entries are kept inside group.listings, which changes group.id
  // relative to the single pass over distinct listings.
  const rawForwardListings = forward.state.found.flatMap(
    (entry) => entry.results,
  );
  const repeatedGroup = finalForward.results.find(
    (group) => group.name === "beta-tool",
  );
  const distinctGroup = singlePass.find((group) => group.name === "beta-tool");
  assert.ok(repeatedGroup && distinctGroup);
  assert.ok(repeatedGroup.listings.length > distinctGroup.listings.length);
  assert.notEqual(repeatedGroup.id, distinctGroup.id);
  assert.deepEqual(finalForward.results, mergeListings(rawForwardListings));
  assert.deepEqual(
    finalForward.results,
    mergeListings([...rawForwardListings].reverse()),
  );
});

test("deduplicated cumulative per-source snapshots match single pass identities exactly across repeated middle pages", () => {
  const { pagesBySource, distinctListings } = buildSourceData();
  const singlePass = mergeListings(distinctListings);

  const forward = new CrossPageListings();
  const reverse = new CrossPageListings();
  const cumulative = { alpha: [], beta: [] };

  const forwardSnapshots = [];
  for (let round = 0; round < 4; round += 1) {
    for (const source of ["alpha", "beta"]) {
      const page = pagesBySource[source][round];
      cumulative[source] = uniqueByListingUrl([
        ...cumulative[source],
        ...page.results,
      ]);
    }

    const forwardBatch = {
      found: ["alpha", "beta"].map((source) => ({
        source,
        results: cumulative[source].map((item) => structuredClone(item)),
        more: pagesBySource[source][round].more,
      })),
      skipped: [],
    };
    const reverseBatch = {
      found: [...forwardBatch.found].reverse(),
      skipped: [],
    };

    const fwd = forward.add(forwardBatch);
    const rev = reverse.add(reverseBatch);
    assert.deepEqual(fwd, rev);
    forwardSnapshots.push(fwd);
  }

  // Round 2 (index 2) contains only completely repeated middle pages, so
  // merged results and identities must stay identical to round 1 (index 1).
  assert.deepEqual(forwardSnapshots[2].results, forwardSnapshots[1].results);
  assert.deepEqual(forwardSnapshots[2].moreSources, ["alpha"]);

  // Final snapshot matches a single pass over the distinct listings exactly,
  // including stable IDs, source credit, selectable origins, and listing lists.
  const finalSnapshot = forwardSnapshots[3];
  assert.deepEqual(finalSnapshot.results, singlePass);
  assert.deepEqual(finalSnapshot.moreSources, []);
  assert.deepEqual(finalSnapshot.skipped, []);

  // Re-adding the same final batch leaves identities and credit unchanged.
  const replayed = forward.add({
    found: ["beta", "alpha"].map((source) => ({
      source,
      results: cumulative[source].map((item) => structuredClone(item)),
      more: false,
    })),
    skipped: [],
  });
  assert.deepEqual(replayed, finalSnapshot);
});

test("mergeListings keeps stable IDs across repeated-page permutations and preserves folder separation", () => {
  const { pagesBySource, distinctListings } = buildSourceData();
  const distinctMerged = mergeListings(distinctListings);

  // Build raw overlapping input directly from every in-memory page response.
  const rawAlpha = pagesBySource.alpha.flatMap((page) => page.results);
  const rawBeta = pagesBySource.beta.flatMap((page) => page.results);

  const alphaThenBeta = mergeListings([...rawAlpha, ...rawBeta]);
  const betaThenAlpha = mergeListings([...rawBeta, ...rawAlpha]);
  const interleaved = mergeListings([
    ...pagesBySource.alpha[0].results,
    ...pagesBySource.beta[0].results,
    ...pagesBySource.alpha[1].results,
    ...pagesBySource.alpha[2].results,
    ...pagesBySource.beta[1].results,
    ...pagesBySource.beta[2].results,
    ...pagesBySource.alpha[3].results,
    ...pagesBySource.beta[3].results,
  ]);

  assert.deepEqual(alphaThenBeta, betaThenAlpha);
  assert.deepEqual(alphaThenBeta, interleaved);
  assert.deepEqual(
    alphaThenBeta.map(projectGroup),
    distinctMerged.map(projectGroup),
  );
  assert.deepEqual(
    alphaThenBeta.map((group) => group.id),
    betaThenAlpha.map((group) => group.id),
  );
});
