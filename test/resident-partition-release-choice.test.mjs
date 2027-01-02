import assert from "node:assert/strict";
import test from "node:test";
import {
  calculateLoadScore,
  calculateResidentTokenTotal,
  exactLoadScoreRaw,
} from "../packages/core/src/load-score.ts";
import { calculateMinimumReleaseCount } from "../packages/core/src/score-minimum-release-count.ts";

function allSubsets(items) {
  const subsets = [];
  const total = 1 << items.length;
  for (let mask = 0; mask < total; mask += 1) {
    subsets.push(
      new Set(
        items.filter((_, bit) => (mask & (1 << bit)) !== 0).map((i) => i.id),
      ),
    );
  }
  return subsets;
}

function buildPartition(fixture, foldedIds, { includeEmptyFold = false } = {}) {
  const items = [];
  const ids = [];
  let residentCount = 0;
  let residentTokens = 0;

  for (const row of fixture.unchangedResidents) {
    if (foldedIds.has(row.id)) {
      residentCount += 1;
      residentTokens += row.tokens;
    } else {
      items.push({
        kind: row.kind,
        tokens: row.tokens,
        loaded: true,
        resident: true,
      });
      ids.push(row.id);
    }
  }

  for (const row of fixture.changedResidents) {
    items.push({
      kind: row.kind,
      tokens: row.tokens,
      loaded: row.loaded,
      resident: true,
      residentTokens: row.residentTokens,
      ...(row.inContext !== undefined ? { inContext: row.inContext } : {}),
      ...(row.definitionInContext !== undefined
        ? { definitionInContext: row.definitionInContext }
        : {}),
    });
    ids.push(row.id);
  }

  for (const row of fixture.addedItems) {
    items.push({
      kind: row.kind,
      tokens: row.tokens,
      loaded: row.loaded,
      ...(row.definitionInContext !== undefined
        ? { definitionInContext: row.definitionInContext }
        : {}),
    });
    ids.push(row.id);
  }

  const input = {
    items,
    freeContext: fixture.freeContext,
    ...(fixture.multiplier !== undefined
      ? { multiplier: fixture.multiplier }
      : {}),
    ...(residentCount > 0 || includeEmptyFold
      ? { residentCount, residentTokens }
      : {}),
  };

  return { input, ids, residentCount, residentTokens };
}

function fixtureTotals(fixture) {
  const measuredOccupancy =
    fixture.unchangedResidents.reduce((sum, r) => sum + r.tokens, 0) +
    fixture.changedResidents.reduce((sum, r) => sum + r.residentTokens, 0);

  const presentChanged = fixture.changedResidents.filter(
    (r) =>
      r.inContext !== false &&
      (r.loaded || r.inContext) &&
      !(r.kind === "tool" && r.definitionInContext === false),
  );
  const presentAdded = fixture.addedItems.filter(
    (r) => r.loaded && !(r.kind === "tool" && r.definitionInContext === false),
  );

  const itemCount =
    fixture.unchangedResidents.length +
    presentChanged.length +
    presentAdded.length;

  const tokensUsed =
    fixture.unchangedResidents.reduce((sum, r) => sum + r.tokens, 0) +
    presentChanged.reduce((sum, r) => sum + r.tokens, 0) +
    presentAdded.reduce((sum, r) => sum + r.tokens, 0);

  const eligibleIds = presentAdded.map((r) => r.id);

  return {
    measuredOccupancy,
    contextCapacity: fixture.freeContext + measuredOccupancy,
    itemCount,
    tokensUsed,
    eligibleIds,
  };
}

function positionsForIds(ids, targetIds) {
  const wanted = new Set(targetIds);
  const positions = [];
  for (let i = 0; i < ids.length; i += 1) {
    if (wanted.has(ids[i])) positions.push(i);
  }
  return positions;
}

function scoreAfterReleasingIds(input, ids, releasedIds) {
  const removed = new Set(releasedIds);
  return calculateLoadScore({
    ...input,
    items: input.items.map((item, index) =>
      removed.has(ids[index]) ? { ...item, loaded: false } : item,
    ),
  });
}

