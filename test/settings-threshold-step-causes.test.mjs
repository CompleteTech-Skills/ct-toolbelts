import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_SCORE_SETTINGS,
  scoreWithSettings,
} from "../packages/core/src/score-settings.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  explainSettingsThresholdStepCauses,
  settingsThresholdStepCausesSection,
} from "../packages/picker/src/settings-threshold-step-causes.ts";

const tool = (tokens, extra = {}) => ({
  kind: "tool",
  tokens,
  loaded: true,
  definitionInContext: true,
  ...extra,
});

function rowByKey(result, key) {
  const row = result.levels.find((entry) => entry.key === key);
  assert.ok(row, `missing row for ${key}`);
  return row;
}

test("compares saved, multiplier-only, limit-only, and combined draft against the same ordered groups", () => {
  const sequence = {
    initial: { items: [], totalContext: 100_000 },
    groups: [
      [tool(9_000)], // 1 item, 9% => (1 + 5*9)/2 = 23
      [tool(1_000)], // 2 items, 10% => (2 + 5*10)/2 = 26
    ],
  };
  const draft = {
    warning: 25,
    slowDown: 30,
    strongWarning: 75,
    multiplier: 10,
  };

  const result = explainSettingsThresholdStepCauses(
    DEFAULT_SCORE_SETTINGS,
    draft,
    sequence,
  );

  assert.equal(result.valid, true);
  assert.equal(result.readOnly, true);
  assert.equal(result.hasChanges, true);
  assert.equal(result.multiplierChanged, true);
  assert.equal(result.limitsChanged, true);
  assert.equal(result.restoringDefaults, false);

  assert.deepEqual(result.savedSettings, DEFAULT_SCORE_SETTINGS);
  assert.deepEqual(result.multiplierOnlySettings, {
    ...DEFAULT_SCORE_SETTINGS,
    multiplier: 10,
  });
  assert.deepEqual(result.limitOnlySettings, {
    ...draft,
    multiplier: DEFAULT_SCORE_SETTINGS.multiplier,
  });
  assert.deepEqual(result.combinedSettings, draft);

  // Warning: saved 2, mult-only 1 (45.5), limit-only 2 (26), combined 1 (45.5)
  const warning = rowByKey(result, "warning");
  assert.equal(warning.cause, "multiplier-only");
  assert.equal(warning.saved.step, 2);
  assert.equal(warning.multiplierOnly.step, 1);
  assert.equal(warning.multiplierOnly.score.display, "45.5");
  assert.equal(warning.limitOnly.step, 2);
  assert.equal(warning.combined.step, 1);
  assert.equal(warning.multiplierShift, -1);
  assert.equal(warning.limitShift, 0);
  assert.equal(warning.combinedShift, -1);
});

test("detects combined-only change when neither edit alone moves the first crossing", () => {
  // Group 1: 1 item, 9.4% of 100k => multiplier 5: (1 + 47)/2 = 24
  // Group 2: 2 items, 10% of 100k  => multiplier 5: (2 + 50)/2 = 26
  const sequence = {
    initial: { items: [], totalContext: 100_000 },
    groups: [[tool(9_400)], [tool(600)]],
  };
  // Multiplier 5.1 => group 1 = (1 + 47.94)/2 = 24.47 -> rounded "24.5" (< 25)
  // Warning limit 24.4 => saved group 1 "24" (< 24.4), combined group 1 "24.5" (>= 24.4)
  const draft = {
    warning: 24.4,
    slowDown: 50,
    strongWarning: 75,
    multiplier: 5.1,
  };

  const result = explainSettingsThresholdStepCauses(
    DEFAULT_SCORE_SETTINGS,
    draft,
    sequence,
  );

  assert.equal(result.valid, true);
  const warning = rowByKey(result, "warning");
  assert.equal(warning.saved.step, 2);
  assert.equal(warning.saved.score.display, "26");
  assert.equal(warning.multiplierOnly.step, 2);
  assert.equal(warning.multiplierOnly.score.display, "26.5");
  assert.equal(warning.limitOnly.step, 2);
  assert.equal(warning.limitOnly.score.display, "26");
  assert.equal(warning.combined.step, 1);
  assert.equal(warning.combined.score.display, "24.5");
  assert.equal(warning.multiplierMoved, false);
  assert.equal(warning.limitMoved, false);
  assert.equal(warning.combinedMoved, true);
  assert.equal(warning.cause, "combined-only");
  assert.match(
    warning.explanation,
    /Neither the multiplier edit nor the limit edit moves.*stays group 2.*together they move it to group 1 \(24\.5\)/,
  );
  assert.doesNotMatch(warning.explanation, /group 2 \(26\)/);
});

