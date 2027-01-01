import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateRecurringMixedBatchCapacities } from "../packages/core/src/score-recurring-mixed-batches.ts";

const tool = (tokens, extra = {}) => ({
  kind: "tool",
  tokens,
  loaded: true,
  ...extra,
});
const skill = (tokens, extra = {}) => ({
  kind: "skill",
  tokens,
  loaded: true,
  ...extra,
});
const batch = [tool(300), skill(500)];

const examples = [
  {
    initial: {
      items: Array.from({ length: 20 }, () => tool(900)),
      totalContext: 1_000_000,
    },
    expected: "14.5",
  },
  {
    initial: {
      items: Array.from({ length: 20 }, () => tool(300)),
      totalContext: 200_000,
    },
    expected: "17.5",
  },
  {
    initial: {
      items: Array.from({ length: 20 }, () => tool(900)),
      totalContext: 200_000,
    },
    expected: "32.5",
  },
  {
    initial: {
      items: Array.from({ length: 20 }, () => tool(300)),
      freeContext: 32_000,
    },
    expected: "56.9",
  },
  {
    initial: {
      items: Array.from({ length: 20 }, () => tool(900)),
      freeContext: 60_000,
    },
    expected: "85",
  },
];

test("finds direct-expansion boundaries for the five documented starting examples", () => {
  for (const { initial, expected } of examples) {
    assert.equal(calculateLoadScore(initial).display, expected);
    const results = calculateRecurringMixedBatchCapacities(initial, batch);
    assert.deepEqual(
      results.map(({ threshold }) => threshold),
      [25, 50, 75],
    );
    for (const result of results) {
      const baseline = calculateLoadScore(initial);
      if (Number(baseline.display) >= result.threshold) {
        assert.equal(result.status, "already-reached");
        assert.deepEqual(result.firstCrossingScore, baseline);
        continue;
      }
      let fitting = 0;
      while (
        Number(scoreAt(initial, batch, fitting + 1).display) < result.threshold
      )
        fitting++;
      assert.equal(result.status, "possible");
      assert.equal(result.repetitions, fitting);
      assert.deepEqual(
        result.lastFittingScore,
        scoreAt(initial, batch, fitting),
      );
      assert.deepEqual(
        result.firstCrossingScore,
        scoreAt(initial, batch, fitting + 1),
      );
    }
  }
});

test("uses displayed half-up ties and reports zero complete batches fitting", () => {
  const initial = {
    items: Array.from({ length: 20 }, () => tool(29.9)),
    totalContext: 10_000,
  };
  const results = calculateRecurringMixedBatchCapacities(initial, [skill(1)]);
  assert.equal(calculateLoadScore(initial).display, "25");
  assert.equal(results[0].status, "already-reached");

  const tieCrossing = calculateRecurringMixedBatchCapacities(
    {
      items: Array.from({ length: 40 }, () => tool(4.45)),
      totalContext: 10_000,
    },
    [skill(0)],
  )[0];
  assert.equal(tieCrossing.lastFittingScore.display, "24.5");
  assert.equal(tieCrossing.firstCrossingScore.display, "25");
  assert.equal(tieCrossing.repetitions, 0);

  const zeroFit = calculateRecurringMixedBatchCapacities(
    { items: [], totalContext: 100 },
    [skill(60)],
  )[0];
  assert.equal(zeroFit.status, "possible");
  assert.equal(zeroFit.repetitions, 0);
  assert.equal(zeroFit.lastFittingScore.display, "0");
  assert.ok(Number(zeroFit.firstCrossingScore.display) >= 25);
});

test("keeps unknown space distinct from an already reached count threshold", () => {
  const unknown = calculateRecurringMixedBatchCapacities(
    { items: [tool(100)] },
    batch,
  );
  assert.ok(unknown.every((row) => row.status === "unknown"));
  const reached = calculateRecurringMixedBatchCapacities(
    { items: Array.from({ length: 50 }, () => tool(0)) },
    batch,
  );
  assert.equal(reached[0].status, "already-reached");
  assert.equal(reached[0].firstCrossingScore, null);
});

test("supports custom multipliers, partially visible batches, and fixed mid-session capacity", () => {
  const initial = {
    items: [
      { ...tool(80), resident: true, residentTokens: 240 },
      skill(100, { inContext: true }),
    ],
    freeContext: 900,
    multiplier: 2.5,
  };
  const mixed = [
    tool(125, { definitionInContext: true }),
    tool(900, { definitionInContext: false }),
    skill(50),
  ];
  const results = calculateRecurringMixedBatchCapacities(initial, mixed);
  assert.equal(calculateLoadScore(initial).contextCapacity, 1_140);
  for (const row of results) {
    if (row.status !== "possible") continue;
    const last = scoreAt(initial, mixed, row.repetitions);
    const next = scoreAt(initial, mixed, row.repetitions + 1);
    assert.deepEqual(row.lastFittingScore, last);
    assert.deepEqual(row.firstCrossingScore, next);
    assert.equal(last.contextCapacity, 1_140);
    assert.ok(Number(last.display) < row.threshold);
    assert.ok(Number(next.display) >= row.threshold);
  }
  assert.equal(mixed[1].definitionInContext, false);
});

test("marks a batch with no counted items as having no effect", () => {
  const rows = calculateRecurringMixedBatchCapacities(
    { items: [skill(10)], totalContext: 10_000 },
    [tool(900, { definitionInContext: false })],
  );
  assert.ok(rows.every((row) => row.status === "no-effect"));
  assert.ok(rows.every((row) => row.lastFittingScore.display === "0.8"));
});

function scoreAt(initial, items, repetitions) {
  return calculateLoadScore({
    ...initial,
    items: [
      ...initial.items,
      ...Array.from({ length: repetitions }, () => items).flat(),
    ],
  });
}
