import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SCORE_SETTINGS } from "../packages/core/src/score-settings.ts";
import { reviewScoreSettingsEditRebase } from "../packages/picker/src/score-settings-edit-rebase.ts";
import { compareScoreSettingsImpactTable } from "../packages/picker/src/score-settings-impact-table.ts";

const ORIGINAL_EXAMPLE_RESULTS = [
  ["20 tools of 900 tokens | 1M, at the start", "14.5", "good"],
  ["20 tools of 300 tokens | 200K, at the start", "17.5", "good"],
  ["20 tools of 900 tokens | 200K, at the start", "32.5", "warning"],
  ["20 tools of 300 tokens | 32K, at the start", "56.9", "slow-down"],
  [
    "20 tools of 900 tokens | 60K free, later in a session",
    "85",
    "strong-warning",
  ],
];

function fieldByKey(review, key) {
  const field = review.fields.find((item) => item.key === key);
  assert.ok(field, `Expected field ${key}`);
  return field;
}

function rowByExample(comparison, name) {
  const row = comparison.rows.find((item) => item.example === name);
  assert.ok(row, `Expected row ${name}`);
  return row;
}

test("reconciled intervening threshold change and multiplier edit match saved-value impact", () => {
  const opened = { ...DEFAULT_SCORE_SETTINGS };
  const latest = {
    warning: 25,
    slowDown: 50,
    strongWarning: 70,
    multiplier: 5,
  };
  const submitted = {
    warning: ["25"],
    slowDown: ["50"],
    strongWarning: ["75"],
    multiplier: ["10"],
  };
  const defaultsBefore = structuredClone(DEFAULT_SCORE_SETTINGS);
  const openedBefore = structuredClone(opened);
  const latestBefore = structuredClone(latest);
  const submittedBefore = structuredClone(submitted);

  const review = reviewScoreSettingsEditRebase({ opened, submitted, latest });

  assert.equal(review.readOnly, true);
  assert.equal(review.saved, false);
  assert.equal(review.hasConflicts, false);
  assert.deepEqual(
    review.compatibleEdits.map((field) => [field.key, field.status]),
    [
      ["strongWarning", "latest-only"],
      ["multiplier", "submitted-only"],
    ],
  );
  assert.equal(review.combinedCheck?.ok, true);
  assert.deepEqual(review.combinedProposal, {
    warning: 25,
    slowDown: 50,
    strongWarning: 70,
    multiplier: 10,
  });

  const impact = compareScoreSettingsImpactTable(
    latest,
    review.combinedProposal,
  );
  assert.equal(impact.valid, true);
  assert.equal(impact.readOnly, true);
  assert.deepEqual(impact.currentSettings, latest);
  assert.deepEqual(impact.draftSettings, review.combinedProposal);

  // Example 3 (20 tools x 900 / 200K, pct=9):
  // latest (m=5) -> 32.5 (warning); reconciled (m=10) -> 55 (slow-down)
  const example3 = rowByExample(
    impact,
    "20 tools of 900 tokens | 200K, at the start",
  );
  assert.equal(example3.current.display, "32.5");
  assert.equal(example3.current.level, "warning");
  assert.equal(example3.draft.display, "55");
  assert.equal(example3.draft.level, "slow-down");
  assert.equal(example3.levelChanged, true);
  assert.equal(example3.onlyLevelChanged, false);
  assert.equal(example3.newConfirmationRequired, false);

  // Example 4 (20 tools x 300 / 32K, pct=18.75):
  // latest (m=5) -> 56.9 (slow-down); reconciled (m=10) -> 103.8 (strong-warning)
  const example4 = rowByExample(
    impact,
    "20 tools of 300 tokens | 32K, at the start",
  );
  assert.equal(example4.current.display, "56.9");
  assert.equal(example4.current.level, "slow-down");
  assert.equal(example4.draft.display, "103.8");
  assert.equal(example4.draft.level, "strong-warning");
  assert.equal(example4.levelChanged, true);
  assert.equal(example4.newConfirmationRequired, true);

  // Example 5 stays strong-warning, so confirmation is not newly required.
  const example5 = rowByExample(
    impact,
    "20 tools of 900 tokens | 60K free, later in a session",
  );
  assert.equal(example5.current.level, "strong-warning");
  assert.equal(example5.draft.level, "strong-warning");
  assert.equal(example5.newConfirmationRequired, false);

  // Unknown context remains unknown.
  const unknown = rowByExample(impact, "Context capacity unknown");
  assert.equal(unknown.current.display, "unknown");
  assert.equal(unknown.current.level, null);
  assert.equal(unknown.draft.display, "unknown");
  assert.equal(unknown.draft.level, null);

  // Inputs and defaults stay unchanged in memory.
  assert.deepEqual(DEFAULT_SCORE_SETTINGS, defaultsBefore);
  assert.deepEqual(opened, openedBefore);
  assert.deepEqual(latest, latestBefore);
  assert.deepEqual(submitted, submittedBefore);
});

