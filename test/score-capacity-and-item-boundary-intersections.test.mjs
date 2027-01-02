import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateScoreRoundingHeadroom } from "../packages/core/src/score-rounding-headroom.ts";
import { calculateScoreDisplayCapacityBand } from "../packages/core/src/score-display-capacity-band.ts";

function decimalFraction(value) {
  const [mantissa, exponentText] = value.toString().toLowerCase().split("e");
  const [whole, decimal = ""] = mantissa.split(".");
  const exponent = Number(exponentText ?? 0) - decimal.length;
  const digits = BigInt(whole + decimal);
  return exponent >= 0
    ? { num: digits * 10n ** BigInt(exponent), den: 1n }
    : { num: digits, den: 10n ** BigInt(-exponent) };
}

function addFraction(a, b) {
  const den = a.den > b.den ? a.den : b.den;
  return { num: a.num * (den / a.den) + b.num * (den / b.den), den };
}

function itemIsPresent(item) {
  return (
    item.inContext !== false &&
    Boolean(item.loaded || item.resident || item.inContext) &&
    !(item.kind === "tool" && item.definitionInContext === false)
  );
}

/**
 * Independent BigInt integer half-up score calculation to tenths.
 * Computes score = (itemCount + multiplier * tokensUsed / contextCapacity * 100) / 2
 * directly from exact decimal inputs.
 */
function independentScore(input) {
  const multiplier = input.multiplier ?? 5;
  const unlistedCount = input.residentCount ?? 0;
  const unlistedTokens = input.residentTokens ?? 0;
  let count = BigInt(unlistedCount);
  let tokens = decimalFraction(unlistedTokens);
  let residents = tokens;

  for (const item of input.items) {
    const present = itemIsPresent(item);
    if (present) {
      count += 1n;
      tokens = addFraction(tokens, decimalFraction(item.tokens));
    }
    if (item.resident && (present || item.residentTokens !== undefined)) {
      residents = addFraction(
        residents,
        decimalFraction(item.residentTokens ?? item.tokens),
      );
    }
  }

  let capacity = null;
  if (input.freeContext !== undefined) {
    capacity = addFraction(decimalFraction(input.freeContext), residents);
  } else if (input.totalContext !== undefined) {
    capacity = decimalFraction(input.totalContext);
  }

  if (capacity === null || capacity.num === 0n) {
    return {
      itemCount: Number(count),
      contextCapacity: capacity === null ? null : 0,
      tenths: null,
      display: "unknown",
      level: null,
    };
  }

  const factor = decimalFraction(multiplier);
  const scale = factor.den * tokens.den * capacity.num;
  const rawNum = count * scale + 100n * factor.num * tokens.num * capacity.den;
  const rawDen = 2n * scale;
  const tenths = (20n * rawNum + rawDen) / (2n * rawDen);
  const whole = tenths / 10n;
  const frac = tenths % 10n;
  const display = frac === 0n ? `${whole}` : `${whole}.${frac}`;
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
    tenths,
    display,
    level,
  };
}

function freezeMeasuredResidents(input) {
  if (input.freeContext === undefined) return input;
  return {
    ...input,
    items: input.items.map((item) =>
      item.resident &&
      (item.residentTokens !== undefined || itemIsPresent(item))
        ? { ...item, residentTokens: item.residentTokens ?? item.tokens }
        : item,
    ),
  };
}

function withItemTokens(input, index, tokens) {
  const frozen = freezeMeasuredResidents(input);
  return {
    ...frozen,
    items: frozen.items.map((item, i) =>
      i === index ? { ...item, tokens } : item,
    ),
  };
}

function withCapacity(input, capacity) {
  return {
    ...input,
    totalContext: input.freeContext === undefined ? capacity : undefined,
    freeContext: input.freeContext === undefined ? undefined : capacity,
  };
}

function assertMatchesIndependent(input, expectedDisplay) {
  const actual = calculateLoadScore(input);
  const expected = independentScore(input);
  assert.equal(actual.display, expected.display);
  assert.equal(actual.level, expected.level);
  assert.equal(actual.itemCount, expected.itemCount);
  if (expectedDisplay !== undefined) {
    assert.equal(actual.display, expectedDisplay);
  }
  return expected;
}

