import assert from "node:assert/strict";
import test from "node:test";
import { CrossPageListings } from "../packages/core/src/cross-page-listings.ts";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { resolveMergedSkillOrigin } from "../packages/core/src/merged-skill-origin.ts";

const SHARED_REPO = "github.com/example-org/shared-kit";
const SHARED_REPO_MIXED = "github.com/Example-Org/Shared-Kit";
const LATE_ORIGIN_REPO = "github.com/example-org/late-origin-kit";
const NAMESAKE_REPO_A = "github.com/other-org/alpha-toolkit";
const NAMESAKE_REPO_B = "github.com/third-org/beta-toolkit";

const LATE_ORIGIN_HASH = "sha256:synthetic-late-origin-001";
const NAMESAKE_HASH_A = "sha256:synthetic-namesake-a-002";
const NAMESAKE_HASH_B = "sha256:synthetic-namesake-b-003";

function makeListing(source, name, listingUrl, extra = {}) {
  return {
    source,
    name,
    listingUrl,
    scores: [],
    ...extra,
  };
}

/**
 * Build offline per-site ordered streams containing:
 * - A shared repo and folder listed across all three sites (with mixed repo casing on site-c)
 * - A content-only listing (no repo/path) on site-a whose matching origin appears late on site-c
 * - Two unrelated namesakes sharing the name "deploy-check" with distinct repos and hashes
 * - A site ("site-b") that ends earlier than the others
 * - A repeated listing placed at a page boundary on site-a (and injected for any cut list)
 */
function buildSiteStreams() {
  const sharedA = makeListing(
    "site-a",
    "deploy-check",
    "https://site-a.example/skills/shared/deploy-check",
    {
      repo: SHARED_REPO,
      path: "skills/deploy-check",
    },
  );
  const contentOnlyA = makeListing(
    "site-a",
    "late-helper",
    "https://site-a.example/anon/late-helper",
    {
      contentHash: LATE_ORIGIN_HASH,
    },
  );
  const namesakeA = makeListing(
    "site-a",
    "deploy-check",
    "https://site-a.example/skills/namesake-a/deploy-check",
    {
      repo: NAMESAKE_REPO_A,
      path: "skills/deploy-check",
      contentHash: NAMESAKE_HASH_A,
    },
  );
  const sharedExtraA = makeListing(
    "site-a",
    "lint-helper",
    "https://site-a.example/skills/lint-helper",
    {
      repo: SHARED_REPO,
      path: "skills/lint-helper",
    },
  );

  // Short site: ends before site-a and site-c.
  const sharedB = makeListing(
    "site-b",
    "deploy-check",
    "https://site-b.example/catalog/deploy-check",
    {
      repo: SHARED_REPO,
      path: "skills/deploy-check",
    },
  );
  const namesakeB = makeListing(
    "site-b",
    "deploy-check",
    "https://site-b.example/catalog/other-deploy-check",
    {
      repo: NAMESAKE_REPO_B,
      path: "tools/deploy-check",
      contentHash: NAMESAKE_HASH_B,
    },
  );

  // Site carrying the late origin for contentOnlyA plus a mixed-case shared match.
  const sharedC = makeListing(
    "site-c",
    "deploy-check",
    "https://site-c.example/hub/deploy-check",
    {
      repo: SHARED_REPO_MIXED,
      path: "skills/deploy-check",
    },
  );
  const namesakeACopy = makeListing(
    "site-c",
    "deploy-check",
    "https://site-c.example/hub/namesake-a-deploy-check",
    {
      repo: NAMESAKE_REPO_A,
      path: "skills/deploy-check",
      contentHash: NAMESAKE_HASH_A,
    },
  );
  const lintC = makeListing(
    "site-c",
    "lint-helper",
    "https://site-c.example/hub/lint-helper",
    {
      repo: SHARED_REPO_MIXED,
      path: "skills/lint-helper",
    },
  );
  const lateOriginC = makeListing(
    "site-c",
    "late-helper",
    "https://site-c.example/hub/late-helper",
    {
      repo: LATE_ORIGIN_REPO,
      path: "skills/late-helper",
      contentHash: LATE_ORIGIN_HASH,
    },
  );

  const streams = {
    "site-a": [sharedA, contentOnlyA, namesakeA, sharedExtraA],
    "site-b": [sharedB, namesakeB],
    "site-c": [sharedC, namesakeACopy, lintC, lateOriginC],
  };

  return {
    streams,
    refs: {
      sharedA,
      contentOnlyA,
      namesakeA,
      sharedExtraA,
      sharedB,
      namesakeB,
      sharedC,
      namesakeACopy,
      lintC,
      lateOriginC,
    },
  };
}

