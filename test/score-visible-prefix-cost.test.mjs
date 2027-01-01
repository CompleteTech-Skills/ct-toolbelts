import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateLoadScoreSequence } from "../packages/core/src/score-load-sequence.ts";

const visibleTool = (tokens, extra = {}) => ({
  kind: "tool",
  tokens,
  loaded: true,
  definitionInContext: true,
  inContext: true,
  ...extra,
});

const assertMatchesEveryPrefix = (initial, groups) => {
  const actual = calculateLoadScoreSequence({ initial, groups });
  assert.deepEqual(actual.initial, calculateLoadScore(initial));

  const prefixItems = [...initial.items];
  assert.equal(actual.steps.length, groups.length);
  for (let index = 0; index < groups.length; index += 1) {
    for (const item of groups[index]) {
      prefixItems.push({ ...item, resident: false });
    }
    const expected = calculateLoadScore({ ...initial, items: prefixItems });
    assert.equal(actual.steps[index].step, index + 1);
    assert.deepEqual(
      actual.steps[index].score,
      expected,
      `prefix mismatch at step ${index + 1}`,
    );
  }
  return actual;
};

test("matches calculateLoadScore on every prefix across all five documented examples with explicit visibility", () => {
  const examples = [
    {
      name: "1M total, 900 tokens",
      context: { totalContext: 1_000_000 },
      tokens: 900,
      raw: 14.5,
      display: "14.5",
    },
    {
      name: "200k total, 300 tokens",
      context: { totalContext: 200_000 },
      tokens: 300,
      raw: 17.5,
      display: "17.5",
    },
    {
      name: "200k total, 900 tokens",
      context: { totalContext: 200_000 },
      tokens: 900,
      raw: 32.5,
      display: "32.5",
    },
    {
      name: "32k free, 300 tokens",
      context: { freeContext: 32_000 },
      tokens: 300,
      raw: 56.875,
      display: "56.9",
    },
    {
      name: "60k free, 900 tokens",
      context: { freeContext: 60_000 },
      tokens: 900,
      raw: 85,
      display: "85",
    },
  ];

  for (const example of examples) {
    const groups = Array.from({ length: 20 }, () => [
      visibleTool(example.tokens),
    ]);
    const result = assertMatchesEveryPrefix(
      { items: [], ...example.context },
      groups,
    );
    const last = result.steps.at(-1).score;
    assert.equal(last.rawScore, example.raw, example.name);
    assert.equal(last.display, example.display, example.name);
  }
});

test("matches every prefix at half-up rounding boundaries, unknown capacity and custom multipliers", () => {
  // Half-up boundaries around 25, 50 and 75
  const boundaryInitial = {
    items: [visibleTool(9_780)],
    totalContext: 100_000,
  };
  const boundaryResult = assertMatchesEveryPrefix(boundaryInitial, [
    [visibleTool(0)],
    [visibleTool(16)],
    Array.from({ length: 20 }, () => visibleTool(500)),
    Array.from({ length: 20 }, () => visibleTool(500)),
  ]);
  assert.equal(boundaryResult.initial.display, "25");
  assert.equal(boundaryResult.initial.level, "warning");
  assert.equal(boundaryResult.firstReached.warning, 0);

  // Unknown capacity (absent and zero freeContext)
  for (const context of [{}, { freeContext: 0 }, { totalContext: 0 }]) {
    const unknown = assertMatchesEveryPrefix(
      { items: [visibleTool(200)], ...context },
      [
        [visibleTool(300)],
        [{ kind: "skill", tokens: 400, loaded: false, inContext: true }],
      ],
    );
    assert.equal(unknown.initial.display, "unknown");
    assert.ok(unknown.steps.every(({ score }) => score.level === null));
    assert.deepEqual(unknown.firstReached, {
      warning: null,
      slowDown: null,
      strongWarning: null,
    });
  }

  // Custom multipliers including 0 and fractional values
  for (const multiplier of [0, 0.005, 2, 10]) {
    assertMatchesEveryPrefix(
      {
        items: [visibleTool(1_000, { resident: true })],
        freeContext: 10_000,
        multiplier,
      },
      [
        [visibleTool(500)],
        [{ kind: "skill", tokens: 250, loaded: false, inContext: true }],
        [visibleTool(0)],
      ],
    );
  }
});

