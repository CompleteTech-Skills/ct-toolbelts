import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateScoreMixedItemFit } from "../packages/core/src/score-mixed-item-fit.ts";
import { calculateWholeGroupDeferrals } from "../packages/core/src/score-whole-group-deferrals.ts";

const tool = (tokens) => ({ kind: "tool", tokens, loaded: true });
const skill = (tokens) => ({ kind: "skill", tokens, loaded: true });

function candidateGroups(sizes, tokens) {
  return sizes.map((size, index) => ({
    id: `g${index}`,
    items: Array.from({ length: size }, (_, itemIndex) =>
      (itemIndex + index) % 2 === 0
        ? tool(tokens[index])
        : skill(tokens[index]),
    ),
  }));
}

function keptItems(groups, ids) {
  const selected = new Set(ids);
  return groups
    .filter(({ id }) => selected.has(id))
    .flatMap(({ items }) =>
      items.map((item) => ({ ...item, resident: false })),
    );
}

function fitReplay(initial, groups, ids) {
  return calculateLoadScore({
    ...initial,
    items: [...initial.items, ...keptItems(groups, ids)],
  });
}

function deferralInput(groups, totalContext, multiplier) {
  const items = groups.flatMap(({ items }) => items);
  let offset = 0;
  const deferralGroups = groups.map(({ id, items: groupItems }) => {
    const itemIndexes = groupItems.map((_, index) => offset + index);
    offset += groupItems.length;
    return { id, itemIndexes };
  });
  return { input: { items, totalContext, multiplier }, groups: deferralGroups };
}

