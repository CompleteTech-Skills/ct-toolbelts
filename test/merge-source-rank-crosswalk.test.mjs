import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { buildMergeSourceRankCrosswalk } from "../packages/core/src/merge-source-rank-crosswalk.ts";

function listing(source, name, overrides = {}) {
  return {
    source,
    name,
    listingUrl: `https://${source}.example/${name}`,
    ...overrides,
  };
}

function assertAccountedOnce(crosswalk, orderedListings) {
  const seen = new Set();
  for (const entry of crosswalk.entries) {
    let entryCount = 0;
    for (const site of entry.sites) {
      assert.equal(site.occurrenceCount, site.positions.length);
      assert.equal(site.earliestPosition, site.positions[0]);
      assert.equal(site.hasRepeatedOccurrences, site.positions.length > 1);
      entryCount += site.occurrenceCount;
      for (const occ of site.occurrences) {
        const key = `${occ.source}#${occ.position}`;
        assert.equal(seen.has(key), false, `duplicate accounting for ${key}`);
        seen.add(key);
      }
    }
    assert.equal(entry.totalOccurrences, entryCount);
  }
  for (const amb of crosswalk.ambiguousPositions) {
    const key = `${amb.source}#${amb.position}`;
    assert.equal(seen.has(key), false, `duplicate accounting for ${key}`);
    seen.add(key);
  }
  for (const unm of crosswalk.unmatchedPositions) {
    const key = `${unm.source}#${unm.position}`;
    assert.equal(seen.has(key), false, `duplicate accounting for ${key}`);
    seen.add(key);
  }
  assert.equal(seen.size, orderedListings.length);
  assert.equal(crosswalk.summary.totalInputPositions, orderedListings.length);
  assert.equal(
    crosswalk.summary.attributedPositionCount +
      crosswalk.summary.ambiguousPositionCount +
      crosswalk.summary.unmatchedPositionCount,
    orderedListings.length,
  );
  assert.equal(crosswalk.summary.allPositionsAccountedOnce, true);
}

test("maps an item ranked first on one site and last on another", () => {
  const firstItem = listing("alpha", "skill-a", {
    repo: "github.com/org/skills",
    path: "skills/a",
  });
  const middleItem = listing("alpha", "skill-b", {
    repo: "github.com/org/skills",
    path: "skills/b",
  });
  const lastItem = listing("alpha", "skill-c", {
    repo: "github.com/org/skills",
    path: "skills/c",
  });
  const betaLast = listing("beta", "skill-a", {
    repo: "github.com/org/skills",
    path: "skills/a",
  });
  const betaMiddle = listing("beta", "skill-b", {
    repo: "github.com/org/skills",
    path: "skills/b",
  });
  const betaFirst = listing("beta", "skill-c", {
    repo: "github.com/org/skills",
    path: "skills/c",
  });

  const ordered = [
    firstItem,
    middleItem,
    lastItem,
    betaFirst,
    betaMiddle,
    betaLast,
  ];
  const merged = mergeListings(ordered);
  const crosswalk = buildMergeSourceRankCrosswalk(merged, ordered);

  assert.equal(crosswalk.entries.length, 3);
  assert.deepEqual(
    crosswalk.entries.map((entry) => entry.id),
    merged.map((group) => group.id),
  );
  assertAccountedOnce(crosswalk, ordered);

  const entryA = crosswalk.entries.find((e) => e.name === "skill-a");
  assert.ok(entryA);
  assert.deepEqual(entryA.foundOn, ["alpha", "beta"]);
  assert.deepEqual(entryA.attribution, {
    status: "resolved",
    repo: "github.com/org/skills",
    path: "skills/a",
  });
  assert.deepEqual(
    entryA.sites.map((s) => ({
      source: s.source,
      positions: s.positions,
      earliestPosition: s.earliestPosition,
    })),
    [
      { source: "alpha", positions: [1], earliestPosition: 1 },
      { source: "beta", positions: [3], earliestPosition: 3 },
    ],
  );

  const entryC = crosswalk.entries.find((e) => e.name === "skill-c");
  assert.ok(entryC);
  assert.deepEqual(
    entryC.sites.map((s) => ({
      source: s.source,
      positions: s.positions,
      earliestPosition: s.earliestPosition,
    })),
    [
      { source: "alpha", positions: [3], earliestPosition: 3 },
      { source: "beta", positions: [1], earliestPosition: 1 },
    ],
  );
});

