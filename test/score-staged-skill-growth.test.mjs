import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateStagedSkillGrowth } from "../packages/core/src/score-staged-skill-growth.ts";

const skill = (tokens, extra = {}) => ({
  kind: "skill",
  tokens,
  loaded: true,
  ...extra,
});

const tool = (tokens, extra = {}) => ({
  kind: "tool",
  tokens,
  loaded: true,
  ...extra,
});

test("matches the five documented scores as baselines and staged reads", () => {
  const examples = [
    { totalContext: 1_000_000, tokens: 900, display: "14.5", level: "good" },
    { totalContext: 200_000, tokens: 300, display: "17.5", level: "good" },
    { totalContext: 200_000, tokens: 900, display: "32.5", level: "warning" },
    { freeContext: 32_000, tokens: 300, display: "56.9", level: "slow-down" },
    {
      freeContext: 60_000,
      tokens: 900,
      display: "85",
      level: "strong-warning",
    },
  ];

  for (const example of examples) {
    const initial =
      example.totalContext !== undefined
        ? { totalContext: example.totalContext }
        : { freeContext: example.freeContext };
    const items = Array.from({ length: 20 }, (_, i) => ({
      key: `tool-${i}`,
      item: tool(example.tokens),
    }));
    const independent = calculateLoadScore({
      ...initial,
      items: items.map((entry) => entry.item),
    });

    const result = calculateStagedSkillGrowth({
      initial,
      items,
      reads: [{ key: "tool-0", tokens: example.tokens }],
    });

    assert.equal(result.initial.display, example.display);
    assert.equal(result.initial.level, example.level);
    assert.deepEqual(result.initial, independent);
    assert.equal(result.steps.length, 1);
    assert.deepEqual(result.steps[0].score, independent);
    assert.deepEqual(result.steps[0].crossings, { upward: [], downward: [] });
  }
});

test("replaces cumulative size on repeated interleaved skill reads and keeps resident capacity fixed", () => {
  const initial = { freeContext: 10_000 };
  const items = [
    { key: "skill-a", item: skill(500, { resident: true }) },
    { key: "skill-b", item: skill(200) },
  ];

  const result = calculateStagedSkillGrowth({
    initial,
    items,
    reads: [
      { key: "skill-a", tokens: 900 },
      { key: "skill-b", tokens: 600 },
      { key: "skill-a", tokens: 1_200 },
      { key: "skill-a", tokens: 1_200 },
      { key: "skill-b", tokens: 1_000 },
    ],
  });

  const expectedStates = [
    [skill(900, { resident: true, residentTokens: 500 }), skill(200)],
    [skill(900, { resident: true, residentTokens: 500 }), skill(600)],
    [skill(1_200, { resident: true, residentTokens: 500 }), skill(600)],
    [skill(1_200, { resident: true, residentTokens: 500 }), skill(600)],
    [skill(1_200, { resident: true, residentTokens: 500 }), skill(1_000)],
  ];

  assert.deepEqual(
    result.initial,
    calculateLoadScore({
      ...initial,
      items: [skill(500, { resident: true }), skill(200)],
    }),
  );
  assert.equal(result.initial.contextCapacity, 10_500);
  assert.equal(result.steps.length, expectedStates.length);

  for (let i = 0; i < expectedStates.length; i += 1) {
    const expected = calculateLoadScore({
      ...initial,
      items: expectedStates[i],
    });
    assert.equal(result.steps[i].step, i + 1);
    assert.deepEqual(result.steps[i].score, expected);
    assert.equal(result.steps[i].score.contextCapacity, 10_500);
  }
  assert.deepEqual(result.steps[3].crossings, { upward: [], downward: [] });
});

test("tracks half-up boundary crossings upward and downward", () => {
  const initial = { totalContext: 800, multiplier: 489 };
  const result = calculateStagedSkillGrowth({
    initial,
    items: [{ key: "skill-a", item: skill(0.1) }],
    reads: [
      { key: "skill-a", tokens: 0.8 },
      { key: "skill-a", tokens: 0.7 },
    ],
  });

  // (1 + 489 * 0.8 / 800 * 100) / 2 = (1 + 48.9) / 2 = 24.95 -> half-up 25.0
  assert.equal(result.steps[0].score.display, "25");
  assert.equal(result.steps[0].score.level, "warning");
  assert.deepEqual(result.steps[0].crossings, {
    upward: ["warning"],
    downward: [],
  });
  // (1 + 489 * 0.7 / 800 * 100) / 2 = 21.89375 -> 21.9
  assert.equal(result.steps[1].score.display, "21.9");
  assert.equal(result.steps[1].score.level, "good");
  assert.deepEqual(result.steps[1].crossings, {
    upward: [],
    downward: ["warning"],
  });
});

