import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateMinimumReleaseCount } from "../packages/core/src/score-minimum-release-count.ts";
import { calculateRemovalSubstitutes } from "../packages/core/src/score-removal-substitutes.ts";

function scoreWithRemoved(input, removedIndexes) {
  const removed = new Set(removedIndexes);
  return calculateLoadScore({
    ...input,
    items: input.items.map((item, index) =>
      removed.has(index) ? { ...item, loaded: false } : item,
    ),
  });
}

function buildScenario({
  entries,
  freeContext,
  multiplier = 5,
  includeResidentIdsInEligible = false,
}) {
  const explicitItems = [];
  const explicitIdToIndex = new Map();
  const explicitIndexToId = new Map();
  const explicitCandidateIndexes = [];
  const explicitAllIndexes = [];

  const compactedItems = [];
  const compactedIdToIndex = new Map();
  const compactedIndexToId = new Map();
  const compactedCandidateIndexes = [];

  let residentCount = 0;
  let residentTokens = 0;

  for (const entry of entries) {
    const explicitIndex = explicitItems.length;
    explicitItems.push({ ...entry.item });
    explicitAllIndexes.push(explicitIndex);

    if (entry.candidate) {
      explicitIdToIndex.set(entry.id, explicitIndex);
      explicitIndexToId.set(explicitIndex, entry.id);
      explicitCandidateIndexes.push(explicitIndex);

      const compactedIndex = compactedItems.length;
      compactedItems.push({ ...entry.item });
      compactedIdToIndex.set(entry.id, compactedIndex);
      compactedIndexToId.set(compactedIndex, entry.id);
      compactedCandidateIndexes.push(compactedIndex);
    } else if (entry.compact) {
      residentCount += 1;
      residentTokens += entry.item.tokens;
    } else {
      // Non-compacted explicit item (e.g., a resident skill that grew after
      // measurement, where current tokens exceed measured residentTokens).
      compactedItems.push({ ...entry.item });
    }
  }

  const explicitInput = {
    items: explicitItems,
    freeContext,
    multiplier,
  };
  const compactedInput = {
    items: compactedItems,
    freeContext,
    multiplier,
    ...(residentCount > 0 ? { residentCount, residentTokens } : {}),
  };

  return {
    explicitInput,
    compactedInput,
    explicitEligible: includeResidentIdsInEligible
      ? explicitAllIndexes
      : explicitCandidateIndexes,
    compactedEligible: compactedCandidateIndexes,
    explicitIdToIndex,
    explicitIndexToId,
    compactedIdToIndex,
    compactedIndexToId,
  };
}

function mapSubstitutesToIds(substitutes, indexToId, label) {
  return substitutes.map(({ removedIndex, replacementIndexes }) => {
    assert.ok(
      indexToId.has(removedIndex),
      `${label}: removedIndex ${removedIndex} must be a listed candidate`,
    );
    const removedId = indexToId.get(removedIndex);
    const replacementIds = replacementIndexes.map((index) => {
      assert.ok(
        indexToId.has(index),
        `${label}: replacement index ${index} must be a listed candidate (never a hidden resident item)`,
      );
      return indexToId.get(index);
    });
    return { removedId, replacementIds };
  });
}

function assertScoresMatch(a, b, label) {
  assert.equal(
    a.contextCapacity,
    b.contextCapacity,
    `${label}: capacity mismatch`,
  );
  assert.equal(a.itemCount, b.itemCount, `${label}: itemCount mismatch`);
  assert.equal(a.tokensUsed, b.tokensUsed, `${label}: tokensUsed mismatch`);
  assert.equal(a.display, b.display, `${label}: display mismatch`);
  assert.equal(a.level, b.level, `${label}: level mismatch`);
}

