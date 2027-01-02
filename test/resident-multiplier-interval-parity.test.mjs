import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { compareLoadScoreMultiplierDisplayIntervals } from "../packages/core/src/score-multiplier-display-intervals.ts";

const LEVELS = ["good", "warning", "slow-down", "strong-warning"];
const DECIMAL_SCALE = 4;

const THRESHOLDS = [
  {
    tenths: 250n,
    belowDisplay: "24.9",
    belowLevel: "good",
    atDisplay: "25",
    atLevel: "warning",
  },
  {
    tenths: 500n,
    belowDisplay: "49.9",
    belowLevel: "warning",
    atDisplay: "50",
    atLevel: "slow-down",
  },
  {
    tenths: 750n,
    belowDisplay: "74.9",
    belowLevel: "slow-down",
    atDisplay: "75",
    atLevel: "strong-warning",
  },
];

function formatScaledDecimal(scaled, scale) {
  const factor = 10n ** BigInt(scale);
  const whole = scaled / factor;
  const frac = scaled % factor;
  if (frac === 0n) {
    return `${whole}`;
  }
  const padded = frac.toString().padStart(scale, "0").replace(/0+$/, "");
  return `${whole}.${padded}`;
}

/**
 * Derive decimal multipliers immediately below and at/above the exact half-up
 * crossing for thresholdTenths (e.g. 250n for display "25").
 *
 * Half-up crossing satisfies (count + m * tokens / capacity * 100) / 2 =
 * (2 * thresholdTenths - 1) / 20.
 */
function deriveMultiplierBracket({
  count,
  tokens,
  capacity,
  thresholdTenths,
  scale = DECIMAL_SCALE,
}) {
  const mNum =
    (2n * thresholdTenths - 1n - 10n * BigInt(count)) * BigInt(capacity);
  const mDen = 1000n * BigInt(tokens);
  assert.ok(mNum > 0n, "threshold must require a positive multiplier");

  const factor = 10n ** BigInt(scale);
  const q = (mNum * factor) / mDen;
  const rem = (mNum * factor) % mDen;

  if (rem === 0n) {
    assert.ok(q > 0n, "exact tie multiplier must be positive");
    return [
      { kind: "below", value: Number(formatScaledDecimal(q - 1n, scale)) },
      { kind: "tie", value: Number(formatScaledDecimal(q, scale)) },
      { kind: "above", value: Number(formatScaledDecimal(q + 1n, scale)) },
    ];
  }

  return [
    { kind: "below", value: Number(formatScaledDecimal(q, scale)) },
    { kind: "above", value: Number(formatScaledDecimal(q + 1n, scale)) },
  ];
}

function isPresent(item) {
  return (
    item.inContext !== false &&
    Boolean(item.loaded || item.resident || item.inContext) &&
    !(item.kind === "tool" && item.definitionInContext === false)
  );
}

/**
 * An item is eligible to be hidden in the aggregate (residentCount,
 * residentTokens) pair only when it is present, resident, and its measured
 * residentTokens matches its current tokens.
 */
function isUnchangedResident(item) {
  return (
    isPresent(item) &&
    Boolean(item.resident) &&
    (item.residentTokens === undefined || item.residentTokens === item.tokens)
  );
}

/**
 * Compact the chosen eligible resident items (by index into fullItems) into
 * residentCount and residentTokens while leaving all other rows explicit.
 */
function compactPartition(fullItems, hiddenIndices, context) {
  const hidden = new Set(hiddenIndices);
  let residentCount = 0;
  let residentTokens = 0;
  const items = [];

  for (let index = 0; index < fullItems.length; index += 1) {
    const item = fullItems[index];
    if (hidden.has(index)) {
      assert.ok(
        isUnchangedResident(item),
        `item ${index} is not an unchanged resident row`,
      );
      residentCount += 1;
      residentTokens += item.tokens;
    } else {
      items.push(item);
    }
  }

  return Object.freeze({
    items: Object.freeze(items),
    ...context,
    ...(residentCount > 0 ? { residentCount, residentTokens } : {}),
  });
}

