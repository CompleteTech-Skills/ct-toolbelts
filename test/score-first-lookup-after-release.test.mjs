import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateMinimumReleaseCount } from "../packages/core/src/score-minimum-release-count.ts";
import { calculateScoreReleaseGrowthMargin } from "../packages/core/src/score-release-growth-margin.ts";
import { calculateFirstDefinitionCost } from "../packages/core/src/score-first-definition-cost.ts";

const loadedTool = (tokens, extra = {}) => ({
  kind: "tool",
  tokens,
  loaded: true,
  ...extra,
});

const hiddenTool = (tokens = 0, extra = {}) => ({
  kind: "tool",
  tokens,
  loaded: true,
  definitionInContext: false,
  ...extra,
});

const visibleTool = (tokens, extra = {}) => ({
  kind: "tool",
  tokens,
  loaded: true,
  definitionInContext: true,
  ...extra,
});

// Independent exact decimal-rational calculation of score, half-up display, and level.
function toDecimalFraction(value) {
  const [mantissa, expText] = value.toString().toLowerCase().split("e");
  const [whole, dec = ""] = mantissa.split(".");
  const exp = Number(expText ?? 0) - dec.length;
  const digits = BigInt(whole + dec);
  return exp >= 0
    ? { num: digits * 10n ** BigInt(exp), den: 1n }
    : { num: digits, den: 10n ** BigInt(-exp) };
}

function addFraction(a, b) {
  const den = a.den > b.den ? a.den : b.den;
  return { num: a.num * (den / a.den) + b.num * (den / b.den), den };
}

function independentScore(input) {
  const multiplier = input.multiplier ?? 5;
  let count = BigInt(input.residentCount ?? 0);
  let tokens = toDecimalFraction(input.residentTokens ?? 0);
  let residentTokens = tokens;

  for (const item of input.items) {
    const present =
      item.inContext !== false &&
      Boolean(item.loaded || item.resident || item.inContext) &&
      !(item.kind === "tool" && item.definitionInContext === false);
    if (present) {
      count += 1n;
      tokens = addFraction(tokens, toDecimalFraction(item.tokens));
    }
    if (item.resident && (present || item.residentTokens !== undefined)) {
      residentTokens = addFraction(
        residentTokens,
        toDecimalFraction(item.residentTokens ?? item.tokens),
      );
    }
  }

  let capacity = null;
  if (input.freeContext !== undefined) {
    capacity = addFraction(
      toDecimalFraction(input.freeContext),
      residentTokens,
    );
  } else if (input.totalContext !== undefined) {
    capacity = toDecimalFraction(input.totalContext);
  }

  if (capacity === null || capacity.num === 0n) {
    return {
      itemCount: Number(count),
      contextCapacity: capacity === null ? null : 0,
      rawScore: null,
      display: "unknown",
      level: null,
    };
  }

  const m = toDecimalFraction(multiplier);
  // raw = (count + m * tokens / capacity * 100) / 2
  const rawNum =
    count * m.den * tokens.den * capacity.num +
    100n * m.num * tokens.num * capacity.den;
  const rawDen = 2n * m.den * tokens.den * capacity.num;
  // Round half up to one decimal place.
  const tenths = (20n * rawNum + rawDen) / (2n * rawDen);
  const whole = tenths / 10n;
  const frac = tenths % 10n;
  const display = `${whole}${frac ? `.${frac}` : ""}`;
  const level =
    tenths >= 750n
      ? "strong-warning"
      : tenths >= 500n
        ? "slow-down"
        : tenths >= 250n
          ? "warning"
          : "good";

  return {
    itemCount: Number(count),
    contextCapacity: Number(capacity.num) / Number(capacity.den),
    rawScore: Number(rawNum) / Number(rawDen),
    display,
    level,
  };
}

