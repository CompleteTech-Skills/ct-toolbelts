import test from "node:test";
import assert from "node:assert/strict";
import {
  calculateLoadScore,
  exactLoadScoreRaw,
} from "../packages/core/src/load-score.ts";

const gcd = (left, right) => {
  let a = left < 0n ? -left : left;
  let b = right < 0n ? -right : right;
  while (b !== 0n) {
    const next = a % b;
    a = b;
    b = next;
  }
  return a;
};

const reduceRatio = (numerator, denominator) => {
  const divisor = gcd(numerator, denominator);
  return { numerator: numerator / divisor, denominator: denominator / divisor };
};

const decimalToRatio = (value) => {
  const [mantissa, exponentText] = value.toString().toLowerCase().split("e");
  const [whole, fraction = ""] = mantissa.split(".");
  const exponent = Number(exponentText ?? 0) - fraction.length;
  const digits = BigInt(whole + fraction);
  if (exponent >= 0) {
    return { numerator: digits * 10n ** BigInt(exponent), denominator: 1n };
  }
  return reduceRatio(digits, 10n ** BigInt(-exponent));
};

const compareRatios = (left, right) => {
  const a = left.numerator * right.denominator;
  const b = right.numerator * left.denominator;
  return a < b ? -1 : a > b ? 1 : 0;
};

// Independent integer-ratio oracle for:
// score = (itemCount + multiplier * (tokens / capacity) * 100) / 2
const oracleScore = (itemCount, totalTokens, capacity, multiplier = 5) => {
  const count = BigInt(itemCount);
  const tokens = decimalToRatio(totalTokens);
  const cap = decimalToRatio(capacity);
  const factor = decimalToRatio(multiplier);
  const scale = factor.denominator * tokens.denominator * cap.numerator;
  const numerator =
    count * scale +
    100n * factor.numerator * tokens.numerator * cap.denominator;
  const denominator = 2n * scale;
  return reduceRatio(numerator, denominator);
};

const oracleRounding = (ratio) => {
  const tenths =
    (20n * ratio.numerator + ratio.denominator) / (2n * ratio.denominator);
  const fractional = tenths % 10n;
  const display = `${tenths / 10n}${fractional === 0n ? "" : `.${fractional}`}`;
  const level =
    tenths >= 750n
      ? "strong-warning"
      : tenths >= 500n
        ? "slow-down"
        : tenths >= 250n
          ? "warning"
          : "good";
  return { tenths, display, level };
};

const isExactHalfTie = (ratio) =>
  (20n * ratio.numerator) % ratio.denominator === 0n &&
  ((20n * ratio.numerator) / ratio.denominator) % 2n === 1n;

const loadedTools = (count, tokensEach) =>
  Array.from({ length: count }, () => ({
    kind: "tool",
    tokens: tokensEach,
    loaded: true,
  }));

const assertMatchesOracle = (input, expected) => {
  const exact = exactLoadScoreRaw(input);
  assert.notEqual(exact, null);
  const reduced = reduceRatio(exact.numerator, exact.denominator);
  const oracle = oracleScore(
    expected.itemCount,
    expected.tokensUsed,
    expected.contextCapacity,
    input.multiplier ?? 5,
  );
  assert.deepEqual(reduced, oracle);

  const { display, level } = oracleRounding(oracle);
  const score = calculateLoadScore(input);
  assert.equal(score.itemCount, expected.itemCount);
  assert.equal(score.tokensUsed, expected.tokensUsed);
  assert.equal(score.contextCapacity, expected.contextCapacity);
  assert.equal(score.display, display);
  assert.equal(score.level, level);
  assert.equal(typeof score.rawScore, "number");
  assert.ok(Number.isFinite(score.rawScore));
  const oracleFloat = Number(oracle.numerator) / Number(oracle.denominator);
  assert.ok(
    Math.abs(score.rawScore - oracleFloat) < 1e-11,
    `${score.rawScore} differed from ${oracleFloat}`,
  );
  if (expected.display !== undefined) {
    assert.equal(score.display, expected.display);
  }
  if (expected.level !== undefined) {
    assert.equal(score.level, expected.level);
  }
  return { exact: reduced, score };
};

