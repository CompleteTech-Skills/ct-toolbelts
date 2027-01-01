import assert from "node:assert/strict";
import test from "node:test";
import {
  FIRST_RELEASE_SOURCES,
  explainMinimalSiteEvidence,
} from "../packages/core/src/merge-evidence-minimal-sites.ts";
import { mergeListings } from "../packages/core/src/merge-listings.ts";

const launchSet = new Set(FIRST_RELEASE_SOURCES);

function permute(items) {
  if (items.length <= 1) return [items.slice()];
  const out = [];
  for (let i = 0; i < items.length; i += 1) {
    const rest = items.slice(0, i).concat(items.slice(i + 1));
    for (const tail of permute(rest)) {
      out.push([items[i], ...tail]);
    }
  }
  return out;
}

function assertMatchesFullMerge(listings, report) {
  const launchOnly = listings.filter((item) => launchSet.has(item.source));
  const fullMerge = mergeListings(launchOnly);
  const fullById = new Map(fullMerge.map((group) => [group.id, group]));
  const expectedHiddenGroups = fullMerge.filter((group) =>
    group.listings.some((item) => item.repo === undefined),
  );

  assert.equal(report.results.length, expectedHiddenGroups.length);

  // Every report row must have a unique resultId and disjoint occurrence indices.
  const seenResultIds = new Set();
  const seenOccurrences = new Set();
  const coveredRefCounts = new Map();

  for (const row of report.results) {
    assert.equal(
      seenResultIds.has(row.resultId),
      false,
      `duplicate resultId ${row.resultId}`,
    );
    seenResultIds.add(row.resultId);

    const fullGroup = fullById.get(row.resultId);
    assert.ok(
      fullGroup,
      `report resultId ${row.resultId} missing from full merge`,
    );
    assert.equal(row.name, fullGroup.name);
    assert.deepEqual(row.foundOn, fullGroup.foundOn);

    const fullHidden = fullGroup.listings.filter(
      (item) => item.repo === undefined,
    );
    assert.equal(row.hiddenListingCount, fullHidden.length);
    assert.equal(row.hiddenListings.length, fullHidden.length);

    for (const hidden of row.hiddenListings) {
      assert.equal(
        seenOccurrences.has(hidden.occurrenceIndex),
        false,
        `shared occurrenceIndex ${hidden.occurrenceIndex}`,
      );
      seenOccurrences.add(hidden.occurrenceIndex);
      coveredRefCounts.set(
        hidden.listing,
        (coveredRefCounts.get(hidden.listing) ?? 0) + 1,
      );
    }

    // Count occurrences inside this result and verify they match fullHidden.
    const rowRefCounts = new Map();
    for (const hidden of row.hiddenListings) {
      rowRefCounts.set(
        hidden.listing,
        (rowRefCounts.get(hidden.listing) ?? 0) + 1,
      );
    }
    const fullRefCounts = new Map();
    for (const item of fullHidden) {
      fullRefCounts.set(item, (fullRefCounts.get(item) ?? 0) + 1);
    }
    assert.equal(rowRefCounts.size, fullRefCounts.size);
    for (const [ref, count] of fullRefCounts) {
      assert.equal(rowRefCounts.get(ref), count);
    }
  }

  // Verify total hidden occurrence coverage matches the launch-only full merge.
  const expectedTotalRefCounts = new Map();
  for (const group of expectedHiddenGroups) {
    for (const item of group.listings) {
      if (item.repo === undefined) {
        expectedTotalRefCounts.set(
          item,
          (expectedTotalRefCounts.get(item) ?? 0) + 1,
        );
      }
    }
  }
  assert.equal(coveredRefCounts.size, expectedTotalRefCounts.size);
  for (const [ref, count] of expectedTotalRefCounts) {
    assert.equal(coveredRefCounts.get(ref), count);
  }
}

