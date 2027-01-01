import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { describeMergeSiteAgreement } from "../packages/core/src/merge-site-agreement.ts";
import { resolveMergedSkillOrigin } from "../packages/core/src/merged-skill-origin.ts";

const compare = (left, right) => (left < right ? -1 : left > right ? 1 : 0);

const originKey = (origin) =>
  JSON.stringify([origin.repo, origin.path ?? null]);

const makeListing = (source, name, key, extra = {}) => ({
  source,
  name,
  listingUrl: `https://${source}.example/${key}`,
  ...extra,
});

function deepFreeze(value) {
  if (value === null || typeof value !== "object") return value;
  Object.freeze(value);
  for (const key of Object.keys(value)) {
    deepFreeze(value[key]);
  }
  return value;
}

function independentPairwiseAgreement(mergedResults) {
  const sites = [
    ...new Set(
      mergedResults.flatMap((merged) =>
        merged.listings.map(({ source }) => source),
      ),
    ),
  ].sort(compare);

  const pickRepresentatives = (merged, position, site) => {
    const byName = new Map();
    for (const listing of merged.listings) {
      if (listing.source !== site) continue;
      const existing = byName.get(listing.name);
      if (
        existing !== undefined &&
        compare(existing.listingUrl, listing.listingUrl) <= 0
      ) {
        continue;
      }
      byName.set(listing.name, {
        resultPosition: position + 1,
        id: merged.id,
        listingUrl: listing.listingUrl,
        origin: merged.origin,
      });
    }
    return byName;
  };

  const report = [];
  for (let i = 0; i < sites.length; i += 1) {
    const firstSite = sites[i];
    for (let j = i + 1; j < sites.length; j += 1) {
      const secondSite = sites[j];
      const sharedOrigins = new Map();
      let sharedResultCount = 0;
      let sharedUnknownOriginResultCount = 0;

      for (const merged of mergedResults) {
        const hasFirst = merged.listings.some(
          ({ source }) => source === firstSite,
        );
        const hasSecond = merged.listings.some(
          ({ source }) => source === secondSite,
        );
        if (!hasFirst || !hasSecond) continue;
        sharedResultCount += 1;
        const resolved = resolveMergedSkillOrigin(merged);
        if (resolved.status !== "resolved") {
          sharedUnknownOriginResultCount += 1;
        } else {
          const exact = { repo: resolved.repo, path: resolved.path };
          sharedOrigins.set(originKey(exact), exact);
        }
      }

      const sameNameSeparateResults = [];
      for (let firstPos = 0; firstPos < mergedResults.length; firstPos += 1) {
        const firstReps = pickRepresentatives(
          mergedResults[firstPos],
          firstPos,
          firstSite,
        );
        if (firstReps.size === 0) continue;
        const sortedNames = [...firstReps.keys()].sort(compare);
        for (
          let secondPos = 0;
          secondPos < mergedResults.length;
          secondPos += 1
        ) {
          if (firstPos === secondPos) continue;
          const secondReps = pickRepresentatives(
            mergedResults[secondPos],
            secondPos,
            secondSite,
          );
          for (const name of sortedNames) {
            const second = secondReps.get(name);
            if (second === undefined) continue;
            sameNameSeparateResults.push({
              name,
              first: firstReps.get(name),
              second,
            });
          }
        }
      }

      report.push({
        firstSite,
        secondSite,
        sharedResultCount,
        sharedExactOrigins: [...sharedOrigins.values()].sort(
          (left, right) =>
            compare(left.repo, right.repo) ||
            compare(left.path ?? "", right.path ?? ""),
        ),
        sharedUnknownOriginResultCount,
        sameNameSeparateResults,
      });
    }
  }
  return report;
}

