import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateRemovalSubstitutes } from "../packages/core/src/score-removal-substitutes.ts";
import { calculateUnavoidableRemovals } from "../packages/core/src/score-unavoidable-removals.ts";

const tools = (sizes) =>
  sizes.map((tokens) => ({ kind: "tool", tokens, loaded: true }));

const scoreExamples = [
  {
    items: tools(Array(20).fill(900)),
    totalContext: 1_000_000,
    expected: "14.5",
  },
  {
    items: tools(Array(20).fill(300)),
    totalContext: 200_000,
    expected: "17.5",
  },
  {
    items: tools(Array(20).fill(900)),
    totalContext: 200_000,
    expected: "32.5",
  },
  { items: tools(Array(20).fill(300)), freeContext: 32_000, expected: "56.9" },
  { items: tools(Array(20).fill(900)), freeContext: 60_000, expected: "85" },
];

function scoreAfterRemoving(input, removed) {
  const removedSet = new Set(removed);
  return calculateLoadScore({
    ...input,
    items: input.items.map((item, index) =>
      removedSet.has(index) ? { ...item, loaded: false } : item,
    ),
  }).display;
}

function enumerateMinimumPlans(input, boundary, eligible) {
  let minimumCount = Infinity;
  const plans = [];
  for (let mask = 0; mask < 2 ** eligible.length; mask += 1) {
    const plan = eligible.filter((_, bit) => (mask & (1 << bit)) !== 0);
    if (Number(scoreAfterRemoving(input, plan)) >= boundary) continue;
    if (plan.length < minimumCount) {
      minimumCount = plan.length;
      plans.length = 0;
    }
    if (plan.length === minimumCount) plans.push(plan);
  }
  return Number.isFinite(minimumCount) ? { minimumCount, plans } : null;
}

function planKey(plan) {
  return [...plan].sort((a, b) => a - b).join(",");
}

function edgeGraph(input, boundary, eligible, plans) {
  const keys = new Set(plans.map(planKey));
  const graph = new Map(plans.map((plan) => [planKey(plan), new Set()]));
  for (const plan of plans) {
    const result = calculateRemovalSubstitutes(input, boundary, eligible, plan);
    assert.equal(result.status, "possible");
    assert.equal(result.minimumCount, plan.length);
    for (const { removedIndex, replacementIndexes } of result.substitutes) {
      for (const replacementIndex of replacementIndexes) {
        const next = plan.map((index) =>
          index === removedIndex ? replacementIndex : index,
        );
        const nextKey = planKey(next);
        assert.ok(
          keys.has(nextKey),
          `substitution lands on valid plan ${nextKey}`,
        );
        graph.get(planKey(plan)).add(nextKey);
      }
    }
  }
  return graph;
}

function reachableFrom(graph, start) {
  const reached = new Set([start]);
  const pending = [start];
  while (pending.length > 0) {
    for (const next of graph.get(pending.pop())) {
      if (!reached.has(next)) {
        reached.add(next);
        pending.push(next);
      }
    }
  }
  return reached;
}

test("documented score examples remain the score controls", () => {
  for (const example of scoreExamples) {
    assert.equal(calculateLoadScore(example).display, example.expected);
  }
});

test("single substitutions reach every minimum removal plan in small uneven, tied, and zero-size loads", async (t) => {
  const cases = [
    { name: "uneven sizes", sizes: [10, 8, 6, 4, 3, 1], boundary: 37 },
    {
      name: "ties across the boundary",
      sizes: [9, 7, 7, 5, 5, 2],
      boundary: 38,
    },
    { name: "zero and uneven sizes", sizes: [12, 0, 8, 0, 4, 2], boundary: 35 },
    { name: "tied and zero sizes", sizes: [6, 6, 3, 3, 0, 0], boundary: 32 },
  ];

  for (const example of cases) {
    await t.test(example.name, () => {
      const input = {
        items: tools(example.sizes),
        totalContext: 100,
        multiplier: 5,
      };
      const eligible = input.items.map((_, index) => index);
      const oracle = enumerateMinimumPlans(input, example.boundary, eligible);
      assert.ok(oracle, "at least one successful removal plan exists");

      const unavoidable = calculateUnavoidableRemovals(
        input,
        example.boundary,
        eligible,
      );
      assert.equal(unavoidable.status, "possible");
      assert.equal(unavoidable.count, oracle.minimumCount);
      assert.ok(
        oracle.plans.every((plan) => plan.length === unavoidable.count),
      );

      const graph = edgeGraph(input, example.boundary, eligible, oracle.plans);
      for (const [from, destinations] of graph) {
        for (const to of destinations) {
          assert.ok(
            graph.get(to)?.has(from),
            `edge ${from} -> ${to} has its reverse`,
          );
        }
      }

      const reached = reachableFrom(graph, planKey(oracle.plans[0]));
      assert.deepEqual([...reached].sort(), [...graph.keys()].sort());

      const union = new Set(oracle.plans.flat());
      const intersection = new Set(oracle.plans[0]);
      for (const plan of oracle.plans.slice(1)) {
        for (const index of [...intersection]) {
          if (!plan.includes(index)) intersection.delete(index);
        }
      }
      assert.deepEqual(
        unavoidable.requiredIndexes,
        eligible.filter((index) => intersection.has(index)),
      );
      assert.deepEqual(
        unavoidable.interchangeableIndexes,
        eligible.filter(
          (index) => union.has(index) && !intersection.has(index),
        ),
      );
      assert.deepEqual(
        unavoidable.excludedIndexes,
        eligible.filter((index) => !union.has(index)),
      );
    });
  }
});

test("a swap that lands on the displayed half-up boundary is not an edge", () => {
  const input = { items: tools([9_784, 9_700]), totalContext: 100_000 };
  const eligible = [0, 1];
  const boundary = 25;
  const plans = enumerateMinimumPlans(input, boundary, eligible);
  assert.deepEqual(plans, { minimumCount: 1, plans: [[0]] });
  assert.equal(scoreAfterRemoving(input, [1]), "25");

  const result = calculateRemovalSubstitutes(input, boundary, eligible, [0]);
  assert.equal(result.status, "possible");
  assert.deepEqual(result.substitutes, [
    { removedIndex: 0, replacementIndexes: [] },
  ]);
});

test("resident and new items each contribute once to removal plans", () => {
  const input = {
    items: [
      { ...tools([10_000])[0], resident: true },
      ...tools([9_784, 9_700]),
    ],
    freeContext: 90_000,
  };
  const score = calculateLoadScore(input);
  assert.equal(score.itemCount, 3);
  assert.equal(score.tokensUsed, 29_484);
  assert.equal(score.contextCapacity, 100_000);
  assert.equal(score.display, "75.2");
  const eligible = [1, 2];
  const plans = enumerateMinimumPlans(input, 51, eligible);
  assert.deepEqual(plans, { minimumCount: 1, plans: [[1], [2]] });
  assert.equal(scoreAfterRemoving(input, [1]), "50.3");
  assert.equal(scoreAfterRemoving(input, [2]), "50.5");
  const graph = edgeGraph(input, 51, eligible, plans.plans);
  assert.deepEqual([...graph.get("1")], ["2"]);
  assert.deepEqual([...graph.get("2")], ["1"]);
});
