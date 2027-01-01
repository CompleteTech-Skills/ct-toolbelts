import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_SCORE_SETTINGS,
  openScoreSettings,
} from "../packages/core/src/score-settings.ts";
import {
  renderNodes,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
import { reviewScoreSettingsEditRebase } from "../packages/picker/src/score-settings-edit-rebase.ts";
import { scoreSettingsMinimumRepair } from "../packages/picker/src/score-settings-minimum-repair.ts";
import { previewPartialDefaultsReset } from "../packages/picker/src/score-settings-partial-defaults.ts";
import { readScoreSettings } from "../packages/picker/src/score-settings-view.ts";

function fieldByKey(review, key) {
  const field = review.fields.find((item) => item.key === key);
  assert.ok(field, `Expected field ${key}`);
  return field;
}

function assertStrictlyOrdered(settings) {
  assert.ok(
    settings.warning < settings.slowDown,
    `Expected warning (${settings.warning}) < slowDown (${settings.slowDown})`,
  );
  assert.ok(
    settings.slowDown < settings.strongWarning,
    `Expected slowDown (${settings.slowDown}) < strongWarning (${settings.strongWarning})`,
  );
}

function memoryStore(initial) {
  let content = JSON.stringify(initial, null, 2) + "\n";
  let writes = 0;
  return {
    get writes() {
      return writes;
    },
    get content() {
      return content;
    },
    file: {
      async read() {
        return content;
      },
      async replace(text) {
        writes += 1;
        content = text;
      },
    },
  };
}

test("invalid warning edit repaired alongside a concurrent multiplier change", async () => {
  const opened = {
    warning: 25,
    slowDown: 50,
    strongWarning: 75,
    multiplier: 5,
  };
  const latest = {
    warning: 25,
    slowDown: 50,
    strongWarning: 75,
    multiplier: 4,
  };
  const invalidDraft = {
    warning: ["50"],
    slowDown: ["50"],
    strongWarning: ["75"],
    multiplier: ["5"],
  };

  const memory = memoryStore(latest);
  const store = openScoreSettings(memory.file);
  const draftBefore = structuredClone(invalidDraft);
  const openedBefore = structuredClone(opened);
  const latestBefore = structuredClone(latest);

  const repair = scoreSettingsMinimumRepair(invalidDraft, latest);
  assert.equal(repair.check.ok, false);
  assert.deepEqual(repair.alternatives, [["warning"], ["slowDown"]]);
  assert.deepEqual(invalidDraft, draftBefore);
  assert.deepEqual(latest, latestBefore);

  const repairedCandidates = [
    {
      field: "warning",
      form: { ...invalidDraft, warning: ["35"] },
      expected: { warning: 35, slowDown: 50, strongWarning: 75, multiplier: 4 },
    },
    {
      field: "slowDown",
      form: { ...invalidDraft, slowDown: ["60"] },
      expected: { warning: 50, slowDown: 60, strongWarning: 75, multiplier: 4 },
    },
  ];

  for (const candidate of repairedCandidates) {
    const parsed = readScoreSettings(candidate.form);
    assert.equal(parsed.ok, true);
    assertStrictlyOrdered(parsed.settings);

    const review = reviewScoreSettingsEditRebase({
      opened,
      submitted: candidate.form,
      latest,
    });
    assert.equal(review.readOnly, true);
    assert.equal(review.saved, false);
    assert.equal(review.hasConflicts, false);
    assert.equal(review.conflicts.length, 0);
    assert.equal(fieldByKey(review, "multiplier").status, "latest-only");
    assert.equal(fieldByKey(review, "multiplier").proposed, 4);
    assert.equal(fieldByKey(review, candidate.field).status, "submitted-only");
    assert.deepEqual(review.combinedProposal, candidate.expected);
    assert.equal(review.combinedCheck?.ok, true);
    assertStrictlyOrdered(review.combinedProposal);
    assert.deepEqual(review.problems, []);
  }

  assert.deepEqual(opened, openedBefore);
  assert.deepEqual(latest, latestBefore);
  assert.deepEqual(invalidDraft, draftBefore);
  assert.equal(memory.writes, 0);
  assert.deepEqual((await store.read()).settings, latestBefore);
});

test("repaired candidate conflicting with a refreshed neighboring limit stays visible and unsaved", async () => {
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
    multiplier: 4,
  };
  const invalidDraft = {
    warning: ["50"],
    slowDown: ["50"],
    strongWarning: ["75"],
    multiplier: ["5"],
  };

  const memory = memoryStore(latest);
  const store = openScoreSettings(memory.file);

  const repair = scoreSettingsMinimumRepair(invalidDraft, latest);
  assert.equal(repair.check.ok, false);
  assert.deepEqual(repair.alternatives, [["warning"], ["slowDown"]]);

  // Repairing warning to 45 satisfies the draft form alone, but crosses latest.slowDown (40).
  const crossedForm = { ...invalidDraft, warning: ["45"] };
  const crossedParsed = readScoreSettings(crossedForm);
  assert.equal(crossedParsed.ok, true);
  assertStrictlyOrdered(crossedParsed.settings);

  const crossedReview = reviewScoreSettingsEditRebase({
    opened,
    submitted: crossedForm,
    latest,
  });
  assert.equal(crossedReview.readOnly, true);
  assert.equal(crossedReview.saved, false);
  assert.equal(crossedReview.hasConflicts, false);
  assert.deepEqual(crossedReview.combinedProposal, {
    warning: 45,
    slowDown: 40,
    strongWarning: 75,
    multiplier: 4,
  });
  assert.deepEqual(crossedReview.combinedCheck, {
    ok: false,
    problems: ["Warning limit must be lower than slow down limit."],
  });
  assert.deepEqual(crossedReview.problems, [
    "Warning limit must be lower than slow down limit.",
  ]);
  const crossedHtml = renderNodes(crossedReview.view.body);
  assert.match(
    crossedHtml,
    /Warning limit must be lower than slow down limit\./,
  );
  assert.match(crossedHtml, /<td>45<\/td>/);
  assert.match(crossedHtml, /<td>40<\/td>/);
  assert.match(
    crossedReview.view.announcement,
    /Warning limit must be lower than slow down limit\./,
  );
  assert.doesNotMatch(crossedHtml, /<form\b/i);
  assert.doesNotMatch(crossedHtml, /<input\b/i);
  assert.doesNotMatch(crossedHtml, /<button\b/i);

  // Repairing slowDown to 60 conflicts directly with latest.slowDown (40).
  const conflictedForm = { ...invalidDraft, slowDown: ["60"] };
  const conflictedParsed = readScoreSettings(conflictedForm);
  assert.equal(conflictedParsed.ok, true);
  assertStrictlyOrdered(conflictedParsed.settings);

  const conflictedReview = reviewScoreSettingsEditRebase({
    opened,
    submitted: conflictedForm,
    latest,
  });
  assert.equal(conflictedReview.readOnly, true);
  assert.equal(conflictedReview.saved, false);
  assert.equal(conflictedReview.hasConflicts, true);
  assert.deepEqual(
    conflictedReview.conflicts.map((field) => field.key),
    ["slowDown"],
  );
  assert.equal(conflictedReview.combinedProposal, null);
  assert.equal(conflictedReview.combinedCheck, null);
  const conflictedHtml = renderNodes(conflictedReview.view.body);
  assert.match(conflictedHtml, /Conflicts requiring your choice/);
  assert.match(conflictedHtml, /<td>60<\/td>/);
  assert.match(conflictedHtml, /<td>40<\/td>/);
  assert.match(conflictedHtml, /Needs review/);

  // Repairing warning below the refreshed slowDown (35 < 40) succeeds cleanly.
  const acceptedForm = { ...invalidDraft, warning: ["35"] };
  const acceptedParsed = readScoreSettings(acceptedForm);
  assert.equal(acceptedParsed.ok, true);
  assertStrictlyOrdered(acceptedParsed.settings);

  const acceptedReview = reviewScoreSettingsEditRebase({
    opened,
    submitted: acceptedForm,
    latest,
  });
  assert.equal(acceptedReview.hasConflicts, false);
  assert.equal(acceptedReview.combinedCheck?.ok, true);
  assert.deepEqual(acceptedReview.combinedProposal, {
    warning: 35,
    slowDown: 40,
    strongWarning: 75,
    multiplier: 4,
  });
  assertStrictlyOrdered(acceptedReview.combinedProposal);

  assert.equal(memory.writes, 0);
  assert.deepEqual((await store.read()).settings, latest);
});

