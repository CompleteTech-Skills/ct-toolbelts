import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateLoadScoreSequence } from "../packages/core/src/score-load-sequence.ts";

const tool = (tokens, extra = {}) => ({
  kind: "tool",
  tokens,
  loaded: true,
  definitionInContext: true,
  ...extra,
});

test("reports the first warning step across the five examples and matches combined scores", () => {
  const cases = [
    {
      capacity: 1_000_000,
      tokens: 900,
      target: "14.5",
      reached: [null, null, null],
    },
    {
      capacity: 200_000,
      tokens: 300,
      target: "17.5",
      reached: [null, null, null],
    },
    {
      capacity: 200_000,
      tokens: 900,
      target: "32.5",
      reached: [2, null, null],
    },
    { capacity: 32_000, tokens: 300, target: "56.9", reached: [2, 2, null] },
    { freeContext: 60_000, tokens: 900, target: "85", reached: [1, 2, 2] },
  ];

  for (const example of cases) {
    const result = calculateLoadScoreSequence({
      initial: {
        items: [],
        totalContext: example.capacity,
        freeContext: example.freeContext,
      },
      groups: [
        Array.from({ length: 7 }, () => tool(example.tokens)),
        Array.from({ length: 13 }, () => tool(example.tokens)),
      ],
    });
    const combined = calculateLoadScore({
      items: Array.from({ length: 20 }, () => tool(example.tokens)),
      totalContext: example.capacity,
      freeContext: example.freeContext,
    });

    assert.equal(result.steps.at(-1).score.display, example.target);
    assert.deepEqual(result.steps.at(-1).score, combined);
    assert.deepEqual(
      [
        result.firstReached.warning,
        result.firstReached.slowDown,
        result.firstReached.strongWarning,
      ],
      example.reached,
    );
  }
});

test("retains initial text and measured residents while keeping additions in one step", () => {
  const resident = tool(900, {
    resident: true,
    loaded: false,
    inContext: true,
  });
  const result = calculateLoadScoreSequence({
    initial: { items: [resident], freeContext: 10_000 },
    groups: [[tool(500), tool(700)]],
  });

  assert.equal(result.initial.itemCount, 1);
  assert.equal(result.initial.tokensUsed, 900);
  assert.equal(result.steps.length, 1);
  assert.equal(result.steps[0].score.itemCount, 3);
  assert.equal(result.steps[0].score.tokensUsed, 2_100);
  assert.equal(result.steps[0].score.contextCapacity, 10_900);
  assert.deepEqual(
    result.steps[0].score,
    calculateLoadScore({
      items: [resident, tool(500), tool(700)],
      freeContext: 10_000,
    }),
  );
});

test("uses displayed half-up boundaries and records skipped levels at the same step", () => {
  const initial = { items: [tool(9_780)], totalContext: 100_000 };
  const result = calculateLoadScoreSequence({
    initial,
    groups: [[tool(16)], Array.from({ length: 100 }, () => tool(900))],
  });

  assert.equal(result.initial.display, "25");
  assert.equal(result.firstReached.warning, 0);
  assert.equal(result.firstReached.slowDown, 2);
  assert.equal(result.firstReached.strongWarning, 2);
  assert.equal(result.steps[0].score.display, "25.5");
});

test("preserves unknown capacity and applies the initial custom multiplier", () => {
  const unknown = calculateLoadScoreSequence({
    initial: { items: [] },
    groups: [[tool(900)], [tool(900)]],
  });
  assert.equal(unknown.initial.display, "unknown");
  assert.ok(unknown.steps.every(({ score }) => score.level === null));
  assert.deepEqual(unknown.firstReached, {
    warning: null,
    slowDown: null,
    strongWarning: null,
  });

  const custom = calculateLoadScoreSequence({
    initial: { items: [], totalContext: 10_000, multiplier: 10 },
    groups: [[tool(1_000)]],
  });
  assert.deepEqual(
    custom.steps[0].score,
    calculateLoadScore({
      items: [tool(1_000)],
      totalContext: 10_000,
      multiplier: 10,
    }),
  );
});

test("does not count a hidden tool definition until it is in context", () => {
  const result = calculateLoadScoreSequence({
    initial: { items: [], totalContext: 1_000 },
    groups: [[tool(100, { definitionInContext: false })], [tool(100)]],
  });

  assert.equal(result.steps[0].score.itemCount, 0);
  assert.equal(result.steps[0].score.tokensUsed, 0);
  assert.equal(result.steps[1].score.itemCount, 1);
  assert.equal(result.steps[1].score.tokensUsed, 100);
});
