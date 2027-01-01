import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateFirstDefinitionCost } from "../packages/core/src/score-first-definition-cost.ts";
import { calculateStagedSkillGrowth } from "../packages/core/src/score-staged-skill-growth.ts";

const skill = (tokens, extra = {}) => ({
  kind: "skill",
  tokens,
  loaded: true,
  ...extra,
});

const tool = (tokens, definitionInContext = true) => ({
  kind: "tool",
  tokens,
  loaded: true,
  definitionInContext,
});

test("documented loads retain their hand-calculated score checkpoints", () => {
  const examples = [
    { capacity: 1_000_000, tokens: 900, display: "14.5", level: "good" },
    { capacity: 200_000, tokens: 300, display: "17.5", level: "good" },
    { capacity: 200_000, tokens: 900, display: "32.5", level: "warning" },
    { capacity: 32_000, tokens: 300, display: "56.9", level: "slow-down" },
    {
      capacity: 60_000,
      tokens: 900,
      display: "85",
      level: "strong-warning",
    },
  ];

  for (const example of examples) {
    const result = calculateLoadScore({
      totalContext: example.capacity,
      items: Array.from({ length: 20 }, () => tool(example.tokens)),
    });
    assert.equal(result.itemCount, 20);
    assert.equal(result.tokensUsed, example.tokens * 20);
    assert.equal(result.contextCapacity, example.capacity);
    assert.equal(result.display, example.display);
    assert.equal(result.level, example.level);
  }
});

test("interleaved skill growth and tool disclosures agree at every staged step", () => {
  // freeContext + the 200 resident tokens measured initially stays 1,000,
  // even as the resident skill's visible text grows or shrinks.
  const initial = { freeContext: 800, multiplier: 5 };
  const startItems = [
    {
      key: "resident-skill",
      item: skill(100, { resident: true, residentTokens: 200 }),
    },
    { key: "tool-a", item: tool(0, false) },
    { key: "tool-b", item: tool(0, false) },
  ];
  const reads = [
    { key: "resident-skill", tokens: 197.8 },
    { key: "tool-a", tokens: 97.8, definitionInContext: true },
    { key: "tool-a", tokens: 98.0, definitionInContext: true },
    { key: "tool-a", tokens: 97.8, definitionInContext: true },
    { key: "tool-b", tokens: 0, definitionInContext: true },
    { key: "tool-a", tokens: 97.7, definitionInContext: true },
    { key: "tool-a", tokens: 96.8, definitionInContext: true },
    { key: "resident-skill", tokens: 197.7 },
  ];
  const staged = calculateStagedSkillGrowth({
    initial,
    items: startItems,
    reads,
  });
  const current = startItems.map(({ item }) => ({ ...item }));
  const indexByKey = new Map(startItems.map(({ key }, index) => [key, index]));

  const checkpoints = [
    {
      count: 1,
      tokens: 197.8,
      display: "50",
      level: "slow-down",
      upward: ["slow-down"],
      downward: [],
    },
    {
      count: 2,
      tokens: 295.6,
      display: "74.9",
      level: "slow-down",
      upward: [],
      downward: [],
    },
    {
      count: 2,
      tokens: 295.8,
      display: "75",
      level: "strong-warning",
      upward: ["strong-warning"],
      downward: [],
    },
    {
      count: 2,
      tokens: 295.6,
      display: "74.9",
      level: "slow-down",
      upward: [],
      downward: ["strong-warning"],
      costCrossed: ["slow-down"],
    },
    {
      count: 3,
      tokens: 295.6,
      display: "75.4",
      level: "strong-warning",
      upward: ["strong-warning"],
      downward: [],
    },
    {
      count: 3,
      tokens: 295.5,
      display: "75.4",
      level: "strong-warning",
      upward: [],
      downward: [],
    },
    {
      count: 3,
      tokens: 294.6,
      display: "75.2",
      level: "strong-warning",
      upward: [],
      downward: [],
    },
    {
      count: 3,
      tokens: 294.5,
      display: "75.1",
      level: "strong-warning",
      upward: [],
      downward: [],
    },
  ];

  for (let i = 0; i < reads.length; i += 1) {
    const read = reads[i];
    const index = indexByKey.get(read.key);
    const wasVisible =
      current[index].kind === "tool" &&
      current[index].definitionInContext !== false;
    let cost;
    if (read.key.startsWith("tool-")) {
      cost = calculateFirstDefinitionCost(
        { ...initial, items: current },
        index,
        read.tokens,
      );
      assert.equal(cost.firstDisclosure, !wasVisible);
      current[index] = tool(read.tokens, true);
    } else {
      current[index] = { ...current[index], tokens: read.tokens };
    }

    const score = staged.steps[i].score;
    const expected = checkpoints[i];
    assert.equal(score.itemCount, expected.count);
    assert.equal(score.tokensUsed, expected.tokens);
    assert.equal(score.contextCapacity, 1_000);
    assert.equal(score.display, expected.display);
    assert.equal(score.level, expected.level);
    assert.deepEqual(score, calculateLoadScore({ ...initial, items: current }));
    assert.deepEqual(staged.steps[i].crossings, {
      upward: expected.upward,
      downward: expected.downward,
    });

    if (cost) {
      assert.deepEqual(cost.after, score);
      assert.equal(cost.after.itemCount, expected.count);
      assert.equal(cost.after.tokensUsed, expected.tokens);
      assert.equal(cost.after.contextCapacity, 1_000);
      assert.equal(cost.after.display, expected.display);
      assert.deepEqual(
        cost.crossedLevels,
        expected.costCrossed ?? [...expected.upward, ...expected.downward],
      );
      assert.deepEqual(staged.steps[i].crossings, {
        upward: expected.upward,
        downward: expected.downward,
      });
    }
  }
});

test("unknown capacity keeps staged and disclosure scores unknown", () => {
  const items = [{ key: "hidden", item: tool(0, false) }];
  const staged = calculateStagedSkillGrowth({
    initial: { multiplier: 7 },
    items,
    reads: [{ key: "hidden", tokens: 450, definitionInContext: true }],
  });
  const cost = calculateFirstDefinitionCost(
    { items: [items[0].item], multiplier: 7 },
    0,
    450,
  );

  assert.equal(staged.steps[0].score.itemCount, 1);
  assert.equal(staged.steps[0].score.tokensUsed, 450);
  assert.equal(staged.steps[0].score.contextCapacity, null);
  assert.equal(staged.steps[0].score.display, "unknown");
  assert.equal(staged.steps[0].score.level, null);
  assert.deepEqual(staged.steps[0].crossings, { upward: [], downward: [] });
  assert.deepEqual(cost.after, staged.steps[0].score);
  assert.equal(cost.rawScoreDelta, null);
  assert.deepEqual(cost.crossedLevels, []);
});