function assertMeasuredTotals(actual, input, expected, label) {
  assert.equal(
    calculateResidentTokenTotal(input),
    expected.measuredOccupancy,
    `${label}: resident token total`,
  );
  assert.equal(
    actual.contextCapacity,
    expected.contextCapacity,
    `${label}: context capacity`,
  );
  assert.equal(actual.tokensUsed, expected.tokensUsed, `${label}: tokens used`);
  assert.equal(actual.itemCount, expected.itemCount, `${label}: item count`);
}

test("folding unchanged residents keeps minimum release count and projected score invariant", async (t) => {
  const fixture = {
    freeContext: 28_000,
    multiplier: 5,
    unchangedResidents: [
      { id: "res-skill-a", kind: "skill", tokens: 600 },
      { id: "res-tool-b", kind: "tool", tokens: 900 },
      { id: "res-skill-zero", kind: "skill", tokens: 0 },
      { id: "res-tool-zero", kind: "tool", tokens: 0 },
    ],
    changedResidents: [
      {
        id: "exp-tool",
        kind: "tool",
        tokens: 1_200,
        residentTokens: 500,
        loaded: true,
      },
      {
        id: "exp-skill",
        kind: "skill",
        tokens: 800,
        residentTokens: 300,
        loaded: true,
      },
      {
        id: "dep-skill",
        kind: "skill",
        tokens: 700,
        residentTokens: 700,
        loaded: false,
        inContext: false,
      },
    ],
    addedItems: [
      { id: "add-tool-large", kind: "tool", tokens: 2_400, loaded: true },
      { id: "add-skill-mid", kind: "skill", tokens: 1_100, loaded: true },
      { id: "add-tool-small", kind: "tool", tokens: 300, loaded: true },
      { id: "add-tool-zero", kind: "tool", tokens: 0, loaded: true },
      {
        id: "add-tool-hidden",
        kind: "tool",
        tokens: 5_000,
        loaded: true,
        definitionInContext: false,
      },
    ],
  };

  const totals = fixtureTotals(fixture);
  assert.equal(totals.measuredOccupancy, 3_000);
  assert.equal(totals.contextCapacity, 31_000);
  assert.equal(totals.itemCount, 10);
  assert.equal(totals.tokensUsed, 7_300);

  const explicit = buildPartition(fixture, new Set());
  const baselineScore = calculateLoadScore(explicit.input);
  assertMeasuredTotals(baselineScore, explicit.input, totals, "explicit");

  // Boundaries covering target-met, 1 release, 2 releases, and impossible.
  const boundaries = [
    Number(baselineScore.display) + 0.1,
    Number(baselineScore.display),
    50,
    40,
    10,
  ];
  const expectedByBoundary = new Map();
  for (const boundary of boundaries) {
    const eligiblePositions = positionsForIds(explicit.ids, totals.eligibleIds);
    const result = calculateMinimumReleaseCount(
      explicit.input,
      boundary,
      eligiblePositions,
    );
    expectedByBoundary.set(boundary, result);
  }

  assert.equal(
    expectedByBoundary.get(Number(baselineScore.display) + 0.1).status,
    "target-met",
  );
  assert.equal(expectedByBoundary.get(Number(baselineScore.display)).count, 1);
  assert.equal(expectedByBoundary.get(10).status, "impossible");

  const sortedAddedByTokens = fixture.addedItems
    .filter((item) => totals.eligibleIds.includes(item.id))
    .slice()
    .sort((a, b) => b.tokens - a.tokens || a.id.localeCompare(b.id))
    .map((item) => item.id);

  for (const foldedIds of allSubsets(fixture.unchangedResidents)) {
    const label = `folded=[${[...foldedIds].sort().join(",")}]`;
    await t.test(label, () => {
      const part = buildPartition(fixture, foldedIds, {
        includeEmptyFold: foldedIds.size === 0,
      });
      const score = calculateLoadScore(part.input);

      assertMeasuredTotals(score, part.input, totals, label);
      assert.equal(score.display, baselineScore.display, `${label}: display`);
      assert.equal(score.level, baselineScore.level, `${label}: level`);

      const allPositions = part.ids.map((_, index) => index);
      const mappedEligibleIds = part.ids.filter((id, index) => {
        const item = part.input.items[index];
        return (
          item.loaded &&
          !item.resident &&
          item.inContext === undefined &&
          item.residentTokens === undefined &&
          !(item.kind === "tool" && item.definitionInContext === false)
        );
      });
      assert.deepEqual(
        mappedEligibleIds,
        totals.eligibleIds,
        `${label}: mapped eligible identities`,
      );

      const eligiblePositions = positionsForIds(part.ids, mappedEligibleIds);

      for (const boundary of boundaries) {
        const expected = expectedByBoundary.get(boundary);
        const fromEligible = calculateMinimumReleaseCount(
          part.input,
          boundary,
          eligiblePositions,
        );
        const fromAll = calculateMinimumReleaseCount(
          part.input,
          boundary,
          allPositions,
        );
        assert.deepEqual(
          fromEligible,
          expected,
          `${label}: boundary ${boundary} (eligible positions)`,
        );
        assert.deepEqual(
          fromAll,
          expected,
          `${label}: boundary ${boundary} (all positions)`,
        );

        if (fromEligible.status === "possible") {
          const releasedIds = sortedAddedByTokens.slice(0, fromEligible.count);
          const projected = scoreAfterReleasingIds(
            part.input,
            part.ids,
            releasedIds,
          );
          assert.equal(
            projected.display,
            fromEligible.projectedScore,
            `${label}: projected display at boundary ${boundary}`,
          );
          assert.equal(
            projected.itemCount,
            totals.itemCount - fromEligible.count,
            `${label}: projected itemCount at boundary ${boundary}`,
          );
          assert.equal(
            projected.contextCapacity,
            totals.contextCapacity,
            `${label}: projected capacity stays fixed at boundary ${boundary}`,
          );
          assert.ok(
            Number(projected.display) < boundary,
            `${label}: projected score strictly below ${boundary}`,
          );
        }
      }
    });
  }
});

