import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SCORE_SETTINGS } from "../packages/core/src/score-settings.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { reviewScoreSettingsEditRebase } from "../packages/picker/src/score-settings-edit-rebase.ts";

function fieldByKey(review, key) {
  const field = review.fields.find((item) => item.key === key);
  assert.ok(field, `Expected field ${key}`);
  return field;
}

test("disjoint edits that break ascending order together are checked against checkScoreSettings", () => {
  const opened = {
    warning: 25,
    slowDown: 50,
    strongWarning: 75,
    multiplier: 5,
  };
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

  assert.equal(review.readOnly, true);
  assert.equal(review.saved, false);
  assert.equal(review.hasConflicts, false);
  assert.equal(review.conflicts.length, 0);
  assert.deepEqual(
    review.compatibleEdits.map((field) => field.key),
    ["warning", "slowDown"],
  );
  assert.deepEqual(
    review.unchangedFields.map((field) => field.key),
    ["strongWarning", "multiplier"],
  );
  assert.equal(review.submittedCheck.ok, true);
  assert.deepEqual(review.combinedProposal, {
    warning: 45,
    slowDown: 40,
    strongWarning: 75,
    multiplier: 5,
  });
  assert.deepEqual(review.combinedCheck, {
    ok: false,
    problems: ["Warning limit must be lower than slow down limit."],
  });
  assert.deepEqual(review.problems, [
    "Warning limit must be lower than slow down limit.",
  ]);

  assert.equal(fieldByKey(review, "warning").status, "submitted-only");
  assert.equal(fieldByKey(review, "warning").proposed, 45);
  assert.equal(fieldByKey(review, "slowDown").status, "latest-only");
  assert.equal(fieldByKey(review, "slowDown").proposed, 40);

  const html = renderNodes(review.view.body);
  assert.match(html, /Warning limit/);
  assert.match(html, /Slow down limit/);
  assert.match(html, /Strong warning limit/);
  assert.match(html, /Multiplier/);
  assert.match(html, /Warning limit must be lower than slow down limit\./);
  assert.match(html, /<td>45<\/td>/);
  assert.match(html, /<td>40<\/td>/);
  assert.match(html, /<td>25<\/td>/);
  assert.match(html, /<td>50<\/td>/);
  assert.match(html, /<td>75<\/td>/);
  assert.match(html, /<td>5<\/td>/);
  assert.doesNotMatch(html, /<form\b/i);
  assert.doesNotMatch(html, /<input\b/i);
  assert.doesNotMatch(html, /<button\b/i);
});

test("disjoint slowDown and strongWarning edits that cross fail combined validation", () => {
  const review = reviewScoreSettingsEditRebase({
    opened: { warning: 25, slowDown: 50, strongWarning: 75, multiplier: 5 },
    submitted: {
      warning: ["25"],
      slowDown: ["70"],
      strongWarning: ["75"],
      multiplier: ["5"],
    },
    latest: { warning: 25, slowDown: 50, strongWarning: 70, multiplier: 5 },
  });

  assert.equal(review.hasConflicts, false);
  assert.equal(review.submittedCheck.ok, true);
  assert.deepEqual(review.combinedProposal, {
    warning: 25,
    slowDown: 70,
    strongWarning: 70,
    multiplier: 5,
  });
  assert.deepEqual(review.combinedCheck, {
    ok: false,
    problems: ["Slow down limit must be lower than strong warning limit."],
  });
  assert.deepEqual(
    review.compatibleEdits.map((field) => field.key),
    ["slowDown", "strongWarning"],
  );
});