function assertMatchesIndependent(actual, input, label) {
  const expected = independentScore(input);
  assert.equal(actual.itemCount, expected.itemCount, `${label}: itemCount`);
  assert.equal(
    actual.contextCapacity,
    expected.contextCapacity,
    `${label}: contextCapacity`,
  );
  assert.equal(actual.display, expected.display, `${label}: display`);
  assert.equal(actual.level, expected.level, `${label}: level`);
  if (expected.rawScore === null) {
    assert.equal(actual.rawScore, null, `${label}: rawScore`);
  } else {
    assert.ok(
      Math.abs(actual.rawScore - expected.rawScore) < 1e-12,
      `${label}: rawScore expected ${expected.rawScore}, got ${actual.rawScore}`,
    );
  }
}

function releaseFirstCount(input, count) {
  return {
    ...input,
    items: input.items.map((item, idx) =>
      idx < count ? { ...item, loaded: false } : { ...item },
    ),
  };
}

function withDisclosedTool(input, itemIndex, visibleTokens) {
  return {
    ...input,
    items: input.items.map((item, idx) => {
      if (idx !== itemIndex) return { ...item };
      const wasCounted =
        item.inContext !== false &&
        Boolean(item.loaded || item.resident || item.inContext) &&
        !(item.kind === "tool" && item.definitionInContext === false);
      return {
        ...item,
        tokens: visibleTokens,
        definitionInContext: true,
        ...(item.resident && item.residentTokens === undefined
          ? { residentTokens: wasCounted ? item.tokens : 0 }
          : {}),
      };
    }),
  };
}

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const entry of Object.values(value)) {
      deepFreeze(entry);
    }
  }
  return value;
}

test("five decision examples pair release-growth-margin with first-definition-cost", () => {
  const examples = [
    {
      name: "1M start (14.5 good)",
      count: 20,
      tokensEach: 900,
      context: { totalContext: 1_000_000 },
      expectedRaw: 14.5,
      expectedDisplay: "14.5",
      expectedLevel: "good",
    },
    {
      name: "200K start (17.5 good)",
      count: 20,
      tokensEach: 300,
      context: { totalContext: 200_000 },
      expectedRaw: 17.5,
      expectedDisplay: "17.5",
      expectedLevel: "good",
    },
    {
      name: "200K start (32.5 warning)",
      count: 20,
      tokensEach: 900,
      context: { totalContext: 200_000 },
      expectedRaw: 32.5,
      expectedDisplay: "32.5",
      expectedLevel: "warning",
      boundary: 25,
      expectedReleaseCount: 5,
      expectedMargin: 459,
      expectedAfterDisplay: "26",
      expectedAfterLevel: "warning",
    },
    {
      name: "32K free (56.875 -> 56.9 slow-down)",
      count: 20,
      tokensEach: 300,
      context: { freeContext: 32_000 },
      expectedRaw: 56.875,
      expectedDisplay: "56.9",
      expectedLevel: "slow-down",
      boundary: 50,
      expectedReleaseCount: 3,
      expectedMargin: 205,
      expectedAfterDisplay: "51.2",
      expectedAfterLevel: "slow-down",
    },
    {
      name: "60K free (85 strong-warning)",
      count: 20,
      tokensEach: 900,
      context: { freeContext: 60_000 },
      expectedRaw: 85,
      expectedDisplay: "85",
      expectedLevel: "strong-warning",
      boundary: 75,
      expectedReleaseCount: 3,
      expectedMargin: 647,
      expectedAfterDisplay: "76.5",
      expectedAfterLevel: "strong-warning",
    },
  ];

  for (const example of examples) {
    const hiddenIndex = example.count;
    const baseline = deepFreeze({
      items: [
        ...Array.from({ length: example.count }, () =>
          loadedTool(example.tokensEach),
        ),
        hiddenTool(0),
      ],
      ...example.context,
    });
    const baselineScore = calculateLoadScore(baseline);
    assertMatchesIndependent(baselineScore, baseline, example.name);
    assert.equal(baselineScore.rawScore, example.expectedRaw);
    assert.equal(baselineScore.display, example.expectedDisplay);
    assert.equal(baselineScore.level, example.expectedLevel);

    if (example.expectedLevel === "good") {
      const margin = calculateScoreReleaseGrowthMargin(
        baseline,
        [0],
        baseline,
        0,
      );
      assert.equal(margin.status, "no-reduction");
      assert.equal(margin.reason, "already-good");

      const first = calculateFirstDefinitionCost(
        baseline,
        hiddenIndex,
        example.tokensEach,
      );
      assert.equal(first.firstDisclosure, true);
      assert.equal(first.itemCountDelta, 1);
      assert.equal(first.tokenDelta, example.tokensEach);
      assert.equal(first.countChange.scoreDelta, 0.5);
      assertMatchesIndependent(
        first.after,
        withDisclosedTool(baseline, hiddenIndex, example.tokensEach),
        `${example.name} after first disclosure`,
      );
      continue;
    }

    const eligible = Array.from({ length: example.count }, (_, i) => i);
    const minRelease = calculateMinimumReleaseCount(
      baseline,
      example.boundary,
      eligible,
    );
    assert.equal(minRelease.status, "possible");
    assert.equal(minRelease.count, example.expectedReleaseCount);

    const remaining = deepFreeze(releaseFirstCount(baseline, minRelease.count));
    const margin = calculateScoreReleaseGrowthMargin(
      baseline,
      eligible,
      remaining,
      minRelease.count,
    );
    assert.equal(margin.status, "bounded");
    assert.equal(margin.boundary, example.boundary);
    assert.equal(margin.minimumReleaseCount, example.expectedReleaseCount);
    assert.equal(margin.additionalTokens, example.expectedMargin);
    assertMatchesIndependent(
      margin.remainingScore,
      remaining,
      `${example.name} remaining`,
    );

    const first = calculateFirstDefinitionCost(
      remaining,
      hiddenIndex,
      example.tokensEach,
    );
    assert.equal(first.firstDisclosure, true);
    assert.equal(first.itemCountDelta, 1);
    assert.equal(first.tokenDelta, example.tokensEach);
    assert.equal(first.countChange.scoreDelta, 0.5);
    assert.equal(first.before.display, margin.remainingScore.display);
    assert.equal(first.after.display, example.expectedAfterDisplay);
    assert.equal(first.after.level, example.expectedAfterLevel);
    assertMatchesIndependent(
      first.after,
      withDisclosedTool(remaining, hiddenIndex, example.tokensEach),
      `${example.name} after first disclosure`,
    );
  }
});