function verifyHeadroomBounds(input, itemIndex, expectedDisplay) {
  const interval = calculateScoreRoundingHeadroom(input, itemIndex);
  assert.equal(interval.status, "finite");
  assert.equal(interval.display, expectedDisplay);

  const minState = withItemTokens(input, itemIndex, interval.minimumTokens);
  const maxState = withItemTokens(input, itemIndex, interval.maximumTokens);
  const minScore = assertMatchesIndependent(minState, expectedDisplay);
  const maxScore = assertMatchesIndependent(maxState, expectedDisplay);

  if (interval.minimumTokens > 0) {
    const below = withItemTokens(input, itemIndex, interval.minimumTokens - 1);
    const belowScore = assertMatchesIndependent(below);
    assert.ok(
      belowScore.tenths < minScore.tenths,
      `expected tokens ${interval.minimumTokens - 1} to be below ${expectedDisplay}`,
    );
  }

  const above = withItemTokens(input, itemIndex, interval.maximumTokens + 1);
  const aboveScore = assertMatchesIndependent(above);
  assert.ok(
    aboveScore.tenths > maxScore.tenths,
    `expected tokens ${interval.maximumTokens + 1} to be above ${expectedDisplay}`,
  );

  return interval;
}

function verifyCapacityBandBounds(input, expectedDisplay) {
  const band = calculateScoreDisplayCapacityBand(input);
  assert.equal(band.status, "bounded");
  assert.equal(band.display, expectedDisplay);

  const lowerState = withCapacity(input, band.lowerCapacity);
  const upperState = withCapacity(input, band.upperCapacity);
  const lowerScore = assertMatchesIndependent(lowerState, expectedDisplay);
  const upperScore = assertMatchesIndependent(upperState, expectedDisplay);

  const below = withCapacity(input, band.lowerCapacity - 1);
  const belowScore = assertMatchesIndependent(below);
  if (belowScore.tenths !== null) {
    assert.ok(
      belowScore.tenths > lowerScore.tenths,
      `expected capacity ${band.lowerCapacity - 1} to score above ${expectedDisplay}`,
    );
  } else {
    assert.equal(belowScore.display, "unknown");
  }

  const above = withCapacity(input, band.upperCapacity + 1);
  const aboveScore = assertMatchesIndependent(above);
  assert.ok(
    aboveScore.tenths < upperScore.tenths,
    `expected capacity ${band.upperCapacity + 1} to score below ${expectedDisplay}`,
  );

  return band;
}

function assertCrossIntersection(input, itemIndex) {
  const start = assertMatchesIndependent(input);
  assert.notEqual(start.display, "unknown");

  const headroom = verifyHeadroomBounds(input, itemIndex, start.display);
  const band = verifyCapacityBandBounds(input, start.display);

  // At each finite headroom endpoint, recompute capacity band and check neighbors.
  for (const tokens of [headroom.minimumTokens, headroom.maximumTokens]) {
    const endpointInput = withItemTokens(input, itemIndex, tokens);
    const recomputedBand = verifyCapacityBandBounds(
      endpointInput,
      start.display,
    );
    const currentCapacity = input.freeContext ?? input.totalContext;
    assert.ok(recomputedBand.lowerCapacity <= currentCapacity);
    assert.ok(recomputedBand.upperCapacity >= currentCapacity);
  }

  // At each finite capacity band endpoint, recompute headroom and check neighbors.
  for (const capacity of [band.lowerCapacity, band.upperCapacity]) {
    const endpointInput = withCapacity(input, capacity);
    const recomputedHeadroom = verifyHeadroomBounds(
      endpointInput,
      itemIndex,
      start.display,
    );
    const currentTokens = input.items[itemIndex].tokens;
    assert.ok(recomputedHeadroom.minimumTokens <= currentTokens);
    assert.ok(recomputedHeadroom.maximumTokens >= currentTokens);
  }

  return { headroom, band };
}

