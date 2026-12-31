import test from "node:test";
import assert from "node:assert/strict";
import { explainScoreCrossingByItemCount } from "../packages/core/src/score-crossing-by-item-count.ts";

const loadedTools = (count, tokensEach) =>
  Array.from({ length: count }, () => ({
    kind: "tool",
    tokens: tokensEach,
    loaded: true,
  }));

test("explains all five documented examples", async (t) => {
  const cases = [
    {
      name: "20 x 900 in 1,000,000 total",
      input: { items: loadedTools(20, 900), totalContext: 1_000_000 },
      actual: { rawScore: 14.5, display: "14.5", level: "good" },
      countOnly: { rawScore: 10, display: "10", level: "good" },
      tokenOnlyLevels: [],
      itemCountAloneExplainsWarning: false,
    },
    {
      name: "20 x 300 in 200,000 total",
      input: { items: loadedTools(20, 300), totalContext: 200_000 },
      actual: { rawScore: 17.5, display: "17.5", level: "good" },
      countOnly: { rawScore: 10, display: "10", level: "good" },
      tokenOnlyLevels: [],
      itemCountAloneExplainsWarning: false,
    },
    {
      name: "20 x 900 in 200,000 total",
      input: { items: loadedTools(20, 900), totalContext: 200_000 },
      actual: { rawScore: 32.5, display: "32.5", level: "warning" },
      countOnly: { rawScore: 10, display: "10", level: "good" },
      tokenOnlyLevels: ["warning"],
      itemCountAloneExplainsWarning: false,
    },
    {
      name: "20 x 300 in 32,000 free",
      input: { items: loadedTools(20, 300), freeContext: 32_000 },
      actual: { rawScore: 56.875, display: "56.9", level: "slow-down" },
      countOnly: { rawScore: 10, display: "10", level: "good" },
      tokenOnlyLevels: ["warning", "slow-down"],
      itemCountAloneExplainsWarning: false,
    },
    {
      name: "20 x 900 in 60,000 free",
      input: { items: loadedTools(20, 900), freeContext: 60_000 },
      actual: { rawScore: 85, display: "85", level: "strong-warning" },
      countOnly: { rawScore: 10, display: "10", level: "good" },
      tokenOnlyLevels: ["warning", "slow-down", "strong-warning"],
      itemCountAloneExplainsWarning: false,
    },
  ];

  for (const c of cases) {
    await t.test(c.name, () => {
      const result = explainScoreCrossingByItemCount(c.input);
      assert.equal(result.status, "known");
      assert.equal(result.actual.rawScore, c.actual.rawScore);
      assert.equal(result.actual.display, c.actual.display);
      assert.equal(result.actual.level, c.actual.level);
      assert.equal(result.countOnly.rawScore, c.countOnly.rawScore);
      assert.equal(result.countOnly.display, c.countOnly.display);
      assert.equal(result.countOnly.level, c.countOnly.level);
      assert.deepEqual(result.levelsReachedOnlyByTokens, c.tokenOnlyLevels);
      assert.equal(
        result.itemCountAloneExplainsWarning,
        c.itemCountAloneExplainsWarning,
      );
    });
  }
});