function expectedIntervalsFromDirectScores(input, multipliers) {
  const sorted = [...multipliers].sort((a, b) => a - b);
  const buckets = new Map(LEVELS.map((level) => [level, []]));
  const unknownMultipliers = [];

  for (const multiplier of sorted) {
    const score = calculateLoadScore({ ...input, multiplier });
    if (score.level === null) {
      unknownMultipliers.push(multiplier);
    } else {
      buckets.get(score.level).push(multiplier);
    }
  }

  return {
    levels: LEVELS.map((level) => ({
      level,
      multipliers: buckets.get(level),
    })),
    unknownMultipliers,
  };
}

function assertPartitionParity(label, partitions, multipliers) {
  const [baseline, ...rest] = partitions;
  const baselineIntervals = compareLoadScoreMultiplierDisplayIntervals(
    baseline.input,
    multipliers,
  );
  const baselineDirect = expectedIntervalsFromDirectScores(
    baseline.input,
    multipliers,
  );

  assert.deepEqual(
    baselineIntervals,
    baselineDirect,
    `${label} (${baseline.name}): intervals match direct calculateLoadScore calls`,
  );

  const sortedMultipliers = [...multipliers].sort((a, b) => a - b);
  for (const partition of rest) {
    const intervals = compareLoadScoreMultiplierDisplayIntervals(
      partition.input,
      multipliers,
    );
    const direct = expectedIntervalsFromDirectScores(
      partition.input,
      multipliers,
    );

    assert.deepEqual(
      intervals,
      direct,
      `${label} (${partition.name}): intervals match direct calculateLoadScore calls`,
    );
    assert.deepEqual(
      intervals,
      baselineIntervals,
      `${label} (${partition.name}): hiding unchanged residents preserves warning-level intervals`,
    );

    for (const multiplier of sortedMultipliers) {
      assert.deepEqual(
        calculateLoadScore({ ...partition.input, multiplier }),
        calculateLoadScore({ ...baseline.input, multiplier }),
        `${label} (${partition.name}) @ multiplier=${multiplier}: full score matches baseline`,
      );
    }
  }

  return baselineIntervals;
}

test("26,000 free + 6,000 occupied example stays slow-down at multiplier 5 and agrees across half-up crossings", () => {
  const freeContext = 26_000;
  const fullItems = Object.freeze(
    Array.from({ length: 20 }, (_, index) =>
      Object.freeze({
        kind: index === 0 ? "skill" : "tool",
        tokens: 300,
        loaded: true,
        resident: true,
        ...(index % 4 === 0 ? { residentTokens: 300 } : {}),
      }),
    ),
  );
  const allIndices = fullItems.map((_, index) => index);

  const partitions = [
    {
      name: "fully listed residents",
      input: compactPartition(fullItems, [], { freeContext }),
    },
    {
      name: "mixed 5 hidden",
      input: compactPartition(fullItems, [0, 2, 4, 6, 8], { freeContext }),
    },
    {
      name: "mixed 10 hidden",
      input: compactPartition(fullItems, allIndices.slice(0, 10), {
        freeContext,
      }),
    },
    {
      name: "mixed 17 hidden",
      input: compactPartition(fullItems, allIndices.slice(3), { freeContext }),
    },
    {
      name: "all eligible residents compacted",
      input: compactPartition(fullItems, allIndices, { freeContext }),
    },
  ];

  const bracketSamples = THRESHOLDS.flatMap((th) =>
    deriveMultiplierBracket({
      count: 20,
      tokens: 6_000,
      capacity: 32_000,
      thresholdTenths: th.tenths,
    }).map((probe) => ({ th, ...probe })),
  );
  const multipliers = [
    0,
    ...bracketSamples.map((sample) => sample.value),
    5,
    10,
  ];

  const intervals = assertPartitionParity(
    "26K free + 6K occupied",
    partitions,
    multipliers,
  );

  // Verify multiplier 5 and omitted default multiplier explicitly.
  for (const partition of partitions) {
    const atDefault = calculateLoadScore(partition.input);
    const atFive = calculateLoadScore({ ...partition.input, multiplier: 5 });
    assert.deepEqual(atFive, {
      itemCount: 20,
      tokensUsed: 6_000,
      contextCapacity: 32_000,
      percentUsed: 18.75,
      rawScore: 56.875,
      display: "56.9",
      level: "slow-down",
    });
    assert.deepEqual(atDefault, atFive);
  }

  // Verify every derived bracket probe sits on the expected side of the crossing.
  for (const sample of bracketSamples) {
    const score = calculateLoadScore({
      ...partitions[0].input,
      multiplier: sample.value,
    });
    if (sample.kind === "below") {
      assert.equal(score.display, sample.th.belowDisplay);
      assert.equal(score.level, sample.th.belowLevel);
    } else {
      assert.equal(score.display, sample.th.atDisplay);
      assert.equal(score.level, sample.th.atLevel);
    }
  }

  assert.deepEqual(
    intervals.levels.map(({ level, multipliers: values }) => [level, values]),
    [
      ["good", [0, 1.5946]],
      ["warning", [1.5947, 4.2613]],
      ["slow-down", [4.2614, 5, 6.9279]],
      ["strong-warning", [6.928, 6.9281, 10]],
    ],
  );
  assert.deepEqual(intervals.unknownMultipliers, []);
});

