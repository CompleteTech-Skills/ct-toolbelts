import test from "node:test";
import assert from "node:assert/strict";
import { calculateStagedSkillGrowth } from "../packages/core/src/score-staged-skill-growth.ts";
import { explainLoadScore } from "../packages/core/src/score-component-breakdown.ts";

const item = (kind, tokens, extra = {}) => ({
  kind,
  tokens,
  loaded: true,
  ...(kind === "tool" ? { definitionInContext: true } : {}),
  ...extra,
});

const examples = [
  { context: { totalContext: 1_000_000 }, tokens: 900, display: "14.5" },
  { context: { totalContext: 200_000 }, tokens: 300, display: "17.5" },
  { context: { totalContext: 200_000 }, tokens: 900, display: "32.5" },
  { context: { freeContext: 32_000 }, tokens: 300, display: "56.9" },
  { context: { freeContext: 60_000 }, tokens: 900, display: "85" },
];

function assertTerms(explanation, expected, label) {
  assert.equal(
    explanation.itemCountContribution,
    expected.itemCount / 2,
    `${label}: count term`,
  );
  assert.equal(
    explanation.contextContribution,
    expected.contextContribution,
    `${label}: context term`,
  );
  assert.equal(
    explanation.score.display,
    expected.display,
    `${label}: display`,
  );
  assert.equal(explanation.score.level, expected.level, `${label}: level`);
}

test("documented score examples retain their displayed values", () => {
  for (const [index, example] of examples.entries()) {
    const items = Array.from({ length: 20 }, (_, key) => ({
      key: `tool-${key}`,
      item: item("tool", example.tokens),
    }));
    const staged = calculateStagedSkillGrowth({
      initial: example.context,
      items,
      reads: [{ key: "tool-0", tokens: example.tokens }],
    });
    const explanation = explainLoadScore({
      ...example.context,
      items: items.map(({ item: value }) => value),
    });

    assert.equal(
      staged.initial.display,
      example.display,
      `example ${index + 1}`,
    );
    assert.deepEqual(staged.initial, explanation.score);
    assert.deepEqual(staged.steps[0].score, explanation.score);
    assert.equal(explanation.itemCountContribution, 10);
    assert.equal(
      explanation.contextContribution,
      [4.5, 7.5, 22.5, 46.875, 75][index],
    );
  }
});

test("independently reconstructs each staged prefix as visible items change", () => {
  const initial = { freeContext: 32_000, multiplier: 5 };
  const items = [
    { key: "tool-a", item: item("tool", 300) },
    { key: "skill-b", item: item("skill", 0) },
    {
      key: "hidden-tool",
      item: item("tool", 600, { definitionInContext: false }),
    },
    { key: "tool-c", item: item("tool", 900, { resident: true }) },
  ];
  const reads = [
    { key: "tool-a", tokens: 300, definitionInContext: false },
    { key: "skill-b", tokens: 300 },
    { key: "hidden-tool", tokens: 600, definitionInContext: true },
    { key: "tool-c", tokens: 600 },
  ];
  const staged = calculateStagedSkillGrowth({ initial, items, reads });
  const prefixes = [
    [
      item("tool", 300),
      item("skill", 0),
      item("tool", 600, { definitionInContext: false }),
      item("tool", 900, { resident: true }),
    ],
    [
      item("tool", 300, { definitionInContext: false }),
      item("skill", 0),
      item("tool", 600, { definitionInContext: false }),
      item("tool", 900, { resident: true }),
    ],
    [
      item("tool", 300, { definitionInContext: false }),
      item("skill", 300),
      item("tool", 600, { definitionInContext: false }),
      item("tool", 900, { resident: true }),
    ],
    [
      item("tool", 300, { definitionInContext: false }),
      item("skill", 300),
      item("tool", 600),
      item("tool", 900, { resident: true }),
    ],
    [
      item("tool", 300, { definitionInContext: false }),
      item("skill", 300),
      item("tool", 600),
      item("tool", 600, { resident: true, residentTokens: 900 }),
    ],
  ];

  assert.equal(staged.initial.contextCapacity, 32_900);
  for (const [index, state] of prefixes.entries()) {
    const explanation = explainLoadScore({ ...initial, items: state });
    const score = index === 0 ? staged.initial : staged.steps[index - 1].score;
    assert.deepEqual(score, explanation.score, `prefix ${index}`);
    assert.equal(
      explanation.contextCapacity,
      32_900,
      `fixed measured occupancy at prefix ${index}`,
    );
    assert.equal(
      explanation.itemCountContribution,
      explanation.score.itemCount / 2,
    );
    assert.ok(
      Math.abs(
        explanation.contextContribution -
          (5 * explanation.score.percentUsed) / 2,
      ) < 1e-12,
    );
  }

  assert.equal(staged.initial.itemCount, 3);
  assert.equal(staged.steps[0].score.itemCount, 2);
  assert.equal(staged.steps[1].score.itemCount, 2);
  assert.equal(staged.steps[2].score.itemCount, 3);
  assert.equal(staged.steps[3].score.itemCount, 3);
  assert.equal(
    staged.steps[3].score.tokensUsed,
    staged.steps[2].score.tokensUsed - 300,
  );
});

test("accounts for custom multipliers, unknown capacity, and half-up level ties", () => {
  const custom = explainLoadScore({
    totalContext: 1_000,
    multiplier: 2.25,
    items: [item("skill", 100), item("tool", 50)],
  });
  assert.equal(custom.itemCountContribution, 1);
  assert.equal(custom.contextContribution, 16.875);
  assert.equal(custom.score.display, "17.9");
  assert.equal(custom.score.level, "good");

  const unknown = explainLoadScore({
    multiplier: 2.25,
    items: [item("skill", 100)],
  });
  assert.equal(unknown.contextContribution, null);
  assert.equal(unknown.score.display, "unknown");
  assert.equal(unknown.score.level, null);

  const tie = explainLoadScore({
    totalContext: 800,
    multiplier: 489,
    items: [item("skill", 0.8)],
  });
  assert.equal(tie.contextContribution, 24.45);
  assert.ok(Math.abs(tie.score.rawScore - 24.95) < 1e-12);
  assert.equal(tie.score.display, "25");
  assert.equal(tie.score.level, "warning");
  assertTerms(
    tie,
    {
      itemCount: 1,
      contextContribution: 24.45,
      display: "25",
      level: "warning",
    },
    "half-up tie",
  );
});
