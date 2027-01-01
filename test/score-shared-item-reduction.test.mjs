import test from "node:test";
import assert from "node:assert/strict";
import {
  calculateLoadScore,
  calculateResidentTokenTotal,
  exactLoadScoreRaw,
} from "../packages/core/src/load-score.ts";

function trackIterations(items) {
  let passes = 0;
  let yielded = 0;
  const iterable = {
    [Symbol.iterator]() {
      passes += 1;
      let index = 0;
      return {
        next() {
          if (index >= items.length) return { done: true, value: undefined };
          yielded += 1;
          return { done: false, value: items[index++] };
        },
      };
    },
  };
  return {
    iterable,
    stats: () => ({ passes, yielded }),
  };
}

function ratioToDisplayTenths(raw) {
  return (20n * raw.numerator + raw.denominator) / (2n * raw.denominator);
}

function formatTenths(tenths) {
  const frac = tenths % 10n;
  return `${tenths / 10n}${frac ? `.${frac}` : ""}`;
}

function levelFromTenths(tenths) {
  if (tenths >= 750n) return "strong-warning";
  if (tenths >= 500n) return "slow-down";
  if (tenths >= 250n) return "warning";
  return "good";
}

function loadedTools(count, tokens) {
  return Array.from({ length: count }, () => ({
    kind: "tool",
    tokens,
    loaded: true,
  }));
}

test("each public score calculation iterates items exactly once", () => {
  const items = [
    {
      kind: "tool",
      tokens: 900,
      loaded: true,
      resident: true,
      residentTokens: 600,
    },
    { kind: "skill", tokens: 250, loaded: false, inContext: true },
    {
      kind: "tool",
      tokens: 400,
      loaded: false,
      resident: true,
      residentTokens: 400,
      inContext: false,
    },
    { kind: "tool", tokens: 500, loaded: true, definitionInContext: false },
  ];

  const trackedScore = trackIterations(items);
  const score = calculateLoadScore({
    items: trackedScore.iterable,
    freeContext: 10_000,
  });
  assert.deepEqual(trackedScore.stats(), { passes: 1, yielded: items.length });

  const trackedRaw = trackIterations(items);
  const raw = exactLoadScoreRaw({
    items: trackedRaw.iterable,
    freeContext: 10_000,
  });
  assert.deepEqual(trackedRaw.stats(), { passes: 1, yielded: items.length });

  const trackedResident = trackIterations(items);
  const resident = calculateResidentTokenTotal({
    items: trackedResident.iterable,
  });
  assert.deepEqual(trackedResident.stats(), {
    passes: 1,
    yielded: items.length,
  });

  assert.equal(resident, 1000);
  assert.equal(score.itemCount, 2);
  assert.equal(score.tokensUsed, 1150);
  assert.equal(score.contextCapacity, 11_000);
  assert.ok(raw !== null);
  const tenths = ratioToDisplayTenths(raw);
  assert.equal(score.display, formatTenths(tenths));
  assert.equal(score.level, levelFromTenths(tenths));
});

test("both scoring paths match on the five documented examples with single pass", () => {
  const cases = [
    [loadedTools(20, 900), { totalContext: 1_000_000 }, 14.5, "14.5", "good"],
    [loadedTools(20, 300), { totalContext: 200_000 }, 17.5, "17.5", "good"],
    [loadedTools(20, 900), { totalContext: 200_000 }, 32.5, "32.5", "warning"],
    [
      loadedTools(20, 300),
      { freeContext: 32_000 },
      56.875,
      "56.9",
      "slow-down",
    ],
    [loadedTools(20, 900), { freeContext: 60_000 }, 85, "85", "strong-warning"],
  ];

  for (const [
    items,
    context,
    expectedRaw,
    expectedDisplay,
    expectedLevel,
  ] of cases) {
    const trackedScore = trackIterations(items);
    const score = calculateLoadScore({
      items: trackedScore.iterable,
      ...context,
    });
    assert.deepEqual(trackedScore.stats(), {
      passes: 1,
      yielded: items.length,
    });

    const trackedRaw = trackIterations(items);
    const raw = exactLoadScoreRaw({ items: trackedRaw.iterable, ...context });
    assert.deepEqual(trackedRaw.stats(), { passes: 1, yielded: items.length });

    assert.ok(raw !== null);
    assert.equal(Number(raw.numerator) / Number(raw.denominator), expectedRaw);
    assert.equal(score.rawScore, expectedRaw);
    assert.equal(score.display, expectedDisplay);
    assert.equal(score.level, expectedLevel);
    assert.equal(formatTenths(ratioToDisplayTenths(raw)), expectedDisplay);
    assert.equal(levelFromTenths(ratioToDisplayTenths(raw)), expectedLevel);
  }
});

