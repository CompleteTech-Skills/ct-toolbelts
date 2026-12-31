import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateWholeGroupDeferrals } from "../packages/core/src/score-whole-group-deferrals.ts";

const tool = (tokens, extra = {}) => ({
  kind: "tool",
  tokens,
  loaded: true,
  ...extra,
});

function replay(input, groups, ids) {
  const removed = new Set(
    groups
      .filter(({ id }) => ids.includes(id))
      .flatMap(({ itemIndexes }) => itemIndexes),
  );
  return calculateLoadScore({
    ...input,
    items: input.items.map((item, index) =>
      removed.has(index) ? { ...item, loaded: false } : item,
    ),
  });
}

function brute(input, boundary, groups) {
  const baseline = calculateLoadScore(input);
  if (baseline.display === "unknown") return { status: "unknown", count: null };
  if (Number(baseline.display) < boundary)
    return { status: "target-met", count: 0 };
  let best = null;
  for (let mask = 1; mask < 1 << groups.length; mask += 1) {
    const selected = groups.filter((_, index) => mask & (1 << index));
    if (best && selected.length >= best.count) continue;
    const score = replay(
      input,
      groups,
      selected.map(({ id }) => id),
    );
    if (Number(score.display) < boundary)
      best = { status: "possible", count: selected.length };
  }
  return best ?? { status: "impossible", count: null };
}

test("the five documented load examples are handled as fixed baselines", () => {
  const examples = [
    { tokens: 900, capacity: 1_000_000, display: "14.5" },
    { tokens: 300, capacity: 200_000, display: "17.5" },
    { tokens: 900, capacity: 200_000, display: "32.5" },
    { tokens: 300, capacity: 32_000, display: "56.9" },
    { tokens: 900, capacity: 60_000, display: "85" },
  ];
  for (const example of examples) {
    const input = {
      items: Array.from({ length: 20 }, () => tool(example.tokens)),
      totalContext: example.capacity,
    };
    assert.equal(calculateLoadScore(input).display, example.display);
    assert.deepEqual(calculateWholeGroupDeferrals(input, 0, []), {
      status: "impossible",
      count: null,
      groupIds: [],
      projectedScore: example.display,
    });
    assert.equal(calculateLoadScore(input).display, example.display);
  }
});

test("uses displayed half-up equality and reports already below", () => {
  const input = { items: [tool(9_784)], totalContext: 100_000 };
  const groups = [{ id: "one", itemIndexes: [0] }];
  assert.deepEqual(calculateWholeGroupDeferrals(input, 25, groups), {
    status: "possible",
    count: 1,
    groupIds: ["one"],
    projectedScore: "0",
  });
  assert.deepEqual(calculateWholeGroupDeferrals(input, 25.1, groups), {
    status: "target-met",
    count: 0,
    groupIds: [],
    projectedScore: "25",
  });
});

test("ranks combined group contribution, with deterministic id ties and custom multipliers", () => {
  const input = {
    items: [tool(50), tool(0), tool(0), tool(0), tool(0)],
    totalContext: 100,
    multiplier: 0.01,
  };
  const groups = [
    { id: "z-single", itemIndexes: [0] },
    { id: "b-pair", itemIndexes: [1, 2] },
    { id: "a-pair", itemIndexes: [3, 4] },
  ];
  const result = calculateWholeGroupDeferrals(input, 2.8, groups);
  assert.equal(result.status, "possible");
  assert.equal(result.count, 1);
  assert.deepEqual(result.groupIds, ["a-pair"]);
  assert.equal(
    result.projectedScore,
    replay(input, groups, result.groupIds).display,
  );
});

test("keeps resident, retained and hidden-definition items in the baseline", () => {
  const input = {
    items: [
      tool(20),
      { kind: "skill", tokens: 10, loaded: false, inContext: true },
      tool(1_000, { definitionInContext: false }),
      tool(50, { resident: true }),
    ],
    freeContext: 100,
  };
  const groups = [
    { id: "eligible", itemIndexes: [0] },
    { id: "retained", itemIndexes: [1] },
    { id: "hidden", itemIndexes: [2] },
    { id: "resident", itemIndexes: [3] },
  ];
  const result = calculateWholeGroupDeferrals(input, 1, groups);
  assert.equal(result.status, "impossible");
  assert.deepEqual(result.groupIds, []);
  assert.equal(calculateLoadScore(input).contextCapacity, 150);
});

test("distinguishes unknown capacity and impossible targets", () => {
  assert.deepEqual(
    calculateWholeGroupDeferrals({ items: [tool(10)] }, 1, [
      { id: "x", itemIndexes: [0] },
    ]),
    {
      status: "unknown",
      count: null,
      groupIds: [],
      projectedScore: "unknown",
    },
  );
  const input = { items: [tool(0)], totalContext: 100, multiplier: 0 };
  assert.equal(
    calculateWholeGroupDeferrals(input, 0, [{ id: "x", itemIndexes: [0] }])
      .status,
    "impossible",
  );
});

test("exhaustively matches all small contiguous item partitions", async (t) => {
  const samples = [
    { tokens: [4, 1, 8, 2], capacity: 30, multiplier: 5 },
    { tokens: [0, 5, 3, 7, 1], capacity: 40, multiplier: 1.5 },
  ];
  for (const sample of samples) {
    // Every cut mask creates a disjoint partition of explicitly removable items.
    const items = sample.tokens.map((tokens) => tool(tokens));
    for (let cuts = 0; cuts < 1 << (items.length - 1); cuts += 1) {
      const groups = [];
      let start = 0;
      for (let index = 0; index < items.length - 1; index += 1) {
        if (cuts & (1 << index)) {
          groups.push({
            id: `g${groups.length}`,
            itemIndexes: items
              .slice(start, index + 1)
              .map((_, offset) => start + offset),
          });
          start = index + 1;
        }
      }
      groups.push({
        id: `g${groups.length}`,
        itemIndexes: items.slice(start).map((_, offset) => start + offset),
      });
      const input = {
        items,
        totalContext: sample.capacity,
        multiplier: sample.multiplier,
      };
      for (const boundary of [1, 10, 20, 40, 80]) {
        await t.test(
          `${sample.tokens.join(",")}; cuts ${cuts}; boundary ${boundary}`,
          () => {
            const actual = calculateWholeGroupDeferrals(
              input,
              boundary,
              groups,
            );
            const expected = brute(input, boundary, groups);
            assert.equal(actual.status, expected.status);
            assert.equal(actual.count, expected.count);
            if (actual.status === "possible") {
              assert.equal(actual.groupIds.length, actual.count);
              assert.equal(
                replay(input, groups, actual.groupIds).display,
                actual.projectedScore,
              );
              assert.ok(Number(actual.projectedScore) < boundary);
            }
          },
        );
      }
    }
  }
});
