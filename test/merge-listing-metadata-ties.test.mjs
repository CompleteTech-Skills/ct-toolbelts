import assert from "node:assert/strict";
import test from "node:test";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";

const compare = (left, right) => (left < right ? -1 : left > right ? 1 : 0);

function canonicalize(value) {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalize(item));
  }
  if (value !== null && typeof value === "object") {
    const sorted = {};
    for (const key of Object.keys(value).sort(compare)) {
      if (value[key] !== undefined) {
        sorted[key] = canonicalize(value[key]);
      }
    }
    return sorted;
  }
  return value;
}

function permutations(items) {
  if (items.length <= 1) return [items.slice()];
  const result = [];
  for (let index = 0; index < items.length; index += 1) {
    const current = items[index];
    const rest = [...items.slice(0, index), ...items.slice(index + 1)];
    for (const tail of permutations(rest)) {
      result.push([current, ...tail]);
    }
  }
  return result;
}

function reverseObjectKeys(value) {
  if (Array.isArray(value)) {
    return value.map((item) => reverseObjectKeys(item));
  }
  if (value !== null && typeof value === "object") {
    const reversed = {};
    for (const key of Object.keys(value).reverse()) {
      reversed[key] = reverseObjectKeys(value[key]);
    }
    return reversed;
  }
  return value;
}

function makePrimaryBase() {
  return {
    name: "shared-check",
    listingUrl: "https://catalog.example/skills/shared-check",
    description: "Check shared metadata tie handling.",
    provider: "example-org",
    repo: "github.com/example-org/shared-skills",
    path: "skills/shared-check",
  };
}

function makeFixtures() {
  const shared = makePrimaryBase();
  const alphaFirst = {
    source: "alpha",
    ...shared,
    categories: ["quality", "release"],
    tags: ["audit", "ci"],
    scores: [{ label: "stars", value: 42, max: 100 }],
    official: { basis: "repo-owner" },
  };
  const alphaSecond = {
    source: "alpha",
    ...shared,
    categories: ["security"],
    tags: ["policy"],
    scores: [{ label: "quality", value: 98, max: 100 }],
    official: { basis: "registry-verified" },
  };
  const betaListing = {
    source: "beta",
    ...shared,
    categories: ["automation"],
    tags: ["lint", "release"],
    scores: [{ label: "downloads", value: 1200 }],
    official: { basis: "publisher-domain" },
  };
  const gammaListing = {
    source: "gamma",
    ...shared,
    categories: ["documentation"],
    tags: ["docs"],
    scores: [{ label: "rating", value: "A+", max: 5 }],
    official: { basis: "community-verified" },
  };
  const sameNameOther = {
    source: "beta",
    name: "shared-check",
    listingUrl: "https://catalog.example/skills/other-shared-check",
    description: "Different skill sharing the same display name.",
    provider: "other-org",
    repo: "github.com/other-org/alt-skills",
    path: "skills/shared-check",
    categories: ["testing"],
    tags: ["alternate"],
    scores: [{ label: "stars", value: 7, max: 100 }],
    official: { basis: "other-owner" },
  };

  return {
    alphaFirst,
    alphaSecond,
    betaListing,
    gammaListing,
    sameNameOther,
  };
}

function makeReplies({
  alphaOrder,
  betaOrder,
  alphaFirst,
  alphaSecond,
  betaListing,
  gammaListing,
  sameNameOther,
}) {
  return [
    {
      source: "alpha",
      results:
        alphaOrder === "forward"
          ? [alphaFirst, alphaSecond]
          : [alphaSecond, alphaFirst],
      more: true,
    },
    {
      source: "beta",
      results:
        betaOrder === "forward"
          ? [betaListing, sameNameOther]
          : [sameNameOther, betaListing],
      more: false,
    },
    {
      source: "gamma",
      results: [gammaListing],
      more: false,
    },
  ];
}

