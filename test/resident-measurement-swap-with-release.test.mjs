import test from "node:test";
import assert from "node:assert/strict";
import {
  calculateLoadScore,
  calculateResidentTokenTotal,
  exactLoadScoreRaw,
} from "../packages/core/src/load-score.ts";

function gcd(a, b) {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y !== 0n) {
    const next = x % y;
    x = y;
    y = next;
  }
  return x;
}

function reduceFraction(fraction) {
  assert.ok(fraction !== null, "expected an exact raw score fraction");
  const divisor = gcd(fraction.numerator, fraction.denominator);
  return {
    numerator: fraction.numerator / divisor,
    denominator: fraction.denominator / divisor,
  };
}

function expectedRawFraction(count, tokens, capacity, multiplier = 5) {
  return reduceFraction({
    numerator:
      BigInt(count) * BigInt(capacity) +
      BigInt(multiplier) * 100n * BigInt(tokens),
    denominator: 2n * BigInt(capacity),
  });
}

function assertMatchesGroupRepresentations({
  label,
  pairItems,
  groupItems,
  freeContext,
  expected,
}) {
  const groupTokens = groupItems.reduce((sum, item) => sum + item.tokens, 0);
  const listedInput = {
    items: [...pairItems, ...groupItems],
    freeContext,
  };
  const summarizedInput = {
    items: pairItems,
    freeContext,
    residentCount: groupItems.length,
    residentTokens: groupTokens,
  };

  const listedResidentTotal = calculateResidentTokenTotal(listedInput);
  const summarizedResidentTotal = calculateResidentTokenTotal(summarizedInput);
  assert.equal(
    listedResidentTotal,
    expected.residentTokens,
    `${label}: listed resident token total`,
  );
  assert.equal(
    summarizedResidentTotal,
    expected.residentTokens,
    `${label}: summarized resident token total`,
  );

  const listedScore = calculateLoadScore(listedInput);
  const summarizedScore = calculateLoadScore(summarizedInput);
  assert.deepEqual(
    summarizedScore,
    listedScore,
    `${label}: summarized group score matches listed group score`,
  );
  assert.equal(listedScore.itemCount, expected.itemCount, `${label}: count`);
  assert.equal(listedScore.tokensUsed, expected.tokensUsed, `${label}: tokens`);
  assert.equal(
    listedScore.contextCapacity,
    expected.contextCapacity,
    `${label}: capacity`,
  );
  assert.equal(
    listedScore.percentUsed,
    expected.percentUsed,
    `${label}: percentUsed`,
  );
  assert.equal(listedScore.rawScore, expected.rawScore, `${label}: rawScore`);
  assert.equal(listedScore.display, expected.display, `${label}: display`);
  assert.equal(listedScore.level, expected.level, `${label}: level`);

  const listedRaw = reduceFraction(exactLoadScoreRaw(listedInput));
  const summarizedRaw = reduceFraction(exactLoadScoreRaw(summarizedInput));
  const expectedRaw = expectedRawFraction(
    expected.itemCount,
    expected.tokensUsed,
    expected.contextCapacity,
  );
  assert.deepEqual(listedRaw, expectedRaw, `${label}: listed exact raw score`);
  assert.deepEqual(
    summarizedRaw,
    expectedRaw,
    `${label}: summarized exact raw score`,
  );

  return { score: listedScore, raw: listedRaw };
}

const totalWindow = 10_000;
const largeMeasured = 1_200;
const smallMeasured = 500;
const unchangedGroup = [
  {
    kind: "skill",
    tokens: 400,
    loaded: true,
    inContext: true,
    resident: true,
    residentTokens: 400,
  },
  {
    kind: "tool",
    tokens: 500,
    loaded: true,
    inContext: true,
    resident: true,
    residentTokens: 500,
  },
  {
    kind: "tool",
    tokens: 600,
    loaded: true,
    inContext: true,
    resident: true,
    residentTokens: 600,
  },
];
const unchangedTotal = unchangedGroup.reduce(
  (sum, item) => sum + item.tokens,
  0,
);
const initialTokens = largeMeasured + smallMeasured + unchangedTotal;
const initialFree = totalWindow - initialTokens;

