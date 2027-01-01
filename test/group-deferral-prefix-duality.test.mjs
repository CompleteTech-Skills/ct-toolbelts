import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateScoreGroupOrderBounds } from "../packages/core/src/score-group-order-bounds.ts";
import { calculateWholeGroupDeferrals } from "../packages/core/src/score-whole-group-deferrals.ts";

const skill = (tokens, extra = {}) => ({
  kind: "skill",
  tokens,
  loaded: true,
  ...extra,
});

const tool = (tokens, extra = {}) => ({
  kind: "tool",
  tokens,
  loaded: true,
  ...extra,
});

function replayPrefix(initial, groups, ids, length) {
  const included = new Set(ids.slice(0, length));
  return calculateLoadScore({
    ...initial,
    items: [
      ...initial.items,
      ...groups
        .filter(({ id }) => included.has(id))
        .flatMap(({ items }) =>
          items.map((item) => ({ ...item, resident: false })),
        ),
    ],
  });
}

function replayDeferred(input, group, groups, deferredIds) {
  const deferred = new Set(deferredIds);
  const indexes = new Set(
    groups
      .filter(({ id }) => deferred.has(id))
      .flatMap(({ itemIndexes }) => itemIndexes),
  );
  return calculateLoadScore({
    ...input,
    items: input.items.map((item, index) =>
      indexes.has(index) ? { ...item, loaded: false } : item,
    ),
  });
}

function fullInput(initial, groups) {
  return {
    ...initial,
    items: [...initial.items, ...groups.flatMap(({ items }) => items)],
  };
}

test("latest first-warning prefixes and minimum whole-group deferrals agree", () => {
  const examples = [
    {
      initial: { items: [], totalContext: 1_000_000 },
      tokens: 900,
      display: "14.5",
    },
    {
      initial: { items: [], totalContext: 200_000 },
      tokens: 300,
      display: "17.5",
    },
    {
      initial: { items: [], totalContext: 200_000 },
      tokens: 900,
      display: "32.5",
    },
    {
      initial: { items: [], totalContext: 32_000 },
      tokens: 300,
      display: "56.9",
    },
    { initial: { items: [], freeContext: 60_000 }, tokens: 900, display: "85" },
  ];

  for (const example of examples) {
    const groups = Array.from({ length: 20 }, (_, index) => ({
      id: `g${String(index).padStart(2, "0")}`,
      items: [tool(example.tokens)],
    }));
    const additions = groups.map(({ id, items }) => ({
      id,
      itemIndexes: [groups.indexOf(groups.find((group) => group.id === id))],
    }));
    const input = fullInput(example.initial, groups);
    assert.equal(calculateLoadScore(input).display, example.display);

    const bounds = calculateScoreGroupOrderBounds(example.initial, groups);
    for (const bound of bounds) {
      const result = calculateWholeGroupDeferrals(
        input,
        bound.threshold,
        additions,
      );
      if (bound.status === "impossible") {
        assert.equal(result.status, "target-met");
        assert.equal(result.projectedScore, example.display);
        continue;
      }
      assert.equal(bound.status, "possible");
      const k = bound.latest.prefixLength;
      const at = replayPrefix(example.initial, groups, bound.latest.order, k);
      const before = replayPrefix(
        example.initial,
        groups,
        bound.latest.order,
        k - 1,
      );
      assert.ok(Number(at.display) >= bound.threshold);
      assert.ok(Number(before.display) < bound.threshold);
      assert.equal(result.status, "possible");
      assert.equal(result.count, groups.length - k + 1);
      const deferredReplay = replayDeferred(
        input,
        groups,
        additions,
        result.groupIds,
      );
      const oneFewerDeferred = replayDeferred(
        input,
        groups,
        additions,
        result.groupIds.slice(0, result.count - 1),
      );
      assert.equal(deferredReplay.display, result.projectedScore);
      assert.ok(Number(deferredReplay.display) < bound.threshold);
      assert.ok(Number(oneFewerDeferred.display) >= bound.threshold);
    }
  }
});