test("losslessly merges tied metadata across source and record permutations", () => {
  const fixtures = makeFixtures();
  const skipped = [
    {
      source: "slow",
      reason: "timeout",
      message: "Source search timed out.",
    },
  ];

  const expectedPrimaryEvidence = [
    fixtures.alphaFirst,
    fixtures.alphaSecond,
    fixtures.betaListing,
    fixtures.gammaListing,
  ];

  let baseline = null;

  for (const alphaOrder of ["forward", "reverse"]) {
    for (const betaOrder of ["forward", "reverse"]) {
      const replies = makeReplies({ alphaOrder, betaOrder, ...fixtures });
      for (const permutedFound of permutations(replies)) {
        const combined = combineSearchResults({
          found: permutedFound,
          skipped,
        });
        const normalized = canonicalize(combined);

        if (baseline === null) {
          baseline = normalized;
        } else {
          assert.deepEqual(normalized, baseline);
        }

        assert.equal(combined.results.length, 2);
        assert.deepEqual(combined.moreSources, ["alpha"]);
        assert.deepEqual(combined.skipped, skipped);

        const primary = combined.results.find(
          (row) => row.origin?.repo === "github.com/example-org/shared-skills",
        );
        const separate = combined.results.find(
          (row) => row.origin?.repo === "github.com/other-org/alt-skills",
        );

        assert.ok(primary);
        assert.ok(separate);
        assert.notEqual(primary.id, separate.id);

        assert.deepEqual(Object.keys(primary).sort(compare), [
          "foundOn",
          "id",
          "listings",
          "name",
          "origin",
        ]);
        assert.deepEqual(primary.origin, {
          repo: "github.com/example-org/shared-skills",
          path: "skills/shared-check",
        });
        assert.deepEqual(primary.foundOn, ["alpha", "beta", "gamma"]);
        assert.equal(primary.listings.length, 4);

        for (const expectedItem of expectedPrimaryEvidence) {
          const matches = primary.listings.filter(
            (actualItem) =>
              actualItem.source === expectedItem.source &&
              JSON.stringify(canonicalize(actualItem)) ===
                JSON.stringify(canonicalize(expectedItem)),
          );
          assert.equal(matches.length, 1);
        }

        assert.deepEqual(
          primary.listings
            .filter((item) => item.source === "alpha")
            .map((item) => canonicalize(item.official))
            .sort((left, right) =>
              compare(JSON.stringify(left), JSON.stringify(right)),
            ),
          canonicalize([
            fixtures.alphaFirst.official,
            fixtures.alphaSecond.official,
          ]).sort((left, right) =>
            compare(JSON.stringify(left), JSON.stringify(right)),
          ),
        );

        assert.deepEqual(separate.origin, {
          repo: "github.com/other-org/alt-skills",
          path: "skills/shared-check",
        });
        assert.equal(separate.name, primary.name);
        assert.deepEqual(separate.foundOn, ["beta"]);
        assert.equal(separate.listings.length, 1);
        assert.deepEqual(
          canonicalize(separate.listings[0]),
          canonicalize(fixtures.sameNameOther),
        );
      }
    }
  }
});

test("treats nested object key order as equivalent for tied metadata", () => {
  const fixtures = makeFixtures();
  const forwardReplies = makeReplies({
    alphaOrder: "forward",
    betaOrder: "forward",
    ...fixtures,
  });
  const reversedKeyReplies = makeReplies({
    alphaOrder: "reverse",
    betaOrder: "reverse",
    alphaFirst: reverseObjectKeys(fixtures.alphaFirst),
    alphaSecond: reverseObjectKeys(fixtures.alphaSecond),
    betaListing: reverseObjectKeys(fixtures.betaListing),
    gammaListing: reverseObjectKeys(fixtures.gammaListing),
    sameNameOther: reverseObjectKeys(fixtures.sameNameOther),
  }).reverse();

  const fromForward = combineSearchResults({
    found: forwardReplies,
    skipped: [],
  });
  const fromReversedKeys = combineSearchResults({
    found: reversedKeyReplies,
    skipped: [],
  });

  assert.deepEqual(canonicalize(fromReversedKeys), canonicalize(fromForward));
});