test("draft already matching the refreshed values is valid and needs no repair", () => {
  const opened = {
    warning: 25,
    slowDown: 50,
    strongWarning: 75,
    multiplier: 5,
  };
  const latest = {
    warning: 30,
    slowDown: 55,
    strongWarning: 80,
    multiplier: 4,
  };
  const matchingDraft = {
    warning: ["30.0"],
    slowDown: ["55"],
    strongWarning: ["080"],
    multiplier: ["4.00"],
  };

  const repair = scoreSettingsMinimumRepair(matchingDraft, latest);
  assert.equal(repair.check.ok, true);
  assert.deepEqual(repair.alternatives, []);

  const parsed = readScoreSettings(matchingDraft);
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.settings, latest);
  assertStrictlyOrdered(parsed.settings);

  const review = reviewScoreSettingsEditRebase({
    opened,
    submitted: matchingDraft,
    latest,
  });
  assert.equal(review.readOnly, true);
  assert.equal(review.saved, false);
  assert.equal(review.hasConflicts, false);
  assert.equal(review.conflicts.length, 0);
  assert.deepEqual(
    review.compatibleEdits.map((field) => [field.key, field.status]),
    [
      ["warning", "matching-edit"],
      ["slowDown", "matching-edit"],
      ["strongWarning", "matching-edit"],
      ["multiplier", "matching-edit"],
    ],
  );
  assert.equal(fieldByKey(review, "warning").equivalentSpelling, true);
  assert.equal(fieldByKey(review, "slowDown").equivalentSpelling, false);
  assert.equal(fieldByKey(review, "strongWarning").equivalentSpelling, true);
  assert.equal(fieldByKey(review, "multiplier").equivalentSpelling, true);
  assert.deepEqual(review.combinedProposal, latest);
  assert.equal(review.combinedCheck?.ok, true);
  assertStrictlyOrdered(review.combinedProposal);
  assert.deepEqual(review.problems, []);
});

