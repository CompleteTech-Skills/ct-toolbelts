import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";

const SHARED_NAME = "double-content-skill";

const HASH_ALPHA = "a".repeat(64);
const HASH_BETA = "b".repeat(64);

const CENTER_ORIGIN = {
  repo: "github.com/example-org/center-pack",
  path: "skills/double-content-skill",
};
const LEFT_ORIGIN = {
  repo: "github.com/example-org/left-pack",
  path: "skills/double-content-skill",
};
const RIGHT_ORIGIN = {
  repo: "github.com/example-org/right-pack",
  path: "skills/double-content-skill",
};

const compare = (left, right) => (left < right ? -1 : left > right ? 1 : 0);

function makeListing(source, id, overrides = {}) {
  return {
    source,
    name: SHARED_NAME,
    listingUrl: `https://${source}.example/listings/${id}`,
    ...overrides,
  };
}

function buildScenario(nameOverrides = {}) {
  return {
    centerAlpha: makeListing("center-alpha", "center-alpha", {
      repo: CENTER_ORIGIN.repo,
      path: CENTER_ORIGIN.path,
      contentHash: HASH_ALPHA,
      ...(nameOverrides.centerAlpha ? { name: nameOverrides.centerAlpha } : {}),
    }),
    centerBeta: makeListing("center-beta", "center-beta", {
      repo: CENTER_ORIGIN.repo,
      path: CENTER_ORIGIN.path,
      contentHash: HASH_BETA,
      ...(nameOverrides.centerBeta ? { name: nameOverrides.centerBeta } : {}),
    }),
    left: makeListing("left-site", "left-site", {
      repo: LEFT_ORIGIN.repo,
      path: LEFT_ORIGIN.path,
      contentHash: HASH_ALPHA,
      ...(nameOverrides.left ? { name: nameOverrides.left } : {}),
    }),
    right: makeListing("right-site", "right-site", {
      repo: RIGHT_ORIGIN.repo,
      path: RIGHT_ORIGIN.path,
      contentHash: HASH_BETA,
      ...(nameOverrides.right ? { name: nameOverrides.right } : {}),
    }),
    orphanAlpha: makeListing("orphan-alpha", "orphan-alpha", {
      contentHash: HASH_ALPHA,
      ...(nameOverrides.orphanAlpha ? { name: nameOverrides.orphanAlpha } : {}),
    }),
    orphanBeta: makeListing("orphan-beta", "orphan-beta", {
      contentHash: HASH_BETA,
      ...(nameOverrides.orphanBeta ? { name: nameOverrides.orphanBeta } : {}),
    }),
    nameOnly: makeListing("name-only", "name-only", {
      ...(nameOverrides.nameOnly ? { name: nameOverrides.nameOnly } : {}),
    }),
  };
}

function assertExactAccounting(input, result) {
  assert.equal(
    new Set(result.map((group) => group.id)).size,
    result.length,
    "group ids must be unique",
  );

  const outputListings = result.flatMap((group) => group.listings);
  assert.equal(
    outputListings.length,
    input.length,
    "every supplied listing must appear exactly once",
  );

  const seenUrls = outputListings.map((item) => item.listingUrl);
  assert.equal(new Set(seenUrls).size, input.length);
  assert.deepEqual(
    [...seenUrls].sort(compare),
    input.map((item) => item.listingUrl).sort(compare),
  );

  const remaining = new Set(input);
  for (const item of outputListings) {
    assert.ok(
      remaining.delete(item),
      `listing ${item.listingUrl} must match an input reference once`,
    );
  }
  assert.equal(remaining.size, 0);

  for (const group of result) {
    const expectedFoundOn = [
      ...new Set(group.listings.map((item) => item.source)),
    ].sort(compare);
    assert.deepEqual(group.foundOn, expectedFoundOn);
  }
}

function groupFor(result, listingUrl) {
  const matches = result.filter((group) =>
    group.listings.some((item) => item.listingUrl === listingUrl),
  );
  assert.equal(
    matches.length,
    1,
    `expected ${listingUrl} in exactly one group, found ${matches.length}`,
  );
  return matches[0];
}