const tools = (count, tokens) =>
  Array.from({ length: count }, () => ({
    kind: "tool",
    tokens,
    loaded: true,
  }));

const DOCUMENTED_EXAMPLES = [
  {
    name: "example 1 (14.5)",
    input: { items: tools(20, 900), totalContext: 1_000_000 },
    rawScore: 14.5,
    display: "14.5",
  },
  {
    name: "example 2 (17.5)",
    input: { items: tools(20, 300), totalContext: 200_000 },
    rawScore: 17.5,
    display: "17.5",
  },
  {
    name: "example 3 (32.5)",
    input: { items: tools(20, 900), totalContext: 200_000 },
    rawScore: 32.5,
    display: "32.5",
  },
  {
    name: "example 4 (56.875 -> 56.9)",
    input: { items: tools(20, 300), totalContext: 32_000 },
    rawScore: 56.875,
    display: "56.9",
  },
  {
    name: "example 5 (85, freeContext)",
    input: { items: tools(20, 900), freeContext: 60_000 },
    rawScore: 85,
    display: "85",
  },
];

test("documented examples cross-check headroom and capacity band endpoints", () => {
  for (const example of DOCUMENTED_EXAMPLES) {
    assert.equal(calculateLoadScore(example.input).rawScore, example.rawScore);
    assertMatchesIndependent(example.input, example.display);
    const { headroom, band } = assertCrossIntersection(example.input, 0);
    const currentTokens = example.input.items[0].tokens;
    const currentCapacity =
      example.input.freeContext ?? example.input.totalContext;
    assert.ok(headroom.minimumTokens <= currentTokens);
    assert.ok(headroom.maximumTokens >= currentTokens);
    assert.ok(band.lowerCapacity <= currentCapacity);
    assert.ok(band.upperCapacity >= currentCapacity);
  }
});

test("joint item and window moves preserve cross-interval consistency", () => {
  const joints = [
    // Example 1: larger visible item + larger totalContext
    {
      base: DOCUMENTED_EXAMPLES[0].input,
      deltaTokens: 150,
      deltaCapacity: 25_000,
    },
    // Example 2: smaller visible item + smaller totalContext
    {
      base: DOCUMENTED_EXAMPLES[1].input,
      deltaTokens: -120,
      deltaCapacity: -10_000,
    },
    // Example 3: larger visible item + smaller totalContext
    {
      base: DOCUMENTED_EXAMPLES[2].input,
      deltaTokens: 400,
      deltaCapacity: -15_000,
    },
    // Example 4: smaller visible item + larger totalContext
    {
      base: DOCUMENTED_EXAMPLES[3].input,
      deltaTokens: -80,
      deltaCapacity: 2_500,
    },
    // Example 5: larger visible item + larger freeContext
    {
      base: DOCUMENTED_EXAMPLES[4].input,
      deltaTokens: 300,
      deltaCapacity: 5_000,
    },
  ];

  for (const { base, deltaTokens, deltaCapacity } of joints) {
    const baseCapacity = base.freeContext ?? base.totalContext;
    const moved = withCapacity(
      withItemTokens(base, 0, base.items[0].tokens + deltaTokens),
      baseCapacity + deltaCapacity,
    );
    assertCrossIntersection(moved, 0);
  }
});