test("resident swap with release keeps original measurements in capacity and agrees across representations and fresh measurement", () => {
  const initialPair = [
    {
      kind: "skill",
      tokens: largeMeasured,
      loaded: true,
      inContext: true,
      resident: true,
      residentTokens: largeMeasured,
    },
    {
      kind: "tool",
      tokens: smallMeasured,
      loaded: true,
      inContext: true,
      resident: true,
      residentTokens: smallMeasured,
    },
  ];

  const initial = assertMatchesGroupRepresentations({
    label: "initial baseline",
    pairItems: initialPair,
    groupItems: unchangedGroup,
    freeContext: initialFree,
    expected: {
      residentTokens: initialTokens,
      itemCount: 5,
      tokensUsed: initialTokens,
      contextCapacity: totalWindow,
      percentUsed: 32,
      rawScore: 82.5,
      display: "82.5",
      level: "strong-warning",
    },
  });

  // Also matches the pre-measurement totalContext baseline.
  const preMeasurementInput = {
    items: [...initialPair, ...unchangedGroup].map(
      ({ kind, tokens, loaded }) => ({ kind, tokens, loaded }),
    ),
    totalContext: totalWindow,
  };
  assert.deepEqual(calculateLoadScore(preMeasurementInput), initial.score);
  assert.deepEqual(
    reduceFraction(exactLoadScoreRaw(preMeasurementInput)),
    initial.raw,
  );

  // Release the larger resident completely while the smaller grows by the same amount.
  const releaseLargePair = [
    {
      kind: "skill",
      tokens: 0,
      loaded: false,
      inContext: false,
      resident: true,
      residentTokens: largeMeasured,
    },
    {
      kind: "tool",
      tokens: smallMeasured + largeMeasured,
      loaded: true,
      inContext: true,
      resident: true,
      residentTokens: smallMeasured,
    },
  ];
  const afterReleaseLarge = assertMatchesGroupRepresentations({
    label: "release larger resident, grow smaller (before fresh measurement)",
    pairItems: releaseLargePair,
    groupItems: unchangedGroup,
    freeContext: initialFree,
    expected: {
      residentTokens: initialTokens,
      itemCount: 4,
      tokensUsed: initialTokens,
      contextCapacity: totalWindow,
      percentUsed: 32,
      rawScore: 82,
      display: "82",
      level: "strong-warning",
    },
  });

  // Leaving the released item's old tokens field in place does not change score or numerator.
  const releaseLargeStaleField = [
    { ...releaseLargePair[0], tokens: largeMeasured },
    releaseLargePair[1],
  ];
  assertMatchesGroupRepresentations({
    label: "release larger resident with stale tokens field",
    pairItems: releaseLargeStaleField,
    groupItems: unchangedGroup,
    freeContext: initialFree,
    expected: {
      residentTokens: initialTokens,
      itemCount: 4,
      tokensUsed: initialTokens,
      contextCapacity: totalWindow,
      percentUsed: 32,
      rawScore: 82,
      display: "82",
      level: "strong-warning",
    },
  });

  // Fresh measurement with consistent free space drops the released resident and re-measures the grown item.
  const freshAfterReleaseLargePair = [
    {
      kind: "skill",
      tokens: 0,
      loaded: false,
      inContext: false,
      resident: false,
    },
    {
      kind: "tool",
      tokens: smallMeasured + largeMeasured,
      loaded: true,
      inContext: true,
      resident: true,
      residentTokens: smallMeasured + largeMeasured,
    },
  ];
  const freshAfterReleaseLarge = assertMatchesGroupRepresentations({
    label: "release larger resident, grow smaller (after fresh measurement)",
    pairItems: freshAfterReleaseLargePair,
    groupItems: unchangedGroup,
    freeContext: totalWindow - initialTokens,
    expected: {
      residentTokens: initialTokens,
      itemCount: 4,
      tokensUsed: initialTokens,
      contextCapacity: totalWindow,
      percentUsed: 32,
      rawScore: 82,
      display: "82",
      level: "strong-warning",
    },
  });
  assert.deepEqual(freshAfterReleaseLarge.score, afterReleaseLarge.score);
  assert.deepEqual(freshAfterReleaseLarge.raw, afterReleaseLarge.raw);

  // Mirror case: release the smaller resident completely while the larger grows by the same amount.
  const releaseSmallPair = [
    {
      kind: "skill",
      tokens: largeMeasured + smallMeasured,
      loaded: true,
      inContext: true,
      resident: true,
      residentTokens: largeMeasured,
    },
    {
      kind: "tool",
      tokens: 0,
      loaded: false,
      inContext: false,
      resident: true,
      residentTokens: smallMeasured,
    },
  ];
  const afterReleaseSmall = assertMatchesGroupRepresentations({
    label: "release smaller resident, grow larger (before fresh measurement)",
    pairItems: releaseSmallPair,
    groupItems: unchangedGroup,
    freeContext: initialFree,
    expected: {
      residentTokens: initialTokens,
      itemCount: 4,
      tokensUsed: initialTokens,
      contextCapacity: totalWindow,
      percentUsed: 32,
      rawScore: 82,
      display: "82",
      level: "strong-warning",
    },
  });
  assert.deepEqual(afterReleaseSmall.score, afterReleaseLarge.score);
  assert.deepEqual(afterReleaseSmall.raw, afterReleaseLarge.raw);

  // Fresh measurement after the mirror swap with consistent free space.
  const freshAfterReleaseSmallPair = [
    {
      kind: "skill",
      tokens: largeMeasured + smallMeasured,
      loaded: true,
      inContext: true,
      resident: true,
      residentTokens: largeMeasured + smallMeasured,
    },
    {
      kind: "tool",
      tokens: 0,
      loaded: false,
      inContext: false,
      resident: false,
    },
  ];
  const freshAfterReleaseSmall = assertMatchesGroupRepresentations({
    label: "release smaller resident, grow larger (after fresh measurement)",
    pairItems: freshAfterReleaseSmallPair,
    groupItems: unchangedGroup,
    freeContext: totalWindow - initialTokens,
    expected: {
      residentTokens: initialTokens,
      itemCount: 4,
      tokensUsed: initialTokens,
      contextCapacity: totalWindow,
      percentUsed: 32,
      rawScore: 82,
      display: "82",
      level: "strong-warning",
    },
  });
  assert.deepEqual(freshAfterReleaseSmall.score, afterReleaseSmall.score);
  assert.deepEqual(freshAfterReleaseSmall.raw, afterReleaseSmall.raw);
});

