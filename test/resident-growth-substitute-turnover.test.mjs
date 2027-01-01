import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateRemovalSubstitutes } from "../packages/core/src/score-removal-substitutes.ts";
import { calculateStagedSkillGrowth } from "../packages/core/src/score-staged-skill-growth.ts";

const capacity = 1_000;
const measured = [100, 100];
const tools = [110, 80, 50, 20];
const boundary = 100;
const reads = [
  { key: "resident-a", tokens: 101 },
  { key: "resident-b", tokens: 199 },
  { key: "resident-a", tokens: 150 },
  { key: "resident-b", tokens: 150 },
  { key: "resident-a", tokens: 150.1 },
  { key: "resident-b", tokens: 149.9 },
  { key: "resident-a", tokens: 199 },
];

function subsets(indexes, size, start = 0, prefix = [], result = []) {
  if (prefix.length === size) {
    result.push(prefix);
    return result;
  }
  for (let i = start; i <= indexes.length - (size - prefix.length); i += 1) {
    subsets(indexes, size, i + 1, [...prefix, indexes[i]], result);
  }
  return result;
}

function scoreWithRemoved(snapshot, removed) {
  const indexes = new Set(removed);
  return calculateLoadScore({
    ...snapshot,
    items: snapshot.items.map((item, index) =>
      indexes.has(index) ? { ...item, loaded: false } : item,
    ),
  });
}

function snapshotFor(currentResidents, summarized) {
  const residentItems = currentResidents.map((tokens, index) => ({
    kind: "skill",
    tokens,
    loaded: true,
    resident: true,
    residentTokens: measured[index],
    inContext: true,
  }));
  const items = [
    ...residentItems,
    ...tools.map((tokens) => ({ kind: "tool", tokens, loaded: true })),
  ];
  const snapshot = {
    items,
    freeContext: capacity - measured.reduce((a, b) => a + b, 0),
  };
  if (summarized) {
    snapshot.items = [items[0], ...items.slice(2)];
    snapshot.residentCount = 1;
    snapshot.residentTokens = measured[1];
  }
  return snapshot;
}

function verifyMinimumPlans(snapshot) {
  const eligible = snapshot.items
    .map((item, index) => (item.kind === "tool" ? index : -1))
    .filter((index) => index !== -1);
  const successfulAt = (removed) =>
    Number(scoreWithRemoved(snapshot, removed).display) < boundary;
  const minimumCount = Array.from(
    { length: eligible.length + 1 },
    (_, count) => count,
  ).find((count) => subsets(eligible, count).some(successfulAt));
  assert.notEqual(minimumCount, undefined);
  const plans = subsets(eligible, minimumCount).filter(successfulAt);
  assert.ok(plans.length > 0);

  for (const removed of plans) {
    const actual = calculateRemovalSubstitutes(
      snapshot,
      boundary,
      eligible,
      removed,
    );
    assert.equal(actual.status, "possible");
    assert.equal(actual.minimumCount, minimumCount);
    assert.ok(Number(actual.projectedScore) < boundary);
    assert.deepEqual(
      actual.substitutes,
      removed.map((removedIndex) => ({
        removedIndex,
        replacementIndexes: eligible.filter((candidate) => {
          if (removed.includes(candidate)) return false;
          const swapped = removed.map((index) =>
            index === removedIndex ? candidate : index,
          );
          return successfulAt(swapped);
        }),
      })),
    );
  }
  return {
    eligible,
    minimumCount,
    plans,
    substitutes: plans.map((removed) =>
      calculateRemovalSubstitutes(snapshot, boundary, eligible, removed),
    ),
  };
}

test("resident growth turns over substitutes within a fixed measured capacity", async (t) => {
  const initialResidents = [100, 200];
  const initialItems = [
    ...initialResidents.map((tokens, index) => ({
      key: `resident-${index === 0 ? "a" : "b"}`,
      item: {
        kind: "skill",
        tokens,
        loaded: true,
        resident: true,
        residentTokens: measured[index],
        inContext: true,
      },
    })),
    ...tools.map((tokens, index) => ({
      key: `tool-${index}`,
      item: { kind: "tool", tokens, loaded: true },
    })),
  ];
  const staged = calculateStagedSkillGrowth({
    initial: { freeContext: 800 },
    items: initialItems,
    reads,
  });
  const current = initialResidents.slice();
  const scenarios = [];

  for (let index = 0; index < reads.length; index += 1) {
    const read = reads[index];
    current[read.key === "resident-a" ? 0 : 1] = read.tokens;
    const snapshot = snapshotFor(current, false);
    const score = calculateLoadScore(snapshot);
    assert.deepEqual(staged.steps[index].score, score);
    assert.equal(score.contextCapacity, capacity);
    assert.equal(score.itemCount, 6);
    const result = verifyMinimumPlans(snapshot);
    const prior = scenarios.at(-1);
    if (prior?.display === score.display) {
      assert.equal(score.itemCount, prior.itemCount);
      assert.equal(score.contextCapacity, prior.contextCapacity);
      assert.equal(result.minimumCount, prior.result.minimumCount);
      assert.deepEqual(result.plans, prior.result.plans);
      assert.deepEqual(result.substitutes, prior.result.substitutes);
    }
    scenarios.push({
      display: score.display,
      itemCount: score.itemCount,
      contextCapacity: score.contextCapacity,
      result,
    });
  }

  assert.ok(
    scenarios.some(
      (step, index) =>
        index > 0 && step.display === scenarios[index - 1].display,
    ),
  );
  assert.deepEqual(current, [199, 149.9]);
  assert.ok(
    scenarios[0].result.minimumCount !== scenarios.at(-1).result.minimumCount ||
      JSON.stringify(scenarios[0].result.plans) !==
        JSON.stringify(scenarios.at(-1).result.plans),
  );

  await t.test(
    "the unchanged summarized resident preserves identity, count, and capacity",
    () => {
      const currentResidents = [150, 100];
      const explicit = snapshotFor(currentResidents, false);
      const summarized = snapshotFor(currentResidents, true);
      const explicitScore = calculateLoadScore(explicit);
      const summaryScore = calculateLoadScore(summarized);
      assert.equal(summaryScore.display, explicitScore.display);
      assert.equal(summaryScore.itemCount, explicitScore.itemCount);
      assert.equal(summaryScore.contextCapacity, capacity);
      const explicitResult = verifyMinimumPlans(explicit);
      const summaryResult = verifyMinimumPlans(summarized);
      assert.equal(summaryResult.minimumCount, explicitResult.minimumCount);
      assert.deepEqual(
        summaryResult.plans.map((plan) => plan.map((index) => index + 1)),
        explicitResult.plans,
      );
      const explicitSubstitutes = calculateRemovalSubstitutes(
        explicit,
        boundary,
        explicitResult.eligible,
        explicitResult.plans[0],
      );
      const summarizedSubstitutes = calculateRemovalSubstitutes(
        summarized,
        boundary,
        summaryResult.eligible,
        summaryResult.plans[0],
      );
      assert.deepEqual(
        summarizedSubstitutes.substitutes.map(
          ({ removedIndex, replacementIndexes }) => ({
            removedIndex: removedIndex + 1,
            replacementIndexes: replacementIndexes.map((index) => index + 1),
          }),
        ),
        explicitSubstitutes.substitutes,
      );
    },
  );
});
