import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";

function decimalFraction(value) {
  const [mantissa, exponentText] = value.toString().toLowerCase().split("e");
  const [whole, decimal = ""] = mantissa.split(".");
  const exponent = Number(exponentText ?? 0) - decimal.length;
  const digits = BigInt(whole + decimal);
  return exponent >= 0
    ? { num: digits * 10n ** BigInt(exponent), den: 1n }
    : { num: digits, den: 10n ** BigInt(-exponent) };
}

function addFrac(a, b) {
  const den = a.den > b.den ? a.den : b.den;
  return { num: a.num * (den / a.den) + b.num * (den / b.den), den };
}

function subFrac(a, b) {
  const den = a.den > b.den ? a.den : b.den;
  return { num: a.num * (den / a.den) - b.num * (den / b.den), den };
}

function displayFromTenths(tenths) {
  const whole = tenths / 10n;
  const frac = tenths % 10n;
  return frac === 0n ? `${whole}` : `${whole}.${frac}`;
}

function levelFromTenths(tenths) {
  return tenths >= 750n
    ? "strong-warning"
    : tenths >= 500n
      ? "slow-down"
      : tenths >= 250n
        ? "warning"
        : "good";
}

function roundTenths(num, den) {
  return (2n * num + den) / (2n * den);
}

/**
 * Independently compute exact tenths, display string, and level using BigInt
 * rational arithmetic over decimal inputs (including fractional tokens).
 */
function expectedScore({ count, tokens, capacity, multiplier = 5 }) {
  const tokenFrac =
    typeof tokens === "object" ? tokens : decimalFraction(tokens);
  const capFrac =
    typeof capacity === "object" ? capacity : decimalFraction(capacity);
  const multFrac =
    typeof multiplier === "object" ? multiplier : decimalFraction(multiplier);

  if (capFrac.num === 0n) {
    return {
      itemCount: count,
      contextCapacity: 0,
      tenths: null,
      display: "unknown",
      level: null,
    };
  }

  // score * 10 = (10 * count * mDen * tDen * capNum + 1000 * mNum * tNum * capDen) / (2 * mDen * tDen * capNum)
  const num =
    10n * BigInt(count) * multFrac.den * tokenFrac.den * capFrac.num +
    1000n * multFrac.num * tokenFrac.num * capFrac.den;
  const den = 2n * multFrac.den * tokenFrac.den * capFrac.num;
  const tenths = roundTenths(num, den);

  return {
    itemCount: count,
    tenths,
    display: displayFromTenths(tenths),
    level: levelFromTenths(tenths),
  };
}

function summarizeCounted(items) {
  let count = 0;
  let tokensFrac = { num: 0n, den: 1n };
  let tokens = 0;
  for (const item of items) {
    const present =
      item.inContext !== false &&
      Boolean(item.loaded || item.resident || item.inContext) &&
      !(item.kind === "tool" && item.definitionInContext === false);
    if (!present) continue;
    count += 1;
    tokens += item.tokens;
    tokensFrac = addFrac(tokensFrac, decimalFraction(item.tokens));
  }
  return { count, tokens, tokensFrac };
}

function makeTools(count, tokens, extra = {}) {
  return Array.from({ length: count }, () => ({
    kind: "tool",
    tokens,
    loaded: true,
    ...extra,
  }));
}

function makeSkill(tokens, extra = {}) {
  return {
    kind: "skill",
    tokens,
    loaded: true,
    ...extra,
  };
}

function makeTool(tokens, extra = {}) {
  return {
    kind: "tool",
    tokens,
    loaded: true,
    ...extra,
  };
}

/**
 * Run a sequence of additions over a baseline load, comparing:
 * 1. One calculation over the final list with the original capacity.
 * 2. Successive calls marking each prior load as resident and reducing freeContext.
 * 3. Successive calls passing the prior load as unlisted residentTokens/residentCount.
 */
