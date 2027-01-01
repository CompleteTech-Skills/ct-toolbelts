import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateLoadScoreMixedSequence } from "../packages/core/src/score-mixed-sequence.ts";

const LEVEL_ORDER = ["good", "warning", "slow-down", "strong-warning"];
const CROSSING_LEVELS = ["warning", "slow-down", "strong-warning"];

function halfUpTenths(itemCount, tokensUsed, capacity, multiplier = 5) {
  const count = BigInt(itemCount);
  const tokens = BigInt(tokensUsed);
  const cap = BigInt(capacity);
  const factor = BigInt(multiplier);
  // score = (count + multiplier * tokens / capacity * 100) / 2
  const numerator = count * cap + 100n * factor * tokens;
  const denominator = 2n * cap;
  return (20n * numerator + denominator) / (2n * denominator);
}

function formatTenths(tenths) {
  const whole = tenths / 10n;
  const fractional = tenths % 10n;
  return fractional === 0n ? `${whole}` : `${whole}.${fractional}`;
}

function levelFromTenths(tenths) {
  if (tenths >= 750n) return "strong-warning";
  if (tenths >= 500n) return "slow-down";
  if (tenths >= 250n) return "warning";
  return "good";
}

function expectedCrossings(previousLevel, currentLevel) {
  if (previousLevel === null || currentLevel === null) {
    return { upward: [], downward: [] };
  }
  const before = LEVEL_ORDER.indexOf(previousLevel);
  const after = LEVEL_ORDER.indexOf(currentLevel);
  const upward = [];
  const downward = [];
  for (const level of CROSSING_LEVELS) {
    const rank = LEVEL_ORDER.indexOf(level);
    if (before < rank && after >= rank) upward.push(level);
    if (before >= rank && after < rank) downward.push(level);
  }
  return { upward, downward };
}

function skill(tokens, extra = {}) {
  return { kind: "skill", tokens, loaded: true, ...extra };
}

function tool(tokens, extra = {}) {
  return {
    kind: "tool",
    tokens,
    loaded: true,
    definitionInContext: true,
    ...extra,
  };
}

function assertTabulatedStep(step, expected) {
  const tenths = halfUpTenths(
    expected.itemCount,
    expected.tokensUsed,
    expected.capacity,
  );
  const display = formatTenths(tenths);
  const level = levelFromTenths(tenths);
  assert.equal(
    step.score.itemCount,
    expected.itemCount,
    `${expected.label}: itemCount`,
  );
  assert.equal(
    step.score.contextCapacity,
    expected.capacity,
    `${expected.label}: capacity`,
  );
  assert.equal(
    step.score.tokensUsed,
    expected.tokensUsed,
    `${expected.label}: tokensUsed`,
  );
  assert.equal(step.score.display, display, `${expected.label}: display`);
  assert.equal(step.score.level, level, `${expected.label}: level`);
  assert.deepEqual(
    step.crossings,
    expectedCrossings(expected.previousLevel, level),
    `${expected.label}: crossings`,
  );
  return level;
}

test("anchors mixed-sequence scoring to the five decisions.md examples", () => {
  const examples = [
    {
      label: "20 tools of 900 tokens in 1M",
      initial: { totalContext: 1_000_000 },
      tokens: 900,
      expectedCapacity: 1_000_000,
      expectedRaw: 14.5,
      expectedTenths: 145n,
      expectedDisplay: "14.5",
      expectedLevel: "good",
    },
    {
      label: "20 tools of 300 tokens in 200K",
      initial: { totalContext: 200_000 },
      tokens: 300,
      expectedCapacity: 200_000,
      expectedRaw: 17.5,
      expectedTenths: 175n,
      expectedDisplay: "17.5",
      expectedLevel: "good",
    },
    {
      label: "20 tools of 900 tokens in 200K",
      initial: { totalContext: 200_000 },
      tokens: 900,
      expectedCapacity: 200_000,
      expectedRaw: 32.5,
      expectedTenths: 325n,
      expectedDisplay: "32.5",
      expectedLevel: "warning",
    },
    {
      label: "20 tools of 300 tokens in 32K",
      initial: { totalContext: 32_000 },
      tokens: 300,
      expectedCapacity: 32_000,
      expectedRaw: 56.875,
      expectedTenths: 569n,
      expectedDisplay: "56.9",
      expectedLevel: "slow-down",
    },
    {
      label: "20 tools of 900 tokens with 60K free",
      initial: { freeContext: 60_000 },
      tokens: 900,
      expectedCapacity: 60_000,
      expectedRaw: 85,
      expectedTenths: 850n,
      expectedDisplay: "85",
      expectedLevel: "strong-warning",
    },
  ];

  for (const example of examples) {
    const additions = Array.from({ length: 20 }, (_, i) => ({
      key: `tool-${i}`,
      item: tool(example.tokens),
    }));
    const result = calculateLoadScoreMixedSequence({
      initial: example.initial,
      items: [],
      batches: [{ additions }],
    });

    assert.equal(result.initial.itemCount, 0, example.label);
    assert.equal(result.initial.tokensUsed, 0, example.label);
    assert.equal(result.initial.level, "good", example.label);

    const step = result.steps[0];
    const totalTokens = 20 * example.tokens;
    const tenths = halfUpTenths(20, totalTokens, example.expectedCapacity);
    assert.equal(tenths, example.expectedTenths, example.label);
    assert.equal(step.score.itemCount, 20, example.label);
    assert.equal(
      step.score.contextCapacity,
      example.expectedCapacity,
      example.label,
    );
    assert.equal(step.score.tokensUsed, totalTokens, example.label);
    assert.equal(step.score.rawScore, example.expectedRaw, example.label);
    assert.equal(step.score.display, example.expectedDisplay, example.label);
    assert.equal(step.score.level, example.expectedLevel, example.label);
    assert.deepEqual(
      step.crossings,
      expectedCrossings("good", example.expectedLevel),
      example.label,
    );
    assert.deepEqual(
      step.score,
      calculateLoadScore({
        ...example.initial,
        items: additions.map((entry) => ({ ...entry.item, resident: false })),
      }),
      example.label,
    );
  }
});