test("equivalent decimal spellings are treated as unchanged or matching edits", () => {
  const review = reviewScoreSettingsEditRebase({
    opened: { warning: 25, slowDown: 50, strongWarning: 75, multiplier: 5 },
    submitted: {
      warning: ["25.0"],
      slowDown: ["55.0"],
      strongWarning: ["075"],
      multiplier: ["5.00"],
    },
    latest: { warning: 25, slowDown: 55, strongWarning: 75, multiplier: 5 },
  });

  assert.equal(review.hasConflicts, false);
  assert.equal(review.conflicts.length, 0);
  assert.deepEqual(review.combinedProposal, {
    warning: 25,
    slowDown: 55,
    strongWarning: 75,
    multiplier: 5,
  });
  assert.equal(review.combinedCheck?.ok, true);

  const warning = fieldByKey(review, "warning");
  assert.equal(warning.status, "unchanged");
  assert.equal(warning.equivalentSpelling, true);

  const slowDown = fieldByKey(review, "slowDown");
  assert.equal(slowDown.status, "matching-edit");
  assert.equal(slowDown.equivalentSpelling, true);

  const strongWarning = fieldByKey(review, "strongWarning");
  assert.equal(strongWarning.status, "unchanged");
  assert.equal(strongWarning.equivalentSpelling, true);

  const multiplier = fieldByKey(review, "multiplier");
  assert.equal(multiplier.status, "unchanged");
  assert.equal(multiplier.equivalentSpelling, true);

  const html = renderNodes(review.view.body);
  assert.match(html, /Equivalent decimal spelling\./);
  assert.match(html, /<td>25\.0<\/td>/);
  assert.match(html, /<td>55\.0<\/td>/);
});

test("over-precise decimal text is invalid even when Number rounds to the opened value", () => {
  const review = reviewScoreSettingsEditRebase({
    opened: { warning: 25, slowDown: 50, strongWarning: 75, multiplier: 5 },
    submitted: {
      warning: ["25.00000000000000001"],
      slowDown: ["50"],
      strongWarning: ["75"],
      multiplier: ["5"],
    },
    latest: { warning: 25, slowDown: 50, strongWarning: 75, multiplier: 5 },
  });

  const warning = fieldByKey(review, "warning");
  assert.equal(warning.submitted.valid, false);
  assert.equal(warning.status, "submitted-only");
  assert.equal(warning.equivalentSpelling, false);
  assert.equal(warning.proposed, null);
  assert.deepEqual(review.problems, [
    "Warning limit must have at most one decimal place.",
  ]);
  assert.equal(review.combinedProposal, null);
  assert.equal(review.combinedCheck, null);
  assert.match(
    review.view.announcement,
    /Warning limit must have at most one decimal place\./,
  );
});

test("matching edits on both sides are reported as compatible and pass validation", () => {
  const review = reviewScoreSettingsEditRebase({
    opened: { warning: 25, slowDown: 50, strongWarning: 75, multiplier: 5 },
    submitted: {
      warning: ["30"],
      slowDown: ["50"],
      strongWarning: ["80"],
      multiplier: ["4"],
    },
    latest: { warning: 30, slowDown: 60, strongWarning: 75, multiplier: 4 },
  });

  assert.equal(review.hasConflicts, false);
  assert.equal(review.conflicts.length, 0);
  assert.deepEqual(
    review.compatibleEdits.map((field) => [field.key, field.status]),
    [
      ["warning", "matching-edit"],
      ["slowDown", "latest-only"],
      ["strongWarning", "submitted-only"],
      ["multiplier", "matching-edit"],
    ],
  );
  assert.deepEqual(review.combinedProposal, {
    warning: 30,
    slowDown: 60,
    strongWarning: 80,
    multiplier: 4,
  });
  assert.deepEqual(review.combinedCheck, {
    ok: true,
    settings: {
      warning: 30,
      slowDown: 60,
      strongWarning: 80,
      multiplier: 4,
    },
  });
  assert.deepEqual(review.problems, []);
});

test("conflicting multipliers are flagged separately without choosing a winner", () => {
  const review = reviewScoreSettingsEditRebase({
    opened: { warning: 25, slowDown: 50, strongWarning: 75, multiplier: 5 },
    submitted: {
      warning: ["30"],
      slowDown: ["50"],
      strongWarning: ["75"],
      multiplier: ["6.5"],
    },
    latest: { warning: 25, slowDown: 55, strongWarning: 75, multiplier: 4 },
  });

  assert.equal(review.hasConflicts, true);
  assert.deepEqual(
    review.conflicts.map((field) => field.key),
    ["multiplier"],
  );
  assert.deepEqual(
    review.compatibleEdits.map((field) => [field.key, field.status]),
    [
      ["warning", "submitted-only"],
      ["slowDown", "latest-only"],
    ],
  );
  assert.equal(review.combinedProposal, null);
  assert.equal(review.combinedCheck, null);

  const multiplier = fieldByKey(review, "multiplier");
  assert.equal(multiplier.status, "conflict");
  assert.equal(multiplier.opened, 5);
  assert.equal(multiplier.submitted.raw, "6.5");
  assert.equal(multiplier.submitted.numeric, 6.5);
  assert.equal(multiplier.latest, 4);
  assert.equal(multiplier.defaultValue, 5);
  assert.equal(multiplier.proposed, null);

  const html = renderNodes(review.view.body);
  assert.match(html, /Conflicts requiring your choice/);
  assert.match(html, /Compatible edits/);
  assert.match(html, /<td>6\.5<\/td>/);
  assert.match(html, /<td>4<\/td>/);
  assert.match(html, /Needs review/);
  assert.match(html, /1 conflict/);
});