test("distinguishes growing a counted definition from paying the extra half point", () => {
  const baseline = deepFreeze({
    items: [
      ...Array.from({ length: 20 }, () => visibleTool(900)),
      hiddenTool(0),
    ],
    totalContext: 200_000,
    multiplier: 5,
  });
  const eligible = Array.from({ length: 20 }, (_, i) => i);
  const remaining = deepFreeze(releaseFirstCount(baseline, 5));
  const countedIndex = 5;
  const hiddenIndex = 20;

  const margin = calculateScoreReleaseGrowthMargin(
    baseline,
    eligible,
    remaining,
    countedIndex,
  );
  assert.equal(margin.status, "bounded");
  assert.equal(margin.additionalTokens, 459);

  // Growing an already-counted tool by the full growth margin keeps itemCountDelta = 0
  // and stays strictly below 25 ("24.9", good).
  const growCounted = calculateFirstDefinitionCost(
    remaining,
    countedIndex,
    900 + margin.additionalTokens,
  );
  assert.equal(growCounted.firstDisclosure, false);
  assert.equal(growCounted.itemCountDelta, 0);
  assert.equal(growCounted.countChange.scoreDelta, 0);
  assert.equal(growCounted.tokenDelta, 459);
  assert.equal(growCounted.after.display, "24.9");
  assert.equal(growCounted.after.level, "good");
  assert.deepEqual(growCounted.crossedLevels, []);
  assertMatchesIndependent(
    growCounted.after,
    withDisclosedTool(remaining, countedIndex, 900 + margin.additionalTokens),
    "grow counted at margin",
  );

  // Disclosing a previously hidden tool with the exact same token delta pays
  // an extra 0.5 raw score (= 200_000 / 500 = 400 tokens at multiplier 5) and crosses 25.
  const discloseHidden = calculateFirstDefinitionCost(
    remaining,
    hiddenIndex,
    margin.additionalTokens,
  );
  assert.equal(discloseHidden.firstDisclosure, true);
  assert.equal(discloseHidden.itemCountDelta, 1);
  assert.equal(discloseHidden.countChange.scoreDelta, 0.5);
  assert.equal(discloseHidden.tokenDelta, 459);
  assert.ok(
    Math.abs(discloseHidden.rawScoreDelta - growCounted.rawScoreDelta - 0.5) <
      1e-12,
  );
  assert.equal(discloseHidden.after.display, "25.4");
  assert.equal(discloseHidden.after.level, "warning");
  assert.deepEqual(discloseHidden.crossedLevels, ["warning"]);
  assertMatchesIndependent(
    discloseHidden.after,
    withDisclosedTool(remaining, hiddenIndex, margin.additionalTokens),
    "disclose hidden at same token delta",
  );
});