/**
 * Split a site's ordered records into pages at the given cut sizes.
 * When repeatBoundary is true and there are at least two pages, the last
 * record of the first page is repeated as the first record of the second page.
 */
function paginate(records, pageSizes, { repeatBoundary = false } = {}) {
  const pages = [];
  let offset = 0;
  let sizeIndex = 0;
  while (offset < records.length) {
    const size = pageSizes[Math.min(sizeIndex, pageSizes.length - 1)];
    const slice = records.slice(offset, offset + size);
    offset += size;
    sizeIndex += 1;
    pages.push({
      results: slice.map((item) => structuredClone(item)),
      more: offset < records.length,
    });
  }
  if (repeatBoundary && pages.length >= 2 && pages[0].results.length > 0) {
    const seamRecord = pages[0].results.at(-1);
    pages[1].results.unshift(structuredClone(seamRecord));
  }
  return pages;
}

function summarizeGroup(group) {
  return {
    id: group.id,
    name: group.name,
    origin: group.origin,
    selectableOrigin: resolveMergedSkillOrigin(group),
    foundOn: [...group.foundOn],
    listingIds: group.listings
      .map((item) => `${item.source}:${item.listingUrl}`)
      .sort(),
  };
}

function summarizeResults(results) {
  return results.map(summarizeGroup);
}

function findGroupByListingUrl(results, listingUrl) {
  const group = results.find((entry) =>
    entry.listings.some((item) => item.listingUrl === listingUrl),
  );
  assert.ok(group, `expected group containing ${listingUrl}`);
  return group;
}

function uniqueBySourceAndUrl(listings) {
  const seen = new Set();
  const out = [];
  for (const item of listings) {
    const identity = `${item.source}:${item.listingUrl}`;
    if (seen.has(identity)) continue;
    seen.add(identity);
    out.push(item);
  }
  return out;
}

/**
 * Interleave pages across sites using a deterministic picker while preserving
 * each site's own page order.
 */
function buildInterleaving(pagesBySource, schedule) {
  const cursors = Object.fromEntries(
    Object.keys(pagesBySource).map((source) => [source, 0]),
  );
  const steps = [];
  for (const source of schedule) {
    const index = cursors[source];
    const page = pagesBySource[source]?.[index];
    if (!page) continue;
    steps.push({ source, pageIndex: index, page });
    cursors[source] = index + 1;
  }
  // Ensure the schedule consumed every page of every source.
  for (const [source, pages] of Object.entries(pagesBySource)) {
    assert.equal(
      cursors[source],
      pages.length,
      `schedule did not consume all pages for ${source}`,
    );
  }
  return steps;
}

function roundRobinSchedule(pagesBySource, order) {
  const maxPages = Math.max(
    ...order.map((source) => pagesBySource[source].length),
  );
  const schedule = [];
  for (let round = 0; round < maxPages; round += 1) {
    for (const source of order) {
      if (round < pagesBySource[source].length) schedule.push(source);
    }
  }
  return schedule;
}

function sequentialSchedule(pagesBySource, order) {
  const schedule = [];
  for (const source of order) {
    for (let i = 0; i < pagesBySource[source].length; i += 1) {
      schedule.push(source);
    }
  }
  return schedule;
}