function assertEquivalentSubstituteChoices({
  scenario,
  boundary,
  removedIds,
  expectedSubstitutes,
}) {
  const {
    explicitInput,
    compactedInput,
    explicitEligible,
    compactedEligible,
    explicitIdToIndex,
    explicitIndexToId,
    compactedIdToIndex,
    compactedIndexToId,
  } = scenario;

  const explicitBefore = structuredClone(explicitInput);
  const compactedBefore = structuredClone(compactedInput);

  // Measurement baseline (freeContext) must stay unchanged across both forms.
  assert.equal(explicitInput.freeContext, compactedInput.freeContext);

  const explicitBaseline = calculateLoadScore(explicitInput);
  const compactedBaseline = calculateLoadScore(compactedInput);
  assertScoresMatch(explicitBaseline, compactedBaseline, "baseline");

  const explicitRemoved = removedIds.map((id) => explicitIdToIndex.get(id));
  const compactedRemoved = removedIds.map((id) => compactedIdToIndex.get(id));

  const explicitResult = calculateRemovalSubstitutes(
    explicitInput,
    boundary,
    explicitEligible,
    explicitRemoved,
  );
  const compactedResult = calculateRemovalSubstitutes(
    compactedInput,
    boundary,
    compactedEligible,
    compactedRemoved,
  );

  assert.equal(explicitResult.status, "possible");
  assert.equal(compactedResult.status, "possible");
  assert.equal(explicitResult.minimumCount, compactedResult.minimumCount);
  assert.equal(explicitResult.projectedScore, compactedResult.projectedScore);

  const explicitMapped = mapSubstitutesToIds(
    explicitResult.substitutes,
    explicitIndexToId,
    "explicit",
  );
  const compactedMapped = mapSubstitutesToIds(
    compactedResult.substitutes,
    compactedIndexToId,
    "compacted",
  );
  assert.deepEqual(explicitMapped, compactedMapped);

  if (expectedSubstitutes !== undefined) {
    assert.deepEqual(explicitMapped, expectedSubstitutes);
  }

  // Independently rescore the proposed removal set on both inputs.
  const explicitProposed = scoreWithRemoved(explicitInput, explicitRemoved);
  const compactedProposed = scoreWithRemoved(compactedInput, compactedRemoved);
  assertScoresMatch(explicitProposed, compactedProposed, "proposed removal");
  assert.equal(explicitProposed.display, explicitResult.projectedScore);
  assert.ok(Number(explicitProposed.display) < boundary);

  // Independently rescore every permitted exchange and every rejected kept
  // candidate with calculateLoadScore on both representations.
  const allCandidateIds = [...explicitIdToIndex.keys()];
  const removedIdSet = new Set(removedIds);
  const keptIds = allCandidateIds.filter((id) => !removedIdSet.has(id));

  for (const { removedId, replacementIds } of explicitMapped) {
    const allowedSet = new Set(replacementIds);
    for (const candidateId of keptIds) {
      const swappedIds = removedIds.map((id) =>
        id === removedId ? candidateId : id,
      );
      const explicitSwapped = scoreWithRemoved(
        explicitInput,
        swappedIds.map((id) => explicitIdToIndex.get(id)),
      );
      const compactedSwapped = scoreWithRemoved(
        compactedInput,
        swappedIds.map((id) => compactedIdToIndex.get(id)),
      );
      assertScoresMatch(
        explicitSwapped,
        compactedSwapped,
        `exchange ${removedId} -> ${candidateId}`,
      );
      if (allowedSet.has(candidateId)) {
        assert.ok(
          Number(explicitSwapped.display) < boundary,
          `permitted exchange ${removedId} -> ${candidateId} must stay below ${boundary}, got ${explicitSwapped.display}`,
        );
      } else {
        assert.ok(
          Number(explicitSwapped.display) >= boundary,
          `rejected exchange ${removedId} -> ${candidateId} must be >= ${boundary}, got ${explicitSwapped.display}`,
        );
      }
    }
  }

  // Verify neither input nor its measurement baseline was mutated.
  assert.deepEqual(explicitInput, explicitBefore);
  assert.deepEqual(compactedInput, compactedBefore);

  return { explicitResult, compactedResult, explicitBaseline };
}