const EXAMPLES = [
  {
    name: "example 1: 20 x 900 in 1M at start",
    count: 20,
    tokensEach: 900,
    context: { totalContext: 1_000_000 },
    capacity: 1_000_000,
    raw: { numerator: 29n, denominator: 2n },
    display: "14.5",
    level: "good",
    tieCapacity: 1_200_000,
    tieCapacityDisplay: "13.8",
    belowCapacityDisplay: "13.7",
    tieCapacityLevel: "good",
    tieMultiplier: 5.5,
    tieMultiplierDisplay: "15",
    belowMultiplierDisplay: "14.9",
    tieMultiplierLevel: "good",
  },
  {
    name: "example 2: 20 x 300 in 200K at start",
    count: 20,
    tokensEach: 300,
    context: { totalContext: 200_000 },
    capacity: 200_000,
    raw: { numerator: 35n, denominator: 2n },
    display: "17.5",
    level: "good",
    tieCapacity: 240_000,
    tieCapacityDisplay: "16.3",
    belowCapacityDisplay: "16.2",
    tieCapacityLevel: "good",
    tieMultiplier: 3.3,
    tieMultiplierDisplay: "15",
    belowMultiplierDisplay: "14.9",
    tieMultiplierLevel: "good",
  },
  {
    name: "example 3: 20 x 900 in 200K at start",
    count: 20,
    tokensEach: 900,
    context: { totalContext: 200_000 },
    capacity: 200_000,
    raw: { numerator: 65n, denominator: 2n },
    display: "32.5",
    level: "warning",
    tieCapacity: 240_000,
    tieCapacityDisplay: "28.8",
    belowCapacityDisplay: "28.7",
    tieCapacityLevel: "warning",
    tieMultiplier: 11.1,
    tieMultiplierDisplay: "60",
    belowMultiplierDisplay: "59.9",
    tieMultiplierLevel: "slow-down",
  },
  {
    name: "example 4: 20 x 300 in 32K at start",
    count: 20,
    tokensEach: 300,
    context: { totalContext: 32_000 },
    capacity: 32_000,
    raw: { numerator: 455n, denominator: 8n },
    display: "56.9",
    level: "slow-down",
    tieCapacity: 48_000,
    tieCapacityDisplay: "41.3",
    belowCapacityDisplay: "41.2",
    tieCapacityLevel: "warning",
    tieMultiplier: 6.928,
    tieMultiplierDisplay: "75",
    belowMultiplierDisplay: "74.9",
    tieMultiplierLevel: "strong-warning",
    belowMultiplierLevel: "slow-down",
  },
  {
    name: "example 5: 20 x 900 with 60K free later in session",
    count: 20,
    tokensEach: 900,
    context: { freeContext: 60_000 },
    capacity: 60_000,
    raw: { numerator: 85n, denominator: 1n },
    display: "85",
    level: "strong-warning",
    tieCapacity: 80_000,
    tieCapacityDisplay: "66.3",
    belowCapacityDisplay: "66.2",
    tieCapacityLevel: "slow-down",
    tieMultiplier: 4.33,
    tieMultiplierDisplay: "75",
    belowMultiplierDisplay: "74.9",
    tieMultiplierLevel: "strong-warning",
    belowMultiplierLevel: "slow-down",
  },
];

