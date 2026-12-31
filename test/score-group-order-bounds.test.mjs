import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateScoreGroupOrderBounds } from "../packages/core/src/score-group-order-bounds.ts";

const tool = (tokens, extra = {}) => ({
  kind: "tool",
  tokens,
  loaded: true,
  ...extra,
});

function permutations(values) {
  if (values.length < 2) return [values];
  return values.flatMap((value, index) =>
    permutations([...values.slice(0, index), ...values.slice(index + 1)]).map(
      (tail) => [value, ...tail],
    ),
  );
}

function firstPrefix(initial, groups, order, threshold) {
  for (let length = 0; length <= order.length; length += 1) {
    const items = order
      .slice(0, length)
      .flatMap((id) => groups.find((group) => group.id === id).items);
    const score = calculateLoadScore({
      ...initial,
      items: [...initial.items, ...items],
    });
    if (Number(score.display) >= threshold) return length;
  }
  return null;
}

test("bounds every warning prefix against exhaustive small group permutations", () => {
  const initial = { items: [], totalContext: 1_000 };
  const groups = [
    { id: "c", items: [tool(160)] },
    { id: "a", items: [tool(70), tool(30)] },
    { id: "b", items: [tool(120)] },
    { id: "d", items: [tool(5)] },
  ];
  const bounds = calculateScoreGroupOrderBounds(initial, groups);
  for (const bound of bounds) {
    const outcomes = permutations(groups.map(({ id }) => id))
      .map((order) => ({
        order,
        prefix: firstPrefix(initial, groups, order, bound.threshold),
      }))
      .filter(({ prefix }) => prefix !== null);
    if (!outcomes.length) {
      assert.equal(bound.status, "impossible");
      continue;
    }
    const earliest = Math.min(...outcomes.map(({ prefix }) => prefix));
    const latest = Math.max(...outcomes.map(({ prefix }) => prefix));
    assert.equal(bound.earliest.prefixLength, earliest);
    assert.equal(bound.latest.prefixLength, latest);
    assert.equal(
      firstPrefix(initial, groups, bound.earliest.order, bound.threshold),
      earliest,
    );
    assert.equal(
      firstPrefix(initial, groups, bound.latest.order, bound.threshold),
      latest,
    );
  }
});

test("uses the five documented initial scores without moving the measurement", () => {
  const cases = [
    [900, 1_000_000, "14.5"],
    [300, 200_000, "17.5"],
    [900, 200_000, "32.5"],
    [300, 32_000, "56.9"],
    [900, 60_000, "85"],
  ];
  for (const [tokens, capacity, display] of cases) {
    const initial = { items: [], totalContext: capacity };
    const groups = Array.from({ length: 20 }, (_, index) => ({
      id: `g${String(index).padStart(2, "0")}`,
      items: [tool(tokens)],
    }));
    assert.equal(calculateLoadScore(initial).display, "0");
    const bounds = calculateScoreGroupOrderBounds(initial, groups);
    assert.equal(
      calculateLoadScore({
        ...initial,
        items: groups.flatMap((group) => group.items),
      }).display,
      display,
    );
    assert.deepEqual(
      bounds.map(({ threshold }) => threshold),
      [25, 50, 75],
    );
    for (const bound of bounds) {
      let expected = null;
      for (let prefix = 0; prefix <= groups.length; prefix += 1) {
        const score = calculateLoadScore({
          ...initial,
          items: groups.slice(0, prefix).flatMap((group) => group.items),
        });
        if (Number(score.display) >= bound.threshold) {
          expected = prefix;
          break;
        }
      }
      assert.equal(bound.status, expected === null ? "impossible" : "possible");
      assert.equal(bound.earliest?.prefixLength ?? null, expected);
      assert.equal(bound.latest?.prefixLength ?? null, expected);
    }
  }
});

test("keeps resident and retained baseline text and ignores hidden tool definitions", () => {
  const initial = {
    items: [
      { kind: "skill", tokens: 200, loaded: false, inContext: true },
      { kind: "tool", tokens: 500, loaded: true, definitionInContext: false },
    ],
    freeContext: 800,
  };
  const groups = [{ id: "visible", items: [tool(100)] }];
  const result = calculateScoreGroupOrderBounds(initial, groups);
  const replay = calculateLoadScore({
    ...initial,
    items: [...initial.items, ...groups[0].items],
  });
  assert.equal(replay.itemCount, 2);
  assert.equal(replay.tokensUsed, 300);
  assert.equal(result[0].status, "possible");
});

test("keeps group resident markers from changing the measured capacity", () => {
  const initial = { items: [], freeContext: 1_000 };
  const groups = [{ id: "resident", items: [tool(100, { resident: true })] }];
  const bounds = calculateScoreGroupOrderBounds(initial, groups);
  const prefixScore = calculateLoadScore({
    ...initial,
    items: [...initial.items, { ...groups[0].items[0], resident: false }],
  });
  assert.equal(prefixScore.contextCapacity, 1_000);
  assert.equal(prefixScore.display, "25.5");
  assert.equal(bounds[0].status, "possible");
  assert.equal(bounds[0].earliest.prefixLength, 1);
  assert.equal(bounds[0].latest.prefixLength, 1);
});

test("orders near-equal decimal contributions exactly", () => {
  const initial = { items: [], totalContext: 17 };
  const groups = [
    { id: "a", items: [tool(1.6626)] },
    { id: "z", items: [tool(1.6625999999999999)] },
  ];
  const bounds = calculateScoreGroupOrderBounds(initial, groups)[0];
  assert.equal(bounds.earliest.prefixLength, 1);
  assert.deepEqual(bounds.earliest.order, ["a", "z"]);
  assert.equal(bounds.latest.prefixLength, 2);
  assert.deepEqual(bounds.latest.order, ["z", "a"]);
});

test("handles zero multiplier and unknown capacity", () => {
  const groups = Array.from({ length: 160 }, (_, index) => ({
    id: `g${index}`,
    items: [tool(0)],
  }));
  const zero = calculateScoreGroupOrderBounds(
    { items: [], totalContext: 10_000, multiplier: 0 },
    groups,
  );
  assert.deepEqual(
    zero.map(({ earliest, latest }) => [
      earliest?.prefixLength,
      latest?.prefixLength,
    ]),
    [
      [50, 50],
      [100, 100],
      [150, 150],
    ],
  );
  const unknown = calculateScoreGroupOrderBounds({ items: [] }, groups);
  assert.ok(
    unknown.every(
      ({ status, earliest, latest }) =>
        status === "unknown" && earliest === null && latest === null,
    ),
  );
});
