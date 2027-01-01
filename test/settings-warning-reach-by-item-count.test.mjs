import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_SCORE_SETTINGS,
  scoreWithSettings,
} from "../packages/core/src/score-settings.ts";
import { explainSettingsWarningReachByItemCount } from "../packages/core/src/settings-warning-reach-by-item-count.ts";

const items = (count, tokens = 900) =>
  Array.from({ length: count }, () => ({
    kind: "tool",
    tokens,
    loaded: true,
  }));

test("reports the count floor at and just below each custom warning cutoff", () => {
  const forCount = (count, level, cutoff) => {
    const settings =
      level === "warning"
        ? { warning: cutoff, slowDown: cutoff + 25, strongWarning: cutoff + 50 }
        : level === "slow-down"
          ? {
              warning: Math.round((cutoff - 25) * 10) / 10,
              slowDown: cutoff,
              strongWarning: Math.round((cutoff + 25) * 10) / 10,
            }
          : {
              warning: Math.round((cutoff - 50) * 10) / 10,
              slowDown: Math.round((cutoff - 25) * 10) / 10,
              strongWarning: cutoff,
            };
    return explainSettingsWarningReachByItemCount(
      { items: items(count), totalContext: 1_000_000 },
      { ...DEFAULT_SCORE_SETTINGS, ...settings },
      { ...DEFAULT_SCORE_SETTINGS, ...settings },
    );
  };

  const atWarning = forCount(50, "warning", 25);
  assert.equal(atWarning.itemCountLowerBound, 25);
  assert.equal(atWarning.savedUnavoidableLevel, "warning");

  const aboveWarning = forCount(50, "warning", 25.1);
  assert.equal(aboveWarning.itemCountLowerBound, 25);
  assert.equal(aboveWarning.savedUnavoidableLevel, "good");

  const atSlowDown = forCount(100, "slow-down", 50);
  assert.equal(atSlowDown.savedUnavoidableLevel, "slow-down");
  const aboveSlowDown = forCount(100, "slow-down", 50.1);
  assert.equal(aboveSlowDown.savedUnavoidableLevel, "warning");

  const atStrongWarning = forCount(150, "strong-warning", 75);
  assert.equal(atStrongWarning.savedUnavoidableLevel, "strong-warning");
  const aboveStrongWarning = forCount(150, "strong-warning", 75.1);
  assert.equal(aboveStrongWarning.savedUnavoidableLevel, "slow-down");
});

test("compares saved and draft settings and cross-checks intermediate multipliers", () => {
  const input = { items: items(50, 8_000), totalContext: 100_000 };
  const saved = { ...DEFAULT_SCORE_SETTINGS, warning: 25 };
  const draft = { ...DEFAULT_SCORE_SETTINGS, warning: 25.1, multiplier: 9 };
  const result = explainSettingsWarningReachByItemCount(input, saved, draft);

  assert.equal(result.status, "known-capacity");
  assert.equal(result.savedScore.level, "strong-warning");
  assert.equal(result.draftScore.level, "strong-warning");
  assert.equal(result.savedUnavoidableLevel, "warning");
  assert.equal(result.draftUnavoidableLevel, "good");
  assert.equal(result.itemCountLowerBound, 25);

  for (const multiplier of [0.5, 1, 2.5, 5, 7, 9]) {
    const settings = { ...draft, multiplier };
    const scored = scoreWithSettings(input, settings);
    assert.ok(scored.rawScore >= result.itemCountLowerBound);
    assert.ok(Number(scored.display) >= result.itemCountLowerBound);
  }
});

test("counts retained skills and excludes invisible tool definitions", () => {
  const input = {
    items: [
      { kind: "skill", tokens: 100, loaded: false, inContext: true },
      { kind: "skill", tokens: 100, loaded: false, resident: true },
      {
        kind: "tool",
        tokens: 50_000,
        loaded: true,
        definitionInContext: false,
      },
      ...items(48, 0),
    ],
    freeContext: 10_000,
  };
  const result = explainSettingsWarningReachByItemCount(
    input,
    DEFAULT_SCORE_SETTINGS,
    DEFAULT_SCORE_SETTINGS,
  );

  assert.equal(result.itemCount, 50);
  assert.equal(result.itemCountLowerBound, 25);
  assert.equal(result.savedUnavoidableLevel, "warning");
  assert.equal(result.savedScore.contextCapacity, 10_100);
});

test("changed cutoffs and restored defaults are read-only", () => {
  const input = { items: items(100, 0), totalContext: 50_000 };
  const custom = {
    warning: 20,
    slowDown: 30,
    strongWarning: 40,
    multiplier: 2,
  };
  const before = structuredClone({ input, custom });
  const customResult = explainSettingsWarningReachByItemCount(
    input,
    custom,
    custom,
  );
  const restoredResult = explainSettingsWarningReachByItemCount(
    input,
    custom,
    DEFAULT_SCORE_SETTINGS,
  );

  assert.equal(customResult.savedUnavoidableLevel, "strong-warning");
  assert.equal(restoredResult.draftUnavoidableLevel, "slow-down");
  assert.deepEqual({ input, custom }, before);
});

test("keeps unknown capacity and invalid settings as separate outcomes", () => {
  const unknown = explainSettingsWarningReachByItemCount(
    { items: items(50) },
    DEFAULT_SCORE_SETTINGS,
    DEFAULT_SCORE_SETTINGS,
  );
  assert.equal(unknown.status, "unknown-capacity");
  assert.equal(unknown.savedScore.display, "unknown");
  assert.equal(unknown.savedUnavoidableLevel, "warning");

  const invalid = explainSettingsWarningReachByItemCount(
    { items: items(50), totalContext: 100_000 },
    DEFAULT_SCORE_SETTINGS,
    { ...DEFAULT_SCORE_SETTINGS, slowDown: 20 },
  );
  assert.equal(invalid.status, "invalid-settings");
  assert.equal(invalid.savedScore, null);
  assert.equal(invalid.draftScore, null);
  assert.match(invalid.problems.join(" "), /Draft: Warning limit/);
});