test("classifies 49, 50, 99, 100, 149 and 150 counted items with half-up crossings", async (t) => {
  // With totalContext = 100_000 and default multiplier = 5:
  // token term in score points = 5 * (tokens / 100_000 * 100) / 2 = tokens / 400.
  // So 180 tokens adds exactly 0.45 score points (e.g. 24.5 + 0.45 = 24.95 -> "25").
  // And 160 tokens adds exactly 0.40 score points (e.g. 24.5 + 0.40 = 24.9 -> "24.9").
  const makeItems = (count, firstTokens) =>
    Array.from({ length: count }, (_, index) => ({
      kind: "tool",
      tokens: index === 0 ? firstTokens : 0,
      loaded: true,
    }));

  const cases = [
    {
      name: "49 items, zero tokens stays good",
      count: 49,
      tokens: 0,
      countOnly: { display: "24.5", level: "good" },
      actual: { display: "24.5", level: "good" },
      levelsReachedOnlyByTokens: [],
      itemCountAloneExplainsWarning: false,
    },
    {
      name: "49 items, 0.40 token term stays 24.9 good",
      count: 49,
      tokens: 160,
      countOnly: { display: "24.5", level: "good" },
      actual: { display: "24.9", level: "good" },
      levelsReachedOnlyByTokens: [],
      itemCountAloneExplainsWarning: false,
    },
    {
      name: "49 items, 0.45 token term crosses half-up to 25 warning",
      count: 49,
      tokens: 180,
      countOnly: { display: "24.5", level: "good" },
      actual: { display: "25", level: "warning" },
      levelsReachedOnlyByTokens: ["warning"],
      itemCountAloneExplainsWarning: false,
    },
    {
      name: "50 items, zero tokens reaches warning from count alone",
      count: 50,
      tokens: 0,
      countOnly: { display: "25", level: "warning" },
      actual: { display: "25", level: "warning" },
      levelsReachedOnlyByTokens: [],
      itemCountAloneExplainsWarning: true,
    },
    {
      name: "99 items, 0.40 token term stays 49.9 warning",
      count: 99,
      tokens: 160,
      countOnly: { display: "49.5", level: "warning" },
      actual: { display: "49.9", level: "warning" },
      levelsReachedOnlyByTokens: [],
      itemCountAloneExplainsWarning: true,
    },
    {
      name: "99 items, 0.45 token term crosses half-up to 50 slow-down",
      count: 99,
      tokens: 180,
      countOnly: { display: "49.5", level: "warning" },
      actual: { display: "50", level: "slow-down" },
      levelsReachedOnlyByTokens: ["slow-down"],
      itemCountAloneExplainsWarning: false,
    },
    {
      name: "100 items, zero tokens reaches slow-down from count alone",
      count: 100,
      tokens: 0,
      countOnly: { display: "50", level: "slow-down" },
      actual: { display: "50", level: "slow-down" },
      levelsReachedOnlyByTokens: [],
      itemCountAloneExplainsWarning: true,
    },
    {
      name: "149 items, 0.40 token term stays 74.9 slow-down",
      count: 149,
      tokens: 160,
      countOnly: { display: "74.5", level: "slow-down" },
      actual: { display: "74.9", level: "slow-down" },
      levelsReachedOnlyByTokens: [],
      itemCountAloneExplainsWarning: true,
    },
    {
      name: "149 items, 0.45 token term crosses half-up to 75 strong-warning",
      count: 149,
      tokens: 180,
      countOnly: { display: "74.5", level: "slow-down" },
      actual: { display: "75", level: "strong-warning" },
      levelsReachedOnlyByTokens: ["strong-warning"],
      itemCountAloneExplainsWarning: false,
    },
    {
      name: "150 items, zero tokens reaches strong-warning from count alone",
      count: 150,
      tokens: 0,
      countOnly: { display: "75", level: "strong-warning" },
      actual: { display: "75", level: "strong-warning" },
      levelsReachedOnlyByTokens: [],
      itemCountAloneExplainsWarning: true,
    },
  ];

  for (const c of cases) {
    await t.test(c.name, () => {
      const result = explainScoreCrossingByItemCount({
        items: makeItems(c.count, c.tokens),
        totalContext: 100_000,
      });
      assert.equal(result.status, "known");
      assert.equal(result.actual.itemCount, c.count);
      assert.equal(result.countOnly.itemCount, c.count);
      assert.equal(result.countOnly.display, c.countOnly.display);
      assert.equal(result.countOnly.level, c.countOnly.level);
      assert.equal(result.actual.display, c.actual.display);
      assert.equal(result.actual.level, c.actual.level);
      assert.deepEqual(
        result.levelsReachedOnlyByTokens,
        c.levelsReachedOnlyByTokens,
      );
      assert.equal(
        result.itemCountAloneExplainsWarning,
        c.itemCountAloneExplainsWarning,
      );
    });
  }
});