test("one eligible release at a half-up rounding boundary preserves totals and levels across partitions", async (t) => {
  // With capacity 100,000 and multiplier 5:
  //   rawScore = (itemCount + tokensUsed / 200) / 2
  // After releasing added-release (21 tokens, 1 item):
  //   4 items + 9,179 tokens => (4 + 45.895) / 2 = 24.9475 -> "24.9" (good)
  //   4 items + 9,180 tokens => (4 + 45.9)   / 2 = 24.95   -> "25"   (warning)
  const makeFixture = (expandedTokens) => ({
    freeContext: 94_500,
    multiplier: 5,
    unchangedResidents: [
      { id: "r-skill", kind: "skill", tokens: 3_000 },
      { id: "r-tool", kind: "tool", tokens: 1_000 },
      { id: "r-zero", kind: "tool", tokens: 0 },
    ],
    changedResidents: [
      {
        id: "c-expand",
        kind: "tool",
        tokens: expandedTokens,
        residentTokens: 500,
        loaded: true,
      },
      {
        id: "c-depart",
        kind: "skill",
        tokens: 1_000,
        residentTokens: 1_000,
        loaded: false,
        inContext: false,
      },
    ],
    addedItems: [
      { id: "added-release", kind: "tool", tokens: 21, loaded: true },
    ],
  });

  await t.test("just below half-up 24.95 drops from warning to good", () => {
    const fixture = makeFixture(5_179);
    const totals = fixtureTotals(fixture);
    assert.equal(totals.measuredOccupancy, 5_500);
    assert.equal(totals.contextCapacity, 100_000);
    assert.equal(totals.itemCount, 5);
    assert.equal(totals.tokensUsed, 9_200);

    for (const foldedIds of allSubsets(fixture.unchangedResidents)) {
      const part = buildPartition(fixture, foldedIds);
      const before = calculateLoadScore(part.input);
      assertMeasuredTotals(before, part.input, totals, "before release");
      assert.equal(before.display, "25.5");
      assert.equal(before.level, "warning");

      const eligiblePositions = positionsForIds(part.ids, totals.eligibleIds);
      const release = calculateMinimumReleaseCount(
        part.input,
        25,
        eligiblePositions,
      );
      assert.deepEqual(release, {
        status: "possible",
        count: 1,
        projectedScore: "24.9",
      });

      const afterInput = {
        ...part.input,
        items: part.input.items.map((item, index) =>
          part.ids[index] === "added-release"
            ? { ...item, loaded: false }
            : item,
        ),
      };
      const after = calculateLoadScore(afterInput);
      const exactAfter = exactLoadScoreRaw(afterInput);
      assert.equal(after.contextCapacity, 100_000);
      assert.equal(after.itemCount, 4);
      assert.equal(after.tokensUsed, 9_179);
      assert.equal(
        exactAfter.numerator * 10_000n,
        249_475n * exactAfter.denominator,
      );
      assert.equal(after.display, "24.9");
      assert.equal(after.level, "good");
    }
  });

  await t.test(
    "exact half-up 24.95 rounds to 25 (warning) and does not clear boundary 25",
    () => {
      const fixture = makeFixture(5_180);
      const totals = fixtureTotals(fixture);
      assert.equal(totals.measuredOccupancy, 5_500);
      assert.equal(totals.contextCapacity, 100_000);
      assert.equal(totals.itemCount, 5);
      assert.equal(totals.tokensUsed, 9_201);

      for (const foldedIds of allSubsets(fixture.unchangedResidents)) {
        const part = buildPartition(fixture, foldedIds);
        const before = calculateLoadScore(part.input);
        assertMeasuredTotals(before, part.input, totals, "before release");
        assert.equal(before.display, "25.5");
        assert.equal(before.level, "warning");

        const eligiblePositions = positionsForIds(part.ids, totals.eligibleIds);
        const release = calculateMinimumReleaseCount(
          part.input,
          25,
          eligiblePositions,
        );
        assert.deepEqual(release, {
          status: "impossible",
          count: null,
          projectedScore: "25",
        });

        const afterInput = {
          ...part.input,
          items: part.input.items.map((item, index) =>
            part.ids[index] === "added-release"
              ? { ...item, loaded: false }
              : item,
          ),
        };
        const after = calculateLoadScore(afterInput);
        const exactAfter = exactLoadScoreRaw(afterInput);
        assert.equal(after.contextCapacity, 100_000);
        assert.equal(after.itemCount, 4);
        assert.equal(after.tokensUsed, 9_180);
        assert.equal(
          exactAfter.numerator * 100n,
          2_495n * exactAfter.denominator,
        );
        assert.equal(after.display, "25");
        assert.equal(after.level, "warning");
      }
    },
  );
});

