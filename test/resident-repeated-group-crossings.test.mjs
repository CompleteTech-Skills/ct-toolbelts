import assert from "node:assert/strict";
import test from "node:test";
import {
  calculateLoadScore,
  exactLoadScoreRaw,
} from "../packages/core/src/load-score.ts";
import { calculateScoreGroupOrderBounds } from "../packages/core/src/score-group-order-bounds.ts";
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

function makeResidentRepresentations(freeContext, firstTokens, secondTokens) {
  return [
    {
      name: "listed",
      input: {
        items: [
          tool(firstTokens, { resident: true }),
          skill(secondTokens, { resident: true }),
        ],
        freeContext,
      },
    },
    {
      name: "aggregate",
      input: {
        items: [],
        freeContext,
        residentCount: 2,
        residentTokens: firstTokens + secondTokens,
      },
    },
    {
      name: "split",
      input: {
        items: [tool(firstTokens, { resident: true })],
        freeContext,
        residentCount: 1,
        residentTokens: secondTokens,
      },
    },
  ];
}

function makeEqualGroups(count, batch) {
  return Array.from({ length: count }, (_, index) => ({
    id: `g${index + 1}`,
    items: batch.map((item) => ({ ...item })),
  }));
}

function scorePrefix(initial, groups, order, prefixLength) {
  const byId = new Map(groups.map((group) => [group.id, group.items]));
  const added = order.slice(0, prefixLength).flatMap((id) => byId.get(id));
  return calculateLoadScore({
    ...initial,
    items: [...initial.items, ...added],
  });
}

test("agrees across resident representations for all default thresholds with hand-calculated scores", () => {
  // Resident total: 2 items, 60 + 40 = 100 tokens. With freeContext 1900, capacity is 2000.
  // Each batch adds 2 items and 100 tokens (5% of 2000).
  // r=0: (2 + 5 * 5) / 2 = 13.5      r=1: (4 + 5 * 10) / 2 = 27
  // r=2: (6 + 5 * 15) / 2 = 40.5     r=3: (8 + 5 * 20) / 2 = 54
  // r=4: (10 + 5 * 25) / 2 = 67.5    r=5: (12 + 5 * 30) / 2 = 81
  const representations = makeResidentRepresentations(1_900, 60, 40);
  const batch = [tool(60), skill(40)];
  const expected = [
    {
      threshold: 25,
      repetitions: 0,
      last: { itemCount: 2, tokensUsed: 100, display: "13.5", level: "good" },
      first: { itemCount: 4, tokensUsed: 200, display: "27", level: "warning" },
    },
    {
      threshold: 50,
      repetitions: 2,
      last: {
        itemCount: 6,
        tokensUsed: 300,
        display: "40.5",
        level: "warning",
      },
      first: {
        itemCount: 8,
        tokensUsed: 400,
        display: "54",
        level: "slow-down",
      },
    },
    {
      threshold: 75,
      repetitions: 4,
      last: {
        itemCount: 10,
        tokensUsed: 500,
        display: "67.5",
        level: "slow-down",
      },
      first: {
        itemCount: 12,
        tokensUsed: 600,
        display: "81",
        level: "strong-warning",
      },
    },
  ];

  const referenceRows = calculateRecurringMixedBatchCapacities(
    representations[0].input,
    batch,
  );
  assert.deepEqual(
    referenceRows.map((row) => row.threshold),
    [25, 50, 75],
  );

  for (const { name, input } of representations) {
    const rows = calculateRecurringMixedBatchCapacities(input, batch);
    assert.deepEqual(rows, referenceRows, name);

    for (const [index, spec] of expected.entries()) {
      const row = rows[index];
      assert.equal(row.threshold, spec.threshold, name);
      assert.equal(row.status, "possible", name);
      assert.equal(row.repetitions, spec.repetitions, name);
      assert.equal(row.lastFittingScore.contextCapacity, 2_000, name);
      assert.equal(row.firstCrossingScore.contextCapacity, 2_000, name);
      assert.equal(row.lastFittingScore.itemCount, spec.last.itemCount, name);
      assert.equal(row.lastFittingScore.tokensUsed, spec.last.tokensUsed, name);
      assert.equal(row.lastFittingScore.display, spec.last.display, name);
      assert.equal(row.lastFittingScore.level, spec.last.level, name);
      assert.equal(
        row.firstCrossingScore.itemCount,
        spec.first.itemCount,
        name,
      );
      assert.equal(
        row.firstCrossingScore.tokensUsed,
        spec.first.tokensUsed,
        name,
      );
      assert.equal(row.firstCrossingScore.display, spec.first.display, name);
      assert.equal(row.firstCrossingScore.level, spec.first.level, name);

      const crossingCount = row.repetitions + 1;
      const groups = makeEqualGroups(crossingCount, batch);
      const bound = calculateScoreGroupOrderBounds(input, groups)[index];
      assert.equal(bound.threshold, spec.threshold, name);
      assert.equal(bound.status, "possible", name);
      assert.equal(bound.earliest.prefixLength, crossingCount, name);
      assert.equal(bound.latest.prefixLength, crossingCount, name);
      assert.deepEqual(
        scorePrefix(input, groups, bound.earliest.order, crossingCount),
        row.firstCrossingScore,
        `${name} earliest crossing ${spec.threshold}`,
      );
      assert.deepEqual(
        scorePrefix(input, groups, bound.latest.order, crossingCount),
        row.firstCrossingScore,
        `${name} latest crossing ${spec.threshold}`,
      );
      assert.deepEqual(
        scorePrefix(input, groups, bound.earliest.order, crossingCount - 1),
        row.lastFittingScore,
        `${name} last fitting ${spec.threshold}`,
      );
    }
  }
});