test("handles first visible tool definition with fixed resident contribution", () => {
  const initial = { freeContext: 10_000 };
  const items = [
    {
      key: "code-tool",
      item: tool(400, { resident: true, definitionInContext: false }),
    },
    { key: "skill-a", item: skill(200) },
  ];

  const result = calculateStagedSkillGrowth({
    initial,
    items,
    reads: [
      { key: "code-tool", tokens: 450 },
      { key: "code-tool", tokens: 460, definitionInContext: true },
      { key: "code-tool", tokens: 500 },
    ],
  });

  const expectedInitial = calculateLoadScore({
    ...initial,
    items: [
      tool(400, { resident: true, definitionInContext: false }),
      skill(200),
    ],
  });
  assert.deepEqual(result.initial, expectedInitial);
  assert.equal(result.initial.contextCapacity, 10_000);
  assert.equal(result.initial.itemCount, 1);

  assert.deepEqual(result.steps[0].score, expectedInitial);

  const expectedShown = calculateLoadScore({
    ...initial,
    items: [
      tool(460, {
        resident: true,
        residentTokens: 0,
        definitionInContext: true,
      }),
      skill(200),
    ],
  });
  assert.deepEqual(result.steps[1].score, expectedShown);
  assert.equal(result.steps[1].score.itemCount, 2);
  assert.equal(result.steps[1].score.tokensUsed, 660);
  assert.equal(result.steps[1].score.contextCapacity, 10_000);

  const expectedGrown = calculateLoadScore({
    ...initial,
    items: [
      tool(500, {
        resident: true,
        residentTokens: 0,
        definitionInContext: true,
      }),
      skill(200),
    ],
  });
  assert.deepEqual(result.steps[2].score, expectedGrown);
  assert.equal(result.steps[2].score.itemCount, 2);
  assert.equal(result.steps[2].score.tokensUsed, 700);
});

test("keeps retained unloaded text counted across successive reads", () => {
  const initial = { totalContext: 10_000 };
  const items = [
    { key: "retained", item: skill(300, { loaded: false, inContext: true }) },
  ];

  const result = calculateStagedSkillGrowth({
    initial,
    items,
    reads: [
      { key: "retained", tokens: 450 },
      { key: "retained", tokens: 450 },
    ],
  });

  for (const step of result.steps) {
    assert.deepEqual(
      step.score,
      calculateLoadScore({
        ...initial,
        items: [skill(450, { loaded: false, inContext: true })],
      }),
    );
    assert.equal(step.score.itemCount, 1);
    assert.equal(step.score.tokensUsed, 450);
  }
});

test("handles unknown capacity and reports no crossings", () => {
  const items = [{ key: "skill-a", item: skill(100) }];
  const result = calculateStagedSkillGrowth({
    initial: {},
    items,
    reads: [
      { key: "skill-a", tokens: 250 },
      { key: "skill-a", tokens: 500 },
    ],
  });

  assert.deepEqual(result.initial, calculateLoadScore({ items: [skill(100)] }));
  assert.equal(result.initial.display, "unknown");
  assert.deepEqual(
    result.steps[0].score,
    calculateLoadScore({ items: [skill(250)] }),
  );
  assert.deepEqual(
    result.steps[1].score,
    calculateLoadScore({ items: [skill(500)] }),
  );
  for (const step of result.steps) {
    assert.equal(step.score.display, "unknown");
    assert.deepEqual(step.crossings, { upward: [], downward: [] });
  }
});

test("rejects unknown keys, duplicate initial keys, sparse slots, and invalid reads", () => {
  const base = {
    initial: { totalContext: 10_000 },
    items: [{ key: "skill-a", item: skill(100) }],
  };

  assert.throws(
    () =>
      calculateStagedSkillGrowth({
        ...base,
        reads: [{ key: "missing", tokens: 200 }],
      }),
    RangeError,
  );
  assert.throws(
    () =>
      calculateStagedSkillGrowth({
        initial: { totalContext: 10_000 },
        items: [
          { key: "dup", item: skill(100) },
          { key: "dup", item: skill(200) },
        ],
        reads: [],
      }),
    RangeError,
  );
  assert.throws(
    () =>
      calculateStagedSkillGrowth({
        ...base,
        reads: [{ key: "skill-a", tokens: -1 }],
      }),
    RangeError,
  );
  assert.throws(
    () =>
      calculateStagedSkillGrowth({
        ...base,
        reads: [{ key: "skill-a", tokens: Number.NaN }],
      }),
    RangeError,
  );
  assert.throws(
    () =>
      calculateStagedSkillGrowth({
        ...base,
        reads: [{ key: "skill-a", tokens: 200, definitionInContext: "yes" }],
      }),
    TypeError,
  );
  assert.throws(
    () =>
      calculateStagedSkillGrowth({
        ...base,
        reads: [{ key: "", tokens: 200 }],
      }),
    TypeError,
  );
  const sparseReads = [];
  sparseReads[1] = { key: "skill-a", tokens: 200 };
  assert.throws(
    () => calculateStagedSkillGrowth({ ...base, reads: sparseReads }),
    TypeError,
  );
});
