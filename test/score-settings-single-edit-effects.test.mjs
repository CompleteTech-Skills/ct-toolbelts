import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SCORE_SETTINGS } from "../packages/core/src/score-settings.ts";
import {
  scoreSettingsSingleEditEffects,
  scoreSettingsSingleEditEffectsSection,
} from "../packages/picker/src/score-settings-single-edit-effects.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const values = (settings) =>
  Object.fromEntries(
    Object.entries(settings).map(([key, value]) => [key, [String(value)]]),
  );

function tools(count, tokens) {
  return Array.from({ length: count }, () => ({
    kind: "tool",
    tokens,
    loaded: true,
  }));
}

const sampleLoad = {
  items: tools(20, 900),
  totalContext: 200_000,
};

test("explains two interacting thresholds and labels broken ascending order without repairing", () => {
  // Saved: 25 / 50 / 75. Draft raises warning to 60 and slowDown to 70.
  // Reverting warning alone -> 25 / 70 / 75 (valid).
  // Reverting slowDown alone -> 60 / 50 / 75 (breaks ascending order: warning >= slowDown).
  const saved = { ...DEFAULT_SCORE_SETTINGS };
  const draft = values({
    warning: 60,
    slowDown: 70,
    strongWarning: 75,
    multiplier: 5,
  });

  const result = scoreSettingsSingleEditEffects(saved, draft, sampleLoad);

  assert.equal(result.valid, true);
  assert.deepEqual(result.changedFields, ["warning", "slowDown"]);
  assert.equal(result.hasChanges, true);
  assert.equal(result.restoringDefaults, false);
  assert.equal(result.unknownCapacity, false);
  assert.equal(result.savedScore.display, "32.5");
  assert.equal(result.savedScore.level, "warning");
  assert.equal(result.draftScore.display, "32.5");
  assert.equal(result.draftScore.level, "good");

  const warningRow = result.rows.find((row) => row.key === "warning");
  assert.ok(warningRow);
  assert.equal(warningRow.status, "evaluated");
  assert.equal(warningRow.score.display, "32.5");
  assert.equal(warningRow.score.level, "warning");
  assert.equal(warningRow.displayChanged, false);
  assert.equal(warningRow.levelChanged, true);
  assert.equal(warningRow.effectChanged, true);

  const slowDownRow = result.rows.find((row) => row.key === "slowDown");
  assert.ok(slowDownRow);
  assert.equal(slowDownRow.status, "invalid-order");
  assert.equal(slowDownRow.score, null);
  assert.equal(slowDownRow.effectChanged, null);
  // Candidate is NOT sorted or repaired.
  assert.equal(slowDownRow.candidate.warning, 60);
  assert.equal(slowDownRow.candidate.slowDown, 50);
  assert.equal(slowDownRow.candidate.strongWarning, 75);
  assert.ok(
    slowDownRow.problems.some((problem) =>
      problem.includes("Warning limit must be lower than slow down limit"),
    ),
  );

  const html = renderNodes([
    scoreSettingsSingleEditEffectsSection(saved, draft, sampleLoad),
  ]);
  assert.match(html, /32\.5/);
  assert.match(html, /Good/);
  assert.match(html, /Warning/);
  assert.match(html, /Breaks ascending order/i);
  assert.match(html, /not sorted or repaired/i);
  assert.doesNotMatch(html, /<form\b/i);
  assert.doesNotMatch(html, /<button\b/i);
  assert.doesNotMatch(html, /<input\b/i);
});

test("detects a multiplier change masked by rounding", () => {
  const load = {
    items: [{ kind: "tool", tokens: 9_784, loaded: true }],
    totalContext: 100_000,
  };
  const saved = { ...DEFAULT_SCORE_SETTINGS, multiplier: 5 };
  const draft = values({ ...DEFAULT_SCORE_SETTINGS, multiplier: 5.005 });

  const result = scoreSettingsSingleEditEffects(saved, draft, load);

  assert.equal(result.valid, true);
  assert.deepEqual(result.changedFields, ["multiplier"]);
  assert.equal(result.savedScore.display, "25");
  assert.equal(result.draftScore.display, "25");
  assert.equal(result.savedScore.level, "warning");
  assert.equal(result.draftScore.level, "warning");
  assert.equal(result.scoreChanged, false);

  const multiplierRow = result.rows[0];
  assert.equal(multiplierRow.key, "multiplier");
  assert.equal(multiplierRow.status, "evaluated");
  assert.equal(multiplierRow.score.display, "25");
  assert.equal(multiplierRow.score.level, "warning");
  assert.equal(multiplierRow.displayChanged, false);
  assert.equal(multiplierRow.levelChanged, false);
  assert.equal(multiplierRow.effectChanged, false);
  assert.equal(multiplierRow.rawScoreChanged, true);
  assert.equal(multiplierRow.maskedByRounding, true);

  const html = renderNodes([
    scoreSettingsSingleEditEffectsSection(saved, draft, load),
  ]);
  assert.match(html, /Masked by rounding/i);
});

test("handles no edits in draft", () => {
  const saved = {
    warning: 20,
    slowDown: 40,
    strongWarning: 60,
    multiplier: 6,
  };
  const draft = values(saved);

  const result = scoreSettingsSingleEditEffects(saved, draft, sampleLoad);

  assert.equal(result.valid, true);
  assert.deepEqual(result.changedFields, []);
  assert.equal(result.hasChanges, false);
  assert.equal(result.rows.length, 0);
  assert.equal(result.scoreChanged, false);

  const html = renderNodes([
    scoreSettingsSingleEditEffectsSection(saved, draft, sampleLoad),
  ]);
  assert.match(html, /No edits in draft/i);
});