test("detects cancelling edits when both single edits move the crossing but combined matches saved", () => {
  // Group 1: 1 item, 9.4% => mult 5: "24", mult 5.4: (1 + 50.76)/2 = 25.88 -> "25.9"
  // Group 2: 2 items, 10% => mult 5: "26", mult 5.4: (2 + 54)/2 = 28 -> "28"
  const sequence = {
    initial: { items: [], totalContext: 100_000 },
    groups: [[tool(9_400)], [tool(600)]],
  };
  const draft = {
    warning: 27,
    slowDown: 50,
    strongWarning: 75,
    multiplier: 5.4,
  };

  const result = explainSettingsThresholdStepCauses(
    DEFAULT_SCORE_SETTINGS,
    draft,
    sequence,
  );

  assert.equal(result.valid, true);
  const warning = rowByKey(result, "warning");
  // Saved: group 2 ("26" >= 25)
  // Mult only: group 1 ("25.9" >= 25) -> earlier by 1
  // Limit only: never reached ("24" < 27, "26" < 27)
  // Combined: group 2 ("25.9" < 27, "28" >= 27) -> cancels back to group 2
  assert.equal(warning.saved.step, 2);
  assert.equal(warning.multiplierOnly.step, 1);
  assert.equal(warning.limitOnly.status, "never-reached");
  assert.equal(warning.combined.step, 2);
  assert.equal(warning.multiplierMoved, true);
  assert.equal(warning.limitMoved, true);
  assert.equal(warning.combinedMoved, false);
  assert.equal(warning.cause, "cancelled");
  assert.equal(warning.saved.score.display, "26");
  assert.equal(warning.combined.score.display, "28");
  assert.match(
    warning.explanation,
    /cancel and keep it at group 2 \(saved 26, combined 28\)/i,
  );
});

test("identifies limit-only and both causes accurately", () => {
  const sequence = {
    initial: { items: [], totalContext: 100_000 },
    groups: [
      [tool(9_000)], // 1 item, 9%: mult 5 => "23", mult 6 => "27.5"
      [tool(1_000)], // 2 items, 10%: mult 5 => "26", mult 6 => "31"
    ],
  };
  const draftLimitOnly = {
    warning: 22,
    slowDown: 50,
    strongWarning: 75,
    multiplier: 5,
  };
  const limitOnlyResult = explainSettingsThresholdStepCauses(
    DEFAULT_SCORE_SETTINGS,
    draftLimitOnly,
    sequence,
  );
  assert.equal(limitOnlyResult.valid, true);
  assert.equal(rowByKey(limitOnlyResult, "warning").cause, "limit-only");
  assert.equal(rowByKey(limitOnlyResult, "warning").limitShift, -1);

  const draftBoth = {
    warning: 22,
    slowDown: 27.5,
    strongWarning: 75,
    multiplier: 6,
  };
  const bothResult = explainSettingsThresholdStepCauses(
    DEFAULT_SCORE_SETTINGS,
    draftBoth,
    sequence,
  );
  assert.equal(bothResult.valid, true);
  assert.equal(rowByKey(bothResult, "warning").cause, "both");
  assert.equal(rowByKey(bothResult, "slowDown").cause, "combined-only");
});

test("handles a warning already present at the initial state", () => {
  const sequence = {
    initial: { items: [tool(10_000)], totalContext: 100_000 }, // 1 item, 10% => mult 5: "25.5"
    groups: [[tool(5_000)]], // 2 items, 15% => mult 5: "38.5"
  };
  const draft = {
    warning: 30,
    slowDown: 50,
    strongWarning: 75,
    multiplier: 5,
  };

  const result = explainSettingsThresholdStepCauses(
    DEFAULT_SCORE_SETTINGS,
    draft,
    sequence,
  );

  assert.equal(result.valid, true);
  const warning = rowByKey(result, "warning");
  assert.equal(warning.saved.status, "already-reached");
  assert.equal(warning.saved.step, 0);
  assert.equal(warning.saved.score.display, "25.5");
  assert.equal(warning.limitOnly.status, "reached");
  assert.equal(warning.limitOnly.step, 1);
  assert.equal(warning.combined.status, "reached");
  assert.equal(warning.combined.step, 1);
  assert.equal(warning.cause, "limit-only");
  assert.equal(warning.combinedShift, 1);
});