test("tracks repeated warning crossings across visible, retained, and cleared states", () => {
  // Single measured session: 95,000 free + 5,000 resident anchor = 100,000 capacity.
  // With multiplier 5, score = (itemCount + tokensUsed / 200) / 2.
  const capacity = 100_000;
  const unchangedStretch = 25;

  const plan = [
    {
      label: "add alpha (crosses up into warning at 25.3)",
      batch: { additions: [{ key: "alpha", item: skill(4_700) }] },
      itemCount: 2,
      tokensUsed: 9_700,
    },
    {
      label: "unload alpha while retained in context (no crossing)",
      batch: { removals: ["alpha"] },
      itemCount: 2,
      tokensUsed: 9_700,
    },
    {
      label: "clear alpha (crosses down to good at 13)",
      batch: { clears: ["alpha"] },
      itemCount: 1,
      tokensUsed: 5_000,
    },
    {
      label: "add beta right at half-up warning boundary (24.95 -> 25)",
      batch: { additions: [{ key: "beta", item: tool(4_580) }] },
      itemCount: 2,
      tokensUsed: 9_580,
    },
    {
      label: "unload beta while retained in context (stays warning at 25)",
      batch: { removals: ["beta"] },
      itemCount: 2,
      tokensUsed: 9_580,
    },
    {
      label: "clear beta (crosses down to good at 13 again)",
      batch: { clears: ["beta"] },
      itemCount: 1,
      tokensUsed: 5_000,
    },
    {
      label: "restore alpha at 4,579 tokens (24.9475 -> 24.9, stays good)",
      batch: {
        changes: [
          {
            key: "alpha",
            item: skill(4_579, { loaded: true, inContext: true }),
          },
        ],
      },
      itemCount: 2,
      tokensUsed: 9_579,
    },
    {
      label:
        "bump alpha by 1 token to 4,580 (24.95 -> 25, crosses up into warning again)",
      batch: {
        changes: [
          {
            key: "alpha",
            item: skill(4_580, { loaded: true, inContext: true }),
          },
        ],
      },
      itemCount: 2,
      tokensUsed: 9_580,
    },
    {
      label: "restore beta as visible tool (both items active, 37.5 warning)",
      batch: {
        changes: [
          {
            key: "beta",
            item: tool(4_700, {
              loaded: true,
              inContext: true,
              definitionInContext: true,
            }),
          },
        ],
      },
      itemCount: 3,
      tokensUsed: 14_280,
    },
    {
      label: "unload both items while retained in context (still 37.5 warning)",
      batch: { removals: ["alpha", "beta"] },
      itemCount: 3,
      tokensUsed: 14_280,
    },
    {
      label: "clear alpha and beta together (crosses down to good at 13)",
      batch: { clears: ["alpha", "beta"] },
      itemCount: 1,
      tokensUsed: 5_000,
    },
    {
      label: "add largeA (crosses up through warning into slow-down at 50)",
      batch: { additions: [{ key: "largeA", item: skill(14_600) }] },
      itemCount: 2,
      tokensUsed: 19_600,
    },
    {
      label: "exchange largeA for largeB atomically (no net warning crossing)",
      batch: {
        clears: ["largeA"],
        additions: [{ key: "largeB", item: tool(14_600) }],
      },
      itemCount: 2,
      tokensUsed: 19_600,
    },
    {
      label:
        "add deferred code-mode tool hidden from context (stays 50 slow-down)",
      batch: {
        additions: [
          {
            key: "deferred",
            item: tool(4_800, { definitionInContext: false }),
          },
        ],
      },
      itemCount: 2,
      tokensUsed: 19_600,
    },
    {
      label: "clear largeB while deferred remains hidden (drops to 13 good)",
      batch: { clears: ["largeB"] },
      itemCount: 1,
      tokensUsed: 5_000,
    },
    {
      label:
        "reveal deferred definition after largeB cleared (crosses up to 25.5 warning)",
      batch: {
        changes: [
          {
            key: "deferred",
            item: tool(4_800, { loaded: true, definitionInContext: true }),
          },
        ],
      },
      itemCount: 2,
      tokensUsed: 9_800,
    },
    ...Array.from({ length: unchangedStretch }, (_, index) => ({
      label: `unchanged stretch step ${index + 1}`,
      batch: {},
      itemCount: 2,
      tokensUsed: 9_800,
    })),
    {
      label:
        "after long unchanged stretch, clear deferred (crosses down to 13 good)",
      batch: { clears: ["deferred"] },
      itemCount: 1,
      tokensUsed: 5_000,
    },
  ];

  const result = calculateLoadScoreMixedSequence({
    initial: { freeContext: 95_000 },
    items: [{ key: "anchor", item: skill(5_000, { resident: true }) }],
    batches: plan.map((entry) => entry.batch),
  });

  assert.equal(result.initial.itemCount, 1);
  assert.equal(result.initial.tokensUsed, 5_000);
  assert.equal(result.initial.contextCapacity, capacity);
  assert.equal(result.initial.display, "13");
  assert.equal(result.initial.level, "good");

  assert.equal(result.steps.length, plan.length);

  let previousLevel = result.initial.level;
  let warningUpCount = 0;
  let warningDownCount = 0;

  for (let i = 0; i < plan.length; i += 1) {
    const entry = plan[i];
    const step = result.steps[i];
    assert.equal(step.step, i + 1);
    previousLevel = assertTabulatedStep(step, {
      ...entry,
      capacity,
      previousLevel,
    });
    if (step.crossings.upward.includes("warning")) warningUpCount += 1;
    if (step.crossings.downward.includes("warning")) warningDownCount += 1;
  }

  assert.equal(warningUpCount, 5);
  assert.equal(warningDownCount, 5);

  // Confirm the atomic exchange step had zero crossings even though removing largeA alone would drop to good.
  const exchangeStep = result.steps[12];
  assert.deepEqual(exchangeStep.crossings, { upward: [], downward: [] });
  assert.equal(exchangeStep.score.display, "50");
  assert.equal(exchangeStep.score.level, "slow-down");

  // Confirm the entire unchanged stretch emitted zero crossings.
  for (let i = 16; i < 16 + unchangedStretch; i += 1) {
    assert.deepEqual(result.steps[i].crossings, { upward: [], downward: [] });
    assert.equal(result.steps[i].score.display, "25.5");
    assert.equal(result.steps[i].score.level, "warning");
  }
});