function verifyBatchedVsSuccessive({
  name,
  baselineItems,
  additions,
  initialCapacity,
  useTotalContext = true,
  multiplier = 5,
}) {
  const initialContext = useTotalContext
    ? { totalContext: initialCapacity, multiplier }
    : { freeContext: initialCapacity, multiplier };

  const baselineScore = calculateLoadScore({
    items: baselineItems,
    ...initialContext,
  });
  const baseSummary = summarizeCounted(baselineItems);
  const baseExpected = expectedScore({
    count: baseSummary.count,
    tokens: baseSummary.tokensFrac,
    capacity: initialCapacity,
    multiplier,
  });

  assert.equal(
    baselineScore.itemCount,
    baseExpected.itemCount,
    `${name} base count`,
  );
  assert.equal(
    baselineScore.contextCapacity,
    initialCapacity,
    `${name} base capacity`,
  );
  assert.equal(
    baselineScore.display,
    baseExpected.display,
    `${name} base display`,
  );
  assert.equal(baselineScore.level, baseExpected.level, `${name} base level`);

  let priorItems = baselineItems.slice();
  let priorCount = baselineScore.itemCount;
  let priorTokens = baselineScore.tokensUsed;
  let priorTokensFrac = baseSummary.tokensFrac;
  let lastListed = baselineScore;
  let lastUnlisted = baselineScore;
  const stepResults = [baselineScore];
  const roundedDeltaSumBase = baseExpected.tenths;
  let roundedDeltaTenthsSum = roundedDeltaSumBase;

  for (let i = 0; i < additions.length; i += 1) {
    const batch = Array.isArray(additions[i]) ? additions[i] : [additions[i]];
    const batchSummary = summarizeCounted(batch);
    const deltaExpected = expectedScore({
      count: batchSummary.count,
      tokens: batchSummary.tokensFrac,
      capacity: initialCapacity,
      multiplier,
    });
    roundedDeltaTenthsSum += deltaExpected.tenths;

    const freeContextFrac = subFrac(
      decimalFraction(initialCapacity),
      priorTokensFrac,
    );
    const freeContext =
      Number(freeContextFrac.num) / Number(freeContextFrac.den);

    const listedItems = [
      ...priorItems.map((item) => ({ ...item, resident: true })),
      ...batch,
    ];
    lastListed = calculateLoadScore({
      items: listedItems,
      freeContext,
      multiplier,
    });

    lastUnlisted = calculateLoadScore({
      items: batch,
      freeContext,
      residentCount: priorCount,
      residentTokens: priorTokens,
      multiplier,
    });

    const combinedItems = [...priorItems, ...batch];
    const combinedSummary = summarizeCounted(combinedItems);
    const expected = expectedScore({
      count: combinedSummary.count,
      tokens: combinedSummary.tokensFrac,
      capacity: initialCapacity,
      multiplier,
    });

    const singleSoFar = calculateLoadScore({
      items: combinedItems,
      ...initialContext,
    });

    for (const [label, actual] of [
      ["listed successive", lastListed],
      ["unlisted successive", lastUnlisted],
      ["single combined", singleSoFar],
    ]) {
      assert.equal(
        actual.itemCount,
        expected.itemCount,
        `${name} step ${i + 1} (${label}) count`,
      );
      assert.equal(
        actual.contextCapacity,
        initialCapacity,
        `${name} step ${i + 1} (${label}) capacity`,
      );
      assert.equal(
        actual.display,
        expected.display,
        `${name} step ${i + 1} (${label}) display`,
      );
      assert.equal(
        actual.level,
        expected.level,
        `${name} step ${i + 1} (${label}) level`,
      );
    }

    stepResults.push(lastListed);
    priorItems = combinedItems;
    priorCount = lastListed.itemCount;
    priorTokens = lastListed.tokensUsed;
    priorTokensFrac = combinedSummary.tokensFrac;
  }

  const finalSingle = calculateLoadScore({
    items: priorItems,
    ...initialContext,
  });

  return {
    baselineScore,
    finalSingle,
    finalListed: lastListed,
    finalUnlisted: lastUnlisted,
    stepResults,
    separateRoundedTenths: roundedDeltaTenthsSum,
    separateRoundedDisplay: displayFromTenths(roundedDeltaTenthsSum),
    separateRoundedLevel: levelFromTenths(roundedDeltaTenthsSum),
  };
}

