import test from "node:test";
import assert from "node:assert/strict";
import {
  calculateLoadScore,
  exactLoadScoreRaw,
} from "../packages/core/src/load-score.ts";
import { calculateMinimumReleaseCount } from "../packages/core/src/score-minimum-release-count.ts";
import { calculateRemovalSubstitutes } from "../packages/core/src/score-removal-substitutes.ts";

const SCALE_FACTORS = [1, 2, 3, 7, 64, 1000];

function scaleExact(value, factor) {
  const scaled = value * factor;
  assert.equal(
    Number.isFinite(scaled) && Number.isSafeInteger(scaled),
    true,
    `expected exact safe integer when scaling ${value} by ${factor}`,
  );
  assert.equal(scaled / factor, value);
  return scaled;
}

function scaleInput(input, factor) {
  return {
    ...input,
    items: input.items.map((item) => ({
      ...item,
      tokens: scaleExact(item.tokens, factor),
      ...(item.residentTokens !== undefined
        ? { residentTokens: scaleExact(item.residentTokens, factor) }
        : {}),
    })),
    ...(input.totalContext !== undefined
      ? { totalContext: scaleExact(input.totalContext, factor) }
      : {}),
    ...(input.freeContext !== undefined
      ? { freeContext: scaleExact(input.freeContext, factor) }
      : {}),
    ...(input.residentTokens !== undefined
      ? { residentTokens: scaleExact(input.residentTokens, factor) }
      : {}),
  };
}

function scoreWithout(input, removedIndexes) {
  const removed = new Set(removedIndexes);
  return calculateLoadScore({
    ...input,
    items: input.items.map((item, index) =>
      removed.has(index) ? { ...item, loaded: false } : item,
    ),
  });
}

function independentEligible(input, requestedIndexes) {
  const seen = new Set();
  return requestedIndexes.filter((index) => {
    if (
      !Number.isInteger(index) ||
      index < 0 ||
      index >= input.items.length ||
      seen.has(index)
    ) {
      return false;
    }
    seen.add(index);
    const item = input.items[index];
    return (
      item.loaded &&
      !item.resident &&
      item.inContext === undefined &&
      item.residentTokens === undefined &&
      !(item.kind === "tool" && item.definitionInContext === false)
    );
  });
}

function enumerateMinimumRelease(input, boundary, eligibleIndexes) {
  const baseline = calculateLoadScore(input);
  if (baseline.display === "unknown") {
    return {
      status: "unknown",
      count: null,
      projectedScore: "unknown",
      optimalSets: [],
    };
  }
  if (Number(baseline.display) < boundary) {
    return {
      status: "target-met",
      count: 0,
      projectedScore: baseline.display,
      optimalSets: [[]],
    };
  }

  const eligible = independentEligible(input, eligibleIndexes);
  let bestCount = null;
  let optimalSets = [];

  for (let mask = 1; mask < 1 << eligible.length; mask += 1) {
    const subset = [];
    for (let bit = 0; bit < eligible.length; bit += 1) {
      if (mask & (1 << bit)) subset.push(eligible[bit]);
    }
    if (bestCount !== null && subset.length > bestCount) continue;

    const score = scoreWithout(input, subset);
    if (Number(score.display) < boundary) {
      if (bestCount === null || subset.length < bestCount) {
        bestCount = subset.length;
        optimalSets = [{ subset, projectedScore: score.display }];
      } else {
        optimalSets.push({ subset, projectedScore: score.display });
      }
    }
  }

  if (bestCount === null) {
    return {
      status: "impossible",
      count: null,
      projectedScore: scoreWithout(input, eligible).display,
      optimalSets: [],
    };
  }

  return {
    status: "possible",
    count: bestCount,
    projectedScore: optimalSets[0].projectedScore,
    optimalSets,
  };
}

function independentSubstitutes(
  input,
  boundary,
  eligibleIndexes,
  removedIndexes,
) {
  const eligible = independentEligible(input, eligibleIndexes);
  const removedSet = new Set(removedIndexes);
  const kept = eligible.filter((index) => !removedSet.has(index));
  return removedIndexes.map((removedIndex) => ({
    removedIndex,
    replacementIndexes: kept.filter((candidateIndex) => {
      const swapped = removedIndexes.map((index) =>
        index === removedIndex ? candidateIndex : index,
      );
      return Number(scoreWithout(input, swapped).display) < boundary;
    }),
  }));
}

