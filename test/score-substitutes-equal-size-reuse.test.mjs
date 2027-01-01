import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateMinimumReleaseCount } from "../packages/core/src/score-minimum-release-count.ts";
import { calculateRemovalSubstitutes } from "../packages/core/src/score-removal-substitutes.ts";

const tools = (tokens) =>
  tokens.map((value) => ({ kind: "tool", tokens: value, loaded: true }));

function filterEligible(input, indexes) {
  const seen = new Set();
  return indexes.filter((index) => {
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

function scoreWithout(input, removedIndexes) {
  const removed = new Set(removedIndexes);
  return calculateLoadScore({
    ...input,
    items: input.items.map((item, index) =>
      removed.has(index) ? { ...item, loaded: false } : item,
    ),
  }).display;
}

function bruteSubstitutes(input, boundary, eligibleIndexes, removedIndexes) {
  const eligible = filterEligible(input, eligibleIndexes);
  const removedSet = new Set(removedIndexes);
  const kept = eligible.filter((index) => !removedSet.has(index));
  return removedIndexes.map((removedIndex) => ({
    removedIndex,
    replacementIndexes: kept.filter((candidateIndex) => {
      const swapped = removedIndexes.map((index) =>
        index === removedIndex ? candidateIndex : index,
      );
      return Number(scoreWithout(input, swapped)) < boundary;
    }),
  }));
}

function countScoreMapCalls(input, fn) {
  let mapCalls = 0;
  const proxiedItems = new Proxy(input.items, {
    get(target, prop, receiver) {
      if (prop === "map") {
        return function (...args) {
          mapCalls += 1;
          return Array.prototype.map.apply(target, args);
        };
      }
      return Reflect.get(target, prop, receiver);
    },
  });
  const result = fn({ ...input, items: proxiedItems });
  return { result, mapCalls };
}

test("equal-size removed items preserve caller ordering and return independent arrays", () => {
  const input = {
    items: tools([8, 12, 8, 6, 4, 8, 7]),
    totalContext: 100,
    multiplier: 5,
  };
  const snapshot = structuredClone(input);
  const eligible = [6, 4, 2, 0, 5, 3, 1, 2, -1, 99];
  const boundary = 77.1;
  const minimum = calculateMinimumReleaseCount(input, boundary, eligible);
  assert.equal(minimum.status, "possible");
  assert.equal(minimum.count, 3);

  // Removed order is intentionally unsorted with equal-size items separated.
  const removed = [5, 0, 2];
  const actual = calculateRemovalSubstitutes(
    input,
    boundary,
    eligible,
    removed,
  );
  assert.equal(actual.status, "possible");
  assert.equal(actual.minimumCount, 3);
  assert.equal(actual.projectedScore, scoreWithout(input, removed));
  assert.deepEqual(
    actual.substitutes,
    bruteSubstitutes(input, boundary, eligible, removed),
  );
  assert.deepEqual(
    actual.substitutes.map((entry) => entry.removedIndex),
    removed,
  );

  // Mutating one result's replacementIndexes must not affect equal-size siblings.
  assert.notEqual(
    actual.substitutes[0].replacementIndexes,
    actual.substitutes[1].replacementIndexes,
  );
  assert.notEqual(
    actual.substitutes[1].replacementIndexes,
    actual.substitutes[2].replacementIndexes,
  );
  const originalFirst = actual.substitutes[0].replacementIndexes.slice();
  actual.substitutes[0].replacementIndexes.push(999);
  assert.deepEqual(actual.substitutes[1].replacementIndexes, originalFirst);
  assert.deepEqual(actual.substitutes[2].replacementIndexes, originalFirst);

  // Subsequent calls also receive fresh arrays unaffected by prior mutation.
  const second = calculateRemovalSubstitutes(
    input,
    boundary,
    eligible,
    removed,
  );
  assert.equal(second.status, "possible");
  assert.deepEqual(second.substitutes[0].replacementIndexes, originalFirst);
  assert.deepEqual(input, snapshot);
});

test("matches exhaustive single swaps for small mixed sets", async (t) => {
  await t.test(
    "distinct sizes that produce the same displayed baseline are not merged",
    () => {
      // With totalContext 100_000 and multiplier 5, 1 token changes raw score by 0.0025.
      // Items 0 (9_784) and 1 (9_785) both display "25" when left alone, and removing
      // either from the set displays the same baseline, but swapping against kept items
      // straddles the half-up rounding threshold differently.
      const input = {
        items: tools([9_784, 9_785, 9_784, 9_765, 9_764]),
        totalContext: 100_000,
        multiplier: 5,
      };
      // Check that removing [0] vs [1] produces the same displayed score.
      assert.equal(scoreWithout(input, [0]), scoreWithout(input, [1]));

      // Choose a boundary where exact token difference determines qualification.
      const eligible = [0, 1, 2, 3, 4];
      const removed = [0, 1];
      const remainingScore = Number(scoreWithout(input, removed));
      const boundary = Number((remainingScore + 0.1).toFixed(1));
      const minimum = calculateMinimumReleaseCount(input, boundary, eligible);
      assert.equal(minimum.status, "possible");
      assert.equal(minimum.count, 2);

      const actual = calculateRemovalSubstitutes(
        input,
        boundary,
        eligible,
        removed,
      );
      assert.equal(actual.status, "possible");
      assert.deepEqual(
        actual.substitutes,
        bruteSubstitutes(input, boundary, eligible, removed),
      );
    },
  );

  await t.test(
    "zero multiplier reuses equal-size results and matches exhaustive swaps",
    () => {
      const input = {
        items: tools([10, 0, 10, 5, 0, 7]),
        totalContext: 100,
        multiplier: 0,
      };
      const eligible = [0, 1, 2, 3, 4, 5];
      const removed = [2, 0];
      const boundary = 2.5;
      const minimum = calculateMinimumReleaseCount(input, boundary, eligible);
      assert.equal(minimum.status, "possible");
      assert.equal(minimum.count, 2);

      const actual = calculateRemovalSubstitutes(
        input,
        boundary,
        eligible,
        removed,
      );
      assert.equal(actual.status, "possible");
      assert.equal(actual.projectedScore, "2");
      assert.deepEqual(
        actual.substitutes,
        bruteSubstitutes(input, boundary, eligible, removed),
      );
    },
  );

  await t.test(
    "retained text, resident items, absent flag, and hidden definitions",
    () => {
      const input = {
        items: [
          { kind: "tool", tokens: 12, loaded: true },
          { kind: "skill", tokens: 12, loaded: true },
          { kind: "tool", tokens: 20, loaded: true, inContext: true },
          { kind: "tool", tokens: 900, loaded: true, inContext: false },
          {
            kind: "skill",
            tokens: 15,
            loaded: true,
            resident: true,
            residentTokens: 10,
          },
          {
            kind: "tool",
            tokens: 900,
            loaded: true,
            definitionInContext: false,
          },
          { kind: "skill", tokens: 11, loaded: true },
          { kind: "tool", tokens: 4, loaded: true },
        ],
        freeContext: 100,
        multiplier: 5,
      };
      const snapshot = structuredClone(input);
      const eligible = [0, 1, 2, 3, 4, 5, 6, 7];
      const removed = [1, 0];
      const boundary = Number(scoreWithout(input, removed)) + 0.1;
      const minimum = calculateMinimumReleaseCount(input, boundary, eligible);
      assert.equal(minimum.status, "possible");
      assert.equal(minimum.count, 2);

      const actual = calculateRemovalSubstitutes(
        input,
        boundary,
        eligible,
        removed,
      );
      assert.equal(actual.status, "possible");
      assert.equal(actual.projectedScore, scoreWithout(input, removed));
      assert.deepEqual(
        actual.substitutes,
        bruteSubstitutes(input, boundary, eligible, removed),
      );
      assert.deepEqual(input, snapshot);
    },
  );

  await t.test(
    "exact warning ties at half-up rounding boundaries match exhaustive swaps",
    () => {
      // With 49_950 tokens on 100_000 context (multiplier 2.5):
      // Wait — use exact tie: count = 2, tokens = 19_180, capacity = 100_000, multiplier = 5
      // rawScore = (2 + 5 * 19_180 / 100_000 * 100) / 2 = (2 + 95.9) / 2 = 48.95 -> displays "49".
      // At count = 2, tokens = 19_580 -> (2 + 97.9) / 2 = 49.95 -> displays "50" (slow-down tie).
      const input = {
        items: tools([10_000, 10_000, 9_790, 9_790, 9_789]),
        totalContext: 100_000,
        multiplier: 5,
      };
      const eligible = [0, 1, 2, 3, 4];
      const removed = [0, 1, 2];
      // Remaining: items 3 (9_790) + 4 (9_789) = 19_579 tokens, count = 2
      // rawScore = (2 + 97.895) / 2 = 49.9475 -> displays "49.9" < 50.
      assert.equal(scoreWithout(input, [0, 1, 2]), "49.9");
      // Swapping item 2 (9_790) with kept item 3 (9_790) stays 49.9; swapping 0 (10_000)
      // with kept item 3 (9_790) leaves 10_000 + 9_789 = 19_789 -> "50.5" >= 50.
      const boundary = 50;
      const minimum = calculateMinimumReleaseCount(input, boundary, eligible);
      assert.equal(minimum.status, "possible");
      assert.equal(minimum.count, 3);

      const actual = calculateRemovalSubstitutes(
        input,
        boundary,
        eligible,
        removed,
      );
      assert.equal(actual.status, "possible");
      assert.equal(actual.projectedScore, "49.9");
      assert.deepEqual(
        actual.substitutes,
        bruteSubstitutes(input, boundary, eligible, removed),
      );

      // Now test the exact .95 tie: 9_790 + 9_790 = 19_580 -> rawScore 49.95 -> displays "50".
      const tieInput = {
        items: tools([10_000, 10_000, 9_790, 9_790]),
        totalContext: 100_000,
        multiplier: 5,
      };
      assert.equal(scoreWithout(tieInput, [0, 1]), "50");
      assert.equal(scoreWithout(tieInput, [0, 1, 2]), "25");
      const tieActual = calculateRemovalSubstitutes(
        tieInput,
        50,
        [0, 1, 2, 3],
        [0, 1, 2],
      );
      assert.equal(tieActual.status, "possible");
      assert.deepEqual(
        tieActual.substitutes,
        bruteSubstitutes(tieInput, 50, [0, 1, 2, 3], [0, 1, 2]),
      );
    },
  );
});

test("preserves minimum-set validation without side effects", () => {
  const input = {
    items: tools([10, 10, 5, 5]),
    totalContext: 100,
    multiplier: 5,
  };
  const snapshot = structuredClone(input);
  const eligible = [0, 1, 2, 3];
  const boundary = 40;
  const minimum = calculateMinimumReleaseCount(input, boundary, eligible);
  assert.equal(minimum.status, "possible");
  assert.equal(minimum.count, 2);

  assert.throws(
    () => calculateRemovalSubstitutes(input, boundary, eligible, [0]),
    RangeError,
  );
  assert.throws(
    () => calculateRemovalSubstitutes(input, boundary, eligible, [0, 0]),
    RangeError,
  );
  assert.throws(
    () => calculateRemovalSubstitutes(input, boundary, eligible, [2, 3]),
    RangeError,
  );
  assert.throws(
    () => calculateRemovalSubstitutes(input, -1, eligible, [0, 1]),
    RangeError,
  );
  assert.deepEqual(input, snapshot);
});

test("wide repeated-size fixture with few qualifying alternatives reduces score work", () => {
  const removedCount = 24;
  const qualifyingKeptCount = 2;
  const nonQualifyingKeptCount = 38;
  const totalContext = 100_000;
  const multiplier = 5;
  const boundary = 72.6;

  const equalRemovedTokens = Array(removedCount).fill(1_000);
  const keptTokens = [
    ...Array(qualifyingKeptCount).fill(995),
    ...Array(nonQualifyingKeptCount).fill(500),
  ];

  const equalInput = {
    items: tools([...equalRemovedTokens, ...keptTokens]),
    totalContext,
    multiplier,
  };
  const distinctRemovedTokens = Array.from(
    { length: removedCount },
    (_, index) => 1_000 + index * 0.01,
  );
  const distinctInput = {
    items: tools([...distinctRemovedTokens, ...keptTokens]),
    totalContext,
    multiplier,
  };

  const eligible = equalInput.items.map((_, index) => index);
  const removed = Array.from({ length: removedCount }, (_, index) => index);
  const expectedQualifying = [removedCount, removedCount + 1];

  // Measure map calls from calculateMinimumReleaseCount separately so we isolate
  // the score work performed inside calculateRemovalSubstitutes itself.
  const equalMin = countScoreMapCalls(equalInput, (proxied) =>
    calculateMinimumReleaseCount(proxied, boundary, eligible),
  );
  const distinctMin = countScoreMapCalls(distinctInput, (proxied) =>
    calculateMinimumReleaseCount(proxied, boundary, eligible),
  );
  assert.equal(equalMin.result.status, "possible");
  assert.equal(equalMin.result.count, removedCount);
  assert.equal(distinctMin.result.status, "possible");
  assert.equal(distinctMin.result.count, removedCount);

  const equalRun = countScoreMapCalls(equalInput, (proxied) =>
    calculateRemovalSubstitutes(proxied, boundary, eligible, removed),
  );
  const distinctRun = countScoreMapCalls(distinctInput, (proxied) =>
    calculateRemovalSubstitutes(proxied, boundary, eligible, removed),
  );

  assert.equal(equalRun.result.status, "possible");
  assert.equal(equalRun.result.substitutes.length, removedCount);
  for (const entry of equalRun.result.substitutes) {
    assert.deepEqual(entry.replacementIndexes, expectedQualifying);
  }
  assert.notEqual(
    equalRun.result.substitutes[0].replacementIndexes,
    equalRun.result.substitutes[1].replacementIndexes,
  );

  assert.equal(distinctRun.result.status, "possible");
  assert.equal(distinctRun.result.substitutes.length, removedCount);
  for (const entry of distinctRun.result.substitutes) {
    assert.deepEqual(entry.replacementIndexes, expectedQualifying);
  }

  // Isolate binary-search score evaluations inside calculateRemovalSubstitutes:
  // subtract calculateMinimumReleaseCount's map calls and the single projectedScore call.
  const equalSearchCalls = equalRun.mapCalls - equalMin.mapCalls - 1;
  const distinctSearchCalls = distinctRun.mapCalls - distinctMin.mapCalls - 1;

  // Binary search over 40 kept candidates takes at most ceil(log2(41)) = 6 probes
  // per distinct removed token size.
  const maxProbesPerSize = Math.ceil(
    Math.log2(qualifyingKeptCount + nonQualifyingKeptCount + 1),
  );
  assert.ok(
    equalSearchCalls > 0 && equalSearchCalls <= maxProbesPerSize,
    `expected at most ${maxProbesPerSize} search score calls for equal sizes, got ${equalSearchCalls}`,
  );
  assert.ok(
    distinctSearchCalls >= removedCount,
    `expected at least ${removedCount} search score calls for distinct sizes, got ${distinctSearchCalls}`,
  );
  assert.ok(
    equalSearchCalls < distinctSearchCalls / 10,
    `expected equal-size reuse (${equalSearchCalls}) to use far fewer calls than distinct sizes (${distinctSearchCalls})`,
  );
});
