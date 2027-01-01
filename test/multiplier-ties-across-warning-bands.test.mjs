import test from "node:test";
import assert from "node:assert/strict";
import { compareLoadScoreMultiplierBreakEven } from "../packages/core/src/score-multiplier-break-even.ts";
import { compareLoadScoreMultiplierDisplayIntervals } from "../packages/core/src/score-multiplier-display-intervals.ts";

const LEVELS = ["good", "warning", "slow-down", "strong-warning"];

function tools(count, tokens) {
  return Array.from({ length: count }, () => ({
    kind: "tool",
    tokens,
    loaded: true,
  }));
}

function toFraction(value) {
  const [mantissa, expText] = value.toString().toLowerCase().split("e");
  const [whole, decimal = ""] = mantissa.split(".");
  const exp = Number(expText ?? 0) - decimal.length;
  const digits = BigInt(whole + decimal);
  return exp >= 0
    ? { num: digits * 10n ** BigInt(exp), den: 1n }
    : { num: digits, den: 10n ** BigInt(-exp) };
}

function addFractions(a, b) {
  return { num: a.num * b.den + b.num * a.den, den: a.den * b.den };
}

function compareFractions(a, b) {
  const left = a.num * b.den;
  const right = b.num * a.den;
  return left < right ? -1 : left > right ? 1 : 0;
}

function independentRawScore(input, multiplier) {
  let count = BigInt(input.residentCount ?? 0);
  let tokens = toFraction(input.residentTokens ?? 0);
  let residentTokens = tokens;

  for (const item of input.items) {
    const itemTokens = toFraction(item.tokens);
    const present =
      item.inContext !== false &&
      (item.loaded || item.resident || item.inContext) &&
      !(item.kind === "tool" && item.definitionInContext === false);
    if (present) {
      count += 1n;
      tokens = addFractions(tokens, itemTokens);
    }
    if (item.resident && (present || item.residentTokens !== undefined)) {
      residentTokens = addFractions(
        residentTokens,
        toFraction(item.residentTokens ?? item.tokens),
      );
    }
  }

  let capacity = null;
  if (input.freeContext !== undefined) {
    capacity = addFractions(toFraction(input.freeContext), residentTokens);
  } else if (input.totalContext !== undefined) {
    capacity = toFraction(input.totalContext);
  }
  if (capacity === null || capacity.num === 0n) {
    return null;
  }

  const m = toFraction(multiplier);
  const scale = m.den * tokens.den * capacity.num;
  return {
    num: count * scale + 100n * m.num * tokens.num * capacity.den,
    den: 2n * scale,
  };
}

function halfUpDisplayAndLevel(raw) {
  if (raw === null) {
    return { display: "unknown", level: null };
  }
  const tenths = (20n * raw.num + raw.den) / (2n * raw.den);
  const fraction = tenths % 10n;
  const display = `${tenths / 10n}${fraction === 0n ? "" : `.${fraction}`}`;
  const level =
    tenths >= 750n
      ? "strong-warning"
      : tenths >= 500n
        ? "slow-down"
        : tenths >= 250n
          ? "warning"
          : "good";
  return { display, level };
}

function levelAt(intervals, multiplier) {
  if (intervals.unknownMultipliers.includes(multiplier)) {
    return null;
  }
  const found = intervals.levels.filter((entry) =>
    entry.multipliers.includes(multiplier),
  );
  assert.equal(
    found.length,
    1,
    `expected one level for multiplier ${multiplier}`,
  );
  return found[0].level;
}