test("places first disclosures just below and on half-up transitions at 25, 50 and 75", () => {
  const transitions = [
    {
      name: "25 (good -> warning)",
      count: 20,
      tokensEach: 900,
      context: { totalContext: 200_000 },
      releaseCount: 5,
      lostLevel: "warning",
      lowerLevel: "good",
      boundary: 25,
      belowTokens: 59,
      onTieTokens: 60,
      belowDisplay: "24.9",
      tieDisplay: "25",
      tieRaw: 24.95,
      expectedCountMargin: 459,
    },
    {
      name: "50 (warning -> slow-down)",
      count: 20,
      tokensEach: 300,
      context: { freeContext: 32_000 },
      releaseCount: 3,
      lostLevel: "slow-down",
      lowerLevel: "warning",
      boundary: 50,
      belowTokens: 141,
      onTieTokens: 141.6,
      belowDisplay: "49.9",
      tieDisplay: "50",
      tieRaw: 49.95,
      expectedCountMargin: 205,
    },
    {
      name: "75 (slow-down -> strong-warning)",
      count: 20,
      tokensEach: 900,
      context: { freeContext: 60_000 },
      releaseCount: 3,
      lostLevel: "strong-warning",
      lowerLevel: "slow-down",
      boundary: 75,
      belowTokens: 527,
      onTieTokens: 528,
      belowDisplay: "74.9",
      tieDisplay: "75",
      tieRaw: 74.95,
      expectedCountMargin: 647,
    },
  ];

  for (const t of transitions) {
    const eligible = Array.from({ length: t.count }, (_, i) => i);
    const hiddenIndex = t.count;
    const baseline = deepFreeze({
      items: [
        ...Array.from({ length: t.count }, () => loadedTool(t.tokensEach)),
        hiddenTool(0),
      ],
      ...t.context,
    });
    const remaining = deepFreeze(releaseFirstCount(baseline, t.releaseCount));

    const margin = calculateScoreReleaseGrowthMargin(
      baseline,
      eligible,
      remaining,
      t.releaseCount,
    );
    assert.equal(margin.status, "bounded", t.name);
    assert.equal(margin.lostLevel, t.lostLevel, t.name);
    assert.equal(margin.boundary, t.boundary, t.name);
    assert.equal(margin.additionalTokens, t.expectedCountMargin, t.name);

    const below = calculateFirstDefinitionCost(
      remaining,
      hiddenIndex,
      t.belowTokens,
    );
    assert.equal(below.firstDisclosure, true, `${t.name} below`);
    assert.equal(below.itemCountDelta, 1, `${t.name} below`);
    assert.equal(below.countChange.scoreDelta, 0.5, `${t.name} below`);
    assert.equal(below.after.display, t.belowDisplay, `${t.name} below`);
    assert.equal(below.after.level, t.lowerLevel, `${t.name} below`);
    assert.deepEqual(below.crossedLevels, [], `${t.name} below`);
    assertMatchesIndependent(
      below.after,
      withDisclosedTool(remaining, hiddenIndex, t.belowTokens),
      `${t.name} below`,
    );

    const onTie = calculateFirstDefinitionCost(
      remaining,
      hiddenIndex,
      t.onTieTokens,
    );
    assert.equal(onTie.firstDisclosure, true, `${t.name} tie`);
    assert.equal(onTie.itemCountDelta, 1, `${t.name} tie`);
    assert.equal(onTie.countChange.scoreDelta, 0.5, `${t.name} tie`);
    assert.ok(
      Math.abs(onTie.after.rawScore - t.tieRaw) < 1e-12,
      `${t.name} tie raw`,
    );
    assert.equal(onTie.after.display, t.tieDisplay, `${t.name} tie`);
    assert.equal(onTie.after.level, t.lostLevel, `${t.name} tie`);
    assert.deepEqual(onTie.crossedLevels, [t.lostLevel], `${t.name} tie`);
    assertMatchesIndependent(
      onTie.after,
      withDisclosedTool(remaining, hiddenIndex, t.onTieTokens),
      `${t.name} tie`,
    );
  }
});

