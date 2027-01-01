import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { explainScoreCrossingByItemCount } from "../packages/core/src/score-crossing-by-item-count.ts";

const makeResidentTools = (count, tokensEach) =>
  Array.from({ length: count }, () => ({
    kind: "tool",
    tokens: tokensEach,
    loaded: true,
    resident: true,
  }));

const makeLoadedTools = (count, tokensEach) =>
  Array.from({ length: count }, () => ({
    kind: "tool",
    tokens: tokensEach,
    loaded: true,
  }));

/**
 * Builds equivalent snapshots for the same load:
 * - individual lists stable residents explicitly in `items`
 * - summarized moves stable residents into `residentCount` and `residentTokens`
 * Changing items remain explicit in both forms.
 */
function buildEquivalentPair({
  residentCount,
  residentTokensEach,
  changingItems = [],
  ...context
}) {
  const stableResidents = makeResidentTools(residentCount, residentTokensEach);
  const individual = {
    ...context,
    items: [...stableResidents, ...changingItems],
  };
  const summarized = {
    ...context,
    residentCount,
    residentTokens: residentCount * residentTokensEach,
    items: [...changingItems],
  };
  return { individual, summarized };
}

function assertEquivalentCrossing(pair) {
  const fromIndividual = explainScoreCrossingByItemCount(pair.individual);
  const fromSummarized = explainScoreCrossingByItemCount(pair.summarized);

  assert.deepEqual(fromSummarized, fromIndividual);

  // Independently construct calculateLoadScore inputs for actual and countOnly.
  const independentActualIndividual = calculateLoadScore({
    ...pair.individual,
    items: [...pair.individual.items],
  });
  const independentCountOnlyIndividual = calculateLoadScore({
    ...pair.individual,
    items: [...pair.individual.items],
    multiplier: 0,
  });
  const independentActualSummarized = calculateLoadScore({
    ...pair.summarized,
    items: [...pair.summarized.items],
  });
  const independentCountOnlySummarized = calculateLoadScore({
    ...pair.summarized,
    items: [...pair.summarized.items],
    multiplier: 0,
  });

  assert.deepEqual(fromIndividual.actual, independentActualIndividual);
  assert.deepEqual(fromIndividual.countOnly, independentCountOnlyIndividual);
  assert.deepEqual(fromSummarized.actual, independentActualSummarized);
  assert.deepEqual(fromSummarized.countOnly, independentCountOnlySummarized);

  return fromIndividual;
}

test("matches the documented 20 resident tools with 26,000 free at the 56.9 baseline", () => {
  const pair = buildEquivalentPair({
    residentCount: 20,
    residentTokensEach: 300,
    freeContext: 26_000,
  });

  const result = assertEquivalentCrossing(pair);
  assert.equal(result.status, "known");
  assert.equal(result.actual.itemCount, 20);
  assert.equal(result.actual.tokensUsed, 6_000);
  assert.equal(result.actual.contextCapacity, 32_000);
  assert.equal(result.actual.rawScore, 56.875);
  assert.equal(result.actual.display, "56.9");
  assert.equal(result.actual.level, "slow-down");
  assert.equal(result.countOnly.itemCount, 20);
  assert.equal(result.countOnly.tokensUsed, 6_000);
  assert.equal(result.countOnly.contextCapacity, 32_000);
  assert.equal(result.countOnly.rawScore, 10);
  assert.equal(result.countOnly.display, "10");
  assert.equal(result.countOnly.level, "good");
  assert.deepEqual(result.levelsReachedOnlyByTokens, ["warning", "slow-down"]);
  assert.equal(result.itemCountAloneExplainsWarning, false);

  // Also matches scoring the same 20 tools before loading (32,000 free, 0 resident).
  const preLoad = explainScoreCrossingByItemCount({
    items: makeLoadedTools(20, 300),
    freeContext: 32_000,
  });
  assert.deepEqual(preLoad, result);
});

