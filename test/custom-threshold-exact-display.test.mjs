import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  DEFAULT_SCORE_SETTINGS,
  checkScoreSettings,
  openScoreSettings,
  scoreWithSettings,
} from "../packages/core/src/score-settings.ts";

function memoryFile(initial) {
  let content = initial;
  const writes = [];
  return {
    get content() {
      return content;
    },
    get writes() {
      return writes;
    },
    async read() {
      return content;
    },
    async replace(text) {
      writes.push(text);
      content = text;
    },
  };
}

// With totalContext = 50 and multiplier = 1:
// score = (itemCount + 1 * totalTokens / 50 * 100) / 2 = itemCount / 2 + totalTokens.
function inputForThreeItemScore(highTokens, lowTokens, decimalTokens) {
  return {
    items: [
      { kind: "tool", tokens: highTokens, loaded: true },
      { kind: "tool", tokens: lowTokens, loaded: true },
      { kind: "tool", tokens: decimalTokens, loaded: true },
    ],
    totalContext: 50,
  };
}

test("compares exact displayed tenths at a large whole threshold (2^53)", () => {
  const limit = 2 ** 53; // 9007199254740992
  assert.equal(Number("9007199254740991.9"), limit);

  const warningSettings = {
    warning: limit,
    slowDown: limit + 2,
    strongWarning: limit + 4,
    multiplier: 1,
  };
  const slowDownSettings = {
    warning: 1,
    slowDown: limit,
    strongWarning: limit + 2,
    multiplier: 1,
  };
  const strongWarningSettings = {
    warning: 1,
    slowDown: 2,
    strongWarning: limit,
    multiplier: 1,
  };

  // itemCount = 3 contributes 1.5; high + low = 9007199254740990.
  const below = inputForThreeItemScore(9_007_199_254_740_000, 990, 0.4);
  const exact = inputForThreeItemScore(9_007_199_254_740_000, 990, 0.5);
  const above = inputForThreeItemScore(9_007_199_254_740_000, 990, 0.6);

  assert.equal(
    scoreWithSettings(below, warningSettings).display,
    "9007199254740991.9",
  );
  assert.equal(scoreWithSettings(below, warningSettings).level, "good");
  assert.equal(
    scoreWithSettings(exact, warningSettings).display,
    "9007199254740992",
  );
  assert.equal(scoreWithSettings(exact, warningSettings).level, "warning");
  assert.equal(
    scoreWithSettings(above, warningSettings).display,
    "9007199254740992.1",
  );
  assert.equal(scoreWithSettings(above, warningSettings).level, "warning");

  assert.equal(scoreWithSettings(below, slowDownSettings).level, "warning");
  assert.equal(scoreWithSettings(exact, slowDownSettings).level, "slow-down");
  assert.equal(scoreWithSettings(above, slowDownSettings).level, "slow-down");

  assert.equal(
    scoreWithSettings(below, strongWarningSettings).level,
    "slow-down",
  );
  assert.equal(
    scoreWithSettings(exact, strongWarningSettings).level,
    "strong-warning",
  );
  assert.equal(
    scoreWithSettings(above, strongWarningSettings).level,
    "strong-warning",
  );
});

test("handles exponential notation in large threshold settings", () => {
  const limit = 1e21;
  assert.equal(limit.toString(), "1e+21");
  assert.equal(Number("999999999999999999999.9"), limit);

  const settings = {
    warning: limit,
    slowDown: 2e21,
    strongWarning: 3e21,
    multiplier: 1,
  };
  assert.deepEqual(checkScoreSettings(settings), { ok: true, settings });

  // itemCount = 3 contributes 1.5; 999999999999999e6.toString() is "999999999999999000000".
  const below = inputForThreeItemScore(999_999_999_999_999e6, 999_998, 0.4);
  const exact = inputForThreeItemScore(999_999_999_999_999e6, 999_998, 0.5);
  const above = inputForThreeItemScore(999_999_999_999_999e6, 999_998, 0.6);

  const belowScore = scoreWithSettings(below, settings);
  assert.equal(belowScore.display, "999999999999999999999.9");
  assert.equal(belowScore.level, "good");

  const exactScore = scoreWithSettings(exact, settings);
  assert.equal(exactScore.display, "1000000000000000000000");
  assert.equal(exactScore.level, "warning");

  const aboveScore = scoreWithSettings(above, settings);
  assert.equal(aboveScore.display, "1000000000000000000000.1");
  assert.equal(aboveScore.level, "warning");
});

test("preserves ordinary 24.9 and 25 boundaries, unknown context, and defaults", () => {
  // With totalContext = 50, multiplier = 1, 3 items: score = 1.5 + tokens.
  const at249 = inputForThreeItemScore(20, 3, 0.4);
  const at250 = inputForThreeItemScore(20, 3, 0.5);
  const custom = {
    warning: 25,
    slowDown: 50,
    strongWarning: 75,
    multiplier: 1,
  };

  assert.equal(scoreWithSettings(at249, custom).display, "24.9");
  assert.equal(scoreWithSettings(at249, custom).level, "good");
  assert.equal(scoreWithSettings(at250, custom).display, "25");
  assert.equal(scoreWithSettings(at250, custom).level, "warning");

  const unknownDefault = scoreWithSettings(
    { items: [{ kind: "tool", tokens: 100, loaded: true }] },
    DEFAULT_SCORE_SETTINGS,
  );
  assert.equal(unknownDefault.display, "unknown");
  assert.equal(unknownDefault.level, null);

  const unknownLarge = scoreWithSettings(
    { items: [{ kind: "tool", tokens: 100, loaded: true }], totalContext: 0 },
    { warning: 1e21, slowDown: 2e21, strongWarning: 3e21, multiplier: 1 },
  );
  assert.equal(unknownLarge.display, "unknown");
  assert.equal(unknownLarge.level, null);

  const defaultInput = {
    items: [
      { kind: "tool", tokens: 900, loaded: true },
      { kind: "skill", tokens: 600, loaded: true },
    ],
    totalContext: 200_000,
  };
  assert.deepEqual(
    scoreWithSettings(defaultInput, DEFAULT_SCORE_SETTINGS),
    calculateLoadScore(defaultInput),
  );
});

test("keeps existing accepted settings range and JSON serialization", async () => {
  const settings = {
    warning: 1e21,
    slowDown: 2e21,
    strongWarning: 3e21,
    multiplier: 2.25,
  };
  const file = memoryFile(undefined);
  const store = openScoreSettings(file);

  const saved = await store.save(settings);
  assert.deepEqual(saved, { ok: true, settings });
  assert.equal(file.content, JSON.stringify(settings, null, 2) + "\n");

  const loaded = await store.read();
  assert.deepEqual(loaded, { settings, problem: null });

  const restored = await store.restoreDefaults();
  assert.deepEqual(restored, DEFAULT_SCORE_SETTINGS);
  assert.equal(
    file.content,
    JSON.stringify(DEFAULT_SCORE_SETTINGS, null, 2) + "\n",
  );
});