test("handles unknown capacity without inventing scores", () => {
  const unknownLoad = { items: tools(1, 100) };
  const saved = { ...DEFAULT_SCORE_SETTINGS };
  const draft = values({
    warning: 10,
    slowDown: 20,
    strongWarning: 30,
    multiplier: 12,
  });

  const result = scoreSettingsSingleEditEffects(saved, draft, unknownLoad);

  assert.equal(result.valid, true);
  assert.equal(result.unknownCapacity, true);
  assert.equal(result.savedScore.display, "unknown");
  assert.equal(result.savedScore.level, null);
  assert.equal(result.draftScore.display, "unknown");
  assert.equal(result.draftScore.level, null);
  assert.equal(result.rows.length, 4);

  const warningRow = result.rows.find((row) => row.key === "warning");
  assert.ok(warningRow);
  assert.equal(warningRow.status, "invalid-order");
  assert.equal(warningRow.score, null);

  const multiplierRow = result.rows.find((row) => row.key === "multiplier");
  assert.ok(multiplierRow);
  assert.equal(multiplierRow.status, "evaluated");
  assert.equal(multiplierRow.score.display, "unknown");
  assert.equal(multiplierRow.score.level, null);
  assert.equal(multiplierRow.effectChanged, false);
  assert.equal(multiplierRow.maskedByRounding, false);

  const html = renderNodes([
    scoreSettingsSingleEditEffectsSection(saved, draft, unknownLoad),
  ]);
  assert.match(html, /unknown/i);
  assert.match(html, /Unknown capacity/i);
});

test("handles restoring all defaults and preserves inputs without mutation", () => {
  const saved = Object.freeze({
    warning: 15,
    slowDown: 30,
    strongWarning: 45,
    multiplier: 10,
  });
  const draft = Object.freeze({
    warning: Object.freeze(["25"]),
    slowDown: Object.freeze(["50"]),
    strongWarning: Object.freeze(["75"]),
    multiplier: Object.freeze(["5"]),
  });
  const load = Object.freeze({
    items: Object.freeze([
      Object.freeze({ kind: "tool", tokens: 900, loaded: true }),
    ]),
    totalContext: 200_000,
  });

  const result = scoreSettingsSingleEditEffects(saved, draft, load);

  assert.equal(result.valid, true);
  assert.equal(result.restoringDefaults, true);
  assert.deepEqual(result.changedFields, [
    "warning",
    "slowDown",
    "strongWarning",
    "multiplier",
  ]);
  assert.equal(result.rows.length, 4);

  const html = renderNodes([
    scoreSettingsSingleEditEffectsSection(saved, draft, load),
  ]);
  assert.match(html, /restores all defaults/i);
});

test("refuses invalid saved or draft settings without partial results", () => {
  const invalidSaved = scoreSettingsSingleEditEffects(
    { ...DEFAULT_SCORE_SETTINGS, warning: 60 },
    values(DEFAULT_SCORE_SETTINGS),
    sampleLoad,
  );
  assert.equal(invalidSaved.valid, false);
  assert.deepEqual(invalidSaved.rows, []);
  assert.ok(invalidSaved.problems.length > 0);

  const invalidDraft = scoreSettingsSingleEditEffects(
    DEFAULT_SCORE_SETTINGS,
    values({ warning: 60, slowDown: 50, strongWarning: 75, multiplier: 5 }),
    sampleLoad,
  );
  assert.equal(invalidDraft.valid, false);
  assert.deepEqual(invalidDraft.rows, []);
  assert.ok(
    invalidDraft.problems.some((problem) =>
      problem.includes("Warning limit must be lower than slow down limit"),
    ),
  );

  const html = renderNodes([
    scoreSettingsSingleEditEffectsSection(
      DEFAULT_SCORE_SETTINGS,
      values({ warning: 60, slowDown: 50, strongWarning: 75, multiplier: 5 }),
      sampleLoad,
    ),
  ]);
  assert.match(html, /role="alert"/);
  assert.doesNotMatch(html, /<table\b/i);
  assert.doesNotMatch(html, /<form\b/i);
});

test("uses the exact same displayed score and level beside the full draft result", () => {
  // Saved: 25 / 50 / 75, multiplier 5 -> 32.5 (warning)
  // Draft: 25 / 50 / 75, multiplier 10 -> 55 (slow-down)
  const saved = { ...DEFAULT_SCORE_SETTINGS };
  const draft = values({ ...DEFAULT_SCORE_SETTINGS, multiplier: 10 });

  const result = scoreSettingsSingleEditEffects(saved, draft, sampleLoad);

  assert.equal(result.valid, true);
  assert.equal(result.draftScore.display, "55");
  assert.equal(result.draftScore.level, "slow-down");
  assert.equal(result.scoreChanged, true);
  assert.deepEqual(result.changedFields, ["multiplier"]);

  const row = result.rows[0];
  assert.equal(row.status, "evaluated");
  assert.equal(row.score.display, "32.5");
  assert.equal(row.score.level, "warning");
  assert.equal(row.displayChanged, true);
  assert.equal(row.levelChanged, true);
  assert.equal(row.effectChanged, true);
  assert.equal(row.maskedByRounding, false);

  const html = renderNodes([
    scoreSettingsSingleEditEffectsSection(saved, draft, sampleLoad),
  ]);
  assert.match(html, /32\.5 — Warning/);
  assert.match(html, /55 — Slow down/);
  assert.match(html, /Changes score and level/i);
});
