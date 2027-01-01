import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { describeMergeSiteAgreement } from "../packages/core/src/merge-site-agreement.ts";

const SHARED_NAME = "shared-triangle-skill";

const ORIGINS = {
  alphaBeta: {
    repo: "github.com/example/alpha-beta",
    path: "skills/shared-triangle-skill",
  },
  alphaGamma: {
    repo: "github.com/example/alpha-gamma",
    path: "skills/shared-triangle-skill",
  },
  betaGamma: {
    repo: "github.com/example/beta-gamma",
    path: "skills/shared-triangle-skill",
  },
};

const compare = (left, right) => (left < right ? -1 : left > right ? 1 : 0);

const makeListing = (source, key, origin, extra = {}) => ({
  source,
  name: SHARED_NAME,
  listingUrl: `https://${source}.example/${key}`,
  repo: origin.repo,
  path: origin.path,
  ...extra,
});

function triangleListings() {
  return [
    makeListing("alpha", "alpha-beta", ORIGINS.alphaBeta, {
      fixtureId: "ab-alpha",
    }),
    makeListing("beta", "alpha-beta", ORIGINS.alphaBeta, {
      fixtureId: "ab-beta",
    }),
    makeListing("alpha", "alpha-gamma", ORIGINS.alphaGamma, {
      fixtureId: "ag-alpha",
    }),
    makeListing("gamma", "alpha-gamma", ORIGINS.alphaGamma, {
      fixtureId: "ag-gamma",
    }),
    makeListing("beta", "beta-gamma", ORIGINS.betaGamma, {
      fixtureId: "bg-beta",
    }),
    makeListing("gamma", "beta-gamma", ORIGINS.betaGamma, {
      fixtureId: "bg-gamma",
    }),
  ];
}

function enumerateExpectedAgreement(mergedResults) {
  const sites = [
    ...new Set(
      mergedResults.flatMap((result) =>
        result.listings.map((item) => item.source),
      ),
    ),
  ].sort(compare);

  const pickRepresentative = (result, resultPosition, site) => {
    const matching = result.listings
      .filter((item) => item.source === site && item.name === SHARED_NAME)
      .sort((left, right) => compare(left.listingUrl, right.listingUrl));
    if (matching.length === 0) return null;
    return {
      resultPosition,
      id: result.id,
      listingUrl: matching[0].listingUrl,
      origin: result.origin,
    };
  };

  const pairs = [];
  for (let i = 0; i < sites.length; i += 1) {
    for (let j = i + 1; j < sites.length; j += 1) {
      const firstSite = sites[i];
      const secondSite = sites[j];
      const sharedOrigins = [];
      let sharedResultCount = 0;
      let sharedUnknownOriginResultCount = 0;

      for (const result of mergedResults) {
        const memberSites = new Set(result.listings.map((item) => item.source));
        if (!memberSites.has(firstSite) || !memberSites.has(secondSite)) {
          continue;
        }
        sharedResultCount += 1;
        if (result.origin?.repo && result.origin?.path) {
          sharedOrigins.push({
            repo: result.origin.repo,
            path: result.origin.path,
          });
        } else {
          sharedUnknownOriginResultCount += 1;
        }
      }

      sharedOrigins.sort(
        (left, right) =>
          compare(left.repo, right.repo) || compare(left.path, right.path),
      );

      const sameNameSeparateResults = [];
      for (let firstIdx = 0; firstIdx < mergedResults.length; firstIdx += 1) {
        const first = pickRepresentative(
          mergedResults[firstIdx],
          firstIdx + 1,
          firstSite,
        );
        if (first === null) continue;
        for (
          let secondIdx = 0;
          secondIdx < mergedResults.length;
          secondIdx += 1
        ) {
          if (firstIdx === secondIdx) continue;
          const second = pickRepresentative(
            mergedResults[secondIdx],
            secondIdx + 1,
            secondSite,
          );
          if (second === null) continue;
          sameNameSeparateResults.push({
            name: SHARED_NAME,
            first,
            second,
          });
        }
      }

      pairs.push({
        firstSite,
        secondSite,
        sharedResultCount,
        sharedExactOrigins: sharedOrigins,
        sharedUnknownOriginResultCount,
        sameNameSeparateResults,
      });
    }
  }
  return pairs;
}

function membershipByOrigin(mergedResults) {
  return new Map(
    mergedResults.map((result) => [
      `${result.origin.repo}#${result.origin.path}`,
      result.foundOn,
    ]),
  );
}