test("combined growth, unloaded retained text, released resident, and hidden code-mode definition", () => {
  const items = [
    // Grew after freeContext was measured: counts as 1 item, 1200 current tokens, 800 resident tokens.
    {
      kind: "tool",
      tokens: 1200,
      loaded: true,
      resident: true,
      residentTokens: 800,
    },
    // Unloaded, but its text is still in context: counts as 1 item, 300 current tokens, 0 resident tokens.
    {
      kind: "skill",
      tokens: 300,
      loaded: false,
      inContext: true,
    },
    // Resident at measurement, now released from context: 0 items, 0 current tokens, 500 resident tokens.
    {
      kind: "tool",
      tokens: 500,
      loaded: false,
      inContext: false,
      resident: true,
      residentTokens: 500,
    },
    // Code-mode tool loaded without its definition in context: 0 items, 0 current tokens, 0 resident tokens.
    {
      kind: "tool",
      tokens: 700,
      loaded: true,
      definitionInContext: false,
      resident: true,
    },
    // Code-mode tool with hidden definition that had a measured resident snapshot:
    // 0 items, 0 current tokens, 200 resident tokens.
    {
      kind: "tool",
      tokens: 450,
      loaded: true,
      definitionInContext: false,
      resident: true,
      residentTokens: 200,
    },
  ];

  const trackedResident = trackIterations(items);
  const residentTotal = calculateResidentTokenTotal({
    items: trackedResident.iterable,
  });
  assert.deepEqual(trackedResident.stats(), {
    passes: 1,
    yielded: items.length,
  });
  assert.equal(residentTotal, 1500);

  const trackedScore = trackIterations(items);
  const score = calculateLoadScore({
    items: trackedScore.iterable,
    freeContext: 8500,
  });
  assert.deepEqual(trackedScore.stats(), { passes: 1, yielded: items.length });

  const trackedRaw = trackIterations(items);
  const raw = exactLoadScoreRaw({
    items: trackedRaw.iterable,
    freeContext: 8500,
  });
  assert.deepEqual(trackedRaw.stats(), { passes: 1, yielded: items.length });

  // itemCount = 2, tokensUsed = 1500, capacity = 8500 + 1500 = 10000 -> percent = 15%
  // rawScore = (2 + 5 * 15) / 2 = 77 / 2 = 38.5
  assert.equal(score.itemCount, 2);
  assert.equal(score.tokensUsed, 1500);
  assert.equal(score.contextCapacity, 10_000);
  assert.equal(score.percentUsed, 15);
  assert.equal(score.rawScore, 38.5);
  assert.equal(score.display, "38.5");
  assert.equal(score.level, "warning");

  assert.ok(raw !== null);
  assert.equal(raw.numerator * 2n, 77n * raw.denominator);
});

test("exact decimal arithmetic stays consistent across both scoring paths", () => {
  const input = {
    items: [
      {
        kind: "skill",
        tokens: 0.1,
        loaded: true,
        resident: true,
        residentTokens: 0.05,
      },
      {
        kind: "tool",
        tokens: 0.2,
        loaded: true,
        resident: true,
        residentTokens: 0.15,
      },
    ],
    freeContext: 9.8,
    multiplier: 1e-1,
  };
  const resident = calculateResidentTokenTotal(input);
  const score = calculateLoadScore(input);
  const raw = exactLoadScoreRaw(input);

  assert.equal(resident, 0.2);
  assert.equal(score.contextCapacity, 10);
  assert.equal(score.tokensUsed, 0.3);
  assert.ok(raw !== null);
  // (2 + 0.1 * (0.3 / 10) * 100) / 2 = (2 + 0.3) / 2 = 1.15 -> half-up to "1.2"
  assert.equal(raw.numerator * 20n, 23n * raw.denominator);
  assert.equal(score.display, "1.2");
  assert.equal(score.level, "good");
});