test("unrepaired invalid warning limit stays rejected in repair and rebase views", () => {
  const opened = {
    warning: 25,
    slowDown: 50,
    strongWarning: 75,
    multiplier: 5,
  };
  const latest = {
    warning: 25,
    slowDown: 50,
    strongWarning: 75,
    multiplier: 4,
  };
  const invalidDraft = {
    warning: ["60"],
    slowDown: ["50"],
    strongWarning: ["75"],
    multiplier: ["5"],
  };

  assert.equal(readScoreSettings(invalidDraft).ok, false);

  const repair = scoreSettingsMinimumRepair(invalidDraft, latest);
  assert.equal(repair.check.ok, false);
  assert.deepEqual(repair.alternatives, [["warning"], ["slowDown"]]);
  const { main, announcement } = renderUpdate(repair.view);
  assert.match(main, /Warning limit must be lower than slow down limit\./);
  assert.match(
    announcement,
    /Warning limit must be lower than slow down limit\./,
  );

  const review = reviewScoreSettingsEditRebase({
    opened,
    submitted: invalidDraft,
    latest,
  });
  assert.equal(review.readOnly, true);
  assert.equal(review.saved, false);
  assert.equal(review.submittedCheck.ok, false);
  assert.deepEqual(review.combinedProposal, {
    warning: 60,
    slowDown: 50,
    strongWarning: 75,
    multiplier: 4,
  });
  assert.deepEqual(review.combinedCheck, {
    ok: false,
    problems: ["Warning limit must be lower than slow down limit."],
  });
  assert.deepEqual(review.problems, [
    "Warning limit must be lower than slow down limit.",
  ]);
  const html = renderNodes(review.view.body);
  assert.match(html, /Warning limit must be lower than slow down limit\./);
  assert.doesNotMatch(html, /<form\b/i);
});