function originKey(origin) {
  return `${origin.repo}#${origin.path}`;
}

function allRetainedFixtureIds(mergedResults) {
  return mergedResults
    .flatMap((result) => result.listings.map((item) => item.fixtureId))
    .sort(compare);
}

function findByOrigin(mergedResults, origin) {
  return mergedResults.find(
    (result) =>
      result.origin?.repo === origin.repo &&
      result.origin?.path === origin.path,
  );
}

function rotate(items, offset) {
  return [...items.slice(offset), ...items.slice(0, offset)];
}

test("three pairwise site agreements do not imply a single three-site skill", () => {
  const input = triangleListings();
  const merged = mergeListings(input);

  assert.equal(merged.length, 3);
  assert.deepEqual(
    merged.map((result) => result.foundOn),
    [
      ["alpha", "beta"],
      ["alpha", "gamma"],
      ["beta", "gamma"],
    ],
  );
  assert.equal(
    merged.filter((result) => result.foundOn.length === 3).length,
    0,
  );
  assert.deepEqual(
    allRetainedFixtureIds(merged),
    input.map((item) => item.fixtureId).sort(compare),
  );

  for (const result of merged) {
    assert.equal(result.name, SHARED_NAME);
    assert.equal(result.listings.length, 2);
    for (const item of result.listings) {
      assert.equal(item.repo, result.origin.repo);
      assert.equal(item.path, result.origin.path);
    }
  }

  const report = describeMergeSiteAgreement(merged);
  const expected = enumerateExpectedAgreement(merged);
  assert.deepEqual(report, expected);
  assert.deepEqual(
    report.map(({ firstSite, secondSite, sharedResultCount }) => [
      firstSite,
      secondSite,
      sharedResultCount,
    ]),
    [
      ["alpha", "beta", 1],
      ["alpha", "gamma", 1],
      ["beta", "gamma", 1],
    ],
  );
  assert.deepEqual(
    report.map(({ sharedExactOrigins }) => sharedExactOrigins),
    [[ORIGINS.alphaBeta], [ORIGINS.alphaGamma], [ORIGINS.betaGamma]],
  );
  for (const entry of report) {
    assert.equal(entry.sharedUnknownOriginResultCount, 0);
    assert.equal(entry.sameNameSeparateResults.length, 3);
  }
});

test("adding then removing a fourth listing on the missing site changes only that origin", () => {
  const baseInput = triangleListings();
  const baseMerged = mergeListings(baseInput);
  const baseReport = describeMergeSiteAgreement(baseMerged);

  const missingSiteListing = makeListing(
    "gamma",
    "alpha-beta-third-site",
    ORIGINS.alphaBeta,
    { fixtureId: "ab-gamma-added" },
  );
  const expandedInput = [...baseInput, missingSiteListing];
  const expandedMerged = mergeListings(expandedInput);

  assert.equal(expandedMerged.length, 3);
  const expandedMembership = membershipByOrigin(expandedMerged);
  assert.deepEqual(expandedMembership.get(originKey(ORIGINS.alphaBeta)), [
    "alpha",
    "beta",
    "gamma",
  ]);
  assert.deepEqual(expandedMembership.get(originKey(ORIGINS.alphaGamma)), [
    "alpha",
    "gamma",
  ]);
  assert.deepEqual(expandedMembership.get(originKey(ORIGINS.betaGamma)), [
    "beta",
    "gamma",
  ]);

  assert.deepEqual(
    findByOrigin(expandedMerged, ORIGINS.alphaBeta)?.listings.map(
      (item) => item.fixtureId,
    ),
    ["ab-alpha", "ab-beta", "ab-gamma-added"],
  );
  assert.deepEqual(
    findByOrigin(expandedMerged, ORIGINS.alphaGamma)?.listings.map(
      (item) => item.fixtureId,
    ),
    ["ag-alpha", "ag-gamma"],
  );
  assert.deepEqual(
    findByOrigin(expandedMerged, ORIGINS.betaGamma)?.listings.map(
      (item) => item.fixtureId,
    ),
    ["bg-beta", "bg-gamma"],
  );

  const expandedReport = describeMergeSiteAgreement(expandedMerged);
  assert.deepEqual(expandedReport, enumerateExpectedAgreement(expandedMerged));
  assert.deepEqual(
    expandedReport.map(({ firstSite, secondSite, sharedResultCount }) => [
      firstSite,
      secondSite,
      sharedResultCount,
    ]),
    [
      ["alpha", "beta", 1],
      ["alpha", "gamma", 2],
      ["beta", "gamma", 2],
    ],
  );
  assert.deepEqual(
    expandedReport.map(({ sharedExactOrigins }) => sharedExactOrigins),
    [
      [ORIGINS.alphaBeta],
      [ORIGINS.alphaBeta, ORIGINS.alphaGamma],
      [ORIGINS.alphaBeta, ORIGINS.betaGamma],
    ],
  );

  const reducedInput = expandedInput.filter(
    (item) => item.fixtureId !== "ab-gamma-added",
  );
  const reducedMerged = mergeListings(reducedInput);
  const reducedReport = describeMergeSiteAgreement(reducedMerged);

  assert.deepEqual(reducedMerged, baseMerged);
  assert.deepEqual(reducedReport, baseReport);
  assert.deepEqual(reducedReport, enumerateExpectedAgreement(reducedMerged));
});

