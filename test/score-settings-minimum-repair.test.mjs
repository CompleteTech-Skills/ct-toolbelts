import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_SCORE_SETTINGS,
  checkScoreSettings,
} from "../packages/core/src/score-settings.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";
import { scoreSettingsMinimumRepair } from "../packages/picker/src/score-settings-minimum-repair.ts";
import { previewPartialDefaultsReset } from "../packages/picker/src/score-settings-partial-defaults.ts";
import {
  plainDecimal,
  readScoreSettings,
  scoreSettingsView,
} from "../packages/picker/src/score-settings-view.ts";

function draft(warning, slowDown, strongWarning) {
  return {
    warning: [String(warning)],
    slowDown: [String(slowDown)],
    strongWarning: [String(strongWarning)],
    multiplier: ["5.125"],
  };
}

const pairs = [
  ["warning", "slowDown"],
  ["warning", "strongWarning"],
  ["slowDown", "strongWarning"],
];

test("equal limits offer every tied minimum in form order", () => {
  assert.deepEqual(scoreSettingsMinimumRepair(draft(25, 25, 75)).alternatives, [
    ["warning"],
    ["slowDown"],
  ]);
  assert.deepEqual(scoreSettingsMinimumRepair(draft(25, 75, 75)).alternatives, [
    ["slowDown"],
    ["strongWarning"],
  ]);
  assert.deepEqual(
    scoreSettingsMinimumRepair(draft(25, 25, 25)).alternatives,
    pairs,
  );
});

test("a reversed triple shows and announces all three pairs without changing the form", () => {
  const values = draft("075.00", "50.0", "025");
  const original = structuredClone(values);
  const { check, alternatives, view } = scoreSettingsMinimumRepair(values);
  assert.deepEqual(
    check,
    checkScoreSettings({
      warning: 75,
      slowDown: 50,
      strongWarning: 25,
      multiplier: 5.125,
    }),
  );
  assert.deepEqual(alternatives, pairs);
  assert.deepEqual(values, original);
  const { main, announcement } = renderUpdate(view);
  for (const text of [
    "Revisit Warning limit and Slow down limit. Keep Strong warning limit.",
    "Revisit Warning limit and Strong warning limit. Keep Slow down limit.",
    "Revisit Slow down limit and Strong warning limit. Keep Warning limit.",
  ]) {
    assert.ok(main.includes(text));
    assert.ok(announcement.includes(text));
  }
  assert.match(
    announcement,
    /Warning limit < Slow down limit < Strong warning limit/,
  );
  assert.match(announcement, /0\.1/);
  const base = scoreSettingsView(
    DEFAULT_SCORE_SETTINGS,
    check.problems,
    original,
  );
  assert.deepEqual(
    view.body.filter((node) => node.tag === "form"),
    base.body.filter((node) => node.tag === "form"),
  );
});

test("a middle limit needs a whole tenth on both sides", () => {
  assert.deepEqual(
    scoreSettingsMinimumRepair(draft(0.1, 0.1, 0.2)).alternatives,
    [["slowDown", "strongWarning"]],
  );
  assert.deepEqual(
    scoreSettingsMinimumRepair(draft(0.1, 0.1, 0.3)).alternatives,
    [["slowDown"]],
  );
  assert.deepEqual(
    scoreSettingsMinimumRepair(draft(30.1, 31, 30.2)).alternatives,
    [["strongWarning"]],
  );
  assert.deepEqual(
    scoreSettingsMinimumRepair(draft(30.1, 31, 30.3)).alternatives,
    [["slowDown"], ["strongWarning"]],
  );
});

test("a finite limit can leave no room above it", () => {
  const maximum = plainDecimal(Number.MAX_VALUE);
  assert.deepEqual(
    scoreSettingsMinimumRepair(draft(25, maximum, maximum)).alternatives,
    [["slowDown"]],
  );
  assert.deepEqual(
    scoreSettingsMinimumRepair(draft(maximum, 0.1, 0.2)).alternatives,
    [["warning", "slowDown", "strongWarning"]],
  );
});

test("malformed values and mixed order and multiplier errors keep only form feedback", () => {
  const saved = { ...DEFAULT_SCORE_SETTINGS, warning: 10 };
  for (const changes of [
    { multiplier: ["0"] },
    { multiplier: ["5x"] },
    { multiplier: ["9".repeat(400)] },
    { warning: ["0"] },
    { slowDown: ["2.01"] },
    { strongWarning: ["1e2"] },
    { warning: [] },
    { slowDown: ["2", "3"] },
    { strongWarning: undefined },
  ]) {
    const values = { ...draft(75, 50, 25), ...changes };
    const check = readScoreSettings(values);
    assert.equal(check.ok, false);
    assert.deepEqual(scoreSettingsMinimumRepair(values, saved), {
      check,
      alternatives: [],
      view: scoreSettingsView(saved, check.problems, values),
    });
  }
});

test("valid adjacent limits and a reset to defaults clear repair feedback", () => {
  const invalid = { ...draft(75, 50, 25), multiplier: ["5"] };
  const reset = previewPartialDefaultsReset(
    DEFAULT_SCORE_SETTINGS,
    invalid,
    "levels",
  );
  assert.deepEqual(reset.check, { ok: true, settings: DEFAULT_SCORE_SETTINGS });
  for (const values of [draft(30.1, 30.2, 30.3), reset.draft]) {
    assert.deepEqual(scoreSettingsMinimumRepair(invalid).alternatives, pairs);
    const result = scoreSettingsMinimumRepair(values);
    assert.equal(result.check.ok, true);
    assert.deepEqual(result.alternatives, []);
    assert.deepEqual(
      result.view,
      scoreSettingsView(DEFAULT_SCORE_SETTINGS, [], values),
    );
  }
});

test("minimum sets match exhaustive repairs near zero", () => {
  const keys = ["warning", "slowDown", "strongWarning"];
  const inputs = [];
  const ordered = [];
  // Inputs stop at 0.5. Two further tenths suffice even if only the
  // first limit is kept and both later limits need to move above it.
  for (let a = 1; a <= 7; a++) {
    for (let b = 1; b <= 7; b++) {
      for (let c = 1; c <= 7; c++) {
        const triple = [a / 10, b / 10, c / 10];
        if (Math.max(a, b, c) <= 5) inputs.push(triple);
        if (a < b && b < c) ordered.push(triple);
      }
    }
  }
  for (const input of inputs) {
    const changes = ordered.map((target) =>
      keys.filter((_, i) => input[i] !== target[i]),
    );
    const size = Math.min(...changes.map((fields) => fields.length));
    const expected = new Set(
      changes
        .filter((fields) => size > 0 && fields.length === size)
        .map((fields) => fields.join(",")),
    );
    const { alternatives } = scoreSettingsMinimumRepair(draft(...input));
    assert.equal(alternatives.length, expected.size, String(input));
    assert.deepEqual(
      new Set(alternatives.map((fields) => fields.join(","))),
      expected,
      String(input),
    );
  }
});