test("resetting to defaults from a conflicted draft leaves stored values unchanged", async () => {
  const opened = {
    warning: 30,
    slowDown: 55,
    strongWarning: 80,
    multiplier: 4,
  };
  const latest = {
    warning: 25,
    slowDown: 40,
    strongWarning: 75,
    multiplier: 6,
  };
  const conflictedDraft = {
    warning: ["50"],
    slowDown: ["60"],
    strongWarning: ["75"],
    multiplier: ["4"],
  };

  const memory = memoryStore(latest);
  const store = openScoreSettings(memory.file);
  const latestBefore = structuredClone(latest);
  const draftBefore = structuredClone(conflictedDraft);

  // Partial reset of limits restores warning, slowDown, and strongWarning only.
  const levelsReset = previewPartialDefaultsReset(
    latest,
    conflictedDraft,
    "levels",
  );
  assert.deepEqual(levelsReset.draft, {
    warning: ["25"],
    slowDown: ["50"],
    strongWarning: ["75"],
    multiplier: ["4"],
  });
  assert.equal(readScoreSettings(levelsReset.draft).ok, true);
  assertStrictlyOrdered(levelsReset.check.settings);
  assert.deepEqual(
    scoreSettingsMinimumRepair(levelsReset.draft, latest).alternatives,
    [],
  );

  // Resetting multiplier after limits restores all four fields to defaults without saving.
  const fullReset = previewPartialDefaultsReset(
    latest,
    levelsReset.draft,
    "multiplier",
  );
  assert.deepEqual(fullReset.draft, {
    warning: ["25"],
    slowDown: ["50"],
    strongWarning: ["75"],
    multiplier: ["5"],
  });
  const parsedFull = readScoreSettings(fullReset.draft);
  assert.equal(parsedFull.ok, true);
  assert.deepEqual(parsedFull.settings, DEFAULT_SCORE_SETTINGS);
  assertStrictlyOrdered(parsedFull.settings);

  const resetReview = reviewScoreSettingsEditRebase({
    opened,
    submitted: fullReset.draft,
    latest,
  });
  assert.equal(resetReview.readOnly, true);
  assert.equal(resetReview.saved, false);
  assert.equal(resetReview.hasConflicts, true);
  assert.deepEqual(
    resetReview.conflicts.map((field) => field.key),
    ["slowDown", "multiplier"],
  );
  assert.deepEqual(
    resetReview.compatibleEdits.map((field) => [field.key, field.status]),
    [
      ["warning", "matching-edit"],
      ["strongWarning", "matching-edit"],
    ],
  );
  assert.equal(resetReview.combinedProposal, null);
  assert.equal(resetReview.combinedCheck, null);

  // When latest itself was reset to defaults by another editor, review flags it.
  const otherResetReview = reviewScoreSettingsEditRebase({
    opened,
    submitted: conflictedDraft,
    latest: { ...DEFAULT_SCORE_SETTINGS },
  });
  assert.equal(otherResetReview.readOnly, true);
  assert.equal(otherResetReview.saved, false);
  assert.equal(otherResetReview.otherEditorReset, true);
  assert.equal(otherResetReview.latestMatchesDefaults, true);
  assert.equal(otherResetReview.hasConflicts, true);
  assert.deepEqual(
    otherResetReview.conflicts.map((field) => field.key),
    ["warning", "slowDown"],
  );

  assert.deepEqual(conflictedDraft, draftBefore);
  assert.deepEqual(latest, latestBefore);
  assert.equal(memory.writes, 0);
  assert.deepEqual((await store.read()).settings, latestBefore);
});