test("handles never-reached levels and unchanged crossings", () => {
  const sequence = {
    initial: { items: [], totalContext: 100_000 },
    groups: [[tool(2_000)], [tool(2_000)]], // small scores
  };
  const result = explainSettingsThresholdStepCauses(
    DEFAULT_SCORE_SETTINGS,
    DEFAULT_SCORE_SETTINGS,
    sequence,
  );

  assert.equal(result.valid, true);
  assert.equal(result.hasChanges, false);
  for (const row of result.levels) {
    assert.equal(row.saved.status, "never-reached");
    assert.equal(row.combined.status, "never-reached");
    assert.equal(row.cause, "unchanged");
  }
});

test("handles unknown context capacity cleanly", () => {
  const sequence = {
    initial: { items: [tool(5_000)] },
    groups: [[tool(5_000)]],
  };
  const draft = {
    warning: 20,
    slowDown: 40,
    strongWarning: 60,
    multiplier: 8,
  };

  const result = explainSettingsThresholdStepCauses(
    DEFAULT_SCORE_SETTINGS,
    draft,
    sequence,
  );

  assert.equal(result.valid, true);
  for (const row of result.levels) {
    assert.equal(row.saved.status, "unknown");
    assert.equal(row.multiplierOnly.status, "unknown");
    assert.equal(row.limitOnly.status, "unknown");
    assert.equal(row.combined.status, "unknown");
    assert.equal(row.cause, "unknown");
    assert.match(row.explanation, /unknown/i);
  }
});

test("supports restoring defaults without mutating saved settings or inputs", () => {
  const saved = Object.freeze({
    warning: 20,
    slowDown: 40,
    strongWarning: 60,
    multiplier: 8,
  });
  const sequence = Object.freeze({
    initial: Object.freeze({ items: Object.freeze([]), totalContext: 100_000 }),
    groups: Object.freeze([Object.freeze([Object.freeze(tool(6_000))])]),
  });
  const draft = Object.freeze({ ...DEFAULT_SCORE_SETTINGS });

  const result = explainSettingsThresholdStepCauses(saved, draft, sequence);

  assert.equal(result.valid, true);
  assert.equal(result.readOnly, true);
  assert.equal(result.restoringDefaults, true);
  assert.equal(result.hasChanges, true);
  assert.equal(sequence.groups[0].length, 1);
  assert.equal(saved.multiplier, 8);

  const html = renderPage({
    title: "Threshold causes",
    body: [settingsThresholdStepCausesSection(saved, draft, sequence)],
    announcement: null,
  });
  assert.match(html, /restores all default settings/i);
  assert.match(html, /Read-only comparison/i);
});

test("reuses existing validation and reports labeled problems without side effects", () => {
  const sequence = {
    initial: { items: [], totalContext: 100_000 },
    groups: [[tool(5_000)]],
  };
  const invalidDraft = {
    warning: 50,
    slowDown: 50,
    strongWarning: 75,
    multiplier: 0,
  };

  const result = explainSettingsThresholdStepCauses(
    DEFAULT_SCORE_SETTINGS,
    invalidDraft,
    sequence,
  );

  assert.equal(result.valid, false);
  assert.equal(result.readOnly, true);
  assert.equal(result.levels.length, 0);
  assert.ok(
    result.problems.some((problem) =>
      problem.startsWith("Draft settings: Warning limit must be lower"),
    ),
  );
  assert.ok(
    result.problems.some((problem) =>
      problem.startsWith("Draft settings: Multiplier must be a finite number"),
    ),
  );

  const html = renderPage({
    title: "Threshold causes",
    body: [
      settingsThresholdStepCausesSection(
        DEFAULT_SCORE_SETTINGS,
        invalidDraft,
        sequence,
      ),
    ],
    announcement: null,
  });
  assert.match(html, /role="alert"/);
  assert.match(html, /Draft settings:/);
});