test("additions cross strong-warning on count alone, token component alone, and only together", async (t) => {
  // With 20 resident tools x 300 tokens (6,000) and freeContext 26,000 (capacity 32,000),
  // default multiplier 5 gives: rawScore = itemCount / 2 + tokensUsed / 128.
  const base = {
    residentCount: 20,
    residentTokensEach: 300,
    freeContext: 26_000,
  };

  await t.test("count alone reaches 75 strong-warning", () => {
    const before = assertEquivalentCrossing(
      buildEquivalentPair({
        ...base,
        changingItems: makeLoadedTools(129, 0),
      }),
    );
    assert.equal(before.countOnly.itemCount, 149);
    assert.equal(before.countOnly.display, "74.5");
    assert.equal(before.countOnly.level, "slow-down");

    const crossed = assertEquivalentCrossing(
      buildEquivalentPair({
        ...base,
        changingItems: makeLoadedTools(130, 0),
      }),
    );
    assert.equal(crossed.status, "known");
    assert.equal(crossed.countOnly.itemCount, 150);
    assert.equal(crossed.countOnly.display, "75");
    assert.equal(crossed.countOnly.level, "strong-warning");
    assert.equal(crossed.actual.itemCount, 150);
    assert.equal(crossed.actual.tokensUsed, 6_000);
    assert.equal(crossed.actual.contextCapacity, 32_000);
    assert.equal(crossed.actual.display, "121.9");
    assert.equal(crossed.actual.level, "strong-warning");
    assert.deepEqual(crossed.levelsReachedOnlyByTokens, []);
    assert.equal(crossed.itemCountAloneExplainsWarning, true);
  });

  await t.test("token component alone reaches 75 strong-warning", () => {
    // 1 added tool of 3,600 tokens brings tokensUsed to 9,600:
    // token term alone = 9,600 / 128 = 75.0 (strong-warning by itself),
    // countOnly = 21 / 2 = 10.5 (good).
    const crossed = assertEquivalentCrossing(
      buildEquivalentPair({
        ...base,
        changingItems: makeLoadedTools(1, 3_600),
      }),
    );
    assert.equal(crossed.status, "known");
    assert.equal(crossed.countOnly.itemCount, 21);
    assert.equal(crossed.countOnly.display, "10.5");
    assert.equal(crossed.countOnly.level, "good");
    assert.equal(crossed.actual.tokensUsed, 9_600);
    assert.equal(crossed.actual.contextCapacity, 32_000);
    const tokenTermOnly = crossed.actual.rawScore - crossed.countOnly.rawScore;
    assert.equal(tokenTermOnly, 75);
    assert.equal(crossed.actual.display, "85.5");
    assert.equal(crossed.actual.level, "strong-warning");
    assert.deepEqual(crossed.levelsReachedOnlyByTokens, [
      "warning",
      "slow-down",
      "strong-warning",
    ]);
    assert.equal(crossed.itemCountAloneExplainsWarning, false);
  });

  await t.test(
    "count and token component reach strong-warning only together",
    () => {
      // 25 added tools of 32 tokens each (800 tokens):
      // countOnly = 45 / 2 = 22.5 (good, < 75),
      // token term alone = 6,800 / 128 = 53.125 (< 75),
      // combined = 75.625 -> display "75.6" (strong-warning).
      const crossed = assertEquivalentCrossing(
        buildEquivalentPair({
          ...base,
          changingItems: makeLoadedTools(25, 32),
        }),
      );
      assert.equal(crossed.status, "known");
      assert.equal(crossed.countOnly.itemCount, 45);
      assert.equal(crossed.countOnly.display, "22.5");
      assert.equal(crossed.countOnly.level, "good");
      assert.equal(crossed.actual.tokensUsed, 6_800);
      assert.equal(crossed.actual.contextCapacity, 32_000);
      const tokenTermOnly =
        crossed.actual.rawScore - crossed.countOnly.rawScore;
      assert.equal(tokenTermOnly, 53.125);
      assert.ok(crossed.countOnly.rawScore < 75);
      assert.ok(tokenTermOnly < 75);
      assert.equal(crossed.actual.rawScore, 75.625);
      assert.equal(crossed.actual.display, "75.6");
      assert.equal(crossed.actual.level, "strong-warning");
      assert.deepEqual(crossed.levelsReachedOnlyByTokens, [
        "warning",
        "slow-down",
        "strong-warning",
      ]);
      assert.equal(crossed.itemCountAloneExplainsWarning, false);
    },
  );
});