test("moves that cancel exactly keep the score, intervals, and neighbors consistent", () => {
  const cancellations = [
    // Example 1: total 18_000 / 1_000_000 = 9 / 500 -> +90 / +5_000
    {
      base: DOCUMENTED_EXAMPLES[0].input,
      deltaTokens: 90,
      deltaCapacity: 5_000,
    },
    // Example 2: total 6_000 / 200_000 = 3 / 100 -> +60 / +2_000
    {
      base: DOCUMENTED_EXAMPLES[1].input,
      deltaTokens: 60,
      deltaCapacity: 2_000,
    },
    // Example 3: total 18_000 / 200_000 = 9 / 100 -> +90 / +1_000
    {
      base: DOCUMENTED_EXAMPLES[2].input,
      deltaTokens: 90,
      deltaCapacity: 1_000,
    },
    // Example 4: total 6_000 / 32_000 = 3 / 16 -> +150 / +800
    {
      base: DOCUMENTED_EXAMPLES[3].input,
      deltaTokens: 150,
      deltaCapacity: 800,
    },
    // Example 5: total 18_000 / 60_000 = 3 / 10 -> +300 / +1_000
    {
      base: DOCUMENTED_EXAMPLES[4].input,
      deltaTokens: 300,
      deltaCapacity: 1_000,
    },
  ];

  for (const { base, deltaTokens, deltaCapacity } of cancellations) {
    const before = calculateLoadScore(base);
    const baseCapacity = base.freeContext ?? base.totalContext;
    const moved = withCapacity(
      withItemTokens(base, 0, base.items[0].tokens + deltaTokens),
      baseCapacity + deltaCapacity,
    );
    const after = calculateLoadScore(moved);

    assert.equal(after.rawScore, before.rawScore);
    assert.equal(after.display, before.display);
    assert.equal(after.level, before.level);
    assertMatchesIndependent(moved, before.display);
    assertCrossIntersection(moved, 0);
  }
});

test("crosses 25, 50, and 75 by one displayed tenth from both helpers", () => {
  const thresholds = [
    {
      target: 25,
      belowDisplay: "24.9",
      aboveDisplay: "25",
      belowLevel: "good",
      aboveLevel: "warning",
    },
    {
      target: 50,
      belowDisplay: "49.9",
      aboveDisplay: "50",
      belowLevel: "warning",
      aboveLevel: "slow-down",
    },
    {
      target: 75,
      belowDisplay: "74.9",
      aboveDisplay: "75",
      belowLevel: "slow-down",
      aboveLevel: "strong-warning",
    },
  ];

  for (const {
    target,
    belowDisplay,
    aboveDisplay,
    belowLevel,
    aboveLevel,
  } of thresholds) {
    // With multiplier = 0.1 and totalContext = 1000, the tie at target.00 - 0.05
    // rounds half-up to target, while both minimumTokens - 1 and upperCapacity + 1
    // step down by exactly one displayed tenth (0.1).
    const tieTokens = (20 * target - 11) * 10;
    const atThreshold = {
      items: [{ kind: "tool", tokens: tieTokens, loaded: true }],
      totalContext: 1000,
      multiplier: 0.1,
    };

    const atScore = assertMatchesIndependent(atThreshold, aboveDisplay);
    assert.equal(atScore.level, aboveLevel);
    const { headroom, band } = assertCrossIntersection(atThreshold, 0);

    // Step below threshold via item tokens (minimumTokens - 1).
    const itemBelow = withItemTokens(
      atThreshold,
      0,
      headroom.minimumTokens - 1,
    );
    const itemBelowScore = assertMatchesIndependent(itemBelow, belowDisplay);
    assert.equal(itemBelowScore.level, belowLevel);
    assertCrossIntersection(itemBelow, 0);

    // Step below threshold via capacity (upperCapacity + 1).
    const capBelow = withCapacity(atThreshold, band.upperCapacity + 1);
    const capBelowScore = assertMatchesIndependent(capBelow, belowDisplay);
    assert.equal(capBelowScore.level, belowLevel);
    assertCrossIntersection(capBelow, 0);
  }
});