function shortFirstLateOriginLastSchedule(pagesBySource) {
  // Drain site-b completely, then site-a, then site-c so the late origin arrives last.
  return sequentialSchedule(pagesBySource, ["site-b", "site-a", "site-c"]);
}

function replayAndVerifyPrefixes(pagesBySource, schedule, label) {
  const steps = buildInterleaving(pagesBySource, schedule);
  const tracker = new CrossPageListings();
  const cumulativeBySource = Object.fromEntries(
    Object.keys(pagesBySource).map((source) => [source, []]),
  );
  const seenRecords = [];
  const snapshots = [];

  for (const step of steps) {
    for (const record of step.page.results) {
      cumulativeBySource[step.source].push(structuredClone(record));
      seenRecords.push(structuredClone(record));
    }

    const batch = {
      found: [
        {
          source: step.source,
          results: cumulativeBySource[step.source].map((item) =>
            structuredClone(item),
          ),
          more: step.page.more,
        },
      ],
      skipped: [],
    };
    const snapshot = tracker.add(batch);
    const frozenCopy = structuredClone(snapshot);
    const freshMerge = mergeListings(seenRecords);

    assert.deepEqual(
      summarizeResults(snapshot.results),
      summarizeResults(freshMerge),
      `${label}: prefix mismatch after ${step.source} page ${step.pageIndex + 1}`,
    );
    assert.deepEqual(
      snapshot.results,
      freshMerge,
      `${label}: full merged output mismatch after ${step.source} page ${step.pageIndex + 1}`,
    );
    assert.deepEqual(snapshot.skipped, []);

    // Verify moreSources matches the exact set of seen sites that still report more: true.
    const expectedMore = Object.entries(pagesBySource)
      .filter(([source, pages]) => {
        const lastStepForSource = snapshots
          .concat([{ source: step.source, pageIndex: step.pageIndex }])
          .filter((entry) => entry.source === source)
          .at(-1);
        return lastStepForSource
          ? pages[lastStepForSource.pageIndex].more
          : false;
      })
      .map(([source]) => source)
      .sort();
    assert.deepEqual(snapshot.moreSources, expectedMore);

    snapshots.push({
      source: step.source,
      pageIndex: step.pageIndex,
      snapshot,
      frozenCopy,
    });
  }

  // Verify no earlier snapshot was mutated by subsequent page arrivals.
  for (const entry of snapshots) {
    assert.deepEqual(entry.snapshot, entry.frozenCopy);
  }

  const finalSnapshot = snapshots.at(-1).snapshot;
  assert.deepEqual(finalSnapshot.moreSources, []);
  return { finalSnapshot, seenRecords, snapshots };
}