test("rounding each small addition down separately misses 25, 50, and 75 crossings", () => {
  const boundaries = [
    { target: 25, baseTokens: 9360, belowLevel: "good", atLevel: "warning" },
    {
      target: 50,
      baseTokens: 19360,
      belowLevel: "warning",
      atLevel: "slow-down",
    },
    {
      target: 75,
      baseTokens: 29360,
      belowLevel: "slow-down",
      atLevel: "strong-warning",
    },
  ];

  for (const { target, baseTokens, belowLevel, atLevel } of boundaries) {
    const result = verifyBatchedVsSuccessive({
      name: `round-down crossing ${target}`,
      baselineItems: [makeSkill(baseTokens)],
      // Each addition is +0.54 (rounds down to +0.5 separately).
      additions: [makeTool(16), makeSkill(16)],
      initialCapacity: 100_000,
    });

    assert.equal(result.stepResults[1].display, `${target - 1}.4`);
    assert.equal(result.stepResults[1].level, belowLevel);
    assert.equal(result.separateRoundedDisplay, `${target - 1}.9`);
    assert.equal(result.separateRoundedLevel, belowLevel);
    assert.equal(result.finalSingle.display, `${target}`);
    assert.equal(result.finalSingle.level, atLevel);
    assert.equal(result.finalListed.display, `${target}`);
    assert.equal(result.finalUnlisted.display, `${target}`);
  }
});

test("rounding each exact half-tenth addition up separately crosses 25, 50, and 75 too early", () => {
  const boundaries = [
    { target: 25, baseTokens: 9320, belowLevel: "good", atLevel: "warning" },
    {
      target: 50,
      baseTokens: 19320,
      belowLevel: "warning",
      atLevel: "slow-down",
    },
    {
      target: 75,
      baseTokens: 29320,
      belowLevel: "slow-down",
      atLevel: "strong-warning",
    },
  ];

  for (const { target, baseTokens, belowLevel, atLevel } of boundaries) {
    const result = verifyBatchedVsSuccessive({
      name: `round-up exact tie ${target}`,
      baselineItems: [makeSkill(baseTokens)],
      // Each addition is exactly +0.55 (tie at half-tenth; rounds up to +0.6 separately).
      additions: [makeTool(20), makeSkill(20)],
      initialCapacity: 100_000,
    });

    assert.equal(result.separateRoundedDisplay, `${target}`);
    assert.equal(result.separateRoundedLevel, atLevel);
    assert.equal(result.finalSingle.display, `${target - 1}.9`);
    assert.equal(result.finalSingle.level, belowLevel);
    assert.equal(result.finalListed.display, `${target - 1}.9`);
    assert.equal(result.finalUnlisted.display, `${target - 1}.9`);
  }
});