test("keeps all five documented example answers as controls, including 56.9", () => {
  for (const example of EXAMPLES) {
    const items = loadedTools(example.count, example.tokensEach);
    const input = { items, ...example.context };
    const { exact } = assertMatchesOracle(input, {
      itemCount: example.count,
      tokensUsed: example.count * example.tokensEach,
      contextCapacity: example.capacity,
      display: example.display,
      level: example.level,
    });
    assert.deepEqual(exact, example.raw, example.name);
  }

  // Example 4 also yields 56.875 / "56.9" when 32K is supplied as freeContext.
  const ex4Free = assertMatchesOracle(
    { items: loadedTools(20, 300), freeContext: 32_000 },
    {
      itemCount: 20,
      tokensUsed: 6_000,
      contextCapacity: 32_000,
      display: "56.9",
      level: "slow-down",
    },
  );
  assert.deepEqual(ex4Free.exact, { numerator: 455n, denominator: 8n });
});

test("varies capacity around exact halfway ties for every example workload", () => {
  for (const example of EXAMPLES) {
    const items = loadedTools(example.count, example.tokensEach);
    const tokensUsed = example.count * example.tokensEach;
    const isFree = example.context.freeContext !== undefined;
    const makeContext = (capacity) =>
      isFree ? { freeContext: capacity } : { totalContext: capacity };

    const belowTie = assertMatchesOracle(
      { items, ...makeContext(example.tieCapacity + 1) },
      {
        itemCount: example.count,
        tokensUsed,
        contextCapacity: example.tieCapacity + 1,
        display: example.belowCapacityDisplay,
        level: example.tieCapacityLevel,
      },
    );
    const atTie = assertMatchesOracle(
      { items, ...makeContext(example.tieCapacity) },
      {
        itemCount: example.count,
        tokensUsed,
        contextCapacity: example.tieCapacity,
        display: example.tieCapacityDisplay,
        level: example.tieCapacityLevel,
      },
    );
    const aboveTie = assertMatchesOracle(
      { items, ...makeContext(example.tieCapacity - 1) },
      {
        itemCount: example.count,
        tokensUsed,
        contextCapacity: example.tieCapacity - 1,
        display: example.tieCapacityDisplay,
        level: example.tieCapacityLevel,
      },
    );

    assert.equal(isExactHalfTie(atTie.exact), true, example.name);
    assert.equal(compareRatios(belowTie.exact, atTie.exact), -1, example.name);
    assert.equal(compareRatios(atTie.exact, aboveTie.exact), -1, example.name);
  }
});

test("varies configurable multiplier across trailing-zero ties and level boundaries", () => {
  const step = 1e-6;
  for (const example of EXAMPLES) {
    const items = loadedTools(example.count, example.tokensEach);
    const tokensUsed = example.count * example.tokensEach;

    const below = assertMatchesOracle(
      { items, ...example.context, multiplier: example.tieMultiplier - step },
      {
        itemCount: example.count,
        tokensUsed,
        contextCapacity: example.capacity,
        display: example.belowMultiplierDisplay,
        level: example.belowMultiplierLevel ?? example.tieMultiplierLevel,
      },
    );
    const tie = assertMatchesOracle(
      { items, ...example.context, multiplier: example.tieMultiplier },
      {
        itemCount: example.count,
        tokensUsed,
        contextCapacity: example.capacity,
        display: example.tieMultiplierDisplay,
        level: example.tieMultiplierLevel,
      },
    );
    const above = assertMatchesOracle(
      { items, ...example.context, multiplier: example.tieMultiplier + step },
      {
        itemCount: example.count,
        tokensUsed,
        contextCapacity: example.capacity,
        display: example.tieMultiplierDisplay,
        level: example.tieMultiplierLevel,
      },
    );

    assert.equal(isExactHalfTie(tie.exact), true, example.name);
    assert.equal(compareRatios(below.exact, tie.exact), -1, example.name);
    assert.equal(compareRatios(tie.exact, above.exact), -1, example.name);
    assert.ok(!tie.score.display.endsWith(".0"), example.name);
  }
});