function runMerge(input) {
  const snapshot = structuredClone(input);
  const result = mergeListings(input);
  assert.deepEqual(input, snapshot, "mergeListings must not mutate input");
  assertExactAccounting(input, result);
  return result;
}

function permutationsFor(items) {
  const reversed = [...items].reverse();
  const rotated = [...items.slice(2), ...items.slice(0, 2)];
  const evensFirst = [
    ...items.filter((_, index) => index % 2 === 0),
    ...items.filter((_, index) => index % 2 === 1),
  ];
  const oddsReversed = [
    ...items.filter((_, index) => index % 2 === 1).reverse(),
    ...items.filter((_, index) => index % 2 === 0),
  ];
  const swappedPairs = items.slice();
  for (let index = 0; index + 1 < swappedPairs.length; index += 2) {
    const current = swappedPairs[index];
    swappedPairs[index] = swappedPairs[index + 1];
    swappedPairs[index + 1] = current;
  }
  return [items, reversed, rotated, evensFirst, oddsReversed, swappedPairs];
}

function assertPermutationsMatch(items) {
  const baseline = runMerge(items);
  for (const candidate of permutationsFor(items)) {
    assert.deepEqual(runMerge(candidate), baseline);
  }
  return baseline;
}

test("keeps confirmed origins separate and leaves both content orphans ambiguous when all three folders are present", () => {
  const s = buildScenario();
  const input = [
    s.centerAlpha,
    s.centerBeta,
    s.left,
    s.right,
    s.orphanAlpha,
    s.orphanBeta,
    s.nameOnly,
  ];
  const result = assertPermutationsMatch(input);
  assert.equal(result.length, 6);

  const center = groupFor(result, s.centerAlpha.listingUrl);
  assert.equal(center.id, groupFor(result, s.centerBeta.listingUrl).id);
  assert.deepEqual(center.origin, CENTER_ORIGIN);
  assert.deepEqual(center.foundOn, ["center-alpha", "center-beta"]);

  const left = groupFor(result, s.left.listingUrl);
  assert.deepEqual(left.origin, LEFT_ORIGIN);
  assert.deepEqual(left.foundOn, ["left-site"]);

  const right = groupFor(result, s.right.listingUrl);
  assert.deepEqual(right.origin, RIGHT_ORIGIN);
  assert.deepEqual(right.foundOn, ["right-site"]);

  assert.equal(new Set([center.id, left.id, right.id]).size, 3);

  for (const [orphan, source] of [
    [s.orphanAlpha, "orphan-alpha"],
    [s.orphanBeta, "orphan-beta"],
    [s.nameOnly, "name-only"],
  ]) {
    const group = groupFor(result, orphan.listingUrl);
    assert.equal(group.origin, null);
    assert.deepEqual(group.foundOn, [source]);
  }
});

