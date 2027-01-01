import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SCORE_SETTINGS } from "../packages/core/src/score-settings.ts";
import {
  compareScoreSettingsImpactTable,
  scoreSettingsImpactTableSection,
} from "../packages/picker/src/score-settings-impact-table.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

test("compares five decision fixtures and keeps the fourth score half-up at 56.9", () => {
  const result = compareScoreSettingsImpactTable(
    DEFAULT_SCORE_SETTINGS,
    DEFAULT_SCORE_SETTINGS,
  );
  assert.equal(result.valid, true);
  assert.deepEqual(
    result.rows.map(({ current, draft }) => [
      current.display,
      current.level,
      draft.display,
      draft.level,
    ]),
    [
      ["14.5", "good", "14.5", "good"],
      ["17.5", "good", "17.5", "good"],
      ["32.5", "warning", "32.5", "warning"],
      ["56.9", "slow-down", "56.9", "slow-down"],
      ["85", "strong-warning", "85", "strong-warning"],
      ["unknown", null, "unknown", null],
    ],
  );
});

test("uses draft limits and multiplier together and marks newly required confirmation", () => {
  const result = compareScoreSettingsImpactTable(DEFAULT_SCORE_SETTINGS, {
    warning: 20,
    slowDown: 40,
    strongWarning: 70,
    multiplier: 10,
  });
  assert.equal(result.valid, true);
  assert.ok(result.rows.some((row) => row.levelChanged));
  assert.equal(result.rows[4].newConfirmationRequired, false);
  assert.ok(result.rows.some((row) => row.newConfirmationRequired));
});

test("custom limits with the same multiplier identify level-only changes", () => {
  const result = compareScoreSettingsImpactTable(DEFAULT_SCORE_SETTINGS, {
    warning: 15,
    slowDown: 30,
    strongWarning: 90,
    multiplier: DEFAULT_SCORE_SETTINGS.multiplier,
  });
  assert.equal(result.valid, true);
  const changed = result.rows.filter((row) => row.onlyLevelChanged);
  assert.deepEqual(
    changed.map((row) => row.example),
    [
      "20 tools of 300 tokens | 200K, at the start",
      "20 tools of 900 tokens | 200K, at the start",
      "20 tools of 900 tokens | 60K free, later in a session",
    ],
  );
});

test("invalid ordering returns validation problems and no speculative scores", () => {
  const invalid = {
    warning: 50,
    slowDown: 40,
    strongWarning: 75,
    multiplier: 5,
  };
  const result = compareScoreSettingsImpactTable(
    DEFAULT_SCORE_SETTINGS,
    invalid,
  );
  assert.equal(result.valid, false);
  assert.deepEqual(result.rows, []);
  assert.match(result.problems.join(" "), /Warning limit must be lower/);
});

test("default reset proposal compares normally and does not mutate either input", () => {
  const current = {
    warning: 20,
    slowDown: 40,
    strongWarning: 70,
    multiplier: 3,
  };
  const before = structuredClone(current);
  const result = compareScoreSettingsImpactTable(
    current,
    DEFAULT_SCORE_SETTINGS,
  );
  assert.equal(result.valid, true);
  assert.deepEqual(result.draftSettings, DEFAULT_SCORE_SETTINGS);
  assert.deepEqual(current, before);
  assert.equal(result.rows.length, 6);
});

test("renders a read-only table with unknown context and change markers", () => {
  const html = renderPage({
    title: "Impact",
    body: [
      scoreSettingsImpactTableSection(DEFAULT_SCORE_SETTINGS, {
        ...DEFAULT_SCORE_SETTINGS,
        warning: 10,
      }),
    ],
    announcement: null,
  });
  assert.match(html, /Score settings impact comparison/);
  assert.match(html, /56\.9/);
  assert.match(html, /Unknown/);
  assert.match(html, /Only the level changed/);
});