test("uses rounded display score consistent with scoreWithSettings", () => {
  const sequence = {
    initial: { items: [], totalContext: 100_000 },
    groups: [[tool(9_780)]], // 1 item, 9.78% => mult 5: (1 + 48.9)/2 = 24.95 -> "25"
  };
  const expected = scoreWithSettings(
    { items: [tool(9_780)], totalContext: 100_000 },
    DEFAULT_SCORE_SETTINGS,
  );
  assert.equal(expected.display, "25");

  const draft = {
    warning: 25.1,
    slowDown: 50,
    strongWarning: 75,
    multiplier: 5,
  };
  const result = explainSettingsThresholdStepCauses(
    DEFAULT_SCORE_SETTINGS,
    draft,
    sequence,
  );

  assert.equal(result.valid, true);
  const warning = rowByKey(result, "warning");
  assert.equal(warning.saved.status, "reached");
  assert.equal(warning.saved.score.display, "25");
  assert.equal(warning.limitOnly.status, "never-reached");
  assert.equal(warning.combined.status, "never-reached");
  assert.equal(warning.cause, "limit-only");
});

test("reports the combined result when multiplier and limits interact", () => {
  const sequence = {
    initial: { items: [], totalContext: 100_000 },
    groups: [[tool(12_000)], [tool(4_000)]],
  };
  const saved = {
    warning: 22,
    slowDown: 47,
    strongWarning: 57,
    multiplier: 5.5,
  };
  const draft = {
    warning: 26,
    slowDown: 36,
    strongWarning: 46,
    multiplier: 3,
  };

  const warning = rowByKey(
    explainSettingsThresholdStepCauses(saved, draft, sequence),
    "warning",
  );

  assert.equal(warning.saved.step, 1);
  assert.equal(warning.multiplierOnly.step, 2);
  assert.equal(warning.limitOnly.step, 1);
  assert.equal(warning.combined.status, "never-reached");
  assert.equal(warning.cause, "combined");
  assert.match(warning.explanation, /together they move it to never reached/i);
});

test("reports combined interaction when the limit edit is the isolated change", () => {
  const sequence = {
    initial: { items: [], totalContext: 100_000 },
    groups: [[tool(8_000)], [tool(1_500)]],
  };
  const saved = {
    warning: 25,
    slowDown: 50,
    strongWarning: 75,
    multiplier: 5,
  };
  const draft = {
    warning: 20,
    slowDown: 50,
    strongWarning: 75,
    multiplier: 4,
  };

  const warning = rowByKey(
    explainSettingsThresholdStepCauses(saved, draft, sequence),
    "warning",
  );

  assert.equal(warning.saved.status, "never-reached");
  assert.equal(warning.multiplierOnly.status, "never-reached");
  assert.equal(warning.limitOnly.step, 1);
  assert.equal(warning.combined.step, 2);
  assert.equal(warning.cause, "combined");
  assert.match(
    warning.explanation,
    /Limits alone move it to group 1 \(20\.5\) and the multiplier edit alone keeps it never reached, but together they move it to group 2 \(20\)\./,
  );
});

test("unchanged crossing explanation shows each scenario's own displayed score", () => {
  const sequence = {
    initial: { items: [], totalContext: 100_000 },
    groups: [[tool(9_000)]],
  };
  const draft = {
    warning: 20,
    slowDown: 50,
    strongWarning: 75,
    multiplier: 6,
  };
  const saved = {
    warning: 20,
    slowDown: 50,
    strongWarning: 75,
    multiplier: 5,
  };
  const result = explainSettingsThresholdStepCauses(saved, draft, sequence);
  const warning = rowByKey(result, "warning");
  const html = renderPage({
    title: "Threshold causes",
    body: [settingsThresholdStepCausesSection(saved, draft, sequence)],
    announcement: null,
  });

  assert.equal(warning.cause, "unchanged");
  assert.equal(warning.saved.score.display, "23");
  assert.equal(warning.combined.score.display, "27.5");
  assert.match(warning.explanation, /saved 23.*combined 27\.5/);
  assert.match(
    html,
    /Group 1 \(27\.5\).*No change.*Displayed scores: saved 23.*combined 27\.5/,
  );
});