test("keeps full merge suffixes for identical hidden rows and repeated references", () => {
  const repeatedRef = {
    source: "skillsmp",
    name: "mystery",
    listingUrl: "https://skillsmp.example/mystery",
  };
  const equalCopy = {
    source: "skillsmp",
    name: "mystery",
    listingUrl: "https://skillsmp.example/mystery",
  };
  const extraSite = {
    source: "lobehub",
    name: "mystery",
    listingUrl: "https://lobehub.example/mystery",
  };

  const listings = [repeatedRef, extraSite, equalCopy, repeatedRef];
  const launchOnly = [repeatedRef, equalCopy, repeatedRef];
  const fullMerge = mergeListings(launchOnly);
  const report = explainMinimalSiteEvidence(listings);

  assert.equal(report.excludedRowCount, 1);
  assert.deepEqual(report.excludedSources, ["lobehub"]);
  assert.equal(fullMerge.length, 3);

  const expectedIds = fullMerge.map((group) => group.id);
  const actualIds = report.results.map((row) => row.resultId);
  assert.deepEqual(actualIds, expectedIds);
  assert.ok(actualIds[1].endsWith("-2"));
  assert.ok(actualIds[2].endsWith("-3"));

  assertMatchesFullMerge(listings, report);
});

test("matches full merge IDs across reordered metadata variants", () => {
  const variantA = {
    source: "skillsmp",
    name: "tied-skill",
    listingUrl: "https://skillsmp.example/tied",
    meta: "alpha",
  };
  const variantB = {
    source: "skillsmp",
    name: "tied-skill",
    listingUrl: "https://skillsmp.example/tied",
    meta: "beta",
  };
  const variantC = {
    source: "skillsmp",
    name: "tied-skill",
    listingUrl: "https://skillsmp.example/tied",
    meta: "gamma",
  };
  const extraSite = {
    source: "outside-catalog",
    name: "tied-skill",
    listingUrl: "https://outside.example/tied",
    meta: "delta",
  };

  const base = [variantC, variantA, variantB, extraSite];
  const fullMerge = mergeListings([variantA, variantB, variantC]);
  const expectedByRef = new Map(
    fullMerge.map((group) => [group.listings[0], group.id]),
  );

  const baselineReport = explainMinimalSiteEvidence(base);
  assert.equal(baselineReport.excludedRowCount, 1);
  assert.deepEqual(baselineReport.excludedSources, ["outside-catalog"]);
  assertMatchesFullMerge(base, baselineReport);

  for (const ordering of permute([variantA, variantB, variantC])) {
    const withExcluded = [...ordering, extraSite];
    const report = explainMinimalSiteEvidence(withExcluded);
    assert.deepEqual(report, baselineReport);
    assertMatchesFullMerge(withExcluded, report);

    for (const row of report.results) {
      const ref = row.hiddenListings[0].listing;
      assert.equal(row.resultId, expectedByRef.get(ref));
    }
  }
});

