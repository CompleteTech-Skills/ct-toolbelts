import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_SCORE_SETTINGS as defaults } from "../packages/core/src/score-settings.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  settingsExampleThresholdIsolation,
  settingsExampleThresholdIsolationSection,
} from "../packages/picker/src/settings-example-threshold-isolation.ts";

function render(saved, draft) {
  return renderPage({
    title: "Score settings",
    body: [settingsExampleThresholdIsolationSection(saved, draft)],
    announcement: null,
  });
}

function preview(edits) {
  const result = settingsExampleThresholdIsolation(defaults, {
    ...defaults,
    ...edits,
  });
  assert.equal(result.valid, true);
  return result.rows;
}

function outcomes({ saved, multiplierOnly, boundariesOnly, combined }) {
  return [saved, multiplierOnly, boundariesOnly, combined].map(
    ({ score, label }) => `${score} ${label}`,
  );
}

test("restoring defaults previews all four settings combinations on the five hypothetical examples", () => {
  const saved = Object.freeze({
    warning: 15,
    slowDown: 30,
    strongWarning: 90,
    multiplier: 10,
  });
  const result = settingsExampleThresholdIsolation(saved, defaults);
  assert.equal(result.valid, true);
  assert.deepEqual(result.rows.map(outcomes), [
    ["19 Warning", "14.5 Good", "19 Good", "14.5 Good"],
    ["25 Warning", "17.5 Warning", "25 Warning", "17.5 Good"],
    ["55 Slow down", "32.5 Slow down", "55 Slow down", "32.5 Warning"],
    [
      "103.8 Strong warning",
      "56.9 Slow down",
      "103.8 Strong warning",
      "56.9 Slow down",
    ],
    [
      "160 Strong warning",
      "85 Slow down",
      "160 Strong warning",
      "85 Strong warning",
    ],
  ]);
  assert.equal(result.rows[0].effect, "either");
  assert.equal(result.rows[3].effect, "multiplier");
  assert.equal(result.rows[4].combined.confirm, "click");
  assert.equal(result.rows[4].multiplierOnly.confirm, "none");
  assert.match(result.rows[4].example, /60K free, later in a session/);
});

test("boundaries can change the level at exactly the same rounded score", () => {
  const row = preview({ strongWarning: 90 })[4];
  assert.deepEqual(outcomes(row), [
    "85 Strong warning",
    "85 Strong warning",
    "85 Slow down",
    "85 Slow down",
  ]);
  assert.equal(row.effect, "boundaries");
  // The raw score is 56.875, so the displayed 56.9 determines the crossing.
  const rounded = settingsExampleThresholdIsolation(
    { ...defaults, slowDown: 57 },
    { ...defaults, slowDown: 56.9 },
  ).rows[3];
  assert.deepEqual(outcomes(rounded), [
    "56.9 Warning",
    "56.9 Warning",
    "56.9 Slow down",
    "56.9 Slow down",
  ]);
  assert.equal(rounded.effect, "boundaries");
});

test("a new score within a level differs from a draft with no visible change", () => {
  const row = preview({ multiplier: 10 })[0];
  assert.deepEqual(outcomes(row), [
    "14.5 Good",
    "19 Good",
    "14.5 Good",
    "19 Good",
  ]);
  assert.equal(row.effect, "score-only");
  assert.ok(preview({}).every((row) => row.effect === "unchanged"));
  assert.equal(preview({ multiplier: 5.001 })[0].effect, "unchanged");
});

test("opposing edits cancel the level change even when only one crosses a boundary alone", () => {
  const row = preview({ multiplier: 10, warning: 40, slowDown: 60 })[2];
  assert.deepEqual(outcomes(row), [
    "32.5 Warning",
    "55 Slow down",
    "32.5 Good",
    "55 Warning",
  ]);
  assert.equal(row.effect, "cancelled");
  assert.equal(preview({ multiplier: 10, warning: 30 })[1].effect, "cancelled");
});

test("distinguishes a crossing only in combination from a further change after one crossing", () => {
  const row = preview({ multiplier: 8, warning: 22 })[1];
  assert.deepEqual(outcomes(row), [
    "17.5 Good",
    "22 Good",
    "17.5 Good",
    "22 Warning",
  ]);
  assert.equal(row.effect, "combined-only");
  const further = preview({ multiplier: 10, strongWarning: 55 })[2];
  assert.deepEqual(outcomes(further), [
    "32.5 Warning",
    "55 Slow down",
    "32.5 Warning",
    "55 Strong warning",
  ]);
  assert.equal(further.effect, "mixed");
});

test("invalid settings yield validation feedback without repair, partial scores or actions", () => {
  const draft = Object.freeze({
    ...defaults,
    warning: 50,
    slowDown: 50,
    strongWarning: 40,
  });
  const result = settingsExampleThresholdIsolation(defaults, draft);
  assert.equal(result.valid, false);
  assert.deepEqual(result.rows, []);
  assert.match(
    result.problems.join(" "),
    /Warning limit must be lower than slow down limit/,
  );
  assert.match(
    result.problems.join(" "),
    /Slow down limit must be lower than strong warning limit/,
  );
  const html = render(defaults, draft);
  assert.match(html, /role="alert"/);
  assert.match(html, /Warning limit must be lower/);
  assert.doesNotMatch(html, /<table|<form|<button|<input/);
  const invalidSaved = settingsExampleThresholdIsolation(
    { ...defaults, multiplier: 0 },
    defaults,
  );
  assert.equal(invalidSaved.valid, false);
  assert.deepEqual(invalidSaved.rows, []);
  assert.match(invalidSaved.problems.join(" "), /Multiplier must be/);
});

test("optional picker section labels each comparison and explains interactions without controls", () => {
  const html = render(defaults, { ...defaults, multiplier: 8, warning: 22 });
  assert.match(html, /hypothetical/i);
  assert.equal(html.match(/<th scope="row">/g)?.length, 5);
  for (const label of [
    "Saved settings",
    "Multiplier only",
    "Boundaries only",
    "Both changes",
  ]) {
    assert.ok(html.includes(`<th scope="col">${label}</th>`));
  }
  assert.match(html, /22 — Warning/);
  assert.match(html, /only together/i);
  assert.match(html, /score changes.*level stays/i);
  assert.doesNotMatch(html, /<form|<input|<button|<select|<a\b/);
  assert.match(
    render(defaults, { ...defaults, multiplier: 10, warning: 30 }),
    /cancel/i,
  );
});