test("resolves only the unambiguous orphan as each competing folder is removed independently and restores cleanly", () => {
  const s = buildScenario();
  const full = [
    s.centerAlpha,
    s.centerBeta,
    s.left,
    s.right,
    s.orphanAlpha,
    s.orphanBeta,
    s.nameOnly,
  ];
  const initialFull = assertPermutationsMatch(full);

  // Remove Left: hash alpha is now unique to Center; hash beta stays ambiguous.
  const withoutLeft = assertPermutationsMatch([
    s.centerAlpha,
    s.centerBeta,
    s.right,
    s.orphanAlpha,
    s.orphanBeta,
    s.nameOnly,
  ]);
  assert.equal(withoutLeft.length, 4);
  const centerWithoutLeft = groupFor(withoutLeft, s.centerAlpha.listingUrl);
  assert.deepEqual(centerWithoutLeft.origin, CENTER_ORIGIN);
  assert.deepEqual(centerWithoutLeft.foundOn, [
    "center-alpha",
    "center-beta",
    "orphan-alpha",
  ]);
  assert.equal(
    groupFor(withoutLeft, s.orphanAlpha.listingUrl).id,
    centerWithoutLeft.id,
  );
  assert.equal(groupFor(withoutLeft, s.orphanBeta.listingUrl).origin, null);
  assert.deepEqual(groupFor(withoutLeft, s.orphanBeta.listingUrl).foundOn, [
    "orphan-beta",
  ]);
  assert.deepEqual(
    groupFor(withoutLeft, s.right.listingUrl).origin,
    RIGHT_ORIGIN,
  );
  assert.deepEqual(groupFor(withoutLeft, s.right.listingUrl).foundOn, [
    "right-site",
  ]);
  assert.equal(groupFor(withoutLeft, s.nameOnly.listingUrl).origin, null);
  assert.deepEqual(groupFor(withoutLeft, s.nameOnly.listingUrl).foundOn, [
    "name-only",
  ]);

  // Remove Right: hash beta is now unique to Center; hash alpha stays ambiguous.
  const withoutRight = assertPermutationsMatch([
    s.centerAlpha,
    s.centerBeta,
    s.left,
    s.orphanAlpha,
    s.orphanBeta,
    s.nameOnly,
  ]);
  assert.equal(withoutRight.length, 4);
  const centerWithoutRight = groupFor(withoutRight, s.centerAlpha.listingUrl);
  assert.deepEqual(centerWithoutRight.origin, CENTER_ORIGIN);
  assert.deepEqual(centerWithoutRight.foundOn, [
    "center-alpha",
    "center-beta",
    "orphan-beta",
  ]);
  assert.equal(
    groupFor(withoutRight, s.orphanBeta.listingUrl).id,
    centerWithoutRight.id,
  );
  assert.equal(groupFor(withoutRight, s.orphanAlpha.listingUrl).origin, null);
  assert.deepEqual(groupFor(withoutRight, s.orphanAlpha.listingUrl).foundOn, [
    "orphan-alpha",
  ]);
  assert.deepEqual(
    groupFor(withoutRight, s.left.listingUrl).origin,
    LEFT_ORIGIN,
  );
  assert.deepEqual(groupFor(withoutRight, s.left.listingUrl).foundOn, [
    "left-site",
  ]);
  assert.equal(groupFor(withoutRight, s.nameOnly.listingUrl).origin, null);
  assert.deepEqual(groupFor(withoutRight, s.nameOnly.listingUrl).foundOn, [
    "name-only",
  ]);

  // Remove Center: each orphan recovers strictly into its own remaining folder.
  const withoutCenter = assertPermutationsMatch([
    s.left,
    s.right,
    s.orphanAlpha,
    s.orphanBeta,
    s.nameOnly,
  ]);
  assert.equal(withoutCenter.length, 3);
  const leftWithoutCenter = groupFor(withoutCenter, s.left.listingUrl);
  assert.deepEqual(leftWithoutCenter.origin, LEFT_ORIGIN);
  assert.deepEqual(leftWithoutCenter.foundOn, ["left-site", "orphan-alpha"]);
  assert.equal(
    groupFor(withoutCenter, s.orphanAlpha.listingUrl).id,
    leftWithoutCenter.id,
  );
  const rightWithoutCenter = groupFor(withoutCenter, s.right.listingUrl);
  assert.deepEqual(rightWithoutCenter.origin, RIGHT_ORIGIN);
  assert.deepEqual(rightWithoutCenter.foundOn, ["orphan-beta", "right-site"]);
  assert.equal(
    groupFor(withoutCenter, s.orphanBeta.listingUrl).id,
    rightWithoutCenter.id,
  );
  assert.notEqual(leftWithoutCenter.id, rightWithoutCenter.id);
  assert.equal(groupFor(withoutCenter, s.nameOnly.listingUrl).origin, null);
  assert.deepEqual(groupFor(withoutCenter, s.nameOnly.listingUrl).foundOn, [
    "name-only",
  ]);

  // Remove both Left and Right: Center recovers both orphans, name-only stays alone.
  const centerOnly = assertPermutationsMatch([
    s.centerAlpha,
    s.centerBeta,
    s.orphanAlpha,
    s.orphanBeta,
    s.nameOnly,
  ]);
  assert.equal(centerOnly.length, 2);
  const soloCenter = groupFor(centerOnly, s.centerAlpha.listingUrl);
  assert.deepEqual(soloCenter.origin, CENTER_ORIGIN);
  assert.deepEqual(soloCenter.foundOn, [
    "center-alpha",
    "center-beta",
    "orphan-alpha",
    "orphan-beta",
  ]);
  assert.equal(groupFor(centerOnly, s.nameOnly.listingUrl).origin, null);

  // Restore all three folders: output matches the initial full run exactly.
  assert.deepEqual(assertPermutationsMatch(full), initialFull);
});