function buildOverlappingListings() {
  return [
    // Shared exact origin across all three sites with several aliases and repeated listings
    makeListing("gamma", "zeta-alias", "z-2", {
      repo: "github.com/example/shared",
      path: "skills/core",
    }),
    makeListing("gamma", "zeta-alias", "z-1", {
      repo: "github.com/example/shared",
      path: "skills/core",
    }),
    makeListing("alpha", "alpha-alias", "a-2", {
      repo: "github.com/example/shared",
      path: "skills/core",
    }),
    makeListing("alpha", "alpha-alias", "a-1", {
      repo: "github.com/example/shared",
      path: "skills/core",
    }),
    makeListing("alpha", "beta-alias", "b-2", {
      repo: "github.com/example/shared",
      path: "skills/core",
    }),
    makeListing("alpha", "beta-alias", "b-1", {
      repo: "github.com/example/shared",
      path: "skills/core",
    }),
    makeListing("beta", "alpha-alias", "ba-1", {
      repo: "github.com/example/shared",
      path: "skills/core",
    }),
    makeListing("beta", "beta-alias", "bb-1", {
      repo: "github.com/example/shared",
      path: "skills/core",
    }),
    // Distinct folders with colliding aliases on alpha, beta, and gamma
    makeListing("beta", "alpha-alias", "other-b", {
      repo: "github.com/example/other",
      path: "skills/one",
    }),
    makeListing("beta", "beta-alias", "other-b-2", {
      repo: "github.com/example/other",
      path: "skills/one",
    }),
    makeListing("gamma", "alpha-alias", "other-g", {
      repo: "github.com/example/other",
      path: "skills/two",
    }),
    makeListing("alpha", "zeta-alias", "other-a", {
      repo: "github.com/example/other",
      path: "skills/three",
    }),
    // Shared unknown origin via contentHash across alpha and beta
    makeListing("alpha", "hash-skill", "h-a-2", {
      contentHash: "sha256:shared-content",
    }),
    makeListing("alpha", "hash-skill", "h-a-1", {
      contentHash: "sha256:shared-content",
    }),
    makeListing("beta", "hash-skill", "h-b-1", {
      contentHash: "sha256:shared-content",
    }),
    // Shared unknown origin via repo + refAndPath without explicit path
    makeListing("beta", "branch-skill", "br-b", {
      repo: "github.com/example/branch-only",
      refAndPath: "main/skills/branch",
    }),
    makeListing("gamma", "branch-skill", "br-g", {
      repo: "github.com/example/branch-only",
      refAndPath: "main/skills/branch",
    }),
    // Standalone namesake with no origin
    makeListing("gamma", "hash-skill", "h-g-only"),
  ];
}

test("matches independent pairwise calculation across overlapping aliases, repeated listings, unknown origins, and three site orders", () => {
  const base = mergeListings(buildOverlappingListings());
  const variants = [
    base,
    [...base].reverse(),
    [
      ...base.filter((item) => item.listings.some((l) => l.source === "gamma")),
      ...base.filter((item) =>
        item.listings.every((l) => l.source !== "gamma"),
      ),
    ],
  ];

  for (const merged of variants) {
    const expected = independentPairwiseAgreement(merged);
    const actual = describeMergeSiteAgreement(merged);
    assert.deepEqual(actual, expected);
  }
});

test("keeps different folders distinct even when names coincide and preserves representative URL choice", () => {
  const merged = mergeListings([
    makeListing("alpha", "common", "u-late", {
      repo: "github.com/example/r",
      path: "folder-a",
    }),
    makeListing("alpha", "common", "u-early", {
      repo: "github.com/example/r",
      path: "folder-a",
    }),
    makeListing("alpha", "common", "u-mid", {
      repo: "github.com/example/r",
      path: "folder-a",
    }),
    makeListing("beta", "common", "v-late", {
      repo: "github.com/example/r",
      path: "folder-b",
    }),
    makeListing("beta", "common", "v-early", {
      repo: "github.com/example/r",
      path: "folder-b",
    }),
  ]);

  assert.equal(merged.length, 2);
  const report = describeMergeSiteAgreement(merged);
  assert.deepEqual(report, independentPairwiseAgreement(merged));
  assert.equal(report.length, 1);
  assert.equal(report[0].sharedResultCount, 0);
  assert.equal(report[0].sameNameSeparateResults.length, 1);
  assert.equal(
    report[0].sameNameSeparateResults[0].first.listingUrl,
    "https://alpha.example/u-early",
  );
  assert.equal(
    report[0].sameNameSeparateResults[0].second.listingUrl,
    "https://beta.example/v-early",
  );
});

