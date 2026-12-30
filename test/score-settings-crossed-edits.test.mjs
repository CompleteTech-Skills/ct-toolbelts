import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SCORE_SETTINGS } from "../packages/core/src/score-settings.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { previewCrossedScoreSettingsEdits } from "../packages/picker/src/score-settings-crossed-edits.ts";

function fieldByKey(preview, key) {
  const field = preview.fields.find((item) => item.key === key);
  assert.ok(field, `Expected field ${key}`);
  return field;
}

const sampleWarning = {
  score: "30",
  level: "warning",
  label: "Warning",
  symbol: "!",
  message: "Results may suffer with this much loaded.",
  note: null,
  confirm: "none",
};

test("changes to different thresholds that cross when combined report validation problem", () => {
  const base = { warning: 25, slowDown: 50, strongWarning: 75, multiplier: 5 };
  const preview = previewCrossedScoreSettingsEdits({
    base,
    left: {
      label: "Draft A",
      kind: "edit",
      values: {
        warning: ["45"],
        slowDown: ["50"],
        strongWarning: ["75"],
        multiplier: ["5"],
      },
    },
    right: {
      label: "Draft B",
      kind: "edit",
      values: {
        warning: ["25"],
        slowDown: ["40"],
        strongWarning: ["75"],
        multiplier: ["5"],
      },
    },
    currentWarning: sampleWarning,
  });

  assert.equal(preview.readOnly, true);
  assert.equal(preview.hasDisagreements, false);
  assert.equal(preview.leftCheck.ok, true);
  assert.equal(preview.rightCheck.ok, true);
  assert.deepEqual(preview.combinedCheck, {
    ok: false,
    problems: ["Warning limit must be lower than slow down limit."],
  });
  assert.deepEqual(preview.problems, [
    "Warning limit must be lower than slow down limit.",
  ]);

  assert.equal(fieldByKey(preview, "warning").status, "left-only");
  assert.equal(fieldByKey(preview, "warning").left.raw, "45");
  assert.equal(fieldByKey(preview, "warning").right.raw, "25");

  assert.equal(fieldByKey(preview, "slowDown").status, "right-only");
  assert.equal(fieldByKey(preview, "slowDown").left.raw, "50");
  assert.equal(fieldByKey(preview, "slowDown").right.raw, "40");

  assert.equal(fieldByKey(preview, "strongWarning").status, "unchanged");
  assert.equal(fieldByKey(preview, "multiplier").status, "unchanged");

  const html = renderNodes(preview.view.body);
  assert.match(html, /Warning limit must be lower than slow down limit\./);
  assert.match(html, /<td>45<\/td>/);
  assert.match(html, /<td>40<\/td>/);
  assert.match(html, /Changed in Draft A only/);
  assert.match(html, /Changed in Draft B only/);
  assert.match(html, /Current warning \(unchanged\)/);
  assert.doesNotMatch(html, /<form\b/i);
  assert.doesNotMatch(html, /<button\b/i);
});

test("changes to slowDown and strongWarning that cross when combined report validation problem", () => {
  const base = { warning: 25, slowDown: 50, strongWarning: 75, multiplier: 5 };
  const preview = previewCrossedScoreSettingsEdits({
    base,
    left: {
      label: "Draft A",
      kind: "edit",
      values: {
        warning: ["25"],
        slowDown: ["70"],
        strongWarning: ["75"],
        multiplier: ["5"],
      },
    },
    right: {
      label: "Draft B",
      kind: "edit",
      values: {
        warning: ["25"],
        slowDown: ["50"],
        strongWarning: ["70"],
        multiplier: ["5"],
      },
    },
  });

  assert.equal(preview.hasDisagreements, false);
  assert.equal(preview.leftCheck.ok, true);
  assert.equal(preview.rightCheck.ok, true);
  assert.equal(preview.combinedCheck?.ok, false);
  assert.deepEqual(preview.problems, [
    "Slow down limit must be lower than strong warning limit.",
  ]);
  assert.equal(fieldByKey(preview, "slowDown").status, "left-only");
  assert.equal(fieldByKey(preview, "strongWarning").status, "right-only");
});