test("reports only consecutive level crossings for multi-level jumps after an unchanged stretch", () => {
  const capacity = 100_000;
  const plan = [
    ...Array.from({ length: 12 }, (_, index) => ({
      label: `steady good ${index + 1}`,
      batch: {},
      itemCount: 0,
      tokensUsed: 0,
    })),
    {
      label: "jump from good straight to strong-warning (85)",
      batch: {
        additions: [
          { key: "heavy-a", item: tool(16_500) },
          { key: "heavy-b", item: skill(16_500) },
        ],
      },
      itemCount: 2,
      tokensUsed: 33_000,
    },
    ...Array.from({ length: 12 }, (_, index) => ({
      label: `steady strong-warning ${index + 1}`,
      batch: {},
      itemCount: 2,
      tokensUsed: 33_000,
    })),
    {
      label: "drop from strong-warning straight back to good (0)",
      batch: { clears: ["heavy-a", "heavy-b"] },
      itemCount: 0,
      tokensUsed: 0,
    },
  ];

  const result = calculateLoadScoreMixedSequence({
    initial: { totalContext: capacity },
    items: [],
    batches: plan.map((entry) => entry.batch),
  });

  let previousLevel = result.initial.level;
  assert.equal(previousLevel, "good");

  for (let i = 0; i < plan.length; i += 1) {
    previousLevel = assertTabulatedStep(result.steps[i], {
      ...plan[i],
      capacity,
      previousLevel,
    });
  }

  assert.deepEqual(result.steps[12].crossings, {
    upward: ["warning", "slow-down", "strong-warning"],
    downward: [],
  });
  assert.deepEqual(result.steps[25].crossings, {
    upward: [],
    downward: ["warning", "slow-down", "strong-warning"],
  });
});