test("matches a hand-calculated half-up rounding boundary across representations", () => {
  // Resident total: 2 items, 25 + 15 = 40 tokens. With freeContext 960, capacity is 1000.
  // Each batch adds 2 items and 13.9 + 10 = 23.9 tokens.
  // r=0: raw=(2 + 20)/2 = 11 ("11")
  // r=1: raw=(4 + 31.95)/2 = 17.975 ("18", good)
  // r=2: raw=(6 + 43.9)/2 = 24.95 -> half-up rounds to "25" (warning)
  const representations = makeResidentRepresentations(960, 25, 15);
  const batch = [tool(13.9), skill(10)];

  const referenceRow = calculateRecurringMixedBatchCapacities(
    representations[0].input,
    batch,
  )[0];

  for (const { name, input } of representations) {
    const row = calculateRecurringMixedBatchCapacities(input, batch)[0];
    assert.deepEqual(row, referenceRow, name);
    assert.equal(row.threshold, 25, name);
    assert.equal(row.status, "possible", name);
    assert.equal(row.repetitions, 1, name);

    assert.equal(row.lastFittingScore.contextCapacity, 1_000, name);
    assert.equal(row.lastFittingScore.itemCount, 4, name);
    assert.equal(row.lastFittingScore.tokensUsed, 63.9, name);
    assert.equal(row.lastFittingScore.display, "18", name);
    assert.equal(row.lastFittingScore.level, "good", name);

    assert.equal(row.firstCrossingScore.contextCapacity, 1_000, name);
    assert.equal(row.firstCrossingScore.itemCount, 6, name);
    assert.equal(row.firstCrossingScore.tokensUsed, 87.8, name);
    const exact = exactLoadScoreRaw({
      ...input,
      items: [...input.items, ...batch, ...batch],
    });
    assert.equal(exact.numerator * 20n, exact.denominator * 499n, name);
    assert.equal(row.firstCrossingScore.display, "25", name);
    assert.equal(row.firstCrossingScore.level, "warning", name);

    const crossingCount = row.repetitions + 1;
    const groups = makeEqualGroups(crossingCount, batch);
    const bound = calculateScoreGroupOrderBounds(input, groups)[0];
    assert.equal(bound.status, "possible", name);
    assert.equal(bound.earliest.prefixLength, crossingCount, name);
    assert.equal(bound.latest.prefixLength, crossingCount, name);
    assert.deepEqual(
      scorePrefix(input, groups, bound.earliest.order, crossingCount),
      row.firstCrossingScore,
      `${name} earliest half-up crossing`,
    );
    assert.deepEqual(
      scorePrefix(input, groups, bound.latest.order, crossingCount),
      row.firstCrossingScore,
      `${name} latest half-up crossing`,
    );
    assert.deepEqual(
      scorePrefix(input, groups, bound.earliest.order, crossingCount - 1),
      row.lastFittingScore,
      `${name} last fitting before half-up crossing`,
    );
  }
});

test("reports already-reached levels identically across representations", () => {
  // Resident total: 2 items, 120 + 80 = 200 tokens. With freeContext 800, capacity is 1000.
  // Baseline r=0: (2 + 5 * 20) / 2 = 51 ("51", slow-down), so 25 and 50 are already reached.
  // Batch [tool(60), skill(40)] yields r=1: (4 + 5 * 30) / 2 = 77 ("77", strong-warning).
  const representations = makeResidentRepresentations(800, 120, 80);
  const batch = [tool(60), skill(40)];
  const groups = makeEqualGroups(1, batch);

  for (const { name, input } of representations) {
    const baseline = calculateLoadScore(input);
    assert.equal(baseline.contextCapacity, 1_000, name);
    assert.equal(baseline.itemCount, 2, name);
    assert.equal(baseline.tokensUsed, 200, name);
    assert.equal(baseline.display, "51", name);
    assert.equal(baseline.level, "slow-down", name);

    const rows = calculateRecurringMixedBatchCapacities(input, batch);
    const bounds = calculateScoreGroupOrderBounds(input, groups);

    for (const index of [0, 1]) {
      assert.equal(rows[index].status, "already-reached", name);
      assert.equal(rows[index].repetitions, null, name);
      assert.equal(rows[index].lastFittingScore, null, name);
      assert.deepEqual(rows[index].firstCrossingScore, baseline, name);

      assert.equal(bounds[index].status, "possible", name);
      assert.deepEqual(
        bounds[index].earliest,
        { prefixLength: 0, order: [] },
        name,
      );
      assert.deepEqual(
        bounds[index].latest,
        { prefixLength: 0, order: [] },
        name,
      );
    }

    assert.equal(rows[2].threshold, 75, name);
    assert.equal(rows[2].status, "possible", name);
    assert.equal(rows[2].repetitions, 0, name);
    assert.deepEqual(rows[2].lastFittingScore, baseline, name);
    assert.equal(rows[2].firstCrossingScore.display, "77", name);
    assert.equal(rows[2].firstCrossingScore.level, "strong-warning", name);

    assert.equal(bounds[2].status, "possible", name);
    assert.equal(bounds[2].earliest.prefixLength, 1, name);
    assert.equal(bounds[2].latest.prefixLength, 1, name);
    assert.deepEqual(
      scorePrefix(input, groups, bounds[2].earliest.order, 1),
      rows[2].firstCrossingScore,
      name,
    );
    assert.deepEqual(
      scorePrefix(input, groups, bounds[2].latest.order, 1),
      rows[2].firstCrossingScore,
      name,
    );
  }
});