test("compacting unrelated resident items preserves substitute choices by candidate identity", async (t) => {
  await t.test(
    "equal-sized candidates with interleaved retained resident items",
    () => {
      const scenario = buildScenario({
        freeContext: 100_000,
        includeResidentIdsInEligible: true,
        entries: [
          {
            id: "res-before",
            candidate: false,
            compact: true,
            item: {
              kind: "skill",
              tokens: 4_000,
              loaded: true,
              resident: true,
            },
          },
          {
            id: "eq-a",
            candidate: true,
            item: { kind: "tool", tokens: 2_000, loaded: true },
          },
          {
            id: "eq-b",
            candidate: true,
            item: { kind: "tool", tokens: 2_000, loaded: true },
          },
          {
            id: "res-retained",
            candidate: false,
            compact: true,
            item: {
              kind: "skill",
              tokens: 3_000,
              loaded: false,
              inContext: true,
              resident: true,
            },
          },
          {
            id: "eq-c",
            candidate: true,
            item: { kind: "tool", tokens: 2_000, loaded: true },
          },
          {
            id: "eq-d",
            candidate: true,
            item: { kind: "tool", tokens: 2_000, loaded: true },
          },
          {
            id: "res-after",
            candidate: false,
            compact: true,
            item: { kind: "tool", tokens: 1_000, loaded: true, resident: true },
          },
          {
            id: "eq-e",
            candidate: true,
            item: { kind: "tool", tokens: 2_000, loaded: true },
          },
        ],
      });

      const minExplicit = calculateMinimumReleaseCount(
        scenario.explicitInput,
        36,
        scenario.explicitEligible,
      );
      const minCompacted = calculateMinimumReleaseCount(
        scenario.compactedInput,
        36,
        scenario.compactedEligible,
      );
      assert.equal(minExplicit.status, "possible");
      assert.deepEqual(minExplicit, minCompacted);

      const { explicitBaseline } = assertEquivalentSubstituteChoices({
        scenario,
        boundary: 36,
        removedIds: ["eq-b", "eq-d"],
        expectedSubstitutes: [
          { removedId: "eq-b", replacementIds: ["eq-a", "eq-c", "eq-e"] },
          { removedId: "eq-d", replacementIds: ["eq-a", "eq-c", "eq-e"] },
        ],
      });
      assert.equal(explicitBaseline.contextCapacity, 108_000);
      assert.equal(explicitBaseline.itemCount, 8);
      assert.equal(explicitBaseline.tokensUsed, 18_000);
    },
  );

  await t.test(
    "unequal candidates with shifted indexes and non-interchangeable plan substitutes",
    () => {
      const scenario = buildScenario({
        freeContext: 88,
        includeResidentIdsInEligible: true,
        entries: [
          {
            id: "res-1",
            candidate: false,
            compact: true,
            item: { kind: "skill", tokens: 6, loaded: true, resident: true },
          },
          {
            id: "cand-10",
            candidate: true,
            item: { kind: "tool", tokens: 10, loaded: true },
          },
          {
            id: "res-2",
            candidate: false,
            compact: true,
            item: {
              kind: "skill",
              tokens: 4,
              loaded: false,
              inContext: true,
              resident: true,
            },
          },
          {
            id: "cand-8",
            candidate: true,
            item: { kind: "tool", tokens: 8, loaded: true },
          },
          {
            id: "cand-6",
            candidate: true,
            item: { kind: "tool", tokens: 6, loaded: true },
          },
          {
            id: "res-3",
            candidate: false,
            compact: true,
            item: { kind: "tool", tokens: 2, loaded: true, resident: true },
          },
          {
            id: "cand-4",
            candidate: true,
            item: { kind: "tool", tokens: 4, loaded: true },
          },
        ],
      });

      // Candidate indexes shift when resident items are compacted.
      assert.deepEqual([...scenario.explicitIdToIndex.values()], [1, 3, 4, 6]);
      assert.deepEqual([...scenario.compactedIdToIndex.values()], [0, 1, 2, 3]);

      // Total capacity is 88 + 12 = 100. Removing cand-10 and cand-4 (14)
      // leaves 2 resident + 2 candidates = count 4 and 12 + 14 = 26 tokens -> score 67.
      const { explicitBaseline } = assertEquivalentSubstituteChoices({
        scenario,
        boundary: 68,
        removedIds: ["cand-10", "cand-4"],
        expectedSubstitutes: [
          { removedId: "cand-10", replacementIds: [] },
          { removedId: "cand-4", replacementIds: ["cand-8", "cand-6"] },
        ],
      });
      assert.equal(explicitBaseline.contextCapacity, 100);
      assert.equal(explicitBaseline.itemCount, 7);
      assert.equal(explicitBaseline.tokensUsed, 40);
    },
  );

  await t.test(
    "resident skill that grew after measurement preserves capacity, tokens, and candidate exclusion",
    () => {
      const scenario = buildScenario({
        freeContext: 100_000,
        includeResidentIdsInEligible: true,
        entries: [
          {
            id: "res-grown-skill",
            candidate: false,
            compact: false,
            item: {
              kind: "skill",
              tokens: 9_000,
              loaded: true,
              resident: true,
              residentTokens: 5_000,
            },
          },
          {
            id: "res-unrelated-1",
            candidate: false,
            compact: true,
            item: { kind: "tool", tokens: 3_000, loaded: true, resident: true },
          },
          {
            id: "cand-large",
            candidate: true,
            item: { kind: "tool", tokens: 6_000, loaded: true },
          },
          {
            id: "res-unrelated-2",
            candidate: false,
            compact: true,
            item: {
              kind: "skill",
              tokens: 2_000,
              loaded: false,
              inContext: true,
              resident: true,
            },
          },
          {
            id: "cand-mid",
            candidate: true,
            item: { kind: "tool", tokens: 4_000, loaded: true },
          },
          {
            id: "cand-small",
            candidate: true,
            item: { kind: "tool", tokens: 2_000, loaded: true },
          },
        ],
      });

      const minResult = calculateMinimumReleaseCount(
        scenario.explicitInput,
        53,
        scenario.explicitEligible,
      );
      assert.equal(minResult.status, "possible");
      assert.equal(minResult.count, 1);

      const { explicitBaseline } = assertEquivalentSubstituteChoices({
        scenario,
        boundary: 53,
        removedIds: ["cand-large"],
        expectedSubstitutes: [
          { removedId: "cand-large", replacementIds: ["cand-mid"] },
        ],
      });

      // Capacity uses measured resident tokens (5_000 + 3_000 + 2_000 = 10_000),
      // while tokensUsed includes the grown skill's current 9_000 tokens.
      assert.equal(explicitBaseline.contextCapacity, 110_000);
      assert.equal(explicitBaseline.itemCount, 6);
      assert.equal(explicitBaseline.tokensUsed, 26_000);

      // Folding the grown skill's current tokens directly into residentTokens
      // would change the measurement baseline capacity from 110_000 to 114_000.
      const naivelyCompacted = calculateLoadScore({
        items: scenario.compactedInput.items.filter((item) => !item.resident),
        freeContext: scenario.compactedInput.freeContext,
        residentCount: 3,
        residentTokens: 14_000,
        multiplier: 5,
      });
      assert.equal(naivelyCompacted.contextCapacity, 114_000);
      assert.notEqual(
        naivelyCompacted.contextCapacity,
        explicitBaseline.contextCapacity,
      );
    },
  );

  await t.test(
    "one-token difference at the displayed slow-down warning threshold (50)",
    () => {
      const scenario = buildScenario({
        freeContext: 192_000,
        includeResidentIdsInEligible: true,
        entries: [
          {
            id: "res-a",
            candidate: false,
            compact: true,
            item: {
              kind: "skill",
              tokens: 5_000,
              loaded: true,
              resident: true,
            },
          },
          {
            id: "cand-remove",
            candidate: true,
            item: { kind: "tool", tokens: 15_180, loaded: true },
          },
          {
            id: "res-b",
            candidate: false,
            compact: true,
            item: {
              kind: "skill",
              tokens: 3_000,
              loaded: false,
              inContext: true,
              resident: true,
            },
          },
          {
            id: "cand-fit",
            candidate: true,
            item: { kind: "tool", tokens: 15_180, loaded: true },
          },
          {
            id: "cand-over",
            candidate: true,
            item: { kind: "tool", tokens: 15_179, loaded: true },
          },
        ],
      });

      // Capacity is 192_000 + 8_000 = 200_000; count after removing 1 candidate is 4.
      // Leaving 38_359 tokens displays "49.9" (warning, < 50).
      // Leaving 38_360 tokens displays "50" (slow-down, >= 50).
      const { explicitBaseline } = assertEquivalentSubstituteChoices({
        scenario,
        boundary: 50,
        removedIds: ["cand-remove"],
        expectedSubstitutes: [
          { removedId: "cand-remove", replacementIds: ["cand-fit"] },
        ],
      });
      assert.equal(explicitBaseline.contextCapacity, 200_000);
      assert.equal(explicitBaseline.itemCount, 5);
      assert.equal(explicitBaseline.tokensUsed, 53_539);

      const fitScore = scoreWithRemoved(scenario.compactedInput, [
        scenario.compactedIdToIndex.get("cand-fit"),
      ]);
      const overScore = scoreWithRemoved(scenario.compactedInput, [
        scenario.compactedIdToIndex.get("cand-over"),
      ]);
      assert.equal(fitScore.tokensUsed, 38_359);
      assert.equal(fitScore.display, "49.9");
      assert.equal(fitScore.level, "warning");
      assert.equal(overScore.tokensUsed, 38_360);
      assert.equal(overScore.display, "50");
      assert.equal(overScore.level, "slow-down");
    },
  );
});