test("both sides of 25, 50, and 75 match exact ties at .95 and values strictly below", () => {
  const cases = [
    // Exact .95 ties round half-up to the boundary and take the higher level.
    {
      target: 25,
      baseTokens: 9360,
      belowAdd: 0,
      tieAdd: 4,
      belowLevel: "good",
      atLevel: "warning",
    },
    {
      target: 50,
      baseTokens: 19360,
      belowAdd: 0,
      tieAdd: 4,
      belowLevel: "warning",
      atLevel: "slow-down",
    },
    {
      target: 75,
      baseTokens: 29360,
      belowAdd: 0,
      tieAdd: 4,
      belowLevel: "slow-down",
      atLevel: "strong-warning",
    },
  ];

  for (const c of cases) {
    // 23.9 + 0.54 + 0.50 = 24.94 -> 24.9 (strictly below)
    const below = verifyBatchedVsSuccessive({
      name: `strictly below ${c.target}`,
      baselineItems: [makeSkill(c.baseTokens)],
      additions: [makeTool(16), makeSkill(c.belowAdd)],
      initialCapacity: 100_000,
    });
    assert.equal(below.finalSingle.display, `${c.target - 1}.9`);
    assert.equal(below.finalSingle.level, c.belowLevel);

    // 23.9 + 0.54 + 0.51 = 24.95 -> 25 (exact half-up tie)
    const tie = verifyBatchedVsSuccessive({
      name: `exact .95 tie ${c.target}`,
      baselineItems: [makeSkill(c.baseTokens)],
      additions: [makeTool(16), makeSkill(c.tieAdd)],
      initialCapacity: 100_000,
    });
    assert.equal(tie.finalSingle.display, `${c.target}`);
    assert.equal(tie.finalSingle.level, c.atLevel);
  }
});

test("mixed fixtures with deferred code-mode tools and unloaded resident skills stay consistent", () => {
  const result = verifyBatchedVsSuccessive({
    name: "mixed code-mode and resident skill",
    baselineItems: [
      makeSkill(9360, { loaded: false, resident: true }),
      makeTool(5000, { loaded: true, definitionInContext: false }),
    ],
    additions: [
      [
        makeTool(16),
        makeTool(2000, { loaded: true, definitionInContext: false }),
      ],
      [makeSkill(16)],
    ],
    initialCapacity: 100_000,
    useTotalContext: true,
  });

  assert.equal(result.finalSingle.itemCount, 3);
  assert.equal(result.finalSingle.tokensUsed, 9392);
  assert.equal(result.finalSingle.display, "25");
  assert.equal(result.finalSingle.level, "warning");
  assert.equal(result.separateRoundedDisplay, "24.9");
  assert.equal(result.separateRoundedLevel, "good");
});

test("fractional decimal tokens accumulate cleanly without drift across successive calls", () => {
  // Capacity 100, multiplier 5 => 10 * score = 5 * n + 25 * tokens
  // Each item with tokens = 0.02 adds 5 + 0.5 = 5.5 tenths (0.55, exact tie).
  // Baseline 1 skill with 0.912 => 10 * score = 5 + 22.8 = 27.8 (2.8? Wait: use 9.32 for 23.8)
  // 1 skill with tokens = 9.32 => 5 + 233 = 238 tenths (23.8, good).
  // Adding 2 items of tokens = 0.02 each:
  //   separate rounded: 23.8 + 0.6 + 0.6 = 25.0 (warning)
  //   exact batched:    23.8 + 0.55 + 0.55 = 24.9 (good)
  const result = verifyBatchedVsSuccessive({
    name: "fractional tokens exact tie",
    baselineItems: [makeSkill(9.32)],
    additions: [makeTool(0.02), makeSkill(0.02)],
    initialCapacity: 100,
    useTotalContext: false,
  });

  assert.equal(result.separateRoundedDisplay, "25");
  assert.equal(result.separateRoundedLevel, "warning");
  assert.equal(result.finalSingle.display, "24.9");
  assert.equal(result.finalSingle.level, "good");
  assert.equal(result.finalListed.display, "24.9");
  assert.equal(result.finalUnlisted.display, "24.9");
});

