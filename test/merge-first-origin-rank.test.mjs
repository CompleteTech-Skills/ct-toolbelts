import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { buildMergeSourceRankCrosswalk } from "../packages/core/src/merge-source-rank-crosswalk.ts";
import { reportMergeFirstOriginRank } from "../packages/core/src/merge-first-origin-rank.ts";

const repo = "github.com/example/skills";
const path = "skills/hidden-helper";

function listing(source, name, listingUrl, overrides = {}) {
  return { source, name, listingUrl, ...overrides };
}

test("reports first occurrence and first matching origin per site in site order", () => {
  const repeatedAddress = "https://alpha.example/hidden-helper";
  const ordered = [
    listing("alpha", "hidden-helper", repeatedAddress, {
      contentHash: "same-content",
    }),
    listing("beta", "spacer", "https://beta.example/spacer", {
      repo,
      path: "skills/spacer",
    }),
    listing("alpha", "hidden-helper", repeatedAddress, {
      contentHash: "same-content",
      repo,
    }),
    listing("gamma", "hidden-helper", "https://gamma.example/helper", {
      contentHash: "same-content",
    }),
    listing("alpha", "hidden-helper", "https://alpha.example/helper-copy", {
      repo,
      path,
      contentHash: "same-content",
    }),
    listing("beta", "hidden-helper", "https://beta.example/helper", {
      repo,
      path,
      contentHash: "same-content",
    }),
    listing("alpha", "hidden-helper", "https://alpha.example/helper-copy", {
      repo,
      path,
      contentHash: "same-content",
    }),
  ];
  const merged = mergeListings(ordered);
  const crosswalk = buildMergeSourceRankCrosswalk(merged, ordered);
  const entry = crosswalk.entries.find(
    (candidate) => candidate.name === "hidden-helper",
  );
  assert.ok(entry);
  assert.deepEqual(reportMergeFirstOriginRank(entry), {
    id: entry.id,
    name: "hidden-helper",
    attribution: { status: "resolved", repo, path },
    sites: [
      {
        source: "alpha",
        firstOccurrencePosition: 1,
        firstExplicitOriginPosition: 3,
      },
      {
        source: "beta",
        firstOccurrencePosition: 2,
        firstExplicitOriginPosition: 2,
      },
      {
        source: "gamma",
        firstOccurrencePosition: 1,
        firstExplicitOriginPosition: null,
      },
    ],
  });
});

test("keeps same display names at different resolved paths separate", () => {
  const one = listing("alpha", "helper", "https://alpha.example/helper-one", {
    repo,
    path: "skills/one",
  });
  const two = listing("beta", "helper", "https://beta.example/helper-two", {
    repo,
    path: "skills/two",
  });
  const crosswalk = buildMergeSourceRankCrosswalk(mergeListings([one, two]), [
    one,
    two,
  ]);
  assert.equal(crosswalk.entries.length, 2);
  assert.deepEqual(
    crosswalk.entries.map((entry) => reportMergeFirstOriginRank(entry).sites),
    [
      [
        {
          source: "alpha",
          firstOccurrencePosition: 1,
          firstExplicitOriginPosition: 1,
        },
      ],
      [
        {
          source: "beta",
          firstOccurrencePosition: 1,
          firstExplicitOriginPosition: 1,
        },
      ],
    ],
  );
});

test("leaves explicit origin positions empty for ambiguous attribution", () => {
  const one = listing("alpha", "conflict", "https://alpha.example/conflict", {
    repo: "github.com/one/skills",
    path: "skills/conflict",
  });
  const two = listing("beta", "conflict", "https://beta.example/conflict", {
    repo: "github.com/two/skills",
    path: "skills/conflict",
  });
  const merged = [
    {
      id: "ambiguous-group",
      name: "conflict",
      origin: { repo: "github.com/one/skills", path: "skills/conflict" },
      foundOn: ["alpha", "beta"],
      listings: [one, two],
    },
  ];
  const crosswalk = buildMergeSourceRankCrosswalk(merged, [one, two]);
  assert.deepEqual(reportMergeFirstOriginRank(crosswalk.entries[0]), {
    id: "ambiguous-group",
    name: "conflict",
    attribution: { status: "ambiguous", reason: "multiple-repositories" },
    sites: [
      {
        source: "alpha",
        firstOccurrencePosition: 1,
        firstExplicitOriginPosition: null,
      },
      {
        source: "beta",
        firstOccurrencePosition: 1,
        firstExplicitOriginPosition: null,
      },
    ],
  });
});