function deferralReplay(input, groups, ids) {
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

function subsets(groups) {
  const results = [];
  for (let mask = 0; mask < 1 << groups.length; mask += 1) {
    results.push(groups.filter((_, index) => mask & (1 << index)));
  }
  return results;
}

function exhaustiveFit(initial, groups, threshold) {
  const feasible = subsets(groups)
    .map((subset) => ({
      ids: subset.map(({ id }) => id),
      count: subset.reduce((sum, group) => sum + group.items.length, 0),
      score: fitReplay(
        initial,
        groups,
        subset.map(({ id }) => id),
      ),
    }))
    .filter(
      ({ score }) =>
        score.display !== "unknown" && Number(score.display) < threshold,
    );
  const bestCount = Math.max(...feasible.map(({ count }) => count));
  return feasible.filter(({ count }) => count === bestCount);
}

function exhaustiveDeferral(input, groups, threshold) {
  const feasible = subsets(groups)
    .map((subset) => ({
      ids: subset.map(({ id }) => id),
      count: subset.length,
      score: deferralReplay(
        input,
        groups,
        subset.map(({ id }) => id),
      ),
    }))
    .filter(
      ({ score }) =>
        score.display !== "unknown" && Number(score.display) < threshold,
    );
  if (feasible.length === 0) return [];
  const minCount = Math.min(...feasible.map(({ count }) => count));
  return feasible.filter(({ count }) => count === minCount);
}

function assertSelectorsMatchOracle(groups, capacity, multiplier, threshold) {
  const initial = { items: [], totalContext: capacity, multiplier };
  const loaded = deferralInput(groups, capacity, multiplier);
  const fit = calculateScoreMixedItemFit(initial, groups, threshold);
  const deferral = calculateWholeGroupDeferrals(
    loaded.input,
    threshold,
    loaded.groups,
  );
  const fitOptima = exhaustiveFit(initial, groups, threshold);
  const deferralOptima = exhaustiveDeferral(
    loaded.input,
    loaded.groups,
    threshold,
  );

  assert.equal(fit.status, "fit");
  assert.ok(
    fitOptima.some(
      ({ count, ids }) =>
        count === fit.maxItems &&
        ids.slice().sort().join(",") ===
          fit.selectedGroupIds.slice().sort().join(","),
    ),
  );
  const fitScore = fitReplay(initial, groups, fit.selectedGroupIds);
  assert.equal(fitScore.display, fit.display);
  assert.ok(Number(fitScore.display) < threshold);

  if (deferralOptima.length === 0) {
    assert.equal(deferral.status, "impossible");
  } else if (Number(calculateLoadScore(loaded.input).display) < threshold) {
    assert.equal(deferral.status, "target-met");
    assert.equal(deferral.count, 0);
    assert.equal(
      deferral.projectedScore,
      calculateLoadScore(loaded.input).display,
    );
  } else {
    assert.equal(deferral.status, "possible");
    assert.ok(
      deferralOptima.some(
        ({ count, ids }) =>
          count === deferral.count &&
          ids.slice().sort().join(",") ===
            deferral.groupIds.slice().sort().join(","),
      ),
    );
    const score = deferralReplay(
      loaded.input,
      loaded.groups,
      deferral.groupIds,
    );
    assert.equal(score.display, deferral.projectedScore);
    assert.ok(Number(score.display) < threshold);
  }
  return { fit, deferral };
}

test("the two selectors optimize different objectives on the same indivisible groups", () => {
  const groups = candidateGroups([3, 1, 1], [120, 20, 20]);
  const { fit, deferral } = assertSelectorsMatchOracle(groups, 1_000, 5, 25);
  assert.deepEqual(fit.selectedGroupIds, ["g1", "g2"]);
  assert.equal(fit.maxItems, 2);
  assert.deepEqual(deferral.groupIds, ["g0"]);
  assert.equal(deferral.count, 1);
});

test("equal sized groups make optimal kept and deferred group counts complementary", () => {
  const groups = candidateGroups([1, 1, 1, 1], [30, 30, 30, 30]);
  const { fit, deferral } = assertSelectorsMatchOracle(groups, 1_000, 5, 20);
  assert.equal(fit.maxItems, 2);
  assert.equal(fit.selectedGroupIds.length, 2);
  assert.equal(deferral.count, 2);
  assert.equal(fit.selectedGroupIds.length + deferral.count, groups.length);
});

test("all five documented score examples retain their arithmetic while subsets are checked", () => {
  const examples = [
    { tokens: 900, capacity: 1_000_000, display: "14.5" },
    { tokens: 300, capacity: 200_000, display: "17.5" },
    { tokens: 900, capacity: 200_000, display: "32.5" },
    { tokens: 300, capacity: 32_000, display: "56.9" },
    { tokens: 900, capacity: 60_000, display: "85" },
  ];
  for (const example of examples) {
    const groups = candidateGroups(
      [4, 4, 4, 4, 4],
      [
        example.tokens,
        example.tokens,
        example.tokens,
        example.tokens,
        example.tokens,
      ],
    );
    const full = calculateLoadScore({
      items: groups.flatMap(({ items }) => items),
      totalContext: example.capacity,
    });
    assert.equal(full.display, example.display);
    assertSelectorsMatchOracle(groups, example.capacity, 5, 25);
  }
});

test("half-up equality, zero multiplier, and unknown capacity replay through the score calculator", () => {
  const tieGroups = [
    { id: "tie", items: [tool(97.8)] },
    { id: "under", items: [skill(97.78)] },
  ];
  const tieFit = calculateScoreMixedItemFit(
    { items: [], totalContext: 1_000 },
    tieGroups,
    25,
  );
  assert.deepEqual(tieFit.selectedGroupIds, ["under"]);
  assert.equal(
    fitReplay(
      { items: [], totalContext: 1_000 },
      tieGroups,
      tieFit.selectedGroupIds,
    ).display,
    "24.9",
  );
  assert.equal(
    calculateLoadScore({ items: tieGroups[0].items, totalContext: 1_000 })
      .display,
    "25",
  );

  const zeroGroups = candidateGroups([2, 1], [900, 900]);
  const zero = assertSelectorsMatchOracle(zeroGroups, 1_000, 0, 2);
  assert.equal(zero.fit.maxItems, 3);
  assert.equal(zero.fit.display, "1.5");
  assert.equal(zero.deferral.status, "target-met");

  const unknownGroups = [{ id: "unknown", items: [tool(10)] }];
  const unknownFit = calculateScoreMixedItemFit(
    { items: [] },
    unknownGroups,
    25,
  );
  assert.equal(unknownFit.status, "unknown");
  const loaded = deferralInput(unknownGroups, undefined, 5);
  const unknownDeferral = calculateWholeGroupDeferrals(
    loaded.input,
    25,
    loaded.groups,
  );
  assert.equal(unknownDeferral.status, "unknown");
  assert.equal(
    fitReplay({ items: [], totalContext: 0 }, unknownGroups, []).display,
    "unknown",
  );
  assert.equal(
    deferralReplay(loaded.input, loaded.groups, []).display,
    "unknown",
  );
});