test("non-crossing changes to different thresholds pass combined validation without saving", () => {
  const base = { warning: 25, slowDown: 50, strongWarning: 75, multiplier: 5 };
  const warningSnapshot = { ...sampleWarning };
  const preview = previewCrossedScoreSettingsEdits({
    base,
    left: {
      label: "Tab 1",
      kind: "edit",
      values: {
        warning: ["20"],
        slowDown: ["50"],
        strongWarning: ["75"],
        multiplier: ["5"],
      },
    },
    right: {
      label: "Tab 2",
      kind: "edit",
      values: {
        warning: ["25"],
        slowDown: ["50"],
        strongWarning: ["80"],
        multiplier: ["5"],
      },
    },
    currentWarning: warningSnapshot,
  });

  assert.equal(preview.hasDisagreements, false);
  assert.deepEqual(preview.combinedCheck, {
    ok: true,
    settings: { warning: 20, slowDown: 50, strongWarning: 80, multiplier: 5 },
  });
  assert.deepEqual(preview.problems, []);
  assert.deepEqual(warningSnapshot, sampleWarning);
  assert.deepEqual(preview.currentWarning, sampleWarning);
  assert.equal(preview.view.announcement?.includes("pass validation"), true);
});

test("opposing edits to the multiplier record a disagreement and preserve both proposals", () => {
  const base = { warning: 25, slowDown: 50, strongWarning: 75, multiplier: 5 };
  const preview = previewCrossedScoreSettingsEdits({
    base,
    left: {
      label: "Local draft",
      kind: "edit",
      values: {
        warning: ["25"],
        slowDown: ["50"],
        strongWarning: ["75"],
        multiplier: ["4"],
      },
    },
    right: {
      label: "Other window",
      kind: "edit",
      values: {
        warning: ["25"],
        slowDown: ["50"],
        strongWarning: ["75"],
        multiplier: ["6.5"],
      },
    },
    currentWarning: sampleWarning,
  });

  assert.equal(preview.hasDisagreements, true);
  assert.equal(preview.combinedCheck, null);
  assert.equal(preview.leftCheck.ok, true);
  assert.equal(preview.rightCheck.ok, true);
  assert.deepEqual(preview.problems, []);

  const multiplier = fieldByKey(preview, "multiplier");
  assert.equal(multiplier.status, "disagreement");
  assert.equal(multiplier.originalText, "5");
  assert.equal(multiplier.left.raw, "4");
  assert.equal(multiplier.right.raw, "6.5");

  const html = renderNodes(preview.view.body);
  assert.match(html, /Disagreement/);
  assert.match(html, /<td>4<\/td>/);
  assert.match(html, /<td>6\.5<\/td>/);
  assert.match(html, /Combined validation skipped/);
});

test("equivalent decimal spellings are recognized as unchanged, identical changes, and one-sided changes", () => {
  const base = { warning: 25, slowDown: 50, strongWarning: 75, multiplier: 5 };
  const preview = previewCrossedScoreSettingsEdits({
    base,
    left: {
      label: "Draft A",
      kind: "edit",
      values: {
        warning: ["25.0"],
        slowDown: ["55.0"],
        strongWarning: ["75"],
        multiplier: ["5.00"],
      },
    },
    right: {
      label: "Draft B",
      kind: "edit",
      values: {
        warning: ["025"],
        slowDown: ["55"],
        strongWarning: ["80.0"],
        multiplier: ["6"],
      },
    },
  });

  assert.equal(preview.hasDisagreements, false);
  assert.deepEqual(preview.combinedCheck, {
    ok: true,
    settings: { warning: 25, slowDown: 55, strongWarning: 80, multiplier: 6 },
  });

  const warning = fieldByKey(preview, "warning");
  assert.equal(warning.status, "unchanged");
  assert.equal(warning.equivalentSpelling, true);
  assert.equal(warning.left.raw, "25.0");
  assert.equal(warning.right.raw, "025");

  const slowDown = fieldByKey(preview, "slowDown");
  assert.equal(slowDown.status, "identical-change");
  assert.equal(slowDown.equivalentSpelling, true);
  assert.equal(slowDown.left.raw, "55.0");
  assert.equal(slowDown.right.raw, "55");

  const strongWarning = fieldByKey(preview, "strongWarning");
  assert.equal(strongWarning.status, "right-only");
  assert.equal(strongWarning.equivalentSpelling, false);

  const multiplier = fieldByKey(preview, "multiplier");
  assert.equal(multiplier.status, "right-only");
  assert.equal(multiplier.left.raw, "5.00");
  assert.equal(multiplier.right.raw, "6");

  const html = renderNodes(preview.view.body);
  assert.match(html, /Equivalent decimal spelling\./);
  assert.match(html, /Same change in both drafts/);
  assert.match(html, /<td>55\.0<\/td>/);
  assert.match(html, /<td>55<\/td>/);
});

