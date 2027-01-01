import test from "node:test";
import assert from "node:assert/strict";
import { explainLoadScore } from "../packages/core/src/score-component-breakdown.ts";
import { calculateLoadScoreMixedSequence } from "../packages/core/src/score-mixed-sequence.ts";

const examples = [
  {
    name: "20 tools of 900 tokens in 1M total context",
    measurement: { totalContext: 1_000_000 },
    tokens: 900,
    display: "14.5",
  },
  {
    name: "20 tools of 300 tokens in 200K total context",
    measurement: { totalContext: 200_000 },
    tokens: 300,
    display: "17.5",
  },
  {
    name: "20 tools of 900 tokens in 200K total context",
    measurement: { totalContext: 200_000 },
    tokens: 900,
    display: "32.5",
  },
  {
    name: "20 tools of 300 tokens in 32K free context",
    measurement: { freeContext: 32_000 },
    tokens: 300,
    display: "56.9",
  },
  {
    name: "20 tools of 900 tokens in 60K free context",
    measurement: { freeContext: 60_000 },
    tokens: 900,
    display: "85",
  },
];

const tool = (tokens, extra = {}) => ({
  kind: "tool",
  tokens,
  loaded: true,
  definitionInContext: true,
  ...extra,
});

function independentlySpecifiedSnapshot(example, stage) {
  const multiplier = 5;
  const tools = Array.from({ length: 20 }, (_, index) => {
    let tokens = example.tokens;
    let loaded = true;
    let inContext;
    let definitionInContext = true;
    if (stage >= 1 && index === 0)
      tokens +=
        example.tokens +
        (example.measurement.totalContext
          ? example.measurement.totalContext / 500
          : example.measurement.freeContext / 500);
    if (stage >= 1 && index === 19) {
      loaded = false;
      inContext = false;
    }
    if (stage >= 2 && index === 1) {
      loaded = false;
      inContext = true;
    }
    if (stage >= 3 && index === 1) inContext = false;
    return tool(tokens, { loaded, inContext, definitionInContext });
  });
  tools.push(
    tool(example.tokens * 2, {
      loaded: true,
      definitionInContext: stage >= 4,
    }),
  );

  return { ...example.measurement, multiplier, items: tools };
}

function assertExplanationMatches(explanation, expected, label) {
  assert.deepEqual(explanation.score, expected, `${label}: displayed score`);
  assert.equal(
    explanation.itemCountContribution,
    expected.itemCount / 2,
    `${label}: item-count contribution`,
  );
  assert.equal(explanation.tokensUsed, expected.tokensUsed, `${label}: tokens`);
  assert.equal(
    explanation.contextCapacity,
    expected.contextCapacity,
    `${label}: measured capacity`,
  );
  if (expected.contextCapacity === null || expected.contextCapacity === 0) {
    assert.equal(
      explanation.contextContribution,
      null,
      `${label}: context contribution`,
    );
  } else {
    assert.ok(
      Math.abs(
        explanation.contextContribution - (5 * expected.percentUsed) / 2,
      ) < 1e-12,
      `${label}: context contribution`,
    );
  }
  assert.equal(
    explanation.score.level,
    expected.level,
    `${label}: level follows displayed score`,
  );
}