test("reset by another editor is flagged with default values and separate conflicts", () => {
  const opened = {
    warning: 30,
    slowDown: 55,
    strongWarning: 80,
    multiplier: 4,
  };
  const latest = { ...DEFAULT_SCORE_SETTINGS };
  const submitted = {
    warning: ["35"],
    slowDown: ["55"],
    strongWarning: ["80"],
    multiplier: ["5"],
  };

  const review = reviewScoreSettingsEditRebase({ opened, submitted, latest });

  assert.equal(review.latestMatchesDefaults, true);
  assert.equal(review.otherEditorReset, true);
  assert.equal(review.hasConflicts, true);
  assert.deepEqual(
    review.conflicts.map((field) => field.key),
    ["warning"],
  );
  assert.deepEqual(
    review.compatibleEdits.map((field) => [field.key, field.status]),
    [
      ["slowDown", "latest-only"],
      ["strongWarning", "latest-only"],
      ["multiplier", "matching-edit"],
    ],
  );
  assert.equal(review.combinedProposal, null);
  assert.equal(review.combinedCheck, null);

  const warning = fieldByKey(review, "warning");
  assert.equal(warning.defaultValue, 25);
  assert.equal(warning.opened, 30);
  assert.equal(warning.submitted.numeric, 35);
  assert.equal(warning.latest, 25);
  assert.equal(warning.latestIsDefault, true);

  const html = renderNodes(review.view.body);
  assert.match(html, /match the default values/i);
  assert.match(html, /Reset to default/);
});

test("invalid submitted values do not silently discard edits or produce a combined proposal", () => {
  const review = reviewScoreSettingsEditRebase({
    opened: { warning: 25, slowDown: 50, strongWarning: 75, multiplier: 5 },
    submitted: {
      warning: ["25.25"],
      slowDown: ["50"],
      strongWarning: [],
      multiplier: ["abc"],
    },
    latest: { warning: 25, slowDown: 55, strongWarning: 75, multiplier: 5 },
  });

  assert.equal(review.submittedCheck.ok, false);
  assert.deepEqual(review.problems, [
    "Warning limit must have at most one decimal place.",
    "Strong warning limit must have exactly one value.",
    "Multiplier must be a plain decimal number.",
  ]);
  assert.equal(review.combinedProposal, null);
  assert.equal(review.combinedCheck, null);
  assert.equal(fieldByKey(review, "warning").status, "submitted-only");
  assert.equal(fieldByKey(review, "strongWarning").status, "submitted-only");
  assert.equal(fieldByKey(review, "strongWarning").submitted.raw, null);
  assert.equal(fieldByKey(review, "multiplier").status, "submitted-only");
  assert.equal(fieldByKey(review, "multiplier").submitted.valid, false);
  assert.equal(fieldByKey(review, "warning").proposed, null);
  assert.match(
    renderNodes(review.view.body),
    /Warning limit must have at most one decimal place\./,
  );
  assert.match(renderNodes(review.view.body), /<td>Needs review<\/td>/);
});

test("field validation errors remain visible when conflicts skip the combined check", () => {
  const review = reviewScoreSettingsEditRebase({
    opened: { warning: 25, slowDown: 50, strongWarning: 75, multiplier: 5 },
    submitted: {
      warning: ["25.25"],
      slowDown: ["50"],
      strongWarning: ["75"],
      multiplier: ["6.5"],
    },
    latest: { warning: 25, slowDown: 50, strongWarning: 75, multiplier: 4 },
  });

  const warning = fieldByKey(review, "warning");
  assert.equal(review.combinedCheck, null);
  assert.deepEqual(review.problems, [
    "Warning limit must have at most one decimal place.",
  ]);
  assert.equal(warning.proposed, null);
  const html = renderNodes(review.view.body);
  assert.match(html, /Warning limit must have at most one decimal place\./);
  assert.match(html, /<td>Needs review<\/td>/);
  assert.match(
    html,
    /<td>Warning limit must have at most one decimal place\.<\/td>/,
  );
  assert.match(
    review.view.announcement,
    /Warning limit must have at most one decimal place\./,
  );
});