test("retains original occupancy when a measured item grows and another is released", () => {
  // Stable residents: 20 x 300 = 6,000.
  // Explicit measured items: growing (400) + released (600) = 1,000.
  // With freeContext 25,000, original contextCapacity is 32,000 across every step.
  const base = {
    residentCount: 20,
    residentTokensEach: 300,
    freeContext: 25_000,
  };

  // Step 0: both measured items present at original size.
  const step0 = assertEquivalentCrossing(
    buildEquivalentPair({
      ...base,
      changingItems: [
        {
          kind: "tool",
          tokens: 400,
          loaded: true,
          resident: true,
          residentTokens: 400,
        },
        {
          kind: "tool",
          tokens: 600,
          loaded: true,
          resident: true,
          residentTokens: 600,
        },
      ],
    }),
  );
  assert.equal(step0.actual.itemCount, 22);
  assert.equal(step0.actual.tokensUsed, 7_000);
  assert.equal(step0.actual.contextCapacity, 32_000);
  assert.equal(step0.countOnly.contextCapacity, 32_000);
  assert.equal(step0.actual.rawScore, 22 / 2 + 7_000 / 128);
  assert.equal(step0.actual.display, "65.7");
  assert.equal(step0.actual.level, "slow-down");
  assert.deepEqual(step0.levelsReachedOnlyByTokens, ["warning", "slow-down"]);
  assert.equal(step0.itemCountAloneExplainsWarning, false);

  // Step 1: growing item expands to 1,200; released item leaves context while retaining 600.
  const step1 = assertEquivalentCrossing(
    buildEquivalentPair({
      ...base,
      changingItems: [
        {
          kind: "tool",
          tokens: 1_200,
          loaded: true,
          resident: true,
          residentTokens: 400,
        },
        {
          kind: "tool",
          tokens: 600,
          loaded: false,
          inContext: false,
          resident: true,
          residentTokens: 600,
        },
      ],
    }),
  );
  assert.equal(step1.actual.itemCount, 21);
  assert.equal(step1.actual.tokensUsed, 7_200);
  assert.equal(step1.actual.contextCapacity, 32_000);
  assert.equal(step1.countOnly.contextCapacity, 32_000);
  assert.equal(step1.actual.rawScore, 21 / 2 + 7_200 / 128);
  assert.equal(step1.actual.display, "66.8");
  assert.equal(step1.actual.level, "slow-down");
  assert.deepEqual(step1.levelsReachedOnlyByTokens, ["warning", "slow-down"]);
  assert.equal(step1.itemCountAloneExplainsWarning, false);

  // Step 2: growing item expands further to 2,256, crossing strong-warning while capacity stays 32,000.
  const step2 = assertEquivalentCrossing(
    buildEquivalentPair({
      ...base,
      changingItems: [
        {
          kind: "tool",
          tokens: 2_256,
          loaded: true,
          resident: true,
          residentTokens: 400,
        },
        {
          kind: "tool",
          tokens: 600,
          loaded: false,
          inContext: false,
          resident: true,
          residentTokens: 600,
        },
      ],
    }),
  );
  assert.equal(step2.actual.itemCount, 21);
  assert.equal(step2.actual.tokensUsed, 8_256);
  assert.equal(step2.actual.contextCapacity, 32_000);
  assert.equal(step2.countOnly.contextCapacity, 32_000);
  assert.equal(step2.actual.rawScore, 21 / 2 + 8_256 / 128);
  assert.equal(step2.actual.display, "75");
  assert.equal(step2.actual.level, "strong-warning");
  assert.deepEqual(step2.levelsReachedOnlyByTokens, [
    "warning",
    "slow-down",
    "strong-warning",
  ]);
  assert.equal(step2.itemCountAloneExplainsWarning, false);
});