test("keeps mid-session capacity fixed when resident measured and current sizes differ", () => {
  // freeContext (9_600) + residentTokens (200) = 10_000 (not 9_600 + 500 = 10_300).
  // Hidden resident tool has residentTokens: 0 so capacity stays 10_000.
  const baseline = deepFreeze({
    items: [
      {
        kind: "skill",
        tokens: 500,
        loaded: true,
        resident: true,
        residentTokens: 200,
      },
      { kind: "tool", tokens: 600, loaded: true },
      hiddenTool(0, { resident: true, residentTokens: 0 }),
    ],
    freeContext: 9_800,
    multiplier: 5,
  });
  // Capacity = 9_800 + 200 + 0 = 10_000.
  // Baseline: 2 counted items, 1_100 tokens -> (2 + 55) / 2 = 28.5 ("28.5", warning).
  assertMatchesIndependent(calculateLoadScore(baseline), baseline, "baseline");
  assert.equal(calculateLoadScore(baseline).contextCapacity, 10_000);
  assert.equal(calculateLoadScore(baseline).display, "28.5");

  const remaining = deepFreeze({
    ...baseline,
    items: [
      { ...baseline.items[0] },
      { ...baseline.items[1], loaded: false },
      { ...baseline.items[2] },
    ],
  });
  // Remaining: 1 counted item (index 0, 500 tokens) -> (1 + 25) / 2 = 13 ("13", good).
  // Margin at 24.95: (1 + (500 + k) / 20) / 2 = 24.95 => 500 + k = 978 => k_cross = 478, k = 477.
  const margin = calculateScoreReleaseGrowthMargin(baseline, [1], remaining, 0);
  assert.equal(margin.status, "bounded");
  assert.equal(margin.additionalTokens, 477);
  assert.equal(margin.remainingScore.contextCapacity, 10_000);
  assert.equal(margin.scoreAtMargin.contextCapacity, 10_000);
  assert.equal(margin.scoreAtNextToken.contextCapacity, 10_000);

  // Disclosing the hidden resident tool (index 2) keeps capacity at 10_000:
  // count = 2, tokens = 500 + t -> (2 + (500 + t) / 20) / 2 = 24.95 => t = 458.
  const below = calculateFirstDefinitionCost(remaining, 2, 457);
  assert.equal(below.after.contextCapacity, 10_000);
  assert.equal(below.after.display, "24.9");
  assert.equal(below.after.level, "good");
  assert.equal(below.countChange.scoreDelta, 0.5);
  assertMatchesIndependent(
    below.after,
    withDisclosedTool(remaining, 2, 457),
    "resident below",
  );

  const onTie = calculateFirstDefinitionCost(remaining, 2, 458);
  assert.equal(onTie.after.contextCapacity, 10_000);
  assert.equal(onTie.after.rawScore, 24.95);
  assert.equal(onTie.after.display, "25");
  assert.equal(onTie.after.level, "warning");
  assert.deepEqual(onTie.crossedLevels, ["warning"]);
  assertMatchesIndependent(
    onTie.after,
    withDisclosedTool(remaining, 2, 458),
    "resident tie",
  );
});