test("deduplicates foundOn while accounting for repeated listings from the same site", () => {
  const s = buildScenario();
  const centerAlphaRepeat = makeListing("center-alpha", "center-alpha-repeat", {
    repo: CENTER_ORIGIN.repo,
    path: CENTER_ORIGIN.path,
    contentHash: HASH_ALPHA,
  });
  const orphanAlphaRepeat = makeListing("orphan-alpha", "orphan-alpha-repeat", {
    contentHash: HASH_ALPHA,
  });
  const orphanBetaRepeat = makeListing("orphan-beta", "orphan-beta-repeat", {
    contentHash: HASH_BETA,
  });

  const full = [
    s.centerAlpha,
    centerAlphaRepeat,
    s.centerBeta,
    s.left,
    s.right,
    s.orphanAlpha,
    orphanAlphaRepeat,
    s.orphanBeta,
    orphanBetaRepeat,
    s.nameOnly,
  ];

  // With all three folders present, repeated ambiguous orphans stay separate.
  const fullResult = assertPermutationsMatch(full);
  assert.equal(fullResult.length, 8);
  const centerFull = groupFor(fullResult, s.centerAlpha.listingUrl);
  assert.deepEqual(centerFull.origin, CENTER_ORIGIN);
  assert.deepEqual(centerFull.foundOn, ["center-alpha", "center-beta"]);
  assert.equal(centerFull.listings.length, 3);

  assert.notEqual(
    groupFor(fullResult, s.orphanAlpha.listingUrl).id,
    groupFor(fullResult, orphanAlphaRepeat.listingUrl).id,
  );
  assert.notEqual(
    groupFor(fullResult, s.orphanBeta.listingUrl).id,
    groupFor(fullResult, orphanBetaRepeat.listingUrl).id,
  );
  for (const repeat of [
    s.orphanAlpha,
    orphanAlphaRepeat,
    s.orphanBeta,
    orphanBetaRepeat,
  ]) {
    assert.equal(groupFor(fullResult, repeat.listingUrl).origin, null);
  }

  // Removing Left lets both repeated alpha orphans join Center, listing orphan-alpha once in foundOn.
  const withoutLeft = assertPermutationsMatch([
    s.centerAlpha,
    centerAlphaRepeat,
    s.centerBeta,
    s.right,
    s.orphanAlpha,
    orphanAlphaRepeat,
    s.orphanBeta,
    orphanBetaRepeat,
    s.nameOnly,
  ]);
  assert.equal(withoutLeft.length, 5);
  const centerWithoutLeft = groupFor(withoutLeft, s.centerAlpha.listingUrl);
  assert.deepEqual(centerWithoutLeft.origin, CENTER_ORIGIN);
  assert.deepEqual(centerWithoutLeft.foundOn, [
    "center-alpha",
    "center-beta",
    "orphan-alpha",
  ]);
  assert.equal(centerWithoutLeft.listings.length, 5);
  assert.equal(
    groupFor(withoutLeft, orphanAlphaRepeat.listingUrl).id,
    centerWithoutLeft.id,
  );
  assert.notEqual(
    groupFor(withoutLeft, s.orphanBeta.listingUrl).id,
    groupFor(withoutLeft, orphanBetaRepeat.listingUrl).id,
  );
  assert.equal(groupFor(withoutLeft, s.orphanBeta.listingUrl).origin, null);
  assert.equal(groupFor(withoutLeft, orphanBetaRepeat.listingUrl).origin, null);

  // Restoring Left returns to the exact initial result.
  assert.deepEqual(assertPermutationsMatch(full), fullResult);
});