test("all five documented examples work as baselines for successive mixed additions", () => {
  const examples = [
    {
      name: "example 1: 20x900 at 1M total",
      baselineItems: makeTools(20, 900),
      initialCapacity: 1_000_000,
      useTotalContext: true,
      baseDisplay: "14.5",
      baseLevel: "good",
      // 14.5 + (1 + 250*14000/1e6)/2 = 14.5 + 2.25; several mixed batches cross 25.
      additions: [
        [makeSkill(1600), makeTool(1600)],
        [makeSkill(1600), makeTool(1600)],
        [makeSkill(1600), makeTool(1600)],
        [makeSkill(1600), makeTool(1600)],
        [makeSkill(1600), makeTool(1600)],
        [makeSkill(1600), makeTool(1600)],
        [makeSkill(1600), makeTool(1600)],
        [makeSkill(1600), makeTool(1600)],
      ],
      expectedFinalLevel: "warning",
    },
    {
      name: "example 2: 20x300 at 200K total",
      baselineItems: makeTools(20, 300),
      initialCapacity: 200_000,
      useTotalContext: true,
      baseDisplay: "17.5",
      baseLevel: "good",
      // Crossing 25 from 17.5 with mixed skills and tools including rounding-sensitive batches.
      additions: [
        [makeSkill(120), makeTool(120)],
        [makeSkill(200), makeTool(200)],
        [makeSkill(1000), makeTool(1000)],
        [makeSkill(1000), makeTool(1000)],
      ],
      expectedFinalLevel: "warning",
    },
    {
      name: "example 3: 20x900 at 200K total",
      baselineItems: makeTools(20, 900),
      initialCapacity: 200_000,
      useTotalContext: true,
      baseDisplay: "32.5",
      baseLevel: "warning",
      // Crossing 50 from 32.5.
      additions: [
        [makeSkill(1500), makeTool(1500)],
        [makeSkill(1500), makeTool(1500)],
        [makeSkill(1500), makeTool(1500)],
        [makeSkill(1500), makeTool(1500)],
      ],
      expectedFinalLevel: "slow-down",
    },
    {
      name: "example 4: 20x300 at 32K free (56.875 -> 56.9)",
      baselineItems: makeTools(20, 300),
      initialCapacity: 32_000,
      useTotalContext: false,
      baseDisplay: "56.9",
      baseLevel: "slow-down",
      // Crossing 75 from fractional baseline 56.875.
      additions: [
        [makeSkill(250), makeTool(250)],
        [makeSkill(250), makeTool(250)],
        [makeSkill(250), makeTool(250)],
        [makeSkill(250), makeTool(250)],
      ],
      expectedFinalLevel: "strong-warning",
    },
    {
      name: "example 5: 20x900 at 60K free",
      baselineItems: makeTools(20, 900),
      initialCapacity: 60_000,
      useTotalContext: false,
      baseDisplay: "85",
      baseLevel: "strong-warning",
      // Already strong-warning; successive small additions keep exact counts/capacity/display/level.
      additions: [
        [makeSkill(12), makeTool(12)],
        [makeSkill(12), makeTool(12)],
        [makeSkill(12), makeTool(12)],
      ],
      expectedFinalLevel: "strong-warning",
    },
  ];

  for (const example of examples) {
    const result = verifyBatchedVsSuccessive({
      name: example.name,
      baselineItems: example.baselineItems,
      additions: example.additions,
      initialCapacity: example.initialCapacity,
      useTotalContext: example.useTotalContext,
    });

    assert.equal(
      result.baselineScore.display,
      example.baseDisplay,
      example.name,
    );
    assert.equal(result.baselineScore.level, example.baseLevel, example.name);
    assert.equal(
      result.finalSingle.level,
      example.expectedFinalLevel,
      example.name,
    );
    assert.equal(
      result.finalListed.level,
      example.expectedFinalLevel,
      example.name,
    );
    assert.equal(
      result.finalUnlisted.level,
      example.expectedFinalLevel,
      example.name,
    );
    assert.equal(
      result.finalListed.display,
      result.finalSingle.display,
      example.name,
    );
    assert.equal(
      result.finalUnlisted.display,
      result.finalSingle.display,
      example.name,
    );
  }
});