test("level-only change at unchanged display and rounded score exactly on new threshold", () => {
  const opened = { ...DEFAULT_SCORE_SETTINGS };
  // Latest lowered warning to 17.5 (exact match with Example 2 display "17.5").
  // Submitted lowered strongWarning to 56.9 (exact match with Example 4 rounded display "56.9",
  // even though raw score is 56.875 < 56.9).
  const latest = {
    warning: 17.5,
    slowDown: 50,
    strongWarning: 75,
    multiplier: 5,
  };
  const submitted = {
    warning: ["25"],
    slowDown: ["50"],
    strongWarning: ["56.9"],
    multiplier: ["5"],
  };

  const review = reviewScoreSettingsEditRebase({ opened, submitted, latest });
  assert.equal(review.hasConflicts, false);
  assert.equal(review.combinedCheck?.ok, true);
  assert.deepEqual(review.combinedProposal, {
    warning: 17.5,
    slowDown: 50,
    strongWarning: 56.9,
    multiplier: 5,
  });

  const impact = compareScoreSettingsImpactTable(
    opened,
    review.combinedProposal,
  );
  assert.equal(impact.valid, true);

  // Example 2 stays at display "17.5" while moving from good to warning.
  const example2 = rowByExample(
    impact,
    "20 tools of 300 tokens | 200K, at the start",
  );
  assert.equal(example2.current.display, "17.5");
  assert.equal(example2.draft.display, "17.5");
  assert.equal(example2.current.level, "good");
  assert.equal(example2.draft.level, "warning");
  assert.equal(example2.levelChanged, true);
  assert.equal(example2.onlyLevelChanged, true);
  assert.equal(example2.newConfirmationRequired, false);

  // Example 4 has rawScore 56.875, rounded display "56.9", right on the new strongWarning limit.
  const example4 = rowByExample(
    impact,
    "20 tools of 300 tokens | 32K, at the start",
  );
  assert.equal(example4.current.rawScore, 56.875);
  assert.equal(example4.current.display, "56.9");
  assert.equal(example4.draft.display, "56.9");
  assert.equal(example4.current.level, "slow-down");
  assert.equal(example4.draft.level, "strong-warning");
  assert.equal(example4.levelChanged, true);
  assert.equal(example4.onlyLevelChanged, true);
  assert.equal(example4.newConfirmationRequired, true);
});

test("separately valid edits that break ascending order together fail combined check and impact table", () => {
  const opened = { ...DEFAULT_SCORE_SETTINGS };
  const latest = {
    warning: 25,
    slowDown: 40,
    strongWarning: 75,
    multiplier: 5,
  };
  const submitted = {
    warning: ["45"],
    slowDown: ["50"],
    strongWarning: ["75"],
    multiplier: ["5"],
  };

  const review = reviewScoreSettingsEditRebase({ opened, submitted, latest });
  assert.equal(review.hasConflicts, false);
  assert.equal(review.submittedCheck.ok, true);
  assert.deepEqual(review.combinedProposal, {
    warning: 45,
    slowDown: 40,
    strongWarning: 75,
    multiplier: 5,
  });
  assert.equal(review.combinedCheck?.ok, false);
  assert.deepEqual(review.problems, [
    "Warning limit must be lower than slow down limit.",
  ]);

  const impact = compareScoreSettingsImpactTable(
    latest,
    review.combinedProposal,
  );
  assert.equal(impact.valid, false);
  assert.equal(impact.readOnly, true);
  assert.deepEqual(impact.rows, []);
  assert.deepEqual(impact.problems, [
    "Draft settings: Warning limit must be lower than slow down limit.",
  ]);
});