test("nothing eligible suffices and empty eligible lists stay invariant across partitions", async (t) => {
  const fixture = {
    freeContext: 20_000,
    multiplier: 5,
    unchangedResidents: [
      { id: "r-skill-1", kind: "skill", tokens: 1_500 },
      { id: "r-tool-1", kind: "tool", tokens: 2_500 },
      { id: "r-zero-1", kind: "skill", tokens: 0 },
    ],
    changedResidents: [
      {
        id: "c-expand",
        kind: "tool",
        tokens: 3_000,
        residentTokens: 1_000,
        loaded: true,
      },
      {
        id: "c-depart",
        kind: "tool",
        tokens: 800,
        residentTokens: 800,
        loaded: false,
        inContext: false,
      },
    ],
    addedItems: [
      { id: "a-tool", kind: "tool", tokens: 500, loaded: true },
      { id: "a-zero", kind: "skill", tokens: 0, loaded: true },
      {
        id: "a-hidden",
        kind: "tool",
        tokens: 4_000,
        loaded: true,
        definitionInContext: false,
      },
    ],
  };

  const totals = fixtureTotals(fixture);
  const explicit = buildPartition(fixture, new Set());
  const allReleasedScore = scoreAfterReleasingIds(
    explicit.input,
    explicit.ids,
    totals.eligibleIds,
  );
  const boundary = Number(allReleasedScore.display);

  await t.test(
    "exhausting all eligible newly added items still misses boundary",
    () => {
      for (const foldedIds of allSubsets(fixture.unchangedResidents)) {
        const part = buildPartition(fixture, foldedIds);
        const score = calculateLoadScore(part.input);
        assertMeasuredTotals(
          score,
          part.input,
          totals,
          "insufficient eligible",
        );

        const allPositions = part.ids.map((_, index) => index);
        const release = calculateMinimumReleaseCount(
          part.input,
          boundary,
          allPositions,
        );
        assert.deepEqual(release, {
          status: "impossible",
          count: null,
          projectedScore: allReleasedScore.display,
        });

        const after = scoreAfterReleasingIds(
          part.input,
          part.ids,
          totals.eligibleIds,
        );
        assert.equal(after.display, allReleasedScore.display);
        assert.equal(after.level, allReleasedScore.level);
        assert.equal(
          after.itemCount,
          totals.itemCount - totals.eligibleIds.length,
        );
        assert.equal(after.contextCapacity, totals.contextCapacity);
      }
    },
  );

  await t.test(
    "no eligible newly added items keeps baseline projected score",
    () => {
      const noEligibleFixture = {
        ...fixture,
        addedItems: [
          {
            id: "a-hidden",
            kind: "tool",
            tokens: 4_000,
            loaded: true,
            definitionInContext: false,
          },
        ],
      };
      const noEligibleTotals = fixtureTotals(noEligibleFixture);
      const baseline = calculateLoadScore(
        buildPartition(noEligibleFixture, new Set()).input,
      );

      for (const foldedIds of allSubsets(
        noEligibleFixture.unchangedResidents,
      )) {
        const part = buildPartition(noEligibleFixture, foldedIds);
        const score = calculateLoadScore(part.input);
        assertMeasuredTotals(
          score,
          part.input,
          noEligibleTotals,
          "no eligible",
        );

        const release = calculateMinimumReleaseCount(
          part.input,
          1,
          part.ids.map((_, index) => index),
        );
        assert.deepEqual(release, {
          status: "impossible",
          count: null,
          projectedScore: baseline.display,
        });
      }
    },
  );
});