test("mixed workload keeps changed measured rows explicit and handles retained unloaded skill and zero-token residents", () => {
  const freeContext = 24_000;
  // Total resident measured tokens = 400 + 0 + 600 + 1000 + 2000 + 1200 + 800 = 6000
  // Context capacity = 24000 + 6000 = 30000
  // Present items:
  //   0: unchanged resident tool (400 / 400)             -> eligible
  //   1: unchanged zero-token resident tool (0 / 0)      -> eligible
  //   2: unchanged retained unloaded skill (600 / 600)   -> eligible
  //   3: unchanged resident tool (1000 / 1000)           -> eligible
  //   4: unchanged resident skill (2000 / 2000)          -> eligible
  //   5: changed measured resident tool (1500 / 1200)    -> MUST STAY EXPLICIT
  //   6: changed retained unloaded skill (900 / 800)     -> MUST STAY EXPLICIT
  //   7: non-resident loaded tool (600)                  -> explicit
  //   8: non-resident retained unloaded skill (500)      -> explicit
  //   9: unloaded code-mode tool (definitionInContext: false) -> excluded
  //   10: unloaded non-resident tool (loaded: false)     -> excluded
  // Total present count = 9, total tokensUsed = 400+0+600+1000+2000+1500+900+600+500 = 7500
  const fullItems = Object.freeze([
    Object.freeze({ kind: "tool", tokens: 400, loaded: true, resident: true }),
    Object.freeze({ kind: "tool", tokens: 0, loaded: true, resident: true }),
    Object.freeze({
      kind: "skill",
      tokens: 600,
      loaded: false,
      resident: true,
      residentTokens: 600,
    }),
    Object.freeze({
      kind: "tool",
      tokens: 1_000,
      loaded: true,
      resident: true,
      residentTokens: 1_000,
    }),
    Object.freeze({
      kind: "skill",
      tokens: 2_000,
      loaded: true,
      resident: true,
    }),
    Object.freeze({
      kind: "tool",
      tokens: 1_500,
      loaded: true,
      resident: true,
      residentTokens: 1_200,
    }),
    Object.freeze({
      kind: "skill",
      tokens: 900,
      loaded: false,
      resident: true,
      residentTokens: 800,
    }),
    Object.freeze({ kind: "tool", tokens: 600, loaded: true }),
    Object.freeze({
      kind: "skill",
      tokens: 500,
      loaded: false,
      inContext: true,
    }),
    Object.freeze({
      kind: "tool",
      tokens: 5_000,
      loaded: true,
      definitionInContext: false,
    }),
    Object.freeze({ kind: "tool", tokens: 3_000, loaded: false }),
  ]);

  const eligibleIndices = fullItems
    .map((item, index) => (isUnchangedResident(item) ? index : -1))
    .filter((index) => index >= 0);
  assert.deepEqual(eligibleIndices, [0, 1, 2, 3, 4]);

  const partitions = [
    {
      name: "fully listed residents",
      input: compactPartition(fullItems, [], { freeContext }),
    },
    {
      name: "zero-token and retained unloaded skill compacted",
      input: compactPartition(fullItems, [1, 2], { freeContext }),
    },
    {
      name: "tools only compacted",
      input: compactPartition(fullItems, [0, 1, 3], { freeContext }),
    },
    {
      name: "all eligible residents compacted (changed measured rows kept)",
      input: compactPartition(fullItems, eligibleIndices, { freeContext }),
    },
  ];

  // Confirm changed measured rows remain explicit in the fully compacted partition.
  const fullyCompacted = partitions[partitions.length - 1].input;
  assert.equal(fullyCompacted.residentCount, 5);
  assert.equal(fullyCompacted.residentTokens, 4_000);
  assert.ok(fullyCompacted.items.includes(fullItems[5]));
  assert.ok(fullyCompacted.items.includes(fullItems[6]));

  const bracketSamples = THRESHOLDS.flatMap((th) =>
    deriveMultiplierBracket({
      count: 9,
      tokens: 7_500,
      capacity: 30_000,
      thresholdTenths: th.tenths,
    }).map((probe) => ({ th, ...probe })),
  );
  const multipliers = [
    0,
    ...bracketSamples.map((sample) => sample.value),
    5,
    10,
  ];

  const intervals = assertPartitionParity(
    "mixed workload with changed measured rows",
    partitions,
    multipliers,
  );
  assert.deepEqual(intervals.unknownMultipliers, []);

  // Verify the exact crossing values for count=9, tokens=7500, capacity=30000.
  for (const sample of bracketSamples) {
    const score = calculateLoadScore({
      ...partitions[0].input,
      multiplier: sample.value,
    });
    assert.equal(score.itemCount, 9);
    assert.equal(score.tokensUsed, 7_500);
    assert.equal(score.contextCapacity, 30_000);
    if (sample.kind === "below") {
      assert.equal(score.display, sample.th.belowDisplay);
      assert.equal(score.level, sample.th.belowLevel);
    } else {
      assert.equal(score.display, sample.th.atDisplay);
      assert.equal(score.level, sample.th.atLevel);
    }
  }

  // Negative check: incorrectly compacting changed measured row 5 using either
  // its current tokens or its measured residentTokens alters the score.
  const badUsingCurrent = {
    ...fullyCompacted,
    items: fullyCompacted.items.filter((item) => item !== fullItems[5]),
    residentCount: fullyCompacted.residentCount + 1,
    residentTokens: fullyCompacted.residentTokens + fullItems[5].tokens,
  };
  const badUsingMeasured = {
    ...fullyCompacted,
    items: fullyCompacted.items.filter((item) => item !== fullItems[5]),
    residentCount: fullyCompacted.residentCount + 1,
    residentTokens: fullyCompacted.residentTokens + fullItems[5].residentTokens,
  };
  assert.notEqual(
    calculateLoadScore({ ...badUsingCurrent, multiplier: 5 }).contextCapacity,
    30_000,
  );
  assert.notEqual(
    calculateLoadScore({ ...badUsingMeasured, multiplier: 5 }).tokensUsed,
    7_500,
  );
});