test("keeps unknown and zero capacity consistent across resident representations", async (t) => {
  for (const [label, context] of [
    ["missing capacity", {}],
    ["zero totalContext", { totalContext: 0 }],
  ]) {
    await t.test(label, () => {
      const pair = buildEquivalentPair({
        residentCount: 20,
        residentTokensEach: 300,
        changingItems: makeLoadedTools(2, 150),
        ...context,
      });

      const result = assertEquivalentCrossing(pair);
      assert.equal(result.status, "unknown");
      assert.equal(result.actual.itemCount, 22);
      assert.equal(result.countOnly.itemCount, 22);
      assert.equal(result.actual.tokensUsed, 6_300);
      assert.equal(result.countOnly.tokensUsed, 6_300);
      assert.equal(result.actual.display, "unknown");
      assert.equal(result.countOnly.display, "unknown");
      assert.equal(result.actual.level, null);
      assert.equal(result.countOnly.level, null);
      assert.deepEqual(result.levelsReachedOnlyByTokens, []);
      assert.equal(result.itemCountAloneExplainsWarning, null);
    });
  }
});

test("preserves equivalence when multiplier changes", async (t) => {
  const base = {
    residentCount: 20,
    residentTokensEach: 300,
    freeContext: 26_000,
  };

  await t.test("lower multiplier 2 drops 56.9 baseline to warning", () => {
    const result = assertEquivalentCrossing(
      buildEquivalentPair({ ...base, multiplier: 2 }),
    );
    assert.equal(result.status, "known");
    assert.equal(result.countOnly.display, "10");
    assert.equal(result.countOnly.level, "good");
    assert.equal(result.actual.rawScore, 10 + 2 * (6_000 / 32_000) * 50);
    assert.equal(result.actual.display, "28.8");
    assert.equal(result.actual.level, "warning");
    assert.deepEqual(result.levelsReachedOnlyByTokens, ["warning"]);
    assert.equal(result.itemCountAloneExplainsWarning, false);
  });

  await t.test(
    "higher multiplier 8 raises 56.9 baseline to strong-warning",
    () => {
      const result = assertEquivalentCrossing(
        buildEquivalentPair({ ...base, multiplier: 8 }),
      );
      assert.equal(result.status, "known");
      assert.equal(result.countOnly.display, "10");
      assert.equal(result.countOnly.level, "good");
      assert.equal(result.actual.rawScore, 10 + 8 * (6_000 / 32_000) * 50);
      assert.equal(result.actual.display, "85");
      assert.equal(result.actual.level, "strong-warning");
      assert.deepEqual(result.levelsReachedOnlyByTokens, [
        "warning",
        "slow-down",
        "strong-warning",
      ]);
      assert.equal(result.itemCountAloneExplainsWarning, false);
    },
  );

  await t.test("zero multiplier attributes warning purely to count", () => {
    const result = assertEquivalentCrossing(
      buildEquivalentPair({
        ...base,
        changingItems: makeLoadedTools(30, 0),
        multiplier: 0,
      }),
    );
    assert.equal(result.status, "known");
    assert.equal(result.countOnly.display, "25");
    assert.equal(result.countOnly.level, "warning");
    assert.equal(result.actual.display, "25");
    assert.equal(result.actual.level, "warning");
    assert.deepEqual(result.levelsReachedOnlyByTokens, []);
    assert.equal(result.itemCountAloneExplainsWarning, true);
  });
});