test("keeps same-name distinct repositories separate and accounts for each position once", () => {
  const ordered = [
    listing("alpha", "shared", {
      repo: "github.com/one/repo",
      path: "skills/shared",
    }),
    listing("alpha", "shared", {
      listingUrl: "https://alpha.example/shared-2",
      repo: "github.com/two/repo",
      path: "skills/shared",
    }),
    listing("beta", "shared", {
      repo: "github.com/two/repo",
      path: "skills/shared",
    }),
    listing("beta", "shared", {
      listingUrl: "https://beta.example/shared-2",
      repo: "github.com/one/repo",
      path: "skills/shared",
    }),
  ];
  const merged = mergeListings(ordered);
  assert.equal(merged.length, 2);

  const crosswalk = buildMergeSourceRankCrosswalk(merged, ordered);
  assertAccountedOnce(crosswalk, ordered);

  const repoOne = crosswalk.entries.find(
    (e) =>
      e.attribution.status === "resolved" &&
      e.attribution.repo === "github.com/one/repo",
  );
  const repoTwo = crosswalk.entries.find(
    (e) =>
      e.attribution.status === "resolved" &&
      e.attribution.repo === "github.com/two/repo",
  );
  assert.ok(repoOne);
  assert.ok(repoTwo);
  assert.deepEqual(
    repoOne.sites.map((s) => [s.source, s.positions]),
    [
      ["alpha", [1]],
      ["beta", [2]],
    ],
  );
  assert.deepEqual(
    repoTwo.sites.map((s) => [s.source, s.positions]),
    [
      ["alpha", [2]],
      ["beta", [1]],
    ],
  );
});

test("keeps two folders in one repository separate with distinct positions", () => {
  const repo = "github.com/example/monorepo";
  const ordered = [
    listing("alpha", "helper", { repo, path: "packages/one/helper" }),
    listing("alpha", "other", { repo, path: "packages/other" }),
    listing("alpha", "helper", {
      listingUrl: "https://alpha.example/helper-two",
      repo,
      path: "packages/two/helper",
    }),
    listing("beta", "helper", { repo, path: "packages/two/helper" }),
    listing("beta", "helper", {
      listingUrl: "https://beta.example/helper-one",
      repo,
      path: "packages/one/helper",
    }),
  ];
  const merged = mergeListings(ordered);
  assert.equal(merged.length, 3);

  const crosswalk = buildMergeSourceRankCrosswalk(merged, ordered);
  assertAccountedOnce(crosswalk, ordered);

  const folderOne = crosswalk.entries.find(
    (e) =>
      e.attribution.status === "resolved" &&
      e.attribution.path === "packages/one/helper",
  );
  const folderTwo = crosswalk.entries.find(
    (e) =>
      e.attribution.status === "resolved" &&
      e.attribution.path === "packages/two/helper",
  );
  assert.ok(folderOne);
  assert.ok(folderTwo);
  assert.deepEqual(
    folderOne.sites.map((s) => [s.source, s.positions]),
    [
      ["alpha", [1]],
      ["beta", [2]],
    ],
  );
  assert.deepEqual(
    folderTwo.sites.map((s) => [s.source, s.positions]),
    [
      ["alpha", [3]],
      ["beta", [1]],
    ],
  );
});

test("preserves repeated rows even when foundOn labels are deduplicated", () => {
  const repo = "github.com/example/skills";
  const repeatedExact = listing("alpha", "lint", {
    repo,
    path: "tools/lint",
  });
  const ordered = [
    repeatedExact,
    listing("alpha", "format", { repo, path: "tools/format" }),
    listing("alpha", "lint", {
      listingUrl: "https://alpha.example/lint-copy",
      repo,
      path: "tools/lint",
    }),
    repeatedExact,
  ];
  const merged = mergeListings(ordered);
  const crosswalk = buildMergeSourceRankCrosswalk(merged, ordered);
  assertAccountedOnce(crosswalk, ordered);

  const lintEntry = crosswalk.entries.find((e) => e.name === "lint");
  assert.ok(lintEntry);
  assert.deepEqual(lintEntry.foundOn, ["alpha"]);
  assert.equal(lintEntry.totalOccurrences, 3);
  assert.equal(lintEntry.sites.length, 1);
  assert.deepEqual(lintEntry.sites[0].positions, [1, 3, 4]);
  assert.equal(lintEntry.sites[0].earliestPosition, 1);
  assert.equal(lintEntry.sites[0].occurrenceCount, 3);
  assert.equal(lintEntry.sites[0].hasRepeatedOccurrences, true);
});