test("reset competing with a local edit shows disagreements and identical default changes", () => {
  const base = { warning: 30, slowDown: 60, strongWarning: 80, multiplier: 4 };
  const preview = previewCrossedScoreSettingsEdits({
    base,
    left: {
      label: "Reset action",
      kind: "reset",
    },
    right: {
      label: "Local edit",
      kind: "edit",
      values: {
        warning: ["25"],
        slowDown: ["55"],
        strongWarning: ["80"],
        multiplier: ["6"],
      },
    },
  });

  assert.equal(preview.leftKind, "reset");
  assert.equal(preview.rightKind, "edit");
  assert.equal(preview.hasDisagreements, true);
  assert.equal(preview.combinedCheck, null);

  assert.equal(fieldByKey(preview, "warning").status, "identical-change");
  assert.equal(fieldByKey(preview, "slowDown").status, "disagreement");
  assert.equal(
    fieldByKey(preview, "slowDown").left.raw,
    String(DEFAULT_SCORE_SETTINGS.slowDown),
  );
  assert.equal(fieldByKey(preview, "slowDown").right.raw, "55");
  assert.equal(fieldByKey(preview, "strongWarning").status, "left-only");
  assert.equal(fieldByKey(preview, "multiplier").status, "disagreement");

  const html = renderNodes(preview.view.body);
  assert.match(html, /Reset action \(restore defaults\)/);
  assert.doesNotMatch(html, /<form\b/i);
  assert.doesNotMatch(html, /<button\b/i);
});

test("two unchanged drafts report no disagreements and valid combined values", () => {
  const base = { warning: 25, slowDown: 50, strongWarning: 75, multiplier: 5 };
  const preview = previewCrossedScoreSettingsEdits({
    base,
    left: {
      label: "Draft A",
      kind: "edit",
      values: {
        warning: ["25"],
        slowDown: ["50"],
        strongWarning: ["75"],
        multiplier: ["5"],
      },
    },
    right: {
      label: "Draft B",
      kind: "edit",
      values: {
        warning: ["25"],
        slowDown: ["50"],
        strongWarning: ["75"],
        multiplier: ["5"],
      },
    },
  });

  assert.equal(preview.hasDisagreements, false);
  assert.equal(
    preview.fields.every((field) => field.status === "unchanged"),
    true,
  );
  assert.deepEqual(preview.combinedCheck, {
    ok: true,
    settings: { warning: 25, slowDown: 50, strongWarning: 75, multiplier: 5 },
  });
  assert.deepEqual(preview.problems, []);
  const html = renderNodes(preview.view.body);
  assert.match(html, /4 unchanged/);
});

test("invalid draft values are surfaced as field problems without mutating inputs", () => {
  const base = { warning: 25, slowDown: 50, strongWarning: 75, multiplier: 5 };
  const leftValues = {
    warning: ["25.25"],
    slowDown: ["50"],
    strongWarning: ["75"],
    multiplier: ["5"],
  };
  const rightValues = {
    warning: ["25"],
    slowDown: ["50"],
    strongWarning: ["75"],
    multiplier: ["5"],
  };

  const preview = previewCrossedScoreSettingsEdits({
    base,
    left: { label: "Draft A", kind: "edit", values: leftValues },
    right: { label: "Draft B", kind: "edit", values: rightValues },
  });

  assert.equal(preview.hasDisagreements, false);
  assert.equal(preview.combinedCheck?.ok, false);
  assert.deepEqual(preview.problems, [
    "Warning limit must have at most one decimal place.",
  ]);
  assert.deepEqual(leftValues.warning, ["25.25"]);
  assert.deepEqual(rightValues.warning, ["25"]);
});

test("invalid base settings and missing edit values throw TypeError", () => {
  assert.throws(
    () =>
      previewCrossedScoreSettingsEdits({
        base: { warning: 60, slowDown: 50, strongWarning: 75, multiplier: 5 },
        left: { label: "A", kind: "reset" },
        right: { label: "B", kind: "reset" },
      }),
    TypeError,
  );

  assert.throws(
    () =>
      previewCrossedScoreSettingsEdits({
        base: { warning: 25, slowDown: 50, strongWarning: 75, multiplier: 5 },
        left: { label: "A", kind: "edit" },
        right: { label: "B", kind: "reset" },
      }),
    TypeError,
  );
});