function assertAgreement(aInput, bInput, multipliers) {
  const breakEven = compareLoadScoreMultiplierBreakEven(
    aInput,
    bInput,
    multipliers,
  );
  const aIntervals = compareLoadScoreMultiplierDisplayIntervals(
    aInput,
    multipliers,
  );
  const bIntervals = compareLoadScoreMultiplierDisplayIntervals(
    bInput,
    multipliers,
  );

  assert.deepEqual(
    aIntervals.levels.map((entry) => entry.level),
    LEVELS,
  );
  assert.deepEqual(
    bIntervals.levels.map((entry) => entry.level),
    LEVELS,
  );

  const expectedSorted = [...multipliers].sort((a, b) => a - b);
  assert.deepEqual(
    breakEven.comparisons.map((entry) => entry.multiplier),
    expectedSorted,
  );

  for (const comparison of breakEven.comparisons) {
    const m = comparison.multiplier;
    const aRaw = independentRawScore(aInput, m);
    const bRaw = independentRawScore(bInput, m);
    const aExpected = halfUpDisplayAndLevel(aRaw);
    const bExpected = halfUpDisplayAndLevel(bRaw);
    const aIntervalLevel = levelAt(aIntervals, m);
    const bIntervalLevel = levelAt(bIntervals, m);

    assert.equal(comparison.aScore.display, aExpected.display);
    assert.equal(comparison.bScore.display, bExpected.display);
    assert.equal(comparison.aScore.level, aExpected.level);
    assert.equal(comparison.bScore.level, bExpected.level);
    assert.equal(aIntervalLevel, aExpected.level);
    assert.equal(bIntervalLevel, bExpected.level);

    if (aRaw === null || bRaw === null) {
      assert.equal(comparison.relation, "unknown");
      assert.equal(comparison.sameDisplay, null);
      assert.equal(comparison.rawEqual, null);
      if (aRaw === null) {
        assert.ok(aIntervals.unknownMultipliers.includes(m));
      }
      if (bRaw === null) {
        assert.ok(bIntervals.unknownMultipliers.includes(m));
      }
      continue;
    }

    assert.ok(!aIntervals.unknownMultipliers.includes(m));
    assert.ok(!bIntervals.unknownMultipliers.includes(m));

    const order = compareFractions(aRaw, bRaw);
    const expectedRelation =
      order === 0 ? "equal" : order < 0 ? "a-cheaper" : "b-cheaper";
    assert.equal(comparison.relation, expectedRelation);
    assert.equal(comparison.rawEqual, order === 0);
    assert.equal(
      comparison.sameDisplay,
      aExpected.display === bExpected.display,
    );

    if (comparison.sameDisplay === true) {
      assert.equal(
        aIntervalLevel,
        bIntervalLevel,
        `displayed tie at multiplier ${m} must land in the same level`,
      );
    }
  }

  return { breakEven, aIntervals, bIntervals };
}

test("agrees across all five documented examples at multiplier five with fewer-item higher-token alternatives", () => {
  const cases = [
    {
      name: "20x900 in 1M vs 10x3800 in 1M",
      doc: { items: tools(20, 900), totalContext: 1_000_000 },
      alt: { items: tools(10, 3_800), totalContext: 1_000_000 },
      display: "14.5",
      level: "good",
    },
    {
      name: "20x300 in 200K vs 10x1000 in 200K",
      doc: { items: tools(20, 300), totalContext: 200_000 },
      alt: { items: tools(10, 1_000), totalContext: 200_000 },
      display: "17.5",
      level: "good",
    },
    {
      name: "20x900 in 200K vs 10x2200 in 200K",
      doc: { items: tools(20, 900), totalContext: 200_000 },
      alt: { items: tools(10, 2_200), totalContext: 200_000 },
      display: "32.5",
      level: "warning",
    },
    {
      name: "20x300 in 32K vs 10x664 in 32K",
      doc: { items: tools(20, 300), totalContext: 32_000 },
      alt: { items: tools(10, 664), totalContext: 32_000 },
      display: "56.9",
      level: "slow-down",
    },
    {
      name: "20x900 in 60K free vs 10x1920 in 60K free",
      doc: { items: tools(20, 900), freeContext: 60_000 },
      alt: { items: tools(10, 1_920), freeContext: 60_000 },
      display: "85",
      level: "strong-warning",
    },
  ];

  for (const entry of cases) {
    const { breakEven, aIntervals, bIntervals } = assertAgreement(
      entry.doc,
      entry.alt,
      [5],
    );
    const comparison = breakEven.comparisons[0];
    assert.ok(
      comparison.bScore.itemCount < comparison.aScore.itemCount,
      entry.name,
    );
    assert.ok(
      comparison.bScore.tokensUsed > comparison.aScore.tokensUsed,
      entry.name,
    );
    assert.equal(comparison.relation, "equal", entry.name);
    assert.equal(comparison.rawEqual, true, entry.name);
    assert.equal(comparison.sameDisplay, true, entry.name);
    assert.equal(comparison.aScore.display, entry.display, entry.name);
    assert.equal(comparison.bScore.display, entry.display, entry.name);
    assert.equal(levelAt(aIntervals, 5), entry.level, entry.name);
    assert.equal(levelAt(bIntervals, 5), entry.level, entry.name);
    assert.equal(breakEven.firstMatchingMultiplier, 5, entry.name);
    assert.equal(breakEven.lastMatchingMultiplier, 5, entry.name);
  }
});