test("preserves measurement-time capacity separately from counted tokens across visibility states", () => {
  const initial = {
    items: [
      // Retained resident skill: counted and adds to capacity
      {
        kind: "skill",
        tokens: 250,
        loaded: false,
        inContext: true,
        resident: true,
      },
      // Retained non-resident skill: counted, does NOT add to capacity
      {
        kind: "skill",
        tokens: 80,
        loaded: false,
        inContext: true,
      },
      // Cleared resident: NOT counted, does NOT add to capacity
      {
        kind: "skill",
        tokens: 600,
        loaded: true,
        resident: true,
        inContext: false,
      },
      // Hidden tool definition with resident true: NOT counted, does NOT add to capacity
      {
        kind: "tool",
        tokens: 700,
        loaded: true,
        resident: true,
        definitionInContext: false,
        inContext: true,
      },
      // Zero-token resident tool: counted, adds 0 to capacity
      {
        kind: "tool",
        tokens: 0,
        loaded: true,
        resident: true,
        definitionInContext: true,
        inContext: true,
      },
      // Unloaded, not resident, not in context: ignored
      {
        kind: "skill",
        tokens: 1_000,
        loaded: false,
        inContext: false,
      },
    ],
    freeContext: 10_000,
  };

  const groups = [
    // Group addition with resident:true and loaded:false must be treated as resident:false
    [{ kind: "tool", tokens: 500, loaded: false, resident: true }],
    // Group addition with hidden definition and explicit inContext:true must stay hidden
    [
      {
        kind: "tool",
        tokens: 400,
        loaded: true,
        definitionInContext: false,
        inContext: true,
      },
    ],
    // Group addition with retained skill text (loaded:false, inContext:true)
    [{ kind: "skill", tokens: 120, loaded: false, inContext: true }],
    // Zero-token group addition
    [{ kind: "tool", tokens: 0, loaded: true, inContext: true }],
    // Loaded visible tool claiming resident:true must NOT increase freeContext capacity
    [visibleTool(900, { resident: true })],
  ];

  const result = assertMatchesEveryPrefix(initial, groups);
  assert.equal(result.initial.itemCount, 3);
  assert.equal(result.initial.tokensUsed, 330);
  assert.equal(result.initial.contextCapacity, 10_250);
  // Capacity stays fixed at measurement-time 10_250 across every step
  for (const { score } of result.steps) {
    assert.equal(score.contextCapacity, 10_250);
  }
  assert.equal(result.steps.at(-1).score.itemCount, 6);
  assert.equal(result.steps.at(-1).score.tokensUsed, 1_350);
});

test("keeps the full calculation for unsupported shapes and unsafe arithmetic", () => {
  // Item with residentTokens override
  assertMatchesEveryPrefix(
    {
      items: [
        visibleTool(1_400, { resident: true, residentTokens: 700 }),
        visibleTool(200),
      ],
      freeContext: 10_000,
    },
    [[visibleTool(300)], [visibleTool(500)]],
  );

  // Item with extra own property
  assertMatchesEveryPrefix(
    {
      items: [{ ...visibleTool(100), note: "custom" }],
      totalContext: 10_000,
    },
    [[visibleTool(200)]],
  );

  // Item with accessor property
  const withGetter = {
    kind: "tool",
    tokens: 100,
    loaded: true,
    definitionInContext: true,
  };
  Object.defineProperty(withGetter, "inContext", {
    enumerable: true,
    get: () => true,
  });
  assertMatchesEveryPrefix({ items: [withGetter], totalContext: 10_000 }, [
    [visibleTool(200)],
  ]);

  // Fractional tokens
  assertMatchesEveryPrefix(
    {
      items: [visibleTool(0.1), visibleTool(0.2)],
      totalContext: 10,
      multiplier: 0.1,
    },
    [[visibleTool(0.3)]],
  );

  // Unsafe integer token sum (falls back to exact BigInt calculation)
  assertMatchesEveryPrefix(
    {
      items: [visibleTool(Number.MAX_SAFE_INTEGER)],
      totalContext: Number.MAX_SAFE_INTEGER,
    },
    [[visibleTool(1)]],
  );
});

test("uses bounded linear input accesses on long visible histories", () => {
  const countAccesses = (groupCount) => {
    let propertyReads = 0;
    const wrap = (item) =>
      new Proxy(item, {
        get(target, prop, receiver) {
          propertyReads += 1;
          return Reflect.get(target, prop, receiver);
        },
      });

    const initialItems = [
      wrap({
        kind: "skill",
        tokens: 200,
        loaded: false,
        inContext: true,
        resident: true,
      }),
    ];
    const groups = Array.from({ length: groupCount }, (_, i) => [
      wrap(visibleTool(10 + (i % 5))),
    ]);

    const result = calculateLoadScoreSequence({
      initial: { items: initialItems, freeContext: 100_000 },
      groups,
    });
    assert.equal(result.steps.length, groupCount);
    return propertyReads;
  };

  const reads100 = countAccesses(100);
  const reads200 = countAccesses(200);
  const reads400 = countAccesses(400);

  // Linear growth: doubling group count roughly doubles reads instead of quadrupling.
  // With quadratic rescoring, reads400 / reads200 would be ~4.
  const ratio = reads400 / reads200;
  assert.ok(
    ratio < 2.2,
    `expected linear scaling when doubling 200 -> 400 groups, got ratio ${ratio.toFixed(2)} (reads: 100=${reads100}, 200=${reads200}, 400=${reads400})`,
  );
  // Per-group access cost should stay tightly bounded (6 fields read once per item).
  const incrementalPerGroup = (reads400 - reads200) / 200;
  assert.ok(
    incrementalPerGroup <= 10,
    `expected <= 10 property reads per added visible item, got ${incrementalPerGroup}`,
  );
});