test("attributes a content-only match to its site position and evidence kind", () => {
  const repo = "github.com/example/skills";
  const ordered = [
    listing("alpha", "check", {
      repo: repo.toUpperCase(),
      path: "tools/check",
      contentHash: "hash-check-1",
    }),
    listing("beta", "spacer", {
      repo: "github.com/other/spacer",
      path: "tools/spacer",
    }),
    listing("beta", "check", {
      contentHash: "hash-check-1",
    }),
    listing("gamma", "check", {
      repo,
    }),
  ];
  const merged = mergeListings(ordered);
  const crosswalk = buildMergeSourceRankCrosswalk(merged, ordered);
  assertAccountedOnce(crosswalk, ordered);

  const checkEntry = crosswalk.entries.find((e) => e.name === "check");
  assert.ok(checkEntry);
  assert.deepEqual(checkEntry.foundOn, ["alpha", "beta", "gamma"]);
  assert.deepEqual(checkEntry.attribution, {
    status: "resolved",
    repo,
    path: "tools/check",
  });
  assert.deepEqual(
    checkEntry.sites.map((s) => ({
      source: s.source,
      positions: s.positions,
      evidence: s.occurrences.map((o) => o.evidence),
    })),
    [
      { source: "alpha", positions: [1], evidence: ["explicit-origin"] },
      { source: "beta", positions: [2], evidence: ["content-hash-only"] },
      { source: "gamma", positions: [1], evidence: ["explicit-repository"] },
    ],
  );
});

test("marks ambiguous content-hash matches and ambiguous group origins explicitly", () => {
  const sharedHash = "shared-hash-99";
  const ordered = [
    listing("alpha", "dup", {
      repo: "github.com/one/skills",
      path: "a/dup",
      contentHash: sharedHash,
    }),
    listing("beta", "dup", {
      repo: "github.com/two/skills",
      path: "b/dup",
      contentHash: sharedHash,
    }),
    listing("catalog", "dup", {
      contentHash: sharedHash,
    }),
  ];
  const merged = mergeListings(ordered);
  const crosswalk = buildMergeSourceRankCrosswalk(merged, ordered);
  assertAccountedOnce(crosswalk, ordered);

  const catalogEntry = crosswalk.entries.find(
    (e) => e.foundOn.length === 1 && e.foundOn[0] === "catalog",
  );
  assert.ok(catalogEntry);
  assert.deepEqual(catalogEntry.attribution, {
    status: "absent",
    reason: "no-original-repository",
  });
  assert.equal(
    catalogEntry.sites[0].occurrences[0].evidence,
    "ambiguous-content-hash",
  );

  // Synthetic merged group containing two distinct repositories -> ambiguous origin.
  const ambA = listing("alpha", "conflict", {
    repo: "github.com/one/skills",
    path: "one",
  });
  const ambB = listing("beta", "conflict", {
    repo: "github.com/two/skills",
    path: "two",
  });
  const syntheticMerged = [
    {
      id: "listing-conflict",
      name: "conflict",
      origin: { repo: "github.com/one/skills", path: "one" },
      foundOn: ["alpha", "beta"],
      listings: [ambA, ambB],
    },
  ];
  const ambCrosswalk = buildMergeSourceRankCrosswalk(syntheticMerged, [
    ambA,
    ambB,
  ]);
  assertAccountedOnce(ambCrosswalk, [ambA, ambB]);
  assert.deepEqual(ambCrosswalk.entries[0].attribution, {
    status: "ambiguous",
    reason: "multiple-repositories",
  });
  assert.equal(
    ambCrosswalk.entries[0].sites[0].occurrences[0].evidence,
    "unresolved-origin",
  );
});