test("orders namesake pairs by site pair, first position, second position, and name", () => {
  const merged = mergeListings([
    makeListing("alpha", "b-name", "p1-b", {
      repo: "github.com/example/o1",
      path: "p1",
    }),
    makeListing("alpha", "a-name", "p1-a", {
      repo: "github.com/example/o1",
      path: "p1",
    }),
    makeListing("beta", "b-name", "p2-b", {
      repo: "github.com/example/o2",
      path: "p2",
    }),
    makeListing("beta", "a-name", "p2-a", {
      repo: "github.com/example/o2",
      path: "p2",
    }),
    makeListing("beta", "b-name", "p3-b", {
      repo: "github.com/example/o3",
      path: "p3",
    }),
    makeListing("beta", "a-name", "p3-a", {
      repo: "github.com/example/o3",
      path: "p3",
    }),
  ]);

  const report = describeMergeSiteAgreement(merged);
  assert.deepEqual(report, independentPairwiseAgreement(merged));
  assert.deepEqual(
    report[0].sameNameSeparateResults.map(({ first, second, name }) => [
      first.resultPosition,
      second.resultPosition,
      name,
    ]),
    [
      [1, 2, "a-name"],
      [1, 2, "b-name"],
      [1, 3, "a-name"],
      [1, 3, "b-name"],
    ],
  );
});

test("handles deeply frozen input without mutating it", () => {
  const raw = mergeListings(buildOverlappingListings());
  const snapshot = structuredClone(raw);
  const frozen = deepFreeze(raw);

  const report = describeMergeSiteAgreement(frozen);
  assert.deepEqual(report, independentPairwiseAgreement(snapshot));
  assert.deepEqual(frozen, snapshot);
});

test("reads listings linearly on a large mostly disjoint fixture", () => {
  const resultCount = 400;
  const rawListings = [];
  for (let i = 0; i < resultCount; i += 1) {
    const site = i % 3 === 0 ? "alpha" : i % 3 === 1 ? "beta" : "gamma";
    rawListings.push(
      makeListing(site, `unique-skill-${i}`, `item-${i}`, {
        repo: `github.com/example/repo-${i}`,
        path: `skills/${i}`,
      }),
    );
  }
  // Add one namesake pair across alpha and beta
  rawListings.push(
    makeListing("alpha", "rare-twin", "twin-a", {
      repo: "github.com/example/twin-a",
      path: "skills/twin",
    }),
    makeListing("beta", "rare-twin", "twin-b", {
      repo: "github.com/example/twin-b",
      path: "skills/twin",
    }),
  );

  const merged = mergeListings(rawListings);
  let listingArrayReads = 0;
  let listingFieldReads = 0;

  const instrumented = merged.map((item) => {
    const trackedListings = item.listings.map((entry) => ({
      get source() {
        listingFieldReads += 1;
        return entry.source;
      },
      get name() {
        listingFieldReads += 1;
        return entry.name;
      },
      get listingUrl() {
        listingFieldReads += 1;
        return entry.listingUrl;
      },
      get repo() {
        return entry.repo;
      },
      get path() {
        return entry.path;
      },
      get refAndPath() {
        return entry.refAndPath;
      },
      get contentHash() {
        return entry.contentHash;
      },
    }));
    return {
      id: item.id,
      origin: item.origin,
      foundOn: item.foundOn,
      get listings() {
        listingArrayReads += 1;
        return trackedListings;
      },
    };
  });

  const report = describeMergeSiteAgreement(instrumented);
  assert.equal(report.length, 3);
  const alphaBeta = report.find(
    ({ firstSite, secondSite }) =>
      firstSite === "alpha" && secondSite === "beta",
  );
  assert.equal(alphaBeta.sameNameSeparateResults.length, 1);
  assert.equal(alphaBeta.sameNameSeparateResults[0].name, "rare-twin");

  // Linear bound: each result's listings array read once (no quadratic rescanning)
  assert.ok(
    listingArrayReads <= merged.length * 2,
    `expected linear listings reads (<= ${merged.length * 2}), got ${listingArrayReads}`,
  );
  assert.ok(
    listingFieldReads <= merged.length * 6,
    `expected linear field reads (<= ${merged.length * 6}), got ${listingFieldReads}`,
  );
});