test("freezes the original measured resident contribution when varying current size", () => {
  const base = {
    items: [
      {
        kind: "tool",
        tokens: 400,
        loaded: false,
        resident: true,
      },
      {
        kind: "skill",
        tokens: 600,
        loaded: true,
        resident: true,
        residentTokens: 500,
      },
      {
        kind: "tool",
        tokens: 300,
        loaded: true,
        definitionInContext: false,
      },
    ],
    freeContext: 9_100,
    residentCount: 1,
    residentTokens: 1_000,
    multiplier: 5,
  };

  // Original measured resident total = 400 (item 0) + 500 (item 1) + 1000 (unlisted) = 1900.
  // Original capacity = 9100 + 1900 = 11000.
  const original = calculateLoadScore(base);
  assert.equal(original.contextCapacity, 11_000);
  assertMatchesIndependent(base);

  const headroom = verifyHeadroomBounds(base, 0, original.display);

  // Confirm caller input was not mutated.
  assert.equal(base.items[0].residentTokens, undefined);
  assert.equal(base.items[0].tokens, 400);

  // At both finite headroom endpoints, frozen capacity stays 11_000.
  for (const tokens of [headroom.minimumTokens, headroom.maximumTokens]) {
    const frozenEndpoint = withItemTokens(base, 0, tokens);
    assert.equal(frozenEndpoint.items[0].residentTokens, 400);
    assert.equal(calculateLoadScore(frozenEndpoint).contextCapacity, 11_000);
    const band = verifyCapacityBandBounds(frozenEndpoint, original.display);
    assert.ok(band.lowerCapacity <= base.freeContext);
    assert.ok(band.upperCapacity >= base.freeContext);
  }

  // Varying item 0 with residentTokens frozen vs unfrozen differs in capacity.
  const frozenAtMax = withItemTokens(base, 0, headroom.maximumTokens);
  const unfrozenAtMax = {
    ...base,
    items: base.items.map((item, i) =>
      i === 0 ? { ...item, tokens: headroom.maximumTokens } : item,
    ),
  };
  assert.equal(calculateLoadScore(frozenAtMax).contextCapacity, 11_000);
  if (headroom.maximumTokens !== 400) {
    assert.notEqual(calculateLoadScore(unfrozenAtMax).contextCapacity, 11_000);
  }

  // Hidden tool definition has constant headroom and still shares the capacity band.
  assert.deepEqual(calculateScoreRoundingHeadroom(base, 2), {
    status: "constant",
    display: original.display,
  });
});

test("zero multiplier yields constant headroom and unbounded capacity band", () => {
  const input = {
    items: tools(5, 300),
    totalContext: 10_000,
    multiplier: 0,
  };
  // score = (5 + 0) / 2 = 2.5
  assertMatchesIndependent(input, "2.5");
  assert.deepEqual(calculateScoreRoundingHeadroom(input, 0), {
    status: "constant",
    display: "2.5",
  });
  assert.deepEqual(calculateScoreDisplayCapacityBand(input), {
    status: "unbounded",
    display: "2.5",
    lowerCapacity: 1,
    upperCapacity: null,
  });

  for (const tokens of [0, 300, 1_000_000]) {
    for (const capacity of [1, 10_000, 1_000_000]) {
      assertMatchesIndependent(
        withCapacity(withItemTokens(input, 0, tokens), capacity),
        "2.5",
      );
    }
  }
});

test("unknown and zero capacities are handled separately by both helpers", () => {
  const unknownInput = {
    items: tools(3, 500),
  };
  assertMatchesIndependent(unknownInput, "unknown");
  assert.deepEqual(calculateScoreRoundingHeadroom(unknownInput, 0), {
    status: "unknown",
  });
  assert.deepEqual(calculateScoreDisplayCapacityBand(unknownInput), {
    status: "unknown-capacity",
    display: "unknown",
    lowerCapacity: null,
    upperCapacity: null,
  });

  const zeroTotalInput = {
    items: tools(3, 500),
    totalContext: 0,
  };
  assertMatchesIndependent(zeroTotalInput, "unknown");
  assert.deepEqual(calculateScoreRoundingHeadroom(zeroTotalInput, 0), {
    status: "unknown",
  });
  assert.deepEqual(calculateScoreDisplayCapacityBand(zeroTotalInput), {
    status: "no-whole-capacity",
    display: "unknown",
    lowerCapacity: null,
    upperCapacity: null,
  });

  const zeroFreeNoResidents = {
    items: tools(3, 500),
    freeContext: 0,
  };
  assertMatchesIndependent(zeroFreeNoResidents, "unknown");
  assert.deepEqual(calculateScoreRoundingHeadroom(zeroFreeNoResidents, 0), {
    status: "unknown",
  });
  assert.deepEqual(calculateScoreDisplayCapacityBand(zeroFreeNoResidents), {
    status: "no-whole-capacity",
    display: "unknown",
    lowerCapacity: null,
    upperCapacity: null,
  });
});