test("preserves resident allowance and counts retained skills, unlisted residents and hidden definitions", () => {
  const result = explainScoreCrossingByItemCount({
    items: [
      // Retained unloaded skill (counted, contributes to resident allowance)
      { kind: "skill", tokens: 400, loaded: false, resident: true },
      // Retained skill kept in context after unload (counted)
      { kind: "skill", tokens: 100, loaded: false, inContext: true },
      // Listed resident tool whose residentTokens snapshot differs from current tokens
      {
        kind: "tool",
        tokens: 500,
        loaded: true,
        resident: true,
        residentTokens: 200,
      },
      // Hidden code-mode tool definition (not counted, not in tokensUsed)
      {
        kind: "tool",
        tokens: 900,
        loaded: true,
        definitionInContext: false,
      },
      // 45 additional zero-token loaded tools so counted items = 1 + 1 + 1 + 2 + 45 = 50
      ...loadedTools(45, 0),
    ],
    // Unlisted resident items: 2 items, 400 tokens
    residentCount: 2,
    residentTokens: 400,
    // freeContext = 9_000 + residentTokens (400 unlisted + 400 skill + 200 resident tool = 1_000) => capacity = 10_000
    freeContext: 9_000,
  });

  assert.equal(result.status, "known");
  assert.equal(result.actual.itemCount, 50);
  assert.equal(result.countOnly.itemCount, 50);
  // Both calculations keep the measured resident allowance intact
  assert.equal(result.actual.contextCapacity, 10_000);
  assert.equal(result.countOnly.contextCapacity, 10_000);
  assert.equal(result.actual.tokensUsed, 1_400);
  assert.equal(result.countOnly.tokensUsed, 1_400);
  // countOnly: 50 / 2 = 25 ("warning")
  assert.equal(result.countOnly.rawScore, 25);
  assert.equal(result.countOnly.display, "25");
  assert.equal(result.countOnly.level, "warning");
  // actual: (50 + 5 * 14) / 2 = 60 ("slow-down")
  assert.equal(result.actual.rawScore, (50 + 5 * ((1_400 / 10_000) * 100)) / 2);
  assert.equal(result.actual.display, "60");
  assert.equal(result.actual.level, "slow-down");
  assert.deepEqual(result.levelsReachedOnlyByTokens, ["slow-down"]);
  assert.equal(result.itemCountAloneExplainsWarning, false);
});

test("keeps unknown and zero capacity explicit", async (t) => {
  for (const [label, context] of [
    ["missing capacity", {}],
    ["zero totalContext", { totalContext: 0 }],
    ["zero freeContext with no residents", { freeContext: 0 }],
  ]) {
    await t.test(label, () => {
      const result = explainScoreCrossingByItemCount({
        items: loadedTools(50, 200),
        ...context,
      });
      assert.equal(result.status, "unknown");
      assert.equal(result.actual.itemCount, 50);
      assert.equal(result.countOnly.itemCount, 50);
      assert.equal(result.actual.display, "unknown");
      assert.equal(result.countOnly.display, "unknown");
      assert.equal(result.actual.level, null);
      assert.equal(result.countOnly.level, null);
      assert.deepEqual(result.levelsReachedOnlyByTokens, []);
      assert.equal(result.itemCountAloneExplainsWarning, null);
    });
  }
});

test("handles zero items and zero multiplier", () => {
  const empty = explainScoreCrossingByItemCount({
    items: [],
    totalContext: 100_000,
  });
  assert.equal(empty.status, "known");
  assert.equal(empty.actual.rawScore, 0);
  assert.equal(empty.countOnly.rawScore, 0);
  assert.equal(empty.actual.level, "good");
  assert.equal(empty.countOnly.level, "good");
  assert.deepEqual(empty.levelsReachedOnlyByTokens, []);
  assert.equal(empty.itemCountAloneExplainsWarning, false);

  const zeroMultiplier = explainScoreCrossingByItemCount({
    items: loadedTools(50, 10_000),
    totalContext: 100_000,
    multiplier: 0,
  });
  assert.equal(zeroMultiplier.status, "known");
  assert.equal(zeroMultiplier.actual.display, "25");
  assert.equal(zeroMultiplier.countOnly.display, "25");
  assert.deepEqual(zeroMultiplier.levelsReachedOnlyByTokens, []);
  assert.equal(zeroMultiplier.itemCountAloneExplainsWarning, true);
});

test("leaves the supplied input, multiplier and item records unchanged", () => {
  const items = [
    Object.freeze({ kind: "skill", tokens: 300, loaded: true, resident: true }),
    Object.freeze({
      kind: "tool",
      tokens: 900,
      loaded: true,
      definitionInContext: false,
    }),
  ];
  Object.freeze(items);
  const input = Object.freeze({
    items,
    freeContext: 10_000,
    multiplier: 7,
  });
  const snapshot = structuredClone(input);

  const result = explainScoreCrossingByItemCount(input);
  assert.equal(input.multiplier, 7);
  assert.deepEqual(input, snapshot);
  assert.equal(result.actual.itemCount, 1);
  assert.equal(result.countOnly.itemCount, 1);
  assert.equal(result.actual.contextCapacity, 10_300);
  assert.equal(result.countOnly.contextCapacity, 10_300);
});

test("rejects invalid inputs via calculateLoadScore", () => {
  assert.throws(
    () =>
      explainScoreCrossingByItemCount({
        items: loadedTools(1, 100),
        totalContext: 1_000,
        multiplier: -1,
      }),
    RangeError,
  );
  assert.throws(
    () =>
      explainScoreCrossingByItemCount({
        items: [],
        residentTokens: 100,
      }),
    RangeError,
  );
});