test("samples around a raw crossover sharing a displayed tenth within one warning band", () => {
  const manySmall = { items: tools(20, 300), totalContext: 32_000 };
  const fewerLarge = { items: tools(10, 664), totalContext: 32_000 };
  const sampled = [4.999, 5, 5.001];

  const { breakEven, aIntervals, bIntervals } = assertAgreement(
    manySmall,
    fewerLarge,
    sampled,
  );

  assert.deepEqual(
    breakEven.comparisons.map(
      ({ multiplier, relation, rawEqual, sameDisplay }) => [
        multiplier,
        relation,
        rawEqual,
        sameDisplay,
      ],
    ),
    [
      [4.999, "b-cheaper", false, true],
      [5, "equal", true, true],
      [5.001, "a-cheaper", false, true],
    ],
  );
  assert.ok(
    breakEven.comparisons.every(
      ({ aScore, bScore }) =>
        aScore.display === "56.9" && bScore.display === "56.9",
    ),
  );
  assert.deepEqual(
    aIntervals.levels.find((entry) => entry.level === "slow-down")?.multipliers,
    sampled,
  );
  assert.deepEqual(
    bIntervals.levels.find((entry) => entry.level === "slow-down")?.multipliers,
    sampled,
  );
  assert.equal(breakEven.firstMatchingMultiplier, 4.999);
  assert.equal(breakEven.lastMatchingMultiplier, 5.001);
});

test("samples around raw crossovers where the half-up rounded level changes", () => {
  const transitions = [
    {
      name: "good to warning at 24.95 -> 25",
      a: { items: tools(20, 299), totalContext: 100_000 },
      b: { items: tools(10, 798), totalContext: 100_000 },
      belowLevel: "good",
      atLevel: "warning",
      belowDisplay: "24.9",
      atDisplay: "25",
    },
    {
      name: "warning to slow-down at 49.95 -> 50",
      a: { items: tools(20, 799), totalContext: 100_000 },
      b: { items: tools(10, 1_798), totalContext: 100_000 },
      belowLevel: "warning",
      atLevel: "slow-down",
      belowDisplay: "49.9",
      atDisplay: "50",
    },
    {
      name: "slow-down to strong-warning at 74.95 -> 75",
      a: { items: tools(20, 1_299), totalContext: 100_000 },
      b: { items: tools(10, 2_798), totalContext: 100_000 },
      belowLevel: "slow-down",
      atLevel: "strong-warning",
      belowDisplay: "74.9",
      atDisplay: "75",
    },
  ];

  const sampled = [4.999, 5, 5.001];
  for (const t of transitions) {
    const { breakEven, aIntervals, bIntervals } = assertAgreement(
      t.a,
      t.b,
      sampled,
    );

    assert.deepEqual(
      breakEven.comparisons.map(
        ({ multiplier, relation, rawEqual, sameDisplay }) => [
          multiplier,
          relation,
          rawEqual,
          sameDisplay,
        ],
      ),
      [
        [4.999, "b-cheaper", false, true],
        [5, "equal", true, true],
        [5.001, "a-cheaper", false, true],
      ],
      t.name,
    );
    assert.equal(
      breakEven.comparisons[0].aScore.display,
      t.belowDisplay,
      t.name,
    );
    assert.equal(
      breakEven.comparisons[0].bScore.display,
      t.belowDisplay,
      t.name,
    );
    assert.equal(breakEven.comparisons[1].aScore.display, t.atDisplay, t.name);
    assert.equal(breakEven.comparisons[1].bScore.display, t.atDisplay, t.name);
    assert.equal(breakEven.comparisons[2].aScore.display, t.atDisplay, t.name);
    assert.equal(breakEven.comparisons[2].bScore.display, t.atDisplay, t.name);
    assert.equal(levelAt(aIntervals, 4.999), t.belowLevel, t.name);
    assert.equal(levelAt(bIntervals, 4.999), t.belowLevel, t.name);
    assert.equal(levelAt(aIntervals, 5), t.atLevel, t.name);
    assert.equal(levelAt(bIntervals, 5), t.atLevel, t.name);
    assert.equal(levelAt(aIntervals, 5.001), t.atLevel, t.name);
    assert.equal(levelAt(bIntervals, 5.001), t.atLevel, t.name);
  }
});

