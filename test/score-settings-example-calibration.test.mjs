import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SCORE_SETTINGS } from "../packages/core/src/score-settings.ts";
import {
  scoreSettingsExampleCalibration,
  scoreSettingsExampleCalibrationSection,
} from "../packages/picker/src/score-settings-example-calibration.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

test("calibration shows all five decision examples including 56.9 and mid-session free space", () => {
  const result = scoreSettingsExampleCalibration(
    DEFAULT_SCORE_SETTINGS,
    DEFAULT_SCORE_SETTINGS,
  );

  assert.equal(result.valid, true);
  assert.deepEqual(
    result.rows.map(({ current, proposed }) => [
      current.display,
      current.level,
      proposed.display,
      proposed.level,
      current.contextCapacity,
    ]),
    [
      ["14.5", "good", "14.5", "good", 1_000_000],
      ["17.5", "good", "17.5", "good", 200_000],
      ["32.5", "warning", "32.5", "warning", 200_000],
      ["56.9", "slow-down", "56.9", "slow-down", 32_000],
      ["85", "strong-warning", "85", "strong-warning", 60_000],
    ],
  );
  assert.equal(result.rows.length, 5);
});

test("multiplier-only proposal changes displayed scores while retaining current limits", () => {
  const result = scoreSettingsExampleCalibration(DEFAULT_SCORE_SETTINGS, {
    ...DEFAULT_SCORE_SETTINGS,
    multiplier: 10,
  });

  assert.equal(result.valid, true);
  assert.deepEqual(
    result.rows
      .slice(0, 3)
      .map(({ proposed }) => [proposed.display, proposed.level]),
    [
      ["19", "good"],
      ["25", "warning"],
      ["55", "slow-down"],
    ],
  );
  assert.ok(
    result.rows.some((row) => row.current.level !== row.proposed.level),
  );
});

test("threshold-only proposal identifies level crossings with unchanged displays", () => {
  const result = scoreSettingsExampleCalibration(DEFAULT_SCORE_SETTINGS, {
    warning: 15,
    slowDown: 30,
    strongWarning: 90,
    multiplier: 5,
  });

  assert.equal(result.valid, true);
  const crossed = result.rows.filter((row) => row.levelChanged);
  assert.deepEqual(
    crossed.map(({ example }) => example),
    [
      "20 tools of 300 tokens | 200K, at the start",
      "20 tools of 900 tokens | 200K, at the start",
      "20 tools of 900 tokens | 60K free, later in a session",
    ],
  );
  assert.ok(
    crossed.every((row) => row.current.display === row.proposed.display),
  );
});

test("invalid proposed ordering is reported without scoring or changing input values", () => {
  const current = { ...DEFAULT_SCORE_SETTINGS };
  const proposed = {
    warning: 50,
    slowDown: 40,
    strongWarning: 75,
    multiplier: 5,
  };
  const before = structuredClone(proposed);
  const result = scoreSettingsExampleCalibration(current, proposed);

  assert.equal(result.valid, false);
  assert.deepEqual(result.problems, [
    "Proposed settings: Warning limit must be lower than slow down limit.",
  ]);
  assert.equal(result.rows.length, 0);
  assert.deepEqual(proposed, before);
  assert.deepEqual(current, DEFAULT_SCORE_SETTINGS);
});

test("proposed defaults are scored as an ordinary read-only proposal", () => {
  const proposed = {
    warning: 20,
    slowDown: 40,
    strongWarning: 70,
    multiplier: 3,
  };
  const before = structuredClone(proposed);
  const result = scoreSettingsExampleCalibration(
    proposed,
    DEFAULT_SCORE_SETTINGS,
  );

  assert.equal(result.valid, true);
  assert.deepEqual(result.proposedSettings, DEFAULT_SCORE_SETTINGS);
  assert.deepEqual(proposed, before);
  assert.equal(result.rows[4].proposed.display, "85");
});

test("picker section renders comparison and validation feedback without actions", () => {
  const section = scoreSettingsExampleCalibrationSection(
    DEFAULT_SCORE_SETTINGS,
    DEFAULT_SCORE_SETTINGS,
  );
  const html = renderPage({
    title: "Calibration",
    body: [section],
    announcement: null,
  });

  assert.match(html, /Review proposed settings against worked examples/);
  assert.match(html, /20 tools of 300 tokens \| 32K, at the start/);
  assert.match(html, /56\.9/);
  assert.match(html, /60K free, later in a session/);
  assert.doesNotMatch(html, /<form|<button|type="submit"/);

  const invalidHtml = renderPage({
    title: "Calibration",
    body: [
      scoreSettingsExampleCalibrationSection(DEFAULT_SCORE_SETTINGS, {
        ...DEFAULT_SCORE_SETTINGS,
        warning: 50,
        slowDown: 50,
      }),
    ],
    announcement: null,
  });
  assert.match(
    invalidHtml,
    /Proposed settings: Warning limit must be lower than slow down limit\./,
  );
});