test("separates display, omitted trailing zero and level even when floating rawScore coincides", () => {
  const collidingCases = [
    {
      name: "example 1 tie at 14.95 -> 15",
      items: loadedTools(20, 900),
      context: { totalContext: 1_000_000 },
      capacity: 1_000_000,
      tokensUsed: 18_000,
      belowMultiplier: 5.499999999999999,
      tieMultiplier: 5.5,
      aboveMultiplier: 5.500000000000001,
      belowDisplay: "14.9",
      tieDisplay: "15",
      belowLevel: "good",
      tieLevel: "good",
      sameBelowRaw: true,
      sameAboveRaw: true,
    },
    {
      name: "example 2 tie at 74.95 -> 75 (level boundary)",
      items: loadedTools(20, 300),
      context: { totalContext: 200_000 },
      capacity: 200_000,
      tokensUsed: 6_000,
      belowMultiplier: 43.29999999999999,
      tieMultiplier: 43.3,
      aboveMultiplier: 43.300000000000004,
      belowDisplay: "74.9",
      tieDisplay: "75",
      belowLevel: "slow-down",
      tieLevel: "strong-warning",
      sameBelowRaw: true,
      sameAboveRaw: false,
    },
    {
      name: "example 2 tie at 29.95 -> 30",
      items: loadedTools(20, 300),
      context: { totalContext: 200_000 },
      capacity: 200_000,
      tokensUsed: 6_000,
      belowMultiplier: 13.299999999999999,
      tieMultiplier: 13.3,
      aboveMultiplier: 13.300000000000002,
      belowDisplay: "29.9",
      tieDisplay: "30",
      belowLevel: "warning",
      tieLevel: "warning",
      sameBelowRaw: false,
      sameAboveRaw: true,
    },
  ];

  for (const c of collidingCases) {
    const below = assertMatchesOracle(
      { items: c.items, ...c.context, multiplier: c.belowMultiplier },
      {
        itemCount: 20,
        tokensUsed: c.tokensUsed,
        contextCapacity: c.capacity,
        display: c.belowDisplay,
        level: c.belowLevel,
      },
    );
    const tie = assertMatchesOracle(
      { items: c.items, ...c.context, multiplier: c.tieMultiplier },
      {
        itemCount: 20,
        tokensUsed: c.tokensUsed,
        contextCapacity: c.capacity,
        display: c.tieDisplay,
        level: c.tieLevel,
      },
    );
    const above = assertMatchesOracle(
      { items: c.items, ...c.context, multiplier: c.aboveMultiplier },
      {
        itemCount: 20,
        tokensUsed: c.tokensUsed,
        contextCapacity: c.capacity,
        display: c.tieDisplay,
        level: c.tieLevel,
      },
    );

    assert.equal(isExactHalfTie(tie.exact), true, c.name);
    assert.equal(compareRatios(below.exact, tie.exact), -1, c.name);
    assert.equal(compareRatios(tie.exact, above.exact), -1, c.name);
    if (c.sameBelowRaw) {
      assert.equal(below.score.rawScore, tie.score.rawScore, c.name);
    }
    if (c.sameAboveRaw) {
      assert.equal(above.score.rawScore, tie.score.rawScore, c.name);
    }
    assert.notEqual(below.score.display, tie.score.display, c.name);
    assert.ok(!tie.score.display.endsWith(".0"), c.name);
  }
});