test("independent page cuts and interleaved arrival match fresh prefix merges and complete-input merge", () => {
  const { streams, refs } = buildSiteStreams();
  const distinctAll = Object.values(streams).flat();
  const expectedDistinctSummary = summarizeResults(mergeListings(distinctAll));

  // Multiple independent per-site page cut configurations.
  const cutConfigs = [
    {
      name: "even-small",
      sizes: { "site-a": [2], "site-b": [1], "site-c": [2] },
      repeatBoundaryOn: "site-a",
    },
    {
      name: "uneven-asymmetric",
      sizes: { "site-a": [1, 3], "site-b": [1], "site-c": [1, 1, 2] },
      repeatBoundaryOn: "site-a",
    },
    {
      name: "single-record-pages",
      sizes: { "site-a": [1], "site-b": [1], "site-c": [1] },
      repeatBoundaryOn: "site-a",
    },
    {
      name: "front-loaded-c-boundary-repeat",
      sizes: { "site-a": [3, 1], "site-b": [2], "site-c": [2, 2] },
      repeatBoundaryOn: "site-c",
    },
  ];

  for (const config of cutConfigs) {
    const pagesBySource = Object.fromEntries(
      Object.entries(streams).map(([source, records]) => [
        source,
        paginate(records, config.sizes[source], {
          repeatBoundary: config.repeatBoundaryOn === source,
        }),
      ]),
    );

    const schedules = [
      {
        name: "round-robin-abc",
        list: roundRobinSchedule(pagesBySource, ["site-a", "site-b", "site-c"]),
      },
      {
        name: "round-robin-cba",
        list: roundRobinSchedule(pagesBySource, ["site-c", "site-b", "site-a"]),
      },
      {
        name: "short-first-late-origin-last",
        list: shortFirstLateOriginLastSchedule(pagesBySource),
      },
      {
        name: "origin-site-first",
        list: sequentialSchedule(pagesBySource, ["site-c", "site-a", "site-b"]),
      },
    ];

    const rawCompleteInput = Object.values(pagesBySource).flatMap((pages) =>
      pages.flatMap((page) => page.results),
    );
    const expectedRawMerge = mergeListings(rawCompleteInput);
    const expectedRawSummary = summarizeResults(expectedRawMerge);

    for (const schedule of schedules) {
      const label = `${config.name}/${schedule.name}`;
      const { finalSnapshot, seenRecords } = replayAndVerifyPrefixes(
        pagesBySource,
        schedule.list,
        label,
      );

      // Final merged result matches merging all complete raw inputs together.
      assert.deepEqual(
        summarizeResults(finalSnapshot.results),
        expectedRawSummary,
        `${label}: final summary mismatch against complete raw merge`,
      );
      assert.deepEqual(finalSnapshot.results, expectedRawMerge);

      // Deduplicating boundary repeats recovers the exact distinct complete-input merge.
      const dedupedSeen = uniqueBySourceAndUrl(seenRecords);
      assert.deepEqual(
        summarizeResults(mergeListings(dedupedSeen)),
        expectedDistinctSummary,
        `${label}: deduplicated final merge mismatch against distinct input merge`,
      );

      // Domain invariants on final result.
      assert.equal(finalSnapshot.results.length, 5);

      const sharedGroup = findGroupByListingUrl(
        finalSnapshot.results,
        refs.sharedA.listingUrl,
      );
      assert.deepEqual(sharedGroup.origin, {
        repo: SHARED_REPO,
        path: "skills/deploy-check",
      });
      assert.deepEqual(sharedGroup.foundOn, ["site-a", "site-b", "site-c"]);
      assert.deepEqual(resolveMergedSkillOrigin(sharedGroup), {
        status: "resolved",
        repo: SHARED_REPO,
        path: "skills/deploy-check",
        foundOn: ["site-a", "site-b", "site-c"],
      });

      const lateHelperGroup = findGroupByListingUrl(
        finalSnapshot.results,
        refs.contentOnlyA.listingUrl,
      );
      assert.deepEqual(lateHelperGroup.origin, {
        repo: LATE_ORIGIN_REPO,
        path: "skills/late-helper",
      });
      assert.deepEqual(lateHelperGroup.foundOn, ["site-a", "site-c"]);
      assert.deepEqual(resolveMergedSkillOrigin(lateHelperGroup), {
        status: "resolved",
        repo: LATE_ORIGIN_REPO,
        path: "skills/late-helper",
        foundOn: ["site-a", "site-c"],
      });

      const namesakeAGroup = findGroupByListingUrl(
        finalSnapshot.results,
        refs.namesakeA.listingUrl,
      );
      const namesakeBGroup = findGroupByListingUrl(
        finalSnapshot.results,
        refs.namesakeB.listingUrl,
      );
      assert.deepEqual(namesakeAGroup.origin, {
        repo: NAMESAKE_REPO_A,
        path: "skills/deploy-check",
      });
      assert.deepEqual(namesakeAGroup.foundOn, ["site-a", "site-c"]);
      assert.deepEqual(namesakeBGroup.origin, {
        repo: NAMESAKE_REPO_B,
        path: "tools/deploy-check",
      });
      assert.deepEqual(namesakeBGroup.foundOn, ["site-b"]);

      // Shared skill and both unrelated namesakes stay completely separate.
      const deployCheckIds = new Set([
        sharedGroup.id,
        namesakeAGroup.id,
        namesakeBGroup.id,
      ]);
      assert.equal(deployCheckIds.size, 3);
    }
  }
});