test("handles unequal groups, invisible definitions, tied contributions, and half-up crossings", () => {
  const initial = {
    totalContext: 1_000,
    items: [
      tool(800, { loaded: false, definitionInContext: false }),
      skill(60),
    ],
  };
  const groups = [
    { id: "wide", items: [skill(18), tool(2)] },
    { id: "tie-a", items: [tool(10)] },
    { id: "tie-b", items: [skill(10)] },
    { id: "hidden", items: [tool(900, { definitionInContext: false })] },
    { id: "small", items: [skill(1)] },
  ];
  const additions = groups.map((group, groupIndex) => ({
    id: group.id,
    itemIndexes: group.items.map(
      (_, itemIndex) =>
        initial.items.length +
        groups
          .slice(0, groupIndex)
          .reduce((total, previous) => total + previous.items.length, 0) +
        itemIndex,
    ),
  }));
  const input = fullInput(initial, groups);
  const bounds = calculateScoreGroupOrderBounds(initial, groups);
  assert.ok(
    bounds.some(
      (bound) => bound.status === "possible" && bound.latest.prefixLength > 0,
    ),
  );
  for (const bound of bounds) {
    if (bound.status !== "possible" || bound.latest.prefixLength === 0)
      continue;
    const k = bound.latest.prefixLength;
    assert.ok(
      Number(replayPrefix(initial, groups, bound.latest.order, k).display) >=
        bound.threshold,
    );
    assert.ok(
      Number(replayPrefix(initial, groups, bound.latest.order, k - 1).display) <
        bound.threshold,
    );
    const result = calculateWholeGroupDeferrals(
      input,
      bound.threshold,
      additions,
    );
    assert.equal(result.status, "possible");
    assert.equal(result.count, groups.length - k + 1);
    assert.ok(
      Number(
        replayDeferred(input, groups, additions, result.groupIds).display,
      ) < bound.threshold,
    );
    assert.ok(
      Number(
        replayDeferred(
          input,
          groups,
          additions,
          result.groupIds.slice(0, result.count - 1),
        ).display,
      ) >= bound.threshold,
    );
  }

  const tiedInput = {
    totalContext: 1_000,
    items: [skill(80), tool(10), skill(10)],
  };
  const tied = calculateWholeGroupDeferrals(tiedInput, 25, [
    { id: "tie-b", itemIndexes: [1] },
    { id: "tie-a", itemIndexes: [2] },
  ]);
  assert.equal(tied.status, "possible");
  assert.equal(tied.count, 1);
  assert.deepEqual(tied.groupIds, ["tie-a"]);

  for (const [threshold, baseTokens] of [
    [25, 4 * 25 - 5.2],
    [50, 4 * 50 - 5.2],
    [75, 4 * 75 - 5.2],
  ]) {
    const boundaryInitial = { totalContext: 1_000, items: [skill(baseTokens)] };
    const boundaryGroups = [{ id: "edge", items: [tool(1)] }];
    const scored = replayPrefix(boundaryInitial, boundaryGroups, ["edge"], 1);
    assert.equal(scored.display, String(threshold));
    assert.equal(
      calculateScoreGroupOrderBounds(boundaryInitial, boundaryGroups)[
        threshold / 25 - 1
      ].latest.prefixLength,
      1,
    );
    const boundaryInput = fullInput(boundaryInitial, boundaryGroups);
    const released = calculateWholeGroupDeferrals(boundaryInput, threshold, [
      { id: "edge", itemIndexes: [1] },
    ]);
    assert.equal(released.status, "possible");
    assert.equal(released.count, 1);
    assert.ok(
      Number(
        replayDeferred(
          boundaryInput,
          boundaryGroups,
          [{ id: "edge", itemIndexes: [1] }],
          ["edge"],
        ).display,
      ) < threshold,
    );
  }
});

test("keeps already-over, never-crossing, and unknown-capacity outcomes distinct", () => {
  const alreadyOver = { totalContext: 1_000, items: [tool(300)] };
  const groups = [{ id: "extra", items: [tool(1)] }];
  const overBound = calculateScoreGroupOrderBounds(alreadyOver, groups)[0];
  assert.equal(overBound.latest.prefixLength, 0);
  const overInput = fullInput(alreadyOver, groups);
  assert.equal(calculateLoadScore(overInput).display, "76.3");
  assert.equal(
    calculateWholeGroupDeferrals(overInput, 25, [
      { id: "extra", itemIndexes: [1] },
    ]).status,
    "impossible",
  );

  const never = calculateScoreGroupOrderBounds(
    { totalContext: 1_000, items: [] },
    [{ id: "tiny", items: [tool(1)] }],
  );
  assert.equal(never[0].status, "impossible");
  const impossible = calculateWholeGroupDeferrals(
    { totalContext: 1_000, items: [tool(300)] },
    75,
    [],
  );
  assert.equal(impossible.status, "impossible");

  const unknown = calculateScoreGroupOrderBounds({ items: [] }, [
    { id: "tiny", items: [tool(1)] },
  ]);
  assert.ok(unknown.every(({ status }) => status === "unknown"));
  assert.equal(
    calculateWholeGroupDeferrals({ items: [tool(1)] }, 25, [
      { id: "only", itemIndexes: [0] },
    ]).status,
    "unknown",
  );
});
