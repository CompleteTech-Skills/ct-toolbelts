import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateStagedSkillGrowth } from "../packages/core/src/score-staged-skill-growth.ts";

const item = (kind, tokens, extra = {}) => ({
  kind,
  tokens,
  loaded: true,
  ...extra,
});

const documentedExamples = [
  {
    context: { totalContext: 1_000_000 },
    tokens: 900,
    display: "14.5",
    level: "good",
  },
  {
    context: { totalContext: 200_000 },
    tokens: 300,
    display: "17.5",
    level: "good",
  },
  {
    context: { totalContext: 200_000 },
    tokens: 900,
    display: "32.5",
    level: "warning",
  },
  {
    context: { freeContext: 32_000 },
    tokens: 300,
    display: "56.9",
    level: "slow-down",
  },
  {
    context: { freeContext: 60_000 },
    tokens: 900,
    display: "85",
    level: "strong-warning",
  },
];

test("staged read compaction preserves independently rebuilt scores at every checkpoint", () => {
  for (const example of documentedExamples) {
    const items = Array.from({ length: 20 }, (_, index) => ({
      key: `skill-${index}`,
      item: item("skill", example.tokens),
    }));
    items.push({
      key: "code-tool",
      item: item("tool", 180, { definitionInContext: false }),
    });
    const reads = [
      { key: "skill-0", tokens: example.tokens / 2 },
      { key: "skill-1", tokens: example.tokens * 2 },
      { key: "code-tool", tokens: 240, definitionInContext: true },
      { key: "skill-0", tokens: 0 },
      // An omitted visibility flag must preserve the definition reveal above.
      { key: "code-tool", tokens: 300 },
    ];

    const result = calculateStagedSkillGrowth({
      initial: example.context,
      items,
      reads,
    });
    const state = new Map(items.map(({ key, item: value }) => [key, value]));
    const initialScore = calculateLoadScore({
      ...example.context,
      items: [...state.values()],
    });
    assert.deepEqual(result.initial, initialScore);
    assert.equal(result.initial.display, example.display);
    assert.equal(result.initial.level, example.level);

    for (let index = 0; index < reads.length; index += 1) {
      const read = reads[index];
      const prior = state.get(read.key);
      state.set(read.key, {
        ...prior,
        tokens: read.tokens,
        ...(read.definitionInContext === undefined
          ? {}
          : { definitionInContext: read.definitionInContext }),
      });
      const independent = calculateLoadScore({
        ...example.context,
        items: [...state.values()],
      });
      assert.deepEqual(result.steps[index].score, independent);
      assert.equal(result.steps[index].score.itemCount, independent.itemCount);
      assert.equal(
        result.steps[index].score.contextCapacity,
        independent.contextCapacity,
      );
      assert.equal(
        result.steps[index].score.percentUsed,
        independent.percentUsed,
      );
      assert.equal(result.steps[index].score.display, independent.display);
      assert.equal(result.steps[index].score.level, independent.level);
    }
    assert.equal(result.steps[2].score.itemCount, 21);
    assert.equal(result.steps[4].score.itemCount, 21);
  }
});

test("shrinking a resident read to zero keeps the original measured capacity", () => {
  const initial = { freeContext: 1_000 };
  const items = [
    { key: "resident", item: item("skill", 400, { resident: true }) },
    { key: "other", item: item("skill", 100) },
  ];
  const result = calculateStagedSkillGrowth({
    initial,
    items,
    reads: [{ key: "resident", tokens: 0 }],
  });
  const expected = calculateLoadScore({
    ...initial,
    items: [
      item("skill", 0, { resident: true, residentTokens: 400 }),
      item("skill", 100),
    ],
  });
  assert.deepEqual(result.steps[0].score, expected);
  assert.equal(result.steps[0].score.contextCapacity, 1_400);
});

test("retains intermediate strong-warning excursion when the endpoints agree", () => {
  const input = {
    initial: { totalContext: 1_000 },
    items: [{ key: "skill", item: item("skill", 100) }],
    reads: [
      { key: "skill", tokens: 800 },
      { key: "skill", tokens: 100 },
    ],
  };
  const result = calculateStagedSkillGrowth(input);
  const firstEndpoint = calculateLoadScore({
    ...input.initial,
    items: [item("skill", 100)],
  });
  assert.deepEqual(result.steps[1].score, firstEndpoint);
  assert.deepEqual(
    result.steps[0].score,
    calculateLoadScore({
      ...input.initial,
      items: [item("skill", 800)],
    }),
  );
  assert.equal(result.steps[0].score.level, "strong-warning");
  assert.deepEqual(result.steps[0].crossings, {
    upward: ["slow-down", "strong-warning"],
    downward: [],
  });
  assert.deepEqual(result.steps[1].crossings, {
    upward: [],
    downward: ["slow-down", "strong-warning"],
  });
});

test("unknown capacity does not infer threshold crossings", () => {
  const result = calculateStagedSkillGrowth({
    initial: {},
    items: [{ key: "skill", item: item("skill", 100) }],
    reads: [
      { key: "skill", tokens: 10_000 },
      { key: "skill", tokens: 0 },
    ],
  });
  for (const step of result.steps) {
    assert.equal(step.score.contextCapacity, null);
    assert.equal(step.score.percentUsed, null);
    assert.equal(step.score.display, "unknown");
    assert.equal(step.score.level, null);
    assert.deepEqual(step.crossings, { upward: [], downward: [] });
  }
});