test("half-up boundary levels and unknown capacity match across scoring paths", () => {
  const boundaries = [
    [24.94, "24.9", "good"],
    [24.95, "25", "warning"],
    [49.94, "49.9", "warning"],
    [49.95, "50", "slow-down"],
    [74.94, "74.9", "slow-down"],
    [74.95, "75", "strong-warning"],
  ];

  for (const [target, expectedDisplay, expectedLevel] of boundaries) {
    // 1 item, 100 tokens in 1000 capacity = 10% used -> raw = (1 + 10 * multiplier) / 2
    // So multiplier = (2 * target - 1) / 10
    const multiplier = (2 * target - 1) / 10;
    const input = {
      items: [{ kind: "tool", tokens: 100, loaded: true }],
      totalContext: 1000,
      multiplier,
    };
    const score = calculateLoadScore(input);
    const raw = exactLoadScoreRaw(input);
    assert.ok(raw !== null);
    const tenths = ratioToDisplayTenths(raw);
    assert.equal(score.display, expectedDisplay, `target ${target}`);
    assert.equal(score.level, expectedLevel, `target ${target}`);
    assert.equal(formatTenths(tenths), expectedDisplay, `raw target ${target}`);
    assert.equal(
      levelFromTenths(tenths),
      expectedLevel,
      `raw target ${target}`,
    );
  }

  for (const unknownInput of [
    { items: [{ kind: "tool", tokens: 100, loaded: true }] },
    { items: [{ kind: "tool", tokens: 100, loaded: true }], totalContext: 0 },
    { items: [{ kind: "tool", tokens: 100, loaded: true }], freeContext: 0 },
  ]) {
    const score = calculateLoadScore(unknownInput);
    const raw = exactLoadScoreRaw(unknownInput);
    assert.equal(raw, null);
    assert.equal(score.rawScore, null);
    assert.equal(score.percentUsed, null);
    assert.equal(score.display, "unknown");
    assert.equal(score.level, null);
  }
});

test("count adjustment and range checks are preserved", () => {
  const input = {
    items: [
      { kind: "tool", tokens: 100, loaded: true },
      { kind: "skill", tokens: 200, loaded: true },
    ],
    totalContext: 1000,
  };
  const adjusted = calculateLoadScore(input, -1);
  assert.equal(adjusted.itemCount, 1);
  assert.equal(adjusted.tokensUsed, 300);
  // (1 + 5 * 30) / 2 = 75.5
  assert.equal(adjusted.rawScore, 75.5);
  assert.equal(adjusted.display, "75.5");
  assert.equal(adjusted.level, "strong-warning");

  assert.throws(
    () => calculateLoadScore({ items: [], totalContext: 1000 }, -1),
    RangeError,
  );

  const badInputs = [
    { items: [], residentTokens: 10 },
    { items: [], residentCount: 1 },
    { items: [], residentTokens: 10, residentCount: 0 },
    { items: [], residentTokens: -1, residentCount: 1 },
    { items: [], residentTokens: 1, residentCount: -1 },
    { items: [], residentTokens: 1, residentCount: 1.5 },
    {
      items: [],
      residentTokens: 1,
      residentCount: Number.MAX_SAFE_INTEGER + 1,
    },
    { items: [{ kind: "tool", tokens: -1, loaded: true }] },
    {
      items: [
        {
          kind: "tool",
          tokens: 1,
          loaded: true,
          resident: true,
          residentTokens: Number.NaN,
        },
      ],
    },
  ];

  for (const bad of badInputs) {
    assert.throws(() => calculateResidentTokenTotal(bad), RangeError);
    assert.throws(() => exactLoadScoreRaw(bad), RangeError);
    assert.throws(() => calculateLoadScore(bad), RangeError);
  }

  for (const badScoreInput of [
    { items: [], totalContext: -1 },
    { items: [], freeContext: Number.POSITIVE_INFINITY },
    { items: [], totalContext: 100, multiplier: -1 },
  ]) {
    assert.throws(() => exactLoadScoreRaw(badScoreInput), RangeError);
    assert.throws(() => calculateLoadScore(badScoreInput), RangeError);
  }
});
