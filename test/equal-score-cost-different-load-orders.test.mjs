import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateScoreGroupOrderBounds } from "../packages/core/src/score-group-order-bounds.ts";
import { calculateScoreExpansionOrderRisk } from "../packages/core/src/score-expansion-order-risk.ts";

const levels = ["good", "warning", "slow-down", "strong-warning"];

function permutations(values) {
  if (values.length < 2) return [values];
  return values.flatMap((value, index) =>
    permutations([...values.slice(0, index), ...values.slice(index + 1)]).map(
      (tail) => [value, ...tail],
    ),
  );
}

function scoreAfterGroups(input, groups, order, length) {
  return calculateLoadScore({
    ...input,
    items: [
      ...input.items,
      ...order
        .slice(0, length)
        .flatMap((id) => groups.find((group) => group.id === id).items),
    ],
  });
}

function scoreAfterExpansions(input, order, length) {
  const items = input.items.map((item) => ({ ...item }));
  for (const expansion of order.slice(0, length)) {
    items[expansion.itemIndex].tokens += expansion.additionalTokens;
  }
  return calculateLoadScore({ ...input, items });
}

function firstDisplayedCrossing(scoreAt, order, threshold) {
  for (let length = 0; length <= order.length; length += 1) {
    if (Number(scoreAt(order, length).display) >= threshold) return length;
  }
  return null;
}

function firstLevelCrossing(scoreAt, order, target) {
  const targetRank = levels.indexOf(target);
  for (let length = 1; length <= order.length; length += 1) {
    const score = scoreAt(order, length);
    if (score.level !== null && levels.indexOf(score.level) >= targetRank) {
      return { step: length, score };
    }
  }
  return null;
}

function checkPossibleBound({ input, groups, expansions, threshold, level }) {
  const groupResult = calculateScoreGroupOrderBounds(input, groups).find(
    (bound) => bound.threshold === threshold,
  );
  const expansionBound = calculateScoreExpansionOrderRisk(
    input,
    expansions,
  ).levels.find((bound) => bound.level === level);
  const groupOrders = permutations(groups.map(({ id }) => id));
  const expansionOrders = permutations(expansions);
  const groupCrossings = groupOrders.map((order) => ({
    order,
    crossing: firstDisplayedCrossing(
      (candidate, length) => scoreAfterGroups(input, groups, candidate, length),
      order,
      threshold,
    ),
  }));
  const expansionCrossings = expansionOrders.map((order) => ({
    order,
    crossing: firstLevelCrossing(
      (candidate, length) => scoreAfterExpansions(input, candidate, length),
      order,
      level,
    ),
  }));
  const groupSteps = groupCrossings
    .map(({ crossing }) => crossing)
    .filter((step) => step !== null);
  const expansionSteps = expansionCrossings
    .map(({ crossing }) => crossing?.step ?? null)
    .filter((step) => step !== null);
  const earliest = Math.min(...groupSteps);
  const latest = Math.max(...groupSteps);

  assert.equal(groupResult.status, "possible");
  assert.equal(expansionBound.status, "possible");
  assert.equal(groupResult.earliest.prefixLength, earliest);
  assert.equal(groupResult.latest.prefixLength, latest);
  assert.equal(expansionBound.earliest.step, Math.min(...expansionSteps));
  assert.equal(expansionBound.latest.step, Math.max(...expansionSteps));
  assert.equal(Math.min(...groupSteps), Math.min(...expansionSteps));
  assert.equal(Math.max(...groupSteps), Math.max(...expansionSteps));

  for (const witness of [groupResult.earliest, groupResult.latest]) {
    assert.equal(
      firstDisplayedCrossing(
        (order, length) => scoreAfterGroups(input, groups, order, length),
        witness.order,
        threshold,
      ),
      witness.prefixLength,
    );
  }
  for (const witness of [expansionBound.earliest, expansionBound.latest]) {
    const replay = firstLevelCrossing(
      (order, length) => scoreAfterExpansions(input, order, length),
      witness.order,
      level,
    );
    assert.equal(replay.step, witness.step);
    assert.deepEqual(replay.score, witness.score);
  }

  const groupScore = scoreAfterGroups(
    input,
    groups,
    groupResult.earliest.order,
    groupResult.earliest.prefixLength,
  );
  const expansionScore = scoreAfterExpansions(
    input,
    expansionBound.earliest.order,
    expansionBound.earliest.step,
  );
  assert.equal(groupScore.display, expansionScore.display);
  assert.equal(
    groupScore.itemCount,
    expansionScore.itemCount + groupResult.earliest.prefixLength,
  );
}

test("equal raw-score costs have matching exhaustive displayed crossings", () => {
  const fixtures = [
    {
      name: "tied additions just below the half-up warning edge",
      input: {
        totalContext: 1_000,
        items: Array.from({ length: 3 }, (_, index) => ({
          kind: "skill",
          tokens: index === 0 ? 91.8 : 0,
          loaded: true,
        })),
      },
      threshold: 25,
      level: "warning",
    },
    {
      name: "resident capacity at the half-up warning edge",
      input: {
        freeContext: 960,
        items: [
          { kind: "skill", tokens: 40, loaded: true, resident: true },
          { kind: "skill", tokens: 16.6, loaded: true },
          { kind: "skill", tokens: 16.6, loaded: true },
          { kind: "skill", tokens: 16.6, loaded: true },
        ],
      },
      threshold: 25,
      level: "warning",
    },
  ];

  for (const fixture of fixtures) {
    const groups = ["a", "b", "c"].map((id) => ({
      id,
      items: [{ kind: "tool", tokens: 0, loaded: true }],
    }));
    const expansionIndices =
      fixture.input.items.length === 4 ? [1, 2, 3] : [0, 1, 2];
    const expansions = expansionIndices.map((itemIndex) => ({
      itemIndex,
      additionalTokens: 2,
    }));
    // At multiplier five and capacity 1,000, +1 item and +2 tokens each add 0.5.
    for (const expansion of expansions) {
      const before = calculateLoadScore(fixture.input).rawScore;
      const after = calculateLoadScore({
        ...fixture.input,
        items: fixture.input.items.map((item, index) =>
          index === expansion.itemIndex
            ? { ...item, tokens: item.tokens + expansion.additionalTokens }
            : item,
        ),
      }).rawScore;
      assert.ok(Math.abs(after - before - 0.5) < 1e-12, fixture.name);
    }
    checkPossibleBound({ ...fixture, groups, expansions });
  }
});

test("unknown capacity stays unknown and equal-cost paths keep distinct item counts", () => {
  const input = {
    items: Array.from({ length: 3 }, () => ({
      kind: "skill",
      tokens: 0,
      loaded: true,
    })),
  };
  const groups = ["a", "b", "c"].map((id) => ({
    id,
    items: [{ kind: "tool", tokens: 0, loaded: true }],
  }));
  const expansions = input.items.map((_, itemIndex) => ({
    itemIndex,
    additionalTokens: 2,
  }));
  assert.ok(
    calculateScoreGroupOrderBounds(input, groups).every(
      ({ status, earliest, latest }) =>
        status === "unknown" && earliest === null && latest === null,
    ),
  );
  assert.ok(
    calculateScoreExpansionOrderRisk(input, expansions).levels.every(
      ({ status, earliest, latest }) =>
        status === "unknown" && earliest === null && latest === null,
    ),
  );
  assert.equal(
    scoreAfterGroups(input, groups, ["a", "b", "c"], 3).itemCount,
    6,
  );
  assert.equal(scoreAfterExpansions(input, expansions, 3).itemCount, 3);
});