test("matches on origin and content hash even when every listing uses a different alias name", () => {
  const s = buildScenario({
    centerAlpha: "alias-center-a",
    centerBeta: "alias-center-b",
    left: "alias-left",
    right: "alias-right",
    orphanAlpha: "alias-orphan-a",
    orphanBeta: "alias-orphan-b",
    nameOnly: "alias-center-a",
  });

  const full = [
    s.centerAlpha,
    s.centerBeta,
    s.left,
    s.right,
    s.orphanAlpha,
    s.orphanBeta,
    s.nameOnly,
  ];
  const fullResult = assertPermutationsMatch(full);
  assert.equal(fullResult.length, 6);
  const centerFull = groupFor(fullResult, s.centerAlpha.listingUrl);
  assert.equal(centerFull.id, groupFor(fullResult, s.centerBeta.listingUrl).id);
  assert.deepEqual(centerFull.origin, CENTER_ORIGIN);
  assert.deepEqual(centerFull.foundOn, ["center-alpha", "center-beta"]);
  assert.deepEqual(groupFor(fullResult, s.left.listingUrl).origin, LEFT_ORIGIN);
  assert.deepEqual(
    groupFor(fullResult, s.right.listingUrl).origin,
    RIGHT_ORIGIN,
  );
  assert.equal(groupFor(fullResult, s.orphanAlpha.listingUrl).origin, null);
  assert.equal(groupFor(fullResult, s.orphanBeta.listingUrl).origin, null);
  assert.equal(groupFor(fullResult, s.nameOnly.listingUrl).origin, null);

  // Removing Center lets each aliased orphan join only its own content-matching origin.
  const withoutCenter = assertPermutationsMatch([
    s.left,
    s.right,
    s.orphanAlpha,
    s.orphanBeta,
    s.nameOnly,
  ]);
  assert.equal(withoutCenter.length, 3);
  assert.deepEqual(
    groupFor(withoutCenter, s.orphanAlpha.listingUrl).origin,
    LEFT_ORIGIN,
  );
  assert.deepEqual(groupFor(withoutCenter, s.orphanAlpha.listingUrl).foundOn, [
    "left-site",
    "orphan-alpha",
  ]);
  assert.deepEqual(
    groupFor(withoutCenter, s.orphanBeta.listingUrl).origin,
    RIGHT_ORIGIN,
  );
  assert.deepEqual(groupFor(withoutCenter, s.orphanBeta.listingUrl).foundOn, [
    "orphan-beta",
    "right-site",
  ]);
  assert.equal(groupFor(withoutCenter, s.nameOnly.listingUrl).origin, null);
  assert.deepEqual(groupFor(withoutCenter, s.nameOnly.listingUrl).foundOn, [
    "name-only",
  ]);

  // Removing Right resolves only the alpha alias orphan into Center.
  const withoutRight = assertPermutationsMatch([
    s.centerAlpha,
    s.centerBeta,
    s.left,
    s.orphanAlpha,
    s.orphanBeta,
    s.nameOnly,
  ]);
  assert.equal(withoutRight.length, 4);
  assert.deepEqual(
    groupFor(withoutRight, s.orphanBeta.listingUrl).origin,
    CENTER_ORIGIN,
  );
  assert.deepEqual(groupFor(withoutRight, s.orphanBeta.listingUrl).foundOn, [
    "center-alpha",
    "center-beta",
    "orphan-beta",
  ]);
  assert.equal(groupFor(withoutRight, s.orphanAlpha.listingUrl).origin, null);
  assert.equal(groupFor(withoutRight, s.nameOnly.listingUrl).origin, null);

  // Restore full set.
  assert.deepEqual(assertPermutationsMatch(full), fullResult);
});