test("mixed score replay matches independent component explanations at every step", async (t) => {
  for (const example of examples) {
    await t.test(example.name, () => {
      const growth =
        example.tokens +
        (example.measurement.totalContext ?? example.measurement.freeContext) /
          500;
      const initialItems = Array.from({ length: 20 }, (_, index) => ({
        key: `tool-${index}`,
        item: tool(example.tokens),
      }));
      initialItems.push({
        key: "hidden-tool",
        item: tool(example.tokens * 2, { definitionInContext: false }),
      });

      const replay = calculateLoadScoreMixedSequence({
        initial: { ...example.measurement, multiplier: 5 },
        items: initialItems,
        batches: [
          {
            changes: [{ key: "tool-0", item: tool(example.tokens + growth) }],
            clears: ["tool-19"],
          },
          { removals: ["tool-1"] },
          { clears: ["tool-1"] },
          {
            changes: [
              {
                key: "hidden-tool",
                item: tool(example.tokens * 2, { definitionInContext: true }),
              },
            ],
          },
        ],
      });

      assert.equal(replay.initial.display, example.display);
      const independentlySpecified = [0, 1, 2, 3, 4].map((stage) =>
        explainLoadScore(independentlySpecifiedSnapshot(example, stage)),
      );
      assert.deepEqual(replay.initial, independentlySpecified[0].score);
      for (let index = 0; index < replay.steps.length; index += 1) {
        assertExplanationMatches(
          independentlySpecified[index + 1],
          replay.steps[index].score,
          `${example.name}, step ${index + 1}`,
        );
      }

      // The first batch removes half a point of count contribution and adds
      // half a point of context contribution, leaving the displayed value fixed.
      assert.equal(replay.steps[0].score.display, replay.initial.display);
      assert.equal(
        independentlySpecified[1].itemCountContribution -
          independentlySpecified[0].itemCountContribution,
        -0.5,
      );
      assert.ok(
        Math.abs(
          independentlySpecified[1].contextContribution -
            independentlySpecified[0].contextContribution -
            0.5,
        ) < 1e-12,
      );
      assert.equal(
        replay.steps[1].score.itemCount,
        replay.steps[0].score.itemCount,
      );
      assert.equal(
        replay.steps[1].score.tokensUsed,
        replay.steps[0].score.tokensUsed,
      );
      assert.equal(
        replay.steps[2].score.itemCount,
        replay.steps[1].score.itemCount - 1,
      );
      assert.equal(
        replay.steps[2].score.tokensUsed,
        replay.steps[1].score.tokensUsed - example.tokens,
      );
      assert.equal(
        replay.steps[3].score.itemCount,
        replay.steps[2].score.itemCount + 1,
      );
      assert.equal(
        replay.steps[3].score.tokensUsed,
        replay.steps[2].score.tokensUsed + example.tokens * 2,
      );
    });
  }
});

test("explains unknown capacity and half-up display boundaries alongside replay", () => {
  const unknownInput = {
    multiplier: 2.25,
    items: [tool(20), tool(40, { definitionInContext: false })],
  };
  const unknown = explainLoadScore(unknownInput);
  assert.equal(unknown.score.display, "unknown");
  assert.equal(unknown.itemCountContribution, 0.5);
  assert.equal(unknown.contextContribution, null);

  const scaled = explainLoadScore({
    totalContext: 1_000,
    multiplier: 2.25,
    items: [tool(100), tool(50)],
  });
  assert.equal(scaled.score.display, "17.9");
  assert.equal(scaled.itemCountContribution, 1);
  assert.equal(scaled.contextContribution, 16.875);

  const tieItems = [tool(9_764)];
  const tieReplay = calculateLoadScoreMixedSequence({
    initial: { totalContext: 100_000, multiplier: 5 },
    items: [{ key: "base", item: tieItems[0] }],
    batches: [{ additions: [{ key: "tie", item: tool(16) }] }],
  });
  const tieExplanation = explainLoadScore({
    totalContext: 100_000,
    multiplier: 5,
    items: [tool(9_764), tool(16)],
  });
  assert.equal(tieReplay.steps[0].score.display, "25.5");
  assert.deepEqual(tieReplay.steps[0].score, tieExplanation.score);
  assert.equal(tieExplanation.score.level, "warning");
  assert.equal(tieExplanation.itemCountContribution, 1);
  assert.equal(tieExplanation.contextContribution, 24.45);
  assert.equal(tieExplanation.score.rawScore, 25.45);
});

test("keeps measured resident capacity fixed while the resident item grows", () => {
  const replay = calculateLoadScoreMixedSequence({
    initial: { freeContext: 60_000 },
    items: [{ key: "resident", item: tool(500, { resident: true }) }],
    batches: [{ changes: [{ key: "resident", item: tool(900) }] }],
  });
  const explanation = explainLoadScore({
    freeContext: 60_000,
    items: [tool(900, { resident: true, residentTokens: 500 })],
  });
  assert.equal(replay.initial.contextCapacity, 60_500);
  assert.equal(replay.steps[0].score.contextCapacity, 60_500);
  assert.deepEqual(replay.steps[0].score, explanation.score);
  assert.equal(explanation.tokensUsed, 900);
});