test("count-only pressure with zero-token residents and skipped warning levels stays identical across partitions", () => {
  const freeContext = 1_000;
  // 100 zero-token resident items -> count alone is 100/2 = 50 (slow-down) at multiplier 0.
  // Levels "good", "warning", and "strong-warning" are all skipped.
  const fullZeroItems = Object.freeze(
    Array.from({ length: 100 }, (_, index) =>
      Object.freeze({
        kind: index === 0 ? "skill" : "tool",
        tokens: 0,
        loaded: index !== 0,
        resident: true,
      }),
    ),
  );
  const allIndices = fullZeroItems.map((_, index) => index);
  const countOnlyPartitions = [
    {
      name: "fully listed zero-token residents",
      input: compactPartition(fullZeroItems, [], { freeContext }),
    },
    {
      name: "mixed 35 hidden",
      input: compactPartition(fullZeroItems, allIndices.slice(0, 35), {
        freeContext,
      }),
    },
    {
      name: "mixed 80 hidden",
      input: compactPartition(fullZeroItems, allIndices.slice(20), {
        freeContext,
      }),
    },
    {
      name: "all 100 zero-token residents compacted",
      input: compactPartition(fullZeroItems, allIndices, { freeContext }),
    },
  ];

  const countOnlyIntervals = assertPartitionParity(
    "count-only pressure",
    countOnlyPartitions,
    [0, 1, 5, 100],
  );
  assert.deepEqual(
    countOnlyIntervals.levels.map(({ level, multipliers }) => [
      level,
      multipliers,
    ]),
    [
      ["good", []],
      ["warning", []],
      ["slow-down", [0, 1, 5, 100]],
      ["strong-warning", []],
    ],
  );
  assert.deepEqual(countOnlyIntervals.unknownMultipliers, []);

  // Sparse multiplier sample skipping intermediate warning and slow-down levels.
  const sparseItems = Object.freeze(
    Array.from({ length: 20 }, () =>
      Object.freeze({
        kind: "tool",
        tokens: 300,
        loaded: true,
        resident: true,
      }),
    ),
  );
  const sparsePartitions = [
    {
      name: "fully listed",
      input: compactPartition(sparseItems, [], { freeContext: 26_000 }),
    },
    {
      name: "mixed 10 hidden",
      input: compactPartition(
        sparseItems,
        sparseItems.slice(0, 10).map((_, i) => i),
        { freeContext: 26_000 },
      ),
    },
    {
      name: "all compacted",
      input: compactPartition(
        sparseItems,
        sparseItems.map((_, i) => i),
        { freeContext: 26_000 },
      ),
    },
  ];
  const sparseIntervals = assertPartitionParity(
    "skipped intermediate levels",
    sparsePartitions,
    [0, 10],
  );
  assert.deepEqual(
    sparseIntervals.levels.map(({ level, multipliers }) => [
      level,
      multipliers,
    ]),
    [
      ["good", [0]],
      ["warning", []],
      ["slow-down", []],
      ["strong-warning", [10]],
    ],
  );
});