test("folding only zero-token residents preserves item count and release choice", () => {
  const fixture = {
    freeContext: 10_000,
    multiplier: 0,
    unchangedResidents: [
      { id: "zero-skill-a", kind: "skill", tokens: 0 },
      { id: "zero-tool-b", kind: "tool", tokens: 0 },
      { id: "zero-tool-c", kind: "tool", tokens: 0 },
    ],
    changedResidents: [
      {
        id: "zero-depart",
        kind: "skill",
        tokens: 0,
        residentTokens: 0,
        loaded: false,
        inContext: false,
      },
    ],
    addedItems: [
      { id: "zero-add-1", kind: "tool", tokens: 0, loaded: true },
      { id: "zero-add-2", kind: "skill", tokens: 0, loaded: true },
    ],
  };

  const totals = fixtureTotals(fixture);
  assert.equal(totals.measuredOccupancy, 0);
  assert.equal(totals.contextCapacity, 10_000);
  assert.equal(totals.itemCount, 5);
  assert.equal(totals.tokensUsed, 0);

  for (const foldedIds of allSubsets(fixture.unchangedResidents)) {
    const part = buildPartition(fixture, foldedIds, { includeEmptyFold: true });
    assert.equal(part.residentTokens, 0);
    assert.equal(part.residentCount, foldedIds.size);

    const score = calculateLoadScore(part.input);
    assertMeasuredTotals(score, part.input, totals, "zero-token residents");
    assert.equal(score.display, "2.5");
    assert.equal(score.level, "good");

    const eligiblePositions = positionsForIds(part.ids, totals.eligibleIds);
    assert.deepEqual(
      calculateMinimumReleaseCount(part.input, 2, eligiblePositions),
      { status: "possible", count: 2, projectedScore: "1.5" },
    );
    assert.deepEqual(
      calculateMinimumReleaseCount(part.input, 1.5, eligiblePositions),
      { status: "impossible", count: null, projectedScore: "1.5" },
    );
  }
});