test("matches full merge IDs and evidence across combined scenarios with an extra site", () => {
  const duplicateHidden = {
    source: "skills-directory",
    name: "unlinked",
    listingUrl: "https://skills-directory.example/unlinked",
  };
  const listings = [
    // Identical unresolved hidden rows (distinct copy + repeated ref).
    duplicateHidden,
    {
      source: "skills-directory",
      name: "unlinked",
      listingUrl: "https://skills-directory.example/unlinked",
    },
    // Three-site match on an explicit folder (no hidden row, must not appear in report).
    {
      source: "skillsmp",
      name: "explicit-three",
      listingUrl: "https://skillsmp.example/explicit-three",
      repo: "github.com/acme/suite",
      path: "skills/explicit-three",
    },
    {
      source: "skills.sh",
      name: "explicit-three",
      listingUrl: "https://skills.sh.example/explicit-three",
      repo: "github.com/acme/suite",
      path: "skills/explicit-three",
    },
    {
      source: "agentskill.sh",
      name: "explicit-three",
      listingUrl: "https://agentskill.example/explicit-three",
      repo: "github.com/acme/suite",
      path: "skills/explicit-three",
    },
    // Content match with competing origins and a hidden listing.
    {
      source: "skillsmp",
      name: "contested",
      listingUrl: "https://skillsmp.example/contested",
      repo: "github.com/acme/origin-one",
      path: "skills/contested",
      contentHash: "sha256:contested-hash",
    },
    {
      source: "skills.sh",
      name: "contested",
      listingUrl: "https://skills.sh.example/contested",
      repo: "github.com/acme/origin-two",
      path: "skills/contested",
      contentHash: "sha256:contested-hash",
    },
    {
      source: "skills-directory",
      name: "contested",
      listingUrl: "https://skills-directory.example/contested",
      contentHash: "sha256:contested-hash",
    },
    // Single-origin content match where a hidden listing requires two sites.
    {
      source: "agentskill.sh",
      name: "supported",
      listingUrl: "https://agentskill.example/supported",
      repo: "github.com/acme/verified",
      path: "skills/supported",
      contentHash: "sha256:supported-hash",
    },
    {
      source: "skillsmp",
      name: "supported",
      listingUrl: "https://skillsmp.example/supported",
      contentHash: "sha256:supported-hash",
    },
    // Extra site outside the four launch sources.
    {
      source: "lobehub",
      name: "contested",
      listingUrl: "https://lobehub.example/contested",
      repo: "github.com/acme/outside",
      path: "skills/contested",
      contentHash: "sha256:contested-hash",
    },
  ];

  const report = explainMinimalSiteEvidence(listings);
  assert.deepEqual(report.excludedSources, ["lobehub"]);
  assert.equal(report.excludedRowCount, 1);

  assertMatchesFullMerge(listings, report);

  // Verify duplicate hidden rows retain distinct full-merge IDs (with -2 suffix).
  const unlinkedRows = report.results.filter((row) => row.name === "unlinked");
  assert.equal(unlinkedRows.length, 2);
  assert.notEqual(unlinkedRows[0].resultId, unlinkedRows[1].resultId);
  assert.ok(unlinkedRows[1].resultId.endsWith("-2"));

  // Verify the three-site explicit folder match appears once in full merge and is excluded from hidden evidence.
  const fullMerge = mergeListings(
    listings.filter((item) => launchSet.has(item.source)),
  );
  const explicitGroup = fullMerge.find(
    (group) => group.name === "explicit-three",
  );
  assert.ok(explicitGroup);
  assert.deepEqual(explicitGroup.foundOn, [
    "agentskill.sh",
    "skills.sh",
    "skillsmp",
  ]);
  assert.deepEqual(explicitGroup.origin, {
    repo: "github.com/acme/suite",
    path: "skills/explicit-three",
  });
  assert.equal(
    report.results.some((row) => row.resultId === explicitGroup.id),
    false,
  );

  // Verify competing-origins content match stays unresolved and keeps subset explanations.
  const contestedRow = report.results.find((row) => row.name === "contested");
  assert.ok(contestedRow);
  assert.equal(contestedRow.status, "unresolved");
  assert.equal(contestedRow.origin, null);
  assert.deepEqual(contestedRow.hiddenListings[0].minimalSupportingSets, []);
  assert.deepEqual(
    contestedRow.hiddenListings[0].resolvedInSubsetSubsets.map((entry) => ({
      sources: entry.sources,
      origin: entry.origin,
    })),
    [
      {
        sources: ["skills-directory", "skills.sh"],
        origin: {
          repo: "github.com/acme/origin-two",
          path: "skills/contested",
        },
      },
      {
        sources: ["skills-directory", "skillsmp"],
        origin: {
          repo: "github.com/acme/origin-one",
          path: "skills/contested",
        },
      },
      {
        sources: ["agentskill.sh", "skills-directory", "skills.sh"],
        origin: {
          repo: "github.com/acme/origin-two",
          path: "skills/contested",
        },
      },
      {
        sources: ["agentskill.sh", "skills-directory", "skillsmp"],
        origin: {
          repo: "github.com/acme/origin-one",
          path: "skills/contested",
        },
      },
    ],
  );

  // Verify supported hidden listing still computes minimal supporting site sets from subset replays.
  const supportedRow = report.results.find((row) => row.name === "supported");
  assert.ok(supportedRow);
  assert.equal(supportedRow.status, "resolved");
  assert.deepEqual(supportedRow.origin, {
    repo: "github.com/acme/verified",
    path: "skills/supported",
  });
  assert.deepEqual(supportedRow.hiddenListings[0].minimalSupportingSets, [
    ["agentskill.sh", "skillsmp"],
  ]);
});