test("conflicting edits remain unresolved without producing a proposal", () => {
  const opened = { ...DEFAULT_SCORE_SETTINGS };
  const latest = {
    warning: 20,
    slowDown: 50,
    strongWarning: 75,
    multiplier: 4,
  };
  const submitted = {
    warning: ["25"],
    slowDown: ["50"],
    strongWarning: ["75"],
    multiplier: ["6.5"],
  };

  const review = reviewScoreSettingsEditRebase({ opened, submitted, latest });
  assert.equal(review.readOnly, true);
  assert.equal(review.saved, false);
  assert.equal(review.hasConflicts, true);
  assert.deepEqual(
    review.conflicts.map((field) => field.key),
    ["multiplier"],
  );
  assert.equal(fieldByKey(review, "multiplier").proposed, null);
  assert.equal(fieldByKey(review, "multiplier").latest, 4);
  assert.equal(fieldByKey(review, "multiplier").submitted.numeric, 6.5);
  assert.equal(review.combinedProposal, null);
  assert.equal(review.combinedCheck, null);

  const impact = compareScoreSettingsImpactTable(
    latest,
    review.combinedProposal,
  );
  assert.equal(impact.valid, false);
  assert.deepEqual(impact.rows, []);
});

test("equivalent decimal spellings reconcile identically and produce the same impact table", () => {
  const opened = { ...DEFAULT_SCORE_SETTINGS };
  const latest = {
    warning: 25,
    slowDown: 45,
    strongWarning: 75,
    multiplier: 5,
  };
  const canonical = reviewScoreSettingsEditRebase({
    opened,
    latest,
    submitted: {
      warning: ["25"],
      slowDown: ["50"],
      strongWarning: ["75"],
      multiplier: ["6"],
    },
  });
  const spelled = reviewScoreSettingsEditRebase({
    opened,
    latest,
    submitted: {
      warning: ["25.0"],
      slowDown: ["050.0"],
      strongWarning: ["75.0"],
      multiplier: ["6.00"],
    },
  });

  assert.equal(canonical.hasConflicts, false);
  assert.equal(spelled.hasConflicts, false);
  assert.deepEqual(spelled.combinedProposal, canonical.combinedProposal);
  assert.deepEqual(
    spelled.fields.map((field) => [field.key, field.status, field.proposed]),
    canonical.fields.map((field) => [field.key, field.status, field.proposed]),
  );
  assert.equal(fieldByKey(spelled, "warning").equivalentSpelling, true);
  assert.equal(fieldByKey(spelled, "slowDown").equivalentSpelling, true);
  assert.equal(fieldByKey(spelled, "strongWarning").equivalentSpelling, true);
  assert.equal(fieldByKey(spelled, "multiplier").equivalentSpelling, false);

  const canonicalImpact = compareScoreSettingsImpactTable(
    latest,
    canonical.combinedProposal,
  );
  const spelledImpact = compareScoreSettingsImpactTable(
    latest,
    spelled.combinedProposal,
  );
  assert.deepEqual(spelledImpact, canonicalImpact);
});

test("reapplying defaults restores the five documented examples to their original results", () => {
  const custom = {
    warning: 15,
    slowDown: 30,
    strongWarning: 60,
    multiplier: 8,
  };
  const defaultsBefore = structuredClone(DEFAULT_SCORE_SETTINGS);
  const customBefore = structuredClone(custom);

  const impact = compareScoreSettingsImpactTable(
    custom,
    DEFAULT_SCORE_SETTINGS,
  );
  assert.equal(impact.valid, true);
  assert.equal(impact.readOnly, true);
  assert.deepEqual(impact.currentSettings, custom);
  assert.deepEqual(impact.draftSettings, DEFAULT_SCORE_SETTINGS);

  assert.deepEqual(
    impact.rows
      .slice(0, 5)
      .map((row) => [row.example, row.draft.display, row.draft.level]),
    ORIGINAL_EXAMPLE_RESULTS,
  );
  assert.equal(impact.rows[5].example, "Context capacity unknown");
  assert.equal(impact.rows[5].draft.display, "unknown");
  assert.equal(impact.rows[5].draft.level, null);

  assert.deepEqual(DEFAULT_SCORE_SETTINGS, defaultsBefore);
  assert.deepEqual(custom, customBefore);
});
