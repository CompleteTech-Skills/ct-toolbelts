import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScoreSequence } from "../packages/core/src/score-load-sequence.ts";
import { breakdownLoadScore } from "../packages/core/src/score-marginal-item-cost.ts";

const tool = (tokens, extra = {}) => ({
  kind: "tool",
  tokens,
  loaded: true,
  definitionInContext: true,
  ...extra,
});

function assertBreakdownAtEveryPrefix(input, sequence) {
  assert.deepEqual(sequence.initial, breakdownLoadScore(input.initial).score);

  const positionsFor = (items) => [
    ...items.flatMap((item, position) =>
      item.inContext === false ||
      (!item.loaded && !item.resident && !item.inContext) ||
      (item.kind === "tool" && item.definitionInContext === false)
        ? []
        : [position],
    ),
    ...(input.initial.residentCount > 0 ? [null] : []),
  ];
  const prefix = [...input.initial.items];
  assert.deepEqual(
    breakdownLoadScore(input.initial).rows.map((row) => row.position),
    positionsFor(prefix),
  );
  for (const [index, group] of input.groups.entries()) {
    prefix.push(...group.map((item) => ({ ...item, resident: false })));
    const breakdown = breakdownLoadScore({ ...input.initial, items: prefix });
    assert.deepEqual(sequence.steps[index].score, breakdown.score);
    assert.deepEqual(
      breakdown.rows.map((row) => row.position),
      positionsFor(prefix),
    );
  }
}

test("matches breakdowns for every unequal batch prefix of the five examples", () => {
  const examples = [
    { context: { totalContext: 1_000_000 }, tokens: 900, display: "14.5" },
    { context: { totalContext: 200_000 }, tokens: 300, display: "17.5" },
    { context: { totalContext: 200_000 }, tokens: 900, display: "32.5" },
    { context: { freeContext: 32_000 }, tokens: 300, display: "56.9" },
    { context: { freeContext: 60_000 }, tokens: 900, display: "85" },
  ];

  for (const example of examples) {
    const input = {
      initial: { items: [], ...example.context },
      groups: [
        Array.from({ length: 3 }, () => tool(example.tokens)),
        Array.from({ length: 6 }, () => tool(example.tokens)),
        Array.from({ length: 11 }, () => tool(example.tokens)),
      ],
    };
    const sequence = calculateLoadScoreSequence(input);

    assert.equal(sequence.steps.at(-1).score.display, example.display);
    assertBreakdownAtEveryPrefix(input, sequence);
  }
});

test("uses measured free space plus resident tokens and accounts for retained text", () => {
  const input = {
    initial: {
      items: [
        tool(400, {
          resident: true,
          residentTokens: 250,
          loaded: false,
          inContext: true,
        }),
        { kind: "skill", tokens: 300, loaded: false, inContext: true },
        tool(900, { resident: true, residentTokens: 600 }),
        tool(800, { loaded: false, inContext: false }),
        tool(700, { definitionInContext: false }),
      ],
      freeContext: 1_000,
      residentCount: 2,
      residentTokens: 500,
    },
    groups: [[tool(200)], [tool(350), tool(450)]],
  };
  const sequence = calculateLoadScoreSequence(input);

  assert.equal(sequence.initial.contextCapacity, 2_350);
  assert.deepEqual(
    breakdownLoadScore(input.initial).rows.map((row) => row.position),
    [0, 1, 2, null],
  );
  assert.equal(
    breakdownLoadScore(input.initial).rows.at(-1).itemCountContribution,
    1,
  );
  assertBreakdownAtEveryPrefix(input, sequence);
});

test("keeps unknown context unknown while explaining visible rows", () => {
  const input = {
    initial: {
      items: [
        { kind: "skill", tokens: 120, loaded: false, inContext: true },
        tool(80, { definitionInContext: false }),
      ],
    },
    groups: [[tool(200)], [tool(300)]],
  };
  const sequence = calculateLoadScoreSequence(input);

  assert.equal(sequence.initial.display, "unknown");
  assert.equal(sequence.initial.itemCount, 1);
  assert.ok(sequence.steps.every(({ score }) => score.display === "unknown"));
  assert.deepEqual(sequence.firstReached, {
    warning: null,
    slowDown: null,
    strongWarning: null,
  });
  assert.deepEqual(
    breakdownLoadScore(input.initial).rows.map((row) => row.position),
    [0],
  );
  assert.equal(
    breakdownLoadScore(input.initial).rows[0].totalContribution,
    null,
  );
  assertBreakdownAtEveryPrefix(input, sequence);
});

test("keeps the aggregate score authoritative at a half-up warning boundary", () => {
  const input = {
    initial: { items: [], totalContext: 100_000, multiplier: 5 },
    groups: [[tool(4_784)], [tool(4_784)]],
  };
  const sequence = calculateLoadScoreSequence(input);
  const breakdown = breakdownLoadScore({
    ...input.initial,
    items: input.groups.flat(),
  });

  assert.ok(Math.abs(sequence.steps.at(-1).score.rawScore - 24.92) < 1e-12);
  assert.equal(sequence.steps.at(-1).score.display, "24.9");
  assert.equal(sequence.steps.at(-1).score.level, "good");
  assert.equal(
    breakdown.rows.reduce(
      (sum, row) => sum + Math.round(row.totalContribution * 10) / 10,
      0,
    ),
    25,
  );
  assert.equal(sequence.firstReached.warning, null);
  assertBreakdownAtEveryPrefix(input, sequence);
});

test("matches breakdown contributions with nondefault multipliers", () => {
  for (const multiplier of [2.25, 10]) {
    const input = {
      initial: {
        items: [tool(125, { resident: true })],
        freeContext: 2_000,
        multiplier,
      },
      groups: [[tool(275)], [tool(525), tool(725)]],
    };
    const sequence = calculateLoadScoreSequence(input);
    assertBreakdownAtEveryPrefix(input, sequence);
  }
});