test("repeated rows on an existing site never inflate site counts or merge separate folders", () => {
  const baseInput = triangleListings();
  const withRepeats = [
    ...baseInput,
    makeListing("alpha", "alpha-beta-repeat", ORIGINS.alphaBeta, {
      fixtureId: "ab-alpha-repeat",
    }),
    makeListing("beta", "alpha-beta-repeat", ORIGINS.alphaBeta, {
      fixtureId: "ab-beta-repeat",
    }),
    makeListing("gamma", "beta-gamma-repeat", ORIGINS.betaGamma, {
      fixtureId: "bg-gamma-repeat",
    }),
  ];

  const merged = mergeListings(withRepeats);
  assert.equal(merged.length, 3);
  assert.deepEqual(
    merged.map((result) => result.foundOn),
    [
      ["alpha", "beta"],
      ["alpha", "gamma"],
      ["beta", "gamma"],
    ],
  );
  assert.deepEqual(
    findByOrigin(merged, ORIGINS.alphaBeta)?.listings.map(
      (item) => item.fixtureId,
    ),
    ["ab-alpha", "ab-alpha-repeat", "ab-beta", "ab-beta-repeat"],
  );
  assert.deepEqual(
    findByOrigin(merged, ORIGINS.betaGamma)?.listings.map(
      (item) => item.fixtureId,
    ),
    ["bg-beta", "bg-gamma", "bg-gamma-repeat"],
  );

  const report = describeMergeSiteAgreement(merged);
  assert.deepEqual(report, enumerateExpectedAgreement(merged));
  assert.deepEqual(
    report.map(({ firstSite, secondSite, sharedResultCount }) => [
      firstSite,
      secondSite,
      sharedResultCount,
    ]),
    [
      ["alpha", "beta", 1],
      ["alpha", "gamma", 1],
      ["beta", "gamma", 1],
    ],
  );
  for (const entry of report) {
    assert.equal(entry.sharedExactOrigins.length, 1);
    assert.equal(entry.sharedUnknownOriginResultCount, 0);
  }
});

test("permutations preserve merged output, site agreement, and retained original listings", () => {
  const baseInput = [
    ...triangleListings(),
    makeListing("alpha", "alpha-beta-repeat", ORIGINS.alphaBeta, {
      fixtureId: "ab-alpha-repeat",
    }),
  ];
  const baseSnapshot = structuredClone(baseInput);
  const expectedMerged = mergeListings(baseInput);
  const expectedReport = describeMergeSiteAgreement(expectedMerged);

  const permutations = [
    baseInput,
    [...baseInput].reverse(),
    rotate(baseInput, 1),
    rotate(baseInput, 3),
    rotate(baseInput, 5),
    [
      baseInput[6],
      baseInput[4],
      baseInput[2],
      baseInput[0],
      baseInput[5],
      baseInput[3],
      baseInput[1],
    ],
  ];

  for (const candidate of permutations) {
    const candidateSnapshot = structuredClone(candidate);
    const merged = mergeListings(candidate);
    const report = describeMergeSiteAgreement(merged);

    assert.deepEqual(merged, expectedMerged);
    assert.deepEqual(report, expectedReport);
    assert.deepEqual(report, enumerateExpectedAgreement(merged));
    assert.deepEqual(candidate, candidateSnapshot);
    assert.deepEqual(
      allRetainedFixtureIds(merged),
      baseSnapshot.map((item) => item.fixtureId).sort(compare),
    );
  }

  assert.deepEqual(baseInput, baseSnapshot);
});
