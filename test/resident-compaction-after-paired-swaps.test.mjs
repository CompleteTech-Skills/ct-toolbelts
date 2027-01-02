import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateMinimumReleaseCount } from "../packages/core/src/score-minimum-release-count.ts";
import { calculateRemovalSubstitutes } from "../packages/core/src/score-removal-substitutes.ts";

function scoreAfter(input, removedIndexes) {
  const removed = new Set(removedIndexes);
  return calculateLoadScore({
    ...input,
    items: input.items.map((item, index) =>
      removed.has(index) ? { ...item, loaded: false } : item,
    ),
  }).display;
}

function assertProjectedDisplays(input, boundary, eligible, removed, result) {
  assert.equal(result.status, "possible");
  assert.equal(result.minimumCount, removed.length);
  assert.equal(result.projectedScore, scoreAfter(input, removed));
  assert.ok(Number(result.projectedScore) < boundary);

  for (const { removedIndex, replacementIndexes } of result.substitutes) {
    for (const replacementIndex of replacementIndexes) {
      assert.ok(eligible.includes(replacementIndex));
      const swapped = removed.map((index) =>
        index === removedIndex ? replacementIndex : index,
      );
      assert.ok(Number(scoreAfter(input, swapped)) < boundary);
    }
  }
  assert.deepEqual(
    result.substitutes.map(({ removedIndex, replacementIndexes }) => ({
      removedIndex,
      replacementIndexes,
    })),
    removed.map((removedIndex) => ({
      removedIndex,
      replacementIndexes: eligible.filter((candidateIndex) => {
        if (removed.includes(candidateIndex)) return false;
        const swapped = removed.map((index) =>
          index === removedIndex ? candidateIndex : index,
        );
        return Number(scoreAfter(input, swapped)) < boundary;
      }),
    })),
  );
}

test("recomputes resident-aware substitutes after successive swaps", async (t) => {
  await t.test(
    "a shared substitute cannot satisfy two swaps; recalculate after accepting one",
    () => {
      const items = [
        {
          id: "resident-listed",
          kind: "tool",
          tokens: 8,
          loaded: true,
          resident: true,
          residentTokens: 8,
        },
        {
          id: "resident-grew",
          kind: "skill",
          tokens: 13,
          loaded: true,
          resident: true,
          residentTokens: 7,
        },
        {
          id: "resident-zero",
          kind: "tool",
          tokens: 0,
          loaded: true,
          resident: true,
          residentTokens: 0,
        },
        ...[30, 22, 18, 14, 10, 6, 0].map((tokens, index) => ({
          id: `new-${index}`,
          kind: "tool",
          tokens,
          loaded: true,
        })),
      ];
      const input = {
        items,
        freeContext: 100,
        multiplier: 5,
        residentCount: 1,
        residentTokens: 5,
      };
      const eligible = [3, 4, 5, 6, 7, 8, 9];
      const identities = items.map(({ id }) => id);
      const boundary = 120;
      const firstRemoved = [3, 4, 5, 6];

      assert.deepEqual(
        eligible.map((index) => identities[index]),
        ["new-0", "new-1", "new-2", "new-3", "new-4", "new-5", "new-6"],
      );
      const minimum = calculateMinimumReleaseCount(input, boundary, eligible);
      assert.deepEqual(minimum, {
        status: "possible",
        count: 4,
        projectedScore: scoreAfter(input, firstRemoved),
      });
      const first = calculateRemovalSubstitutes(
        input,
        boundary,
        eligible,
        firstRemoved,
      );
      assertProjectedDisplays(input, boundary, eligible, firstRemoved, first);
      assert.deepEqual(first.substitutes, [
        { removedIndex: 3, replacementIndexes: [] },
        { removedIndex: 4, replacementIndexes: [7] },
        { removedIndex: 5, replacementIndexes: [7, 8] },
        { removedIndex: 6, replacementIndexes: [7, 8] },
      ]);

      // Both swaps pass individually, but both would consume original identity 7.
      for (const removedIndex of [4, 5]) {
        const swap = first.substitutes
          .find((entry) => entry.removedIndex === removedIndex)
          .replacementIndexes.includes(7);
        assert.equal(swap, true);
        assert.ok(
          Number(
            scoreAfter(
              input,
              firstRemoved.map((index) => (index === removedIndex ? 7 : index)),
            ),
          ) < boundary,
        );
      }
      const simultaneous = firstRemoved.map((index) =>
        index === 4 || index === 5 ? 7 : index,
      );
      assert.notEqual(new Set(simultaneous).size, simultaneous.length);

      // Accept 4 -> 7, then ask for alternatives for the resulting removal set.
      const secondRemoved = [3, 5, 6, 7];
      assert.equal(identities[7], "new-4");
      assert.deepEqual(
        eligible.map((index) => identities[index]),
        ["new-0", "new-1", "new-2", "new-3", "new-4", "new-5", "new-6"],
      );
      const second = calculateRemovalSubstitutes(
        input,
        boundary,
        eligible,
        secondRemoved,
      );
      assertProjectedDisplays(input, boundary, eligible, secondRemoved, second);
      assert.deepEqual(second.substitutes, [
        { removedIndex: 3, replacementIndexes: [] },
        { removedIndex: 5, replacementIndexes: [4] },
        { removedIndex: 6, replacementIndexes: [4] },
        { removedIndex: 7, replacementIndexes: [4] },
      ]);
      assert.equal(second.projectedScore, scoreAfter(input, secondRemoved));
    },
  );

  await t.test(
    "half-up decimal ties use the displayed score at each projection",
    () => {
      const input = {
        items: [9_784, 9_784].map((tokens) => ({
          kind: "tool",
          tokens,
          loaded: true,
        })),
        totalContext: 100_000,
        multiplier: 5,
      };
      const eligible = [0, 1];

      assert.equal(scoreAfter(input, [0]), "25");
      const atTie = calculateRemovalSubstitutes(input, 25, eligible, [0, 1]);
      assertProjectedDisplays(input, 25, eligible, [0, 1], atTie);
      assert.equal(atTie.projectedScore, "0");
      assert.deepEqual(atTie.substitutes, [
        { removedIndex: 0, replacementIndexes: [] },
        { removedIndex: 1, replacementIndexes: [] },
      ]);

      const aboveTie = calculateRemovalSubstitutes(input, 25.1, eligible, [0]);
      assertProjectedDisplays(input, 25.1, eligible, [0], aboveTie);
      assert.equal(aboveTie.projectedScore, "25");
      assert.deepEqual(aboveTie.substitutes, [
        { removedIndex: 0, replacementIndexes: [1] },
      ]);
    },
  );
});