test("total-only comparisons miss the count change and resident accounting mistakes shift capacity asymmetrically", () => {
  const initialScore = calculateLoadScore({
    items: [
      {
        kind: "skill",
        tokens: largeMeasured,
        loaded: true,
        inContext: true,
        resident: true,
        residentTokens: largeMeasured,
      },
      {
        kind: "tool",
        tokens: smallMeasured,
        loaded: true,
        inContext: true,
        resident: true,
        residentTokens: smallMeasured,
      },
      ...unchangedGroup,
    ],
    freeContext: initialFree,
  });

  const swapReleaseLarge = calculateLoadScore({
    items: [
      {
        kind: "skill",
        tokens: 0,
        loaded: false,
        inContext: false,
        resident: true,
        residentTokens: largeMeasured,
      },
      {
        kind: "tool",
        tokens: smallMeasured + largeMeasured,
        loaded: true,
        inContext: true,
        resident: true,
        residentTokens: smallMeasured,
      },
      ...unchangedGroup,
    ],
    freeContext: initialFree,
  });

  const swapReleaseSmall = calculateLoadScore({
    items: [
      {
        kind: "skill",
        tokens: largeMeasured + smallMeasured,
        loaded: true,
        inContext: true,
        resident: true,
        residentTokens: largeMeasured,
      },
      {
        kind: "tool",
        tokens: 0,
        loaded: false,
        inContext: false,
        resident: true,
        residentTokens: smallMeasured,
      },
      ...unchangedGroup,
    ],
    freeContext: initialFree,
  });

  // Total-only comparison sees no change across baseline and both swaps.
  assert.equal(swapReleaseLarge.tokensUsed, initialScore.tokensUsed);
  assert.equal(swapReleaseSmall.tokensUsed, initialScore.tokensUsed);
  assert.equal(swapReleaseLarge.percentUsed, initialScore.percentUsed);
  assert.equal(swapReleaseSmall.percentUsed, initialScore.percentUsed);

  // Item count and score still decrease by exactly 1 item / 0.5 raw score.
  assert.equal(swapReleaseLarge.itemCount, initialScore.itemCount - 1);
  assert.equal(swapReleaseSmall.itemCount, initialScore.itemCount - 1);
  assert.equal(swapReleaseLarge.rawScore, initialScore.rawScore - 0.5);
  assert.equal(swapReleaseSmall.rawScore, initialScore.rawScore - 0.5);

  // Dropping the released resident measurement shifts capacity asymmetrically
  // depending on which item was released.
  const wrongDroppedLarge = initialFree + smallMeasured + unchangedTotal;
  const wrongDroppedSmall = initialFree + largeMeasured + unchangedTotal;
  assert.notEqual(wrongDroppedLarge, wrongDroppedSmall);
  assert.equal(swapReleaseLarge.contextCapacity, totalWindow);
  assert.equal(swapReleaseSmall.contextCapacity, totalWindow);
  assert.notEqual(swapReleaseLarge.contextCapacity, wrongDroppedLarge);
  assert.notEqual(swapReleaseSmall.contextCapacity, wrongDroppedSmall);

  // Replacing the surviving resident's measurement with its grown size while
  // keeping the released resident measurement also inflates capacity asymmetrically.
  const wrongGrownSmall =
    initialFree +
    largeMeasured +
    (smallMeasured + largeMeasured) +
    unchangedTotal;
  const wrongGrownLarge =
    initialFree +
    (largeMeasured + smallMeasured) +
    smallMeasured +
    unchangedTotal;
  assert.notEqual(wrongGrownSmall, wrongGrownLarge);
  assert.notEqual(swapReleaseLarge.contextCapacity, wrongGrownSmall);
  assert.notEqual(swapReleaseSmall.contextCapacity, wrongGrownLarge);
});