function assertExactRawEqual(actual, expected) {
  if (actual === null || expected === null) {
    assert.equal(actual, expected);
    return;
  }
  assert.equal(
    actual.numerator * expected.denominator,
    expected.numerator * actual.denominator,
  );
}

test("minimum release counts and substitutes are invariant under exact token unit rescaling", async (t) => {
  await t.test(
    "mixed load with tied removable costs, retained skill, measured residents, and absent tool definition",
    () => {
      // Total capacity from freeContext + resident items:
      // 1800 + 120 (item 4) + 100 (item 5, residentTokens) + 80 (unlisted) = 2100.
      const baseInput = {
        items: [
          { kind: "tool", tokens: 160, loaded: true }, // 0: eligible
          { kind: "tool", tokens: 120, loaded: true }, // 1: eligible (tied)
          { kind: "skill", tokens: 120, loaded: true }, // 2: eligible (tied)
          { kind: "tool", tokens: 80, loaded: true }, // 3: eligible
          { kind: "tool", tokens: 120, loaded: true, resident: true }, // 4: resident
          {
            kind: "skill",
            tokens: 140,
            loaded: true,
            resident: true,
            residentTokens: 100,
          }, // 5: resident with measured residentTokens
          { kind: "skill", tokens: 90, loaded: false, inContext: true }, // 6: retained skill
          {
            kind: "tool",
            tokens: 500,
            loaded: true,
            definitionInContext: false,
          }, // 7: definition absent
        ],
        freeContext: 1800,
        residentTokens: 80,
        residentCount: 1,
        multiplier: 5,
      };
      const allIndexes = baseInput.items.map((_, index) => index);
      // Removing {0, 1} or {0, 2} scores 78; {0, 3} or {1, 2} scores 82.8;
      // {1, 3} or {2, 3} scores 87.5; removing any single item scores >= 92.8.
      const boundary = 83;

      const baseEnum = enumerateMinimumRelease(baseInput, boundary, allIndexes);
      assert.equal(baseEnum.status, "possible");
      assert.equal(baseEnum.count, 2);
      assert.ok(baseEnum.optimalSets.length >= 2);

      const baseMinimum = calculateMinimumReleaseCount(
        baseInput,
        boundary,
        allIndexes,
      );
      assert.equal(baseMinimum.status, baseEnum.status);
      assert.equal(baseMinimum.count, baseEnum.count);

      const baseSubByPlan = baseEnum.optimalSets.map(({ subset }) => ({
        subset,
        result: calculateRemovalSubstitutes(
          baseInput,
          boundary,
          allIndexes,
          subset,
        ),
      }));

      for (const { subset, result } of baseSubByPlan) {
        assert.equal(result.status, "possible");
        assert.equal(result.minimumCount, baseEnum.count);
        assert.equal(
          result.projectedScore,
          scoreWithout(baseInput, subset).display,
        );
        assert.deepEqual(
          result.substitutes,
          independentSubstitutes(baseInput, boundary, allIndexes, subset),
        );
      }

      for (const factor of SCALE_FACTORS) {
        const scaled = scaleInput(baseInput, factor);
        const snapshot = structuredClone(scaled);

        const scaledEnum = enumerateMinimumRelease(
          scaled,
          boundary,
          allIndexes,
        );
        assert.deepEqual(scaledEnum, baseEnum);

        const scaledMinimum = calculateMinimumReleaseCount(
          scaled,
          boundary,
          allIndexes,
        );
        assert.deepEqual(scaledMinimum, baseMinimum);
        assert.equal(scaledMinimum.status, scaledEnum.status);
        assert.equal(scaledMinimum.count, scaledEnum.count);

        for (const { subset, result: expectedResult } of baseSubByPlan) {
          const scaledResult = calculateRemovalSubstitutes(
            scaled,
            boundary,
            allIndexes,
            subset,
          );
          assert.deepEqual(scaledResult, expectedResult);
          assert.deepEqual(
            scaledResult.substitutes,
            independentSubstitutes(scaled, boundary, allIndexes, subset),
          );
          assertExactRawEqual(
            exactLoadScoreRaw({
              ...scaled,
              items: scaled.items.map((item, idx) =>
                subset.includes(idx) ? { ...item, loaded: false } : item,
              ),
            }),
            exactLoadScoreRaw({
              ...baseInput,
              items: baseInput.items.map((item, idx) =>
                subset.includes(idx) ? { ...item, loaded: false } : item,
              ),
            }),
          );
        }

        // Verify inputs were never mutated.
        assert.deepEqual(scaled, snapshot);
      }
    },
  );

  await t.test(
    "half-up tie that just fails the displayed boundary stays rejected after rescaling",
    () => {
      // With multiplier = 5 and capacity = 5000:
      // rawScore = (itemCount + 5 * tokens / 5000 * 100) / 2 = (10 * itemCount + tokens) / 20.
      // Baseline items:
      // - index 0 (eligible, 200 tokens)
      // - index 1 (eligible, 120 tokens, tied)
      // - index 2 (eligible, 120 tokens, tied)
      // - index 3 (retained skill, 100 tokens)
      // - index 4 (resident tool, 99 tokens)
      // - index 5 (tool definition absent, 600 tokens, excluded from score)
      // - unlisted resident (1 item, 30 tokens)
      // Removing [0] alone leaves count = 5, tokens = 469 -> 519/20 = 25.95 -> "26" (fails < 23.5).
      // Removing [0, 1] or [0, 2] leaves count = 4, tokens = 349 -> 389/20 = 19.45 -> "19.5" (< 23.5).
      // Removing [1, 2] leaves count = 4, tokens = 429 -> 469/20 = 23.45 (exact half-up tie) -> "23.5" (fails < 23.5).
      const baseInput = {
        items: [
          { kind: "tool", tokens: 200, loaded: true }, // 0: eligible
          { kind: "tool", tokens: 120, loaded: true }, // 1: eligible (tied)
          { kind: "tool", tokens: 120, loaded: true }, // 2: eligible (tied)
          { kind: "skill", tokens: 100, loaded: false, inContext: true }, // 3: retained skill
          { kind: "tool", tokens: 99, loaded: true, resident: true }, // 4: measured resident
          {
            kind: "tool",
            tokens: 600,
            loaded: true,
            definitionInContext: false,
          }, // 5: absent definition
        ],
        freeContext: 4871, // 4871 + 99 + 30 = 5000
        residentTokens: 30,
        residentCount: 1,
        multiplier: 5,
      };
      const allIndexes = baseInput.items.map((_, index) => index);
      const boundary = 23.5;

      // Confirm the exact half-up tie when removing [1, 2].
      const tieScore = scoreWithout(baseInput, [1, 2]);
      assertExactRawEqual(
        exactLoadScoreRaw({
          ...baseInput,
          items: baseInput.items.map((item, idx) =>
            idx === 1 || idx === 2 ? { ...item, loaded: false } : item,
          ),
        }),
        { numerator: 469n, denominator: 20n },
      );
      assert.equal(tieScore.display, "23.5");
      assert.equal(Number(tieScore.display) < boundary, false);

      const baseEnum = enumerateMinimumRelease(baseInput, boundary, allIndexes);
      assert.equal(baseEnum.status, "possible");
      assert.equal(baseEnum.count, 2);

      for (const factor of SCALE_FACTORS) {
        const scaled = scaleInput(baseInput, factor);

        const scaledTie = scoreWithout(scaled, [1, 2]);
        assert.equal(scaledTie.display, "23.5");
        assert.equal(Number(scaledTie.display) < boundary, false);
        assertExactRawEqual(
          exactLoadScoreRaw({
            ...scaled,
            items: scaled.items.map((item, idx) =>
              idx === 1 || idx === 2 ? { ...item, loaded: false } : item,
            ),
          }),
          { numerator: 469n, denominator: 20n },
        );

        const scaledEnum = enumerateMinimumRelease(
          scaled,
          boundary,
          allIndexes,
        );
        assert.deepEqual(scaledEnum, baseEnum);

        const minimum = calculateMinimumReleaseCount(
          scaled,
          boundary,
          allIndexes,
        );
        assert.equal(minimum.status, "possible");
        assert.equal(minimum.count, 2);

        // Removing [0, 1] leaves item 2 as a valid substitute for 1, not for 0
        // (swapping 0 with 2 gives the exact 23.45 -> "23.5" half-up tie that fails < 23.5).
        const subs01 = calculateRemovalSubstitutes(
          scaled,
          boundary,
          allIndexes,
          [0, 1],
        );
        assert.deepEqual(subs01, {
          status: "possible",
          minimumCount: 2,
          projectedScore: "19.5",
          substitutes: [
            { removedIndex: 0, replacementIndexes: [] },
            { removedIndex: 1, replacementIndexes: [2] },
          ],
        });
        assert.deepEqual(
          subs01.substitutes,
          independentSubstitutes(scaled, boundary, allIndexes, [0, 1]),
        );

        // Removing [1, 2] itself is rejected because it hits the half-up tie at the boundary.
        assert.throws(
          () =>
            calculateRemovalSubstitutes(scaled, boundary, allIndexes, [1, 2]),
          RangeError,
        );
      }
    },
  );

  await t.test("impossible target stays impossible after rescaling", () => {
    const baseInput = {
      items: [
        { kind: "tool", tokens: 40, loaded: true }, // 0: eligible (tied)
        { kind: "tool", tokens: 40, loaded: true }, // 1: eligible (tied)
        { kind: "skill", tokens: 200, loaded: false, inContext: true }, // 2: retained skill
        { kind: "tool", tokens: 150, loaded: true, resident: true }, // 3: resident
        {
          kind: "tool",
          tokens: 500,
          loaded: true,
          definitionInContext: false,
        }, // 4: absent definition
      ],
      freeContext: 800, // 800 + 150 + 50 = 1000
      residentTokens: 50,
      residentCount: 1,
      multiplier: 5,
    };
    const allIndexes = baseInput.items.map((_, index) => index);
    // Even after removing both eligible tools, remaining count = 3, tokens = 400.
    // score = (3 + 5 * 400 / 1000 * 100) / 2 = (3 + 200) / 2 = 101.5.
    const boundary = 100;

    const baseEnum = enumerateMinimumRelease(baseInput, boundary, allIndexes);
    assert.equal(baseEnum.status, "impossible");

    for (const factor of SCALE_FACTORS) {
      const scaled = scaleInput(baseInput, factor);
      const scaledEnum = enumerateMinimumRelease(scaled, boundary, allIndexes);
      assert.deepEqual(scaledEnum, baseEnum);

      const minimum = calculateMinimumReleaseCount(
        scaled,
        boundary,
        allIndexes,
      );
      assert.deepEqual(minimum, {
        status: "impossible",
        count: null,
        projectedScore: baseEnum.projectedScore,
      });

      const substitutes = calculateRemovalSubstitutes(
        scaled,
        boundary,
        allIndexes,
        [],
      );
      assert.deepEqual(substitutes, {
        status: "impossible",
        minimumCount: null,
        projectedScore: baseEnum.projectedScore,
        substitutes: [],
      });
    }
  });

  await t.test("unknown capacity stays unknown after rescaling", () => {
    const baseInput = {
      items: [
        { kind: "tool", tokens: 60, loaded: true }, // 0: eligible (tied)
        { kind: "tool", tokens: 60, loaded: true }, // 1: eligible (tied)
        { kind: "skill", tokens: 50, loaded: false, inContext: true }, // 2: retained skill
        { kind: "tool", tokens: 40, loaded: true, resident: true }, // 3: resident
        {
          kind: "tool",
          tokens: 300,
          loaded: true,
          definitionInContext: false,
        }, // 4: absent definition
      ],
      residentTokens: 20,
      residentCount: 1,
      multiplier: 5,
    };
    const allIndexes = baseInput.items.map((_, index) => index);
    const boundary = 25;

    for (const factor of SCALE_FACTORS) {
      const scaled = scaleInput(baseInput, factor);
      const enumerated = enumerateMinimumRelease(scaled, boundary, allIndexes);
      assert.equal(enumerated.status, "unknown");

      const minimum = calculateMinimumReleaseCount(
        scaled,
        boundary,
        allIndexes,
      );
      assert.deepEqual(minimum, {
        status: "unknown",
        count: null,
        projectedScore: "unknown",
      });

      const substitutes = calculateRemovalSubstitutes(
        scaled,
        boundary,
        allIndexes,
        [],
      );
      assert.deepEqual(substitutes, {
        status: "unknown",
        minimumCount: null,
        projectedScore: "unknown",
        substitutes: [],
      });
    }
  });
});