test("unknown capacity classifies every multiplier as unknown across partitions", () => {
  const fullItems = Object.freeze([
    Object.freeze({ kind: "tool", tokens: 300, loaded: true, resident: true }),
    Object.freeze({ kind: "tool", tokens: 0, loaded: true, resident: true }),
    Object.freeze({
      kind: "skill",
      tokens: 200,
      loaded: false,
      resident: true,
    }),
    Object.freeze({ kind: "tool", tokens: 500, loaded: true }),
  ]);

  const unknownContexts = [
    { name: "omitted capacity", context: {} },
    { name: "zero totalContext", context: { totalContext: 0 } },
  ];

  for (const { name, context } of unknownContexts) {
    const partitions = [
      {
        name: "fully listed",
        input: compactPartition(fullItems, [], context),
      },
      {
        name: "mixed 1 hidden",
        input: compactPartition(fullItems, [0], context),
      },
      {
        name: "all eligible residents compacted",
        input: compactPartition(fullItems, [0, 1, 2], context),
      },
    ];
    const intervals = assertPartitionParity(name, partitions, [0, 5, 100]);
    assert.deepEqual(
      intervals.levels.map(({ level, multipliers }) => [level, multipliers]),
      [
        ["good", []],
        ["warning", []],
        ["slow-down", []],
        ["strong-warning", []],
      ],
    );
    assert.deepEqual(intervals.unknownMultipliers, [0, 5, 100]);
  }
});

test("rejects incomplete or contradictory aggregate resident pairs", () => {
  const baseItems = Object.freeze([
    Object.freeze({ kind: "tool", tokens: 300, loaded: true }),
  ]);
  const invalidInputs = [
    { name: "residentCount without residentTokens", residentCount: 2 },
    { name: "residentTokens without residentCount", residentTokens: 600 },
    {
      name: "residentCount zero with non-zero residentTokens",
      residentCount: 0,
      residentTokens: 600,
    },
  ];

  for (const invalid of invalidInputs) {
    const { name, ...pair } = invalid;
    const input = { items: baseItems, freeContext: 26_000, ...pair };
    assert.throws(
      () => calculateLoadScore({ ...input, multiplier: 5 }),
      RangeError,
      `calculateLoadScore rejects ${name}`,
    );
    assert.throws(
      () => compareLoadScoreMultiplierDisplayIntervals(input, [0, 5]),
      RangeError,
      `compareLoadScoreMultiplierDisplayIntervals rejects ${name}`,
    );
  }
});
