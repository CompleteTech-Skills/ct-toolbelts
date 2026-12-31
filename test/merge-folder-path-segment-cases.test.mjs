import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";

const repo = "github.com/example-lab/monorepo";
const skillName = "shared-skill";

function listing(source, path, extra = {}) {
  return {
    source,
    name: skillName,
    listingUrl: `https://${source}.example/${path ?? "hidden"}`,
    ...(path === undefined ? {} : { repo, path }),
    ...extra,
  };
}

function summarize(groups) {
  return groups
    .map(({ origin, foundOn }) => ({ origin, foundOn }))
    .sort((left, right) => {
      const a = left.origin?.path ?? "~";
      const b = right.origin?.path ?? "~";
      return a < b ? -1 : a > b ? 1 : 0;
    });
}

function permutationsWithSeed(values, seed, count = 32) {
  let state = seed >>> 0;
  const random = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
  return Array.from({ length: count }, () => {
    const result = [...values];
    for (let index = result.length - 1; index > 0; index -= 1) {
      const swap = Math.floor(random() * (index + 1));
      [result[index], result[swap]] = [result[swap], result[index]];
    }
    return result;
  });
}

function assertEveryPermutation(input, expected) {
  expected = [...expected].sort((left, right) => {
    const a = left.origin?.path ?? "~";
    const b = right.origin?.path ?? "~";
    return a < b ? -1 : a > b ? 1 : 0;
  });
  for (const shuffled of permutationsWithSeed(input, 0x71c0ffee)) {
    assert.deepEqual(summarize(mergeListings(shuffled)), expected);
  }
}

test("keeps monorepo folder segments distinct and attributes evidence exactly", () => {
  const root = listing("root-site", ".");
  const parent = listing("parent-site", "packages/shared-skill", {
    contentHash: "shared-parent-child-content",
  });
  const nestedOne = listing(
    "nested-one",
    "packages/shared-skill/tools/shared-skill",
    {
      contentHash: "shared-parent-child-content",
    },
  );
  const nestedTwo = listing(
    "nested-two",
    "packages/shared-skill/tools/shared-skill",
  );
  const prefixSibling = listing(
    "prefix-sibling",
    "packages/shared-skill-tools/shared-skill",
  );
  const dottedSibling = listing("dotted-sibling", "packages/shared-skill.docs");
  const sameTailOne = listing("same-tail-one", "teams/one/shared-skill");
  const sameTailTwo = listing("same-tail-two", "teams/two/shared-skill");

  const explicit = [
    root,
    parent,
    nestedOne,
    nestedTwo,
    prefixSibling,
    dottedSibling,
    sameTailOne,
    sameTailTwo,
  ];
  const explicitExpected = [
    { origin: { repo, path: "." }, foundOn: ["root-site"] },
    {
      origin: { repo, path: "packages/shared-skill-tools/shared-skill" },
      foundOn: ["prefix-sibling"],
    },
    {
      origin: { repo, path: "packages/shared-skill.docs" },
      foundOn: ["dotted-sibling"],
    },
    {
      origin: { repo, path: "packages/shared-skill" },
      foundOn: ["parent-site"],
    },
    {
      origin: { repo, path: "packages/shared-skill/tools/shared-skill" },
      foundOn: ["nested-one", "nested-two"],
    },
    {
      origin: { repo, path: "teams/one/shared-skill" },
      foundOn: ["same-tail-one"],
    },
    {
      origin: { repo, path: "teams/two/shared-skill" },
      foundOn: ["same-tail-two"],
    },
  ];
  assertEveryPermutation(explicit, explicitExpected);

  const sharedContentWithoutOrigin = listing("hidden-shared", undefined, {
    contentHash: "shared-parent-child-content",
  });
  const sharedEvidence = [...explicit, sharedContentWithoutOrigin];
  assertEveryPermutation(sharedEvidence, [
    ...explicitExpected.slice(0, 2),
    { origin: null, foundOn: ["hidden-shared"] },
    ...explicitExpected.slice(2),
  ]);

  const uniqueCopy = listing("unique-copy-site", "examples/shared-skill", {
    contentHash: "unique-copy-content",
  });
  const uniquelyMatchedWithoutOrigin = listing(
    "hidden-unique-copy",
    undefined,
    {
      contentHash: "unique-copy-content",
    },
  );
  const uniqueEvidence = [
    ...sharedEvidence,
    uniqueCopy,
    uniquelyMatchedWithoutOrigin,
  ];
  assertEveryPermutation(uniqueEvidence, [
    ...explicitExpected.slice(0, 2),
    { origin: null, foundOn: ["hidden-shared"] },
    ...explicitExpected.slice(2),
    {
      origin: { repo, path: "examples/shared-skill" },
      foundOn: ["hidden-unique-copy", "unique-copy-site"],
    },
  ]);
});