test("all submitted field errors are reported when multiple values are invalid", () => {
  const review = reviewScoreSettingsEditRebase({
    opened: { warning: 25, slowDown: 50, strongWarning: 75, multiplier: 5 },
    submitted: {
      warning: ["25.25"],
      slowDown: ["50"],
      strongWarning: ["75"],
      multiplier: ["abc"],
    },
    latest: { warning: 25, slowDown: 50, strongWarning: 75, multiplier: 4 },
  });

  assert.deepEqual(review.problems, [
    "Warning limit must have at most one decimal place.",
    "Multiplier must be a plain decimal number.",
  ]);
  assert.equal(fieldByKey(review, "warning").proposed, null);
  assert.equal(fieldByKey(review, "multiplier").proposed, null);
  const html = renderNodes(review.view.body);
  assert.match(
    html,
    /<td>Warning limit must have at most one decimal place\.<\/td>/,
  );
  assert.match(html, /<td>Multiplier must be a plain decimal number\.<\/td>/);
});

test("invalid opened or latest settings are refused without side effects", () => {
  const validForm = {
    warning: ["25"],
    slowDown: ["50"],
    strongWarning: ["75"],
    multiplier: ["5"],
  };
  assert.throws(
    () =>
      reviewScoreSettingsEditRebase({
        opened: { warning: 60, slowDown: 50, strongWarning: 75, multiplier: 5 },
        submitted: validForm,
        latest: { ...DEFAULT_SCORE_SETTINGS },
      }),
    TypeError,
  );
  assert.throws(
    () =>
      reviewScoreSettingsEditRebase({
        opened: { ...DEFAULT_SCORE_SETTINGS },
        submitted: validForm,
        latest: { warning: 25, slowDown: 50, strongWarning: 50, multiplier: 5 },
      }),
    TypeError,
  );
});

test("review does not mutate inputs or defaults and returns frozen data", () => {
  const opened = {
    warning: 25,
    slowDown: 50,
    strongWarning: 75,
    multiplier: 5,
  };
  const latest = {
    warning: 25,
    slowDown: 55,
    strongWarning: 75,
    multiplier: 5,
  };
  const submitted = {
    warning: ["30"],
    slowDown: ["50"],
    strongWarning: ["75"],
    multiplier: ["5"],
  };
  const defaultsBefore = { ...DEFAULT_SCORE_SETTINGS };

  const review = reviewScoreSettingsEditRebase({ opened, submitted, latest });

  assert.deepEqual(opened, {
    warning: 25,
    slowDown: 50,
    strongWarning: 75,
    multiplier: 5,
  });
  assert.deepEqual(latest, {
    warning: 25,
    slowDown: 55,
    strongWarning: 75,
    multiplier: 5,
  });
  assert.deepEqual(submitted, {
    warning: ["30"],
    slowDown: ["50"],
    strongWarning: ["75"],
    multiplier: ["5"],
  });
  assert.deepEqual(DEFAULT_SCORE_SETTINGS, defaultsBefore);
  assert.equal(Object.isFrozen(review), true);
  assert.equal(Object.isFrozen(review.fields), true);
  assert.equal(Object.isFrozen(review.combinedProposal), true);
  assert.equal(Object.isFrozen(review.view), true);
  assert.equal(Object.isFrozen(review.view.body), true);
  assert.equal(Object.isFrozen(review.view.body[0]), true);
  assert.equal(Object.isFrozen(review.view.body[0].attrs), true);
  assert.equal(Object.isFrozen(review.view.body[0].children), true);
  assert.equal(Object.isFrozen(review.submittedCheck), true);
  assert.equal(Object.isFrozen(review.submittedCheck.problems), true);
  assert.equal(Object.isFrozen(review.combinedCheck), true);
  assert.equal(Object.isFrozen(review.combinedCheck.problems), true);
  assert.throws(() => {
    review.view.announcement = "changed";
  }, TypeError);
  assert.throws(() => review.view.body.push("changed"), TypeError);
});