test("handles later session with free space and measured residents at exact ties", () => {
  const residentCount = 10;
  const residentTokensEach = 900;
  const residentSubtotal = residentCount * residentTokensEach;
  const listedItems = [
    ...loadedTools(residentCount, residentTokensEach).map((item) => ({
      ...item,
      resident: true,
    })),
    ...loadedTools(10, 900),
  ];

  // Control matching example 5: 60K effective capacity = 51K free + 9K resident.
  const control = assertMatchesOracle(
    { items: listedItems, totalContext: 200_000, freeContext: 51_000 },
    {
      itemCount: 20,
      tokensUsed: 18_000,
      contextCapacity: 60_000,
      display: "85",
      level: "strong-warning",
    },
  );
  assert.deepEqual(control.exact, { numerator: 85n, denominator: 1n });

  // Unlisted resident accounting matches listed resident accounting identically.
  const unlistedItems = loadedTools(10, 900);
  const controlUnlisted = assertMatchesOracle(
    {
      items: unlistedItems,
      totalContext: 200_000,
      freeContext: 51_000,
      residentCount,
      residentTokens: residentSubtotal,
    },
    {
      itemCount: 20,
      tokensUsed: 18_000,
      contextCapacity: 60_000,
      display: "85",
      level: "strong-warning",
    },
  );
  assert.deepEqual(controlUnlisted.score, control.score);
  assert.deepEqual(controlUnlisted.exact, control.exact);

  // Capacity variation around 80K effective capacity (66.25 -> "66.3", slow-down).
  const capBelow = assertMatchesOracle(
    { items: listedItems, totalContext: 200_000, freeContext: 71_001 },
    {
      itemCount: 20,
      tokensUsed: 18_000,
      contextCapacity: 80_001,
      display: "66.2",
      level: "slow-down",
    },
  );
  const capTie = assertMatchesOracle(
    { items: listedItems, totalContext: 200_000, freeContext: 71_000 },
    {
      itemCount: 20,
      tokensUsed: 18_000,
      contextCapacity: 80_000,
      display: "66.3",
      level: "slow-down",
    },
  );
  const capAbove = assertMatchesOracle(
    { items: listedItems, totalContext: 200_000, freeContext: 70_999 },
    {
      itemCount: 20,
      tokensUsed: 18_000,
      contextCapacity: 79_999,
      display: "66.3",
      level: "slow-down",
    },
  );
  assert.equal(isExactHalfTie(capTie.exact), true);
  assert.equal(compareRatios(capBelow.exact, capTie.exact), -1);
  assert.equal(compareRatios(capTie.exact, capAbove.exact), -1);

  // Multiplier variation at 74.95 -> "75" across the slow-down / strong-warning boundary.
  const mulBelow = assertMatchesOracle(
    {
      items: listedItems,
      totalContext: 200_000,
      freeContext: 51_000,
      multiplier: 4.329999,
    },
    {
      itemCount: 20,
      tokensUsed: 18_000,
      contextCapacity: 60_000,
      display: "74.9",
      level: "slow-down",
    },
  );
  const mulTie = assertMatchesOracle(
    {
      items: listedItems,
      totalContext: 200_000,
      freeContext: 51_000,
      multiplier: 4.33,
    },
    {
      itemCount: 20,
      tokensUsed: 18_000,
      contextCapacity: 60_000,
      display: "75",
      level: "strong-warning",
    },
  );
  const mulAbove = assertMatchesOracle(
    {
      items: listedItems,
      totalContext: 200_000,
      freeContext: 51_000,
      multiplier: 4.330001,
    },
    {
      itemCount: 20,
      tokensUsed: 18_000,
      contextCapacity: 60_000,
      display: "75",
      level: "strong-warning",
    },
  );
  assert.equal(isExactHalfTie(mulTie.exact), true);
  assert.equal(compareRatios(mulBelow.exact, mulTie.exact), -1);
  assert.equal(compareRatios(mulTie.exact, mulAbove.exact), -1);
});

test("reports unknown capacity separately when context is missing or zero", () => {
  const cases = [
    { items: loadedTools(20, 900) },
    { items: loadedTools(20, 300), totalContext: 0 },
    { items: loadedTools(20, 900), totalContext: 200_000, freeContext: 0 },
  ];

  for (const input of cases) {
    assert.equal(exactLoadScoreRaw(input), null);
    const result = calculateLoadScore(input);
    assert.equal(result.rawScore, null);
    assert.equal(result.percentUsed, null);
    assert.equal(result.display, "unknown");
    assert.equal(result.level, null);
  }
});