test("late origin transitions content-only listing from unresolved to attributed while short site finishes early", () => {
  const { streams, refs } = buildSiteStreams();
  const pagesBySource = {
    "site-a": paginate(streams["site-a"], [2], { repeatBoundary: true }),
    "site-b": paginate(streams["site-b"], [2]),
    "site-c": paginate(streams["site-c"], [1, 1, 1, 1]),
  };

  // site-b has 1 page (ends first); site-a has 2 pages with repeated seam; site-c emits lateOriginC on page 4.
  const schedule = [
    "site-b",
    "site-a",
    "site-a",
    "site-c",
    "site-c",
    "site-c",
    "site-c",
  ];
  const { snapshots } = replayAndVerifyPrefixes(
    pagesBySource,
    schedule,
    "late-origin-transition",
  );

  // After site-b finishes (step 0), it is no longer listed in moreSources.
  assert.deepEqual(snapshots[0].snapshot.moreSources, []);

  // After site-a page 1 (step 1), site-a still has more pages and contentOnlyA is unresolved.
  assert.deepEqual(snapshots[1].snapshot.moreSources, ["site-a"]);
  const beforeOrigin = findGroupByListingUrl(
    snapshots[1].snapshot.results,
    refs.contentOnlyA.listingUrl,
  );
  assert.equal(beforeOrigin.origin, null);
  assert.deepEqual(beforeOrigin.foundOn, ["site-a"]);
  assert.deepEqual(resolveMergedSkillOrigin(beforeOrigin), {
    status: "unresolved",
    reason: "no-original-repository",
    foundOn: ["site-a"],
  });

  // Still unresolved right before site-c page 4 (step 5).
  const justBeforeOrigin = findGroupByListingUrl(
    snapshots[5].snapshot.results,
    refs.contentOnlyA.listingUrl,
  );
  assert.equal(justBeforeOrigin.origin, null);
  assert.deepEqual(snapshots[5].snapshot.moreSources, ["site-c"]);

  // After site-c page 4 (step 6), contentOnlyA merges with lateOriginC and gains origin + site-c credit.
  const afterOrigin = findGroupByListingUrl(
    snapshots[6].snapshot.results,
    refs.contentOnlyA.listingUrl,
  );
  assert.deepEqual(afterOrigin.origin, {
    repo: LATE_ORIGIN_REPO,
    path: "skills/late-helper",
  });
  assert.deepEqual(afterOrigin.foundOn, ["site-a", "site-c"]);
  assert.deepEqual(resolveMergedSkillOrigin(afterOrigin), {
    status: "resolved",
    repo: LATE_ORIGIN_REPO,
    path: "skills/late-helper",
    foundOn: ["site-a", "site-c"],
  });
  assert.equal(afterOrigin.listings.length, 3);
  assert.notEqual(afterOrigin.id, beforeOrigin.id);

  // Repeated seam listing (contentOnlyA) appears twice across raw pages of site-a
  // and is preserved identically in both the prefix snapshot and direct mergeListings.
  assert.equal(
    snapshots[2].snapshot.results.find((g) => g.name === "late-helper").listings
      .length,
    2,
  );
  // Once lateOriginC arrives, the two raw contentOnlyA copies and lateOriginC form one group of 3.
  assert.deepEqual(snapshots[6].snapshot.results.map((g) => g.name).sort(), [
    "deploy-check",
    "deploy-check",
    "deploy-check",
    "late-helper",
    "lint-helper",
  ]);
});