test("handles unknown capacity and changed multipliers", () => {
  // Unknown capacity: omitted context
  const unknown = deepFreeze({
    items: [loadedTool(400), hiddenTool(0)],
  });
  const unknownMargin = calculateScoreReleaseGrowthMargin(
    unknown,
    [0],
    unknown,
    0,
  );
  assert.equal(unknownMargin.status, "unknown-window");
  assert.equal(unknownMargin.additionalTokens, null);

  const unknownFirst = calculateFirstDefinitionCost(unknown, 1, 300);
  assert.equal(unknownFirst.firstDisclosure, true);
  assert.equal(unknownFirst.itemCountDelta, 1);
  assert.equal(unknownFirst.tokenDelta, 300);
  assert.equal(unknownFirst.rawScoreDelta, null);
  assert.equal(unknownFirst.countChange.scoreDelta, null);
  assert.equal(unknownFirst.tokenChange.scoreDelta, null);
  assert.deepEqual(unknownFirst.crossedLevels, []);
  assertMatchesIndependent(
    unknownFirst.after,
    withDisclosedTool(unknown, 1, 300),
    "unknown capacity after disclosure",
  );

  // Changed multiplier (2 instead of 5):
  // baseline: 2 counted tools of 1_000 + 1 hidden tool, totalContext = 10_000, m = 2
  //   score = (2 + 2 * 2000 / 10000 * 100) / 2 = (2 + 40) / 2 = 21 -> wait, push into warning:
  //   2 tools of 1_400 = 2_800 tokens -> (2 + 56) / 2 = 29 ("29", warning).
  const customMult = deepFreeze({
    items: [loadedTool(1_400), loadedTool(1_400), hiddenTool(0)],
    totalContext: 10_000,
    multiplier: 2,
  });
  const customRemaining = deepFreeze({
    ...customMult,
    items: [
      customMult.items[0],
      { ...customMult.items[1], loaded: false },
      customMult.items[2],
    ],
  });
  // Remaining: 1 item, 1_400 tokens -> (1 + 28) / 2 = 14.5 ("14.5", good).
  // Counted growth margin to 24.95: (1 + (1400 + k) / 50) / 2 = 24.95
  //   => 1400 + k = 2445 => k_cross = 1045, k = 1044.
  const multMargin = calculateScoreReleaseGrowthMargin(
    customMult,
    [1],
    customRemaining,
    0,
  );
  assert.equal(multMargin.status, "bounded");
  assert.equal(multMargin.additionalTokens, 1_044);
  assertMatchesIndependent(
    multMargin.scoreAtNextToken,
    {
      ...customRemaining,
      items: [
        { ...customRemaining.items[0], tokens: 1_400 + 1_045 },
        customRemaining.items[1],
        customRemaining.items[2],
      ],
    },
    "custom multiplier cross",
  );

  // At multiplier 2, the extra 0.5 item-count score costs 10_000 / 200 = 50 tokens.
  // So hidden tool tie is 1045 - 50 = 995 tokens.
  const multBelow = calculateFirstDefinitionCost(customRemaining, 2, 994);
  assert.equal(multBelow.after.display, "24.9");
  assert.equal(multBelow.after.level, "good");
  assertMatchesIndependent(
    multBelow.after,
    withDisclosedTool(customRemaining, 2, 994),
    "custom multiplier below",
  );

  const multTie = calculateFirstDefinitionCost(customRemaining, 2, 995);
  assert.equal(multTie.after.rawScore, 24.95);
  assert.equal(multTie.after.display, "25");
  assert.equal(multTie.after.level, "warning");
  assert.deepEqual(multTie.crossedLevels, ["warning"]);
  assertMatchesIndependent(
    multTie.after,
    withDisclosedTool(customRemaining, 2, 995),
    "custom multiplier tie",
  );

  // Rejects multiplier drift between baseline and remaining projection.
  assert.throws(
    () =>
      calculateScoreReleaseGrowthMargin(
        customMult,
        [1],
        { ...customRemaining, multiplier: 5 },
        0,
      ),
    RangeError,
  );
});
