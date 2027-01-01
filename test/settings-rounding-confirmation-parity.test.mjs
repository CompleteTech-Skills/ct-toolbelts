import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_SCORE_SETTINGS,
  scoreWithSettings,
} from "../packages/core/src/score-settings.ts";
import { scoreSettingsConfirmationImpact } from "../packages/picker/src/score-settings-confirmation-impact.ts";
import { explainScoreSettingsRounding } from "../packages/picker/src/score-settings-rounding-explanation.ts";
import { explainUnreachableScoreLevels } from "../packages/picker/src/score-settings-unreachable-levels.ts";

const pendingValues = (settings) =>
  Object.fromEntries(
    Object.entries(settings).map(([key, value]) => [key, [String(value)]]),
  );

test("rounding examples and confirmation impact agree for pending settings", () => {
  const savedSettings = { ...DEFAULT_SCORE_SETTINGS };
  const customSettings = {
    warning: 25.1,
    slowDown: 50.1,
    strongWarning: 56,
    multiplier: savedSettings.multiplier,
  };
  const rounding = explainScoreSettingsRounding(customSettings);
  const impact = scoreSettingsConfirmationImpact(
    savedSettings,
    pendingValues(customSettings),
  );

  assert.equal(rounding.valid, true);
  assert.equal(impact.valid, true);
  assert.deepEqual(impact.proposedSettings, customSettings);
  const strongWarningCutoff = rounding.cutoffs.find(
    ({ key }) => key === "strongWarning",
  );
  assert.ok(strongWarningCutoff);
  assert.equal(strongWarningCutoff.cutoff, 56);
  assert.deepEqual(
    strongWarningCutoff.examples.map(({ display, label, attainable }) => [
      display,
      label,
      attainable,
    ]),
    [
      ["55.9", "slow-down", true],
      ["56", "strong-warning", true],
      ["56.1", "strong-warning", true],
    ],
  );

  const belowBoundary = impact.rows.find(
    ({ example }) => example === "20 tools of 900 tokens | 200K, at the start",
  );
  const aboveBoundary = impact.rows.find(
    ({ example }) => example === "20 tools of 300 tokens | 32K, at the start",
  );
  assert.ok(belowBoundary);
  assert.ok(aboveBoundary);
  assert.equal(belowBoundary.proposed.display, "32.5");
  assert.equal(belowBoundary.proposed.level, "warning");
  assert.equal(aboveBoundary.proposed.display, "56.9");
  assert.equal(aboveBoundary.proposed.level, "strong-warning");
  for (const row of [belowBoundary, aboveBoundary]) {
    assert.deepEqual(
      row.proposed,
      scoreWithSettings(
        row.example === belowBoundary.example
          ? {
              items: Array.from({ length: 20 }, () => ({
                kind: "tool",
                tokens: 900,
                loaded: true,
              })),
              totalContext: 200_000,
            }
          : {
              items: Array.from({ length: 20 }, () => ({
                kind: "tool",
                tokens: 300,
                loaded: true,
              })),
              totalContext: 32_000,
            },
        customSettings,
      ),
    );
  }

  const multiplierSettings = { ...customSettings, multiplier: 9 };
  const multiplierRounding = explainScoreSettingsRounding(multiplierSettings);
  const multiplierImpact = scoreSettingsConfirmationImpact(
    savedSettings,
    pendingValues(multiplierSettings),
  );
  assert.equal(multiplierRounding.valid, true);
  assert.equal(multiplierImpact.valid, true);
  assert.deepEqual(
    multiplierRounding.cutoffs.map(({ key, cutoff }) => [key, cutoff]),
    rounding.cutoffs.map(({ key, cutoff }) => [key, cutoff]),
  );
  assert.deepEqual(multiplierImpact.proposedSettings, multiplierSettings);
  assert.notEqual(
    multiplierImpact.rows.find(
      ({ example }) => example === belowBoundary.example,
    )?.proposed.display,
    belowBoundary.proposed.display,
  );

  const restoredRounding = explainScoreSettingsRounding({
    ...DEFAULT_SCORE_SETTINGS,
  });
  const restoredImpact = scoreSettingsConfirmationImpact(
    savedSettings,
    pendingValues(DEFAULT_SCORE_SETTINGS),
  );
  assert.equal(restoredRounding.valid, true);
  assert.equal(restoredImpact.valid, true);
  assert.deepEqual(restoredRounding.settings, DEFAULT_SCORE_SETTINGS);
  assert.deepEqual(restoredImpact.proposedSettings, DEFAULT_SCORE_SETTINGS);

  const unorderedDraft = {
    ...customSettings,
    warning: 60,
    slowDown: 50.1,
  };
  const rejectedRounding = explainScoreSettingsRounding(unorderedDraft);
  const rejectedImpact = scoreSettingsConfirmationImpact(
    savedSettings,
    pendingValues(unorderedDraft),
  );
  assert.equal(rejectedRounding.valid, false);
  assert.equal(rejectedRounding.settings, null);
  assert.deepEqual(rejectedRounding.cutoffs, []);
  assert.equal(rejectedImpact.valid, false);
  assert.deepEqual(rejectedImpact.rows, []);
  assert.deepEqual(savedSettings, DEFAULT_SCORE_SETTINGS);

  const unreachable = explainScoreSettingsRounding({
    warning: 0.1,
    slowDown: 0.2,
    strongWarning: 0.3,
    multiplier: 5,
  });
  assert.equal(unreachable.valid, true);
  assert.ok(
    unreachable.cutoffs.every((cutoff) =>
      cutoff.examples.every((example) => example.attainable === false),
    ),
  );
  const unknownImpact = impact.rows.find(
    ({ example }) => example === "Context capacity unknown",
  );
  assert.ok(unknownImpact);
  assert.equal(unknownImpact.proposed.level, null);
  assert.equal(unknownImpact.impact, "unknown");

  const unavoidable = explainUnreachableScoreLevels(
    {
      items: Array.from({ length: 100 }, () => ({
        kind: "tool",
        tokens: 0,
        loaded: true,
      })),
      totalContext: 10_000,
    },
    { warning: 25, slowDown: 50, strongWarning: 75, multiplier: 5 },
  );
  assert.deepEqual(unavoidable.unavoidableLevels, ["warning", "slow-down"]);
  assert.equal(unavoidable.preview.level, "slow-down");
});