test("counts a retained unloaded skill and excludes a tool awaiting its first definition", () => {
  const retainedAndDeferred = {
    totalContext: 100_000,
    items: [
      { kind: "skill", tokens: 1_000, loaded: false, inContext: true },
      { kind: "tool", tokens: 9_000, loaded: true, definitionInContext: false },
      ...tools(19, 250),
    ],
  };
  const fewerHigherTokens = {
    totalContext: 100_000,
    items: tools(10, 775),
  };

  // Retained skill (1,000) + 19 tools (4,750) = 20 items, 5,750 tokens.
  // Alternative = 10 items, 7,750 tokens. Exact crossover at multiplier = 5 (raw 24.375 -> "24.4", good).
  const sampled = [4.999, 5, 5.001, 5.19];
  const { breakEven, aIntervals, bIntervals } = assertAgreement(
    retainedAndDeferred,
    fewerHigherTokens,
    sampled,
  );

  assert.equal(breakEven.comparisons[0].aScore.itemCount, 20);
  assert.equal(breakEven.comparisons[0].aScore.tokensUsed, 5_750);
  assert.equal(breakEven.comparisons[0].bScore.itemCount, 10);
  assert.equal(breakEven.comparisons[0].bScore.tokensUsed, 7_750);
  assert.deepEqual(
    breakEven.comparisons.map(
      ({ multiplier, relation, rawEqual, sameDisplay }) => [
        multiplier,
        relation,
        rawEqual,
        sameDisplay,
      ],
    ),
    [
      [4.999, "b-cheaper", false, true],
      [5, "equal", true, true],
      [5.001, "a-cheaper", false, true],
      [5.19, "a-cheaper", false, false],
    ],
  );
  assert.equal(levelAt(aIntervals, 5), "good");
  assert.equal(levelAt(bIntervals, 5), "good");
  assert.equal(levelAt(aIntervals, 5.19), "good");
  assert.equal(levelAt(bIntervals, 5.19), "warning");
});

test("keeps unknown capacity separate from every displayed level", () => {
  const unknown = { items: tools(20, 900) };
  const known = { items: tools(20, 900), totalContext: 200_000 };
  const sampled = [0, 5, 10];

  const { breakEven, aIntervals, bIntervals } = assertAgreement(
    unknown,
    known,
    sampled,
  );

  assert.deepEqual(aIntervals.unknownMultipliers, sampled);
  assert.deepEqual(
    aIntervals.levels.map((entry) => entry.multipliers),
    [[], [], [], []],
  );
  assert.deepEqual(bIntervals.unknownMultipliers, []);
  assert.equal(levelAt(bIntervals, 0), "good");
  assert.equal(levelAt(bIntervals, 5), "warning");
  assert.equal(levelAt(bIntervals, 10), "slow-down");
  assert.equal(breakEven.firstMatchingMultiplier, null);
  assert.equal(breakEven.lastMatchingMultiplier, null);
});
