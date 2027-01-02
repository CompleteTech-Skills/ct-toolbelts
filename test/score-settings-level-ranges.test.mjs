import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_SCORE_SETTINGS,
  scoreWithSettings,
} from "../packages/core/src/score-settings.ts";
import { previewScoreSettingsLevelRanges } from "../packages/picker/src/score-settings-level-ranges.ts";

function inputForDisplayedScore(display, multiplier) {
  return {
    items: [
      {
        kind: "tool",
        tokens: (display * 2 - 1) / (100 * multiplier),
        loaded: true,
      },
    ],
    totalContext: 1,
  };
}

function assertEndpointsUseEffectiveLevel(settings, ranges) {
  for (const range of ranges) {
    if (range.minimum !== null) {
      assert.equal(
        scoreWithSettings(
          inputForDisplayedScore(range.minimum, settings.multiplier),
          settings,
        ).level,
        range.level,
        `minimum ${range.minimum} belongs to ${range.level}`,
      );
    }
    if (range.maximum !== null) {
      assert.equal(
        scoreWithSettings(
          inputForDisplayedScore(range.maximum, settings.multiplier),
          settings,
        ).level,
        range.level,
        `maximum ${range.maximum} belongs to ${range.level}`,
      );
    }
  }
}

test("previews defaults and adjacent tenths as inclusive displayed ranges", () => {
  const defaults = previewScoreSettingsLevelRanges(DEFAULT_SCORE_SETTINGS);
  assert.equal(defaults.ok, true);
  assert.deepEqual(defaults.ranges, [
    { level: "good", minimum: null, maximum: 24.9 },
    { level: "warning", minimum: 25, maximum: 49.9 },
    { level: "slow-down", minimum: 50, maximum: 74.9 },
    { level: "strong-warning", minimum: 75, maximum: null },
  ]);
  assertEndpointsUseEffectiveLevel(defaults.settings, defaults.ranges);
});

test("whole number and tenths cutoffs keep the last below and first at each boundary", () => {
  const preview = previewScoreSettingsLevelRanges({
    warning: 25.1,
    slowDown: 50,
    strongWarning: 75.2,
    multiplier: 3.5,
  });
  assert.equal(preview.ok, true);
  assert.equal(preview.settings.multiplier, 3.5);
  assert.deepEqual(preview.ranges, [
    { level: "good", minimum: null, maximum: 25 },
    { level: "warning", minimum: 25.1, maximum: 49.9 },
    { level: "slow-down", minimum: 50, maximum: 75.1 },
    { level: "strong-warning", minimum: 75.2, maximum: null },
  ]);
  assertEndpointsUseEffectiveLevel(preview.settings, preview.ranges);
});

test("invalid ordering uses the existing settings validation", () => {
  const preview = previewScoreSettingsLevelRanges({
    warning: 50,
    slowDown: 50,
    strongWarning: 75,
    multiplier: 5,
  });
  assert.deepEqual(preview, {
    ok: false,
    problems: ["Warning limit must be lower than slow down limit."],
  });
});

test("custom thresholds preview a sample load at its changed level", () => {
  const proposed = {
    warning: 35,
    slowDown: 50,
    strongWarning: 75,
    multiplier: 5,
  };
  const preview = previewScoreSettingsLevelRanges(proposed);
  assert.equal(preview.ok, true);
  const sampleLoad = {
    items: Array.from({ length: 20 }, () => ({
      kind: "tool",
      tokens: 900,
      loaded: true,
    })),
    totalContext: 200_000,
  };
  assert.equal(scoreWithSettings(sampleLoad, proposed).display, "32.5");
  assert.equal(scoreWithSettings(sampleLoad, proposed).level, "good");
  assertEndpointsUseEffectiveLevel(preview.settings, preview.ranges);
});

test("restored defaults can be previewed without changing settings", () => {
  const defaults = { ...DEFAULT_SCORE_SETTINGS };
  const preview = previewScoreSettingsLevelRanges(defaults);
  assert.equal(preview.ok, true);
  assert.deepEqual(preview.settings, DEFAULT_SCORE_SETTINGS);
  assertEndpointsUseEffectiveLevel(preview.settings, preview.ranges);
  assert.deepEqual(defaults, DEFAULT_SCORE_SETTINGS);
});