test("counts repo-backed groups with unresolved folders for hash ambiguity", () => {
  const sharedHash = "shared-hash-unresolved-folder";
  const ordered = [
    listing("alpha", "same", {
      repo: "github.com/one/skills",
      path: "skills/same",
      contentHash: sharedHash,
    }),
    listing("beta", "same", {
      repo: "github.com/two/skills",
      contentHash: sharedHash,
    }),
    listing("catalog", "same", { contentHash: sharedHash }),
  ];
  const merged = mergeListings(ordered);
  assert.equal(merged.length, 3);

  const crosswalk = buildMergeSourceRankCrosswalk(merged, ordered);
  assertAccountedOnce(crosswalk, ordered);
  const catalogEntry = crosswalk.entries.find(
    (entry) => entry.foundOn[0] === "catalog",
  );
  assert.ok(catalogEntry);
  assert.equal(
    catalogEntry.sites[0].occurrences[0].evidence,
    "ambiguous-content-hash",
  );
});

test("does not attribute repeated object references beyond merged slots", () => {
  const row = listing("alpha", "once", {
    repo: "github.com/example/skills",
    path: "once",
  });
  const merged = mergeListings([row]);
  const ordered = [row, row];
  const crosswalk = buildMergeSourceRankCrosswalk(merged, ordered);

  assertAccountedOnce(crosswalk, ordered);
  assert.equal(crosswalk.summary.attributedPositionCount, 1);
  assert.equal(crosswalk.summary.unmatchedPositionCount, 1);
  assert.equal(crosswalk.entries[0].totalOccurrences, 1);
});

test("reports ambiguous cloned positions and unmatched positions without double counting", () => {
  const rowA = listing("alpha", "twin", {
    repo: "github.com/example/skills",
    path: "twin",
  });
  const rowB = { ...rowA };
  const merged = [
    {
      id: "group-1",
      name: "twin",
      origin: { repo: "github.com/example/skills", path: "twin" },
      foundOn: ["alpha"],
      listings: [rowA],
    },
    {
      id: "group-2",
      name: "twin",
      origin: { repo: "github.com/example/skills", path: "twin" },
      foundOn: ["alpha"],
      listings: [rowB],
    },
  ];
  const clonedInput = [{ ...rowA }, listing("alpha", "extra")];
  const crosswalk = buildMergeSourceRankCrosswalk(merged, clonedInput);

  assertAccountedOnce(crosswalk, clonedInput);
  assert.equal(crosswalk.summary.attributedPositionCount, 0);
  assert.equal(crosswalk.summary.ambiguousPositionCount, 1);
  assert.equal(crosswalk.summary.unmatchedPositionCount, 1);
  assert.deepEqual(crosswalk.ambiguousPositions[0], {
    source: "alpha",
    position: 1,
    inputIndex: 0,
    listingUrl: rowA.listingUrl,
    name: "twin",
    reason: "multiple-merged-groups",
    candidateGroupIds: ["group-1", "group-2"],
  });
  assert.equal(crosswalk.unmatchedPositions[0].reason, "not-in-merged-output");
});

test("does not re-rank merged output or mutate inputs", () => {
  const ordered = [
    listing("alpha", "second-in-merged", {
      repo: "github.com/z/repo",
      path: "z",
    }),
    listing("alpha", "first-in-merged", {
      repo: "github.com/a/repo",
      path: "a",
    }),
  ];
  const merged = [
    {
      id: "custom-order-1",
      name: "first-in-merged",
      origin: { repo: "github.com/a/repo", path: "a" },
      foundOn: ["alpha"],
      listings: [ordered[1]],
    },
    {
      id: "custom-order-2",
      name: "second-in-merged",
      origin: { repo: "github.com/z/repo", path: "z" },
      foundOn: ["alpha"],
      listings: [ordered[0]],
    },
  ];
  const snapshotMerged = structuredClone(merged);
  const snapshotOrdered = structuredClone(ordered);

  const crosswalk = buildMergeSourceRankCrosswalk(merged, ordered);
  assert.deepEqual(
    crosswalk.entries.map((e) => e.id),
    ["custom-order-1", "custom-order-2"],
  );
  assert.deepEqual(merged, snapshotMerged);
  assert.deepEqual(ordered, snapshotOrdered);
  assertAccountedOnce(crosswalk, ordered);
});

test("handles empty input cleanly", () => {
  const crosswalk = buildMergeSourceRankCrosswalk([], []);
  assert.deepEqual(crosswalk, {
    entries: [],
    ambiguousPositions: [],
    unmatchedPositions: [],
    summary: {
      mergedResultCount: 0,
      totalInputPositions: 0,
      attributedPositionCount: 0,
      ambiguousPositionCount: 0,
      unmatchedPositionCount: 0,
      allPositionsAccountedOnce: true,
    },
  });
});
