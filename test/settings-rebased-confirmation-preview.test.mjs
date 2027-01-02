import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_SCORE_SETTINGS,
  scoreWithSettings,
} from "../packages/core/src/score-settings.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import { describeScore } from "../packages/picker/src/score-warning.ts";
import { previewSettingsRebasedConfirmation } from "../packages/picker/src/settings-rebased-confirmation-preview.ts";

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

const EXAMPLE_INPUTS = new Map([
  [
    "20 tools of 900 tokens | 1M, at the start",
    { items: tools(20, 900), totalContext: 1_000_000 },
  ],
  [
    "20 tools of 300 tokens | 200K, at the start",
    { items: tools(20, 300), totalContext: 200_000 },
  ],
  [
    "20 tools of 900 tokens | 200K, at the start",
    { items: tools(20, 900), totalContext: 200_000 },
  ],
  [
    "20 tools of 300 tokens | 32K, at the start",
    { items: tools(20, 300), totalContext: 32_000 },
  ],
  [
    "20 tools of 900 tokens | 60K free, later in a session",
    { items: tools(20, 900), freeContext: 60_000 },
  ],
  [
    "9,784 tokens | 100K, rounds half up",
    {
      items: [{ kind: "tool", tokens: 9_784, loaded: true }],
      totalContext: 100_000,
    },
  ],
  ["Context capacity unknown", { items: tools(1, 100) }],
]);

function assertMatchesDirectScoring(forecast, baseline, proposed) {
  assert.deepEqual(forecast.baseline, baseline);
  assert.deepEqual(forecast.proposed, proposed);
  assert.equal(forecast.impact.rows.length, EXAMPLE_INPUTS.size);

  for (const row of forecast.impact.rows) {
    const input = EXAMPLE_INPUTS.get(row.example);
    assert.ok(input, `Unexpected example: ${row.example}`);

    const directBaseline = scoreWithSettings(input, baseline);
    const directProposed = scoreWithSettings(input, proposed);
    assert.deepEqual(row.saved, directBaseline);
    assert.deepEqual(row.proposed, directProposed);

    const baselineWaiting = describeScore(directBaseline, {
      estimate: false,
      personPresent: false,
    });
    const baselineClick = describeScore(directBaseline, {
      estimate: false,
      personPresent: true,
    });
    const proposedWaiting = describeScore(directProposed, {
      estimate: false,
      personPresent: false,
    });
    const proposedClick = describeScore(directProposed, {
      estimate: false,
      personPresent: true,
    });

    assert.deepEqual(row.waiting, {
      saved: baselineWaiting.confirm,
      proposed: proposedWaiting.confirm,
    });
    assert.deepEqual(row.click, {
      saved: baselineClick.confirm,
      proposed: proposedClick.confirm,
    });

    const oldNeeds =
      baselineWaiting.confirm !== "none" || baselineClick.confirm !== "none";
    const newNeeds =
      proposedWaiting.confirm !== "none" || proposedClick.confirm !== "none";
    const expectedImpact =
      directBaseline.level === null || directProposed.level === null
        ? "unknown"
        : !oldNeeds && newNeeds
          ? "starts"
          : oldNeeds && !newNeeds
            ? "stops"
            : "unchanged";
    assert.equal(row.impact, expectedImpact);
  }
}

test("multiplier edit alongside a changed strong threshold uses latest saved settings as baseline", () => {
  const opened = { ...DEFAULT_SCORE_SETTINGS };
  const submitted = values({ ...DEFAULT_SCORE_SETTINGS, multiplier: 10 });
  const latest = { ...DEFAULT_SCORE_SETTINGS, strongWarning: 65 };

  const preview = previewSettingsRebasedConfirmation({
    opened,
    submitted,
    latest,
  });

  assert.equal(preview.status, "available");
  assert.equal(preview.suppressedReason, null);
  assert.equal(preview.readOnly, true);
  assert.equal(preview.saved, false);
  assert.deepEqual(preview.problems, []);
  assert.deepEqual(preview.rebase.combinedProposal, {
    warning: 25,
    slowDown: 50,
    strongWarning: 65,
    multiplier: 10,
  });

  assertMatchesDirectScoring(
    preview.forecast,
    latest,
    preview.rebase.combinedProposal,
  );
  assert.deepEqual(preview.forecast.startsExamples, [
    "20 tools of 300 tokens | 32K, at the start",
  ]);
  assert.deepEqual(preview.forecast.stopsExamples, []);
  assert.match(preview.forecast.summary, /Newly requires confirmation:/);
  assert.match(
    preview.forecast.summary,
    /20 tools of 300 tokens \| 32K, at the start/,
  );

  const html = renderPage(preview.view);
  assert.match(html, /Example loads that newly require confirmation/);
  assert.match(html, /Confirmation impact of proposed score settings/);
  assert.doesNotMatch(html, /<form|<button|type="submit"/);
});

test("matching edit on both sides produces an available forecast with no changes against latest", () => {
  const opened = { ...DEFAULT_SCORE_SETTINGS };
  const latest = { ...DEFAULT_SCORE_SETTINGS, strongWarning: 55 };
  const submitted = values({ ...DEFAULT_SCORE_SETTINGS, strongWarning: 55 });

  const preview = previewSettingsRebasedConfirmation({
    opened,
    submitted,
    latest,
  });

  assert.equal(preview.status, "available");
  assert.equal(preview.readOnly, true);
  assert.equal(preview.saved, false);
  assert.equal(
    preview.rebase.fields.find((field) => field.key === "strongWarning")
      ?.status,
    "matching-edit",
  );
  assertMatchesDirectScoring(preview.forecast, latest, latest);
  assert.deepEqual(preview.forecast.startsExamples, []);
  assert.deepEqual(preview.forecast.stopsExamples, []);
  assert.match(
    preview.forecast.summary,
    /No example load changes whether confirmation is required/,
  );

  const html = renderPage(preview.view);
  assert.doesNotMatch(html, /<form|<button|type="submit"/);
});

test("restore-defaults draft combines with another editor's change and reports stopped confirmations", () => {
  const opened = {
    warning: 20,
    slowDown: 40,
    strongWarning: 55,
    multiplier: 5,
  };
  const latest = {
    warning: 20,
    slowDown: 40,
    strongWarning: 55,
    multiplier: 6,
  };
  const submitted = values(DEFAULT_SCORE_SETTINGS);

  const preview = previewSettingsRebasedConfirmation({
    opened,
    submitted,
    latest,
  });

  assert.equal(preview.status, "available");
  assert.equal(preview.readOnly, true);
  assert.equal(preview.saved, false);
  const expectedProposal = {
    warning: 25,
    slowDown: 50,
    strongWarning: 75,
    multiplier: 6,
  };
  assert.deepEqual(preview.rebase.combinedProposal, expectedProposal);
  assertMatchesDirectScoring(preview.forecast, latest, expectedProposal);
  assert.ok(preview.forecast.stopsExamples.length > 0);
  assert.match(preview.forecast.summary, /Stops requiring confirmation:/);

  const html = renderPage(preview.view);
  assert.match(html, /Example loads that stop requiring confirmation/);
  assert.doesNotMatch(html, /<form|<button|type="submit"/);
});

test("suppresses combined forecast when both sides edit the same field to different values", () => {
  const opened = { ...DEFAULT_SCORE_SETTINGS };
  const submitted = values({ ...DEFAULT_SCORE_SETTINGS, strongWarning: 65 });
  const latest = { ...DEFAULT_SCORE_SETTINGS, strongWarning: 80 };

  const preview = previewSettingsRebasedConfirmation({
    opened,
    submitted,
    latest,
  });

  assert.equal(preview.status, "suppressed");
  assert.equal(preview.suppressedReason, "conflict");
  assert.equal(preview.forecast, null);
  assert.equal(preview.readOnly, true);
  assert.equal(preview.saved, false);
  assert.equal(preview.rebase.hasConflicts, true);

  const html = renderPage(preview.view);
  assert.match(html, /forecast suppressed/i);
  assert.match(html, /Conflicting fields/);
  assert.doesNotMatch(html, /Confirmation impact of proposed score settings/);
  assert.doesNotMatch(html, /<form|<button|type="submit"/);
});

test("suppresses combined forecast when individually valid edits jointly violate ascending order", () => {
  const opened = { ...DEFAULT_SCORE_SETTINGS };
  const submitted = values({ ...DEFAULT_SCORE_SETTINGS, warning: 60 });
  const latest = { ...DEFAULT_SCORE_SETTINGS, slowDown: 45 };

  const preview = previewSettingsRebasedConfirmation({
    opened,
    submitted,
    latest,
  });

  assert.equal(preview.status, "suppressed");
  assert.equal(preview.suppressedReason, "invalid-combined");
  assert.equal(preview.forecast, null);
  assert.equal(preview.readOnly, true);
  assert.equal(preview.saved, false);
  assert.equal(preview.rebase.hasConflicts, false);
  assert.ok(
    preview.problems.includes(
      "Warning limit must be lower than slow down limit.",
    ),
  );

  const html = renderPage(preview.view);
  assert.match(html, /forecast suppressed/i);
  assert.match(html, /Warning limit must be lower than slow down limit\./);
  assert.doesNotMatch(html, /Confirmation impact of proposed score settings/);
  assert.doesNotMatch(html, /<form|<button|type="submit"/);
});

test("suppresses combined forecast when submitted draft has an invalid field value", () => {
  const opened = { ...DEFAULT_SCORE_SETTINGS };
  const latest = { ...DEFAULT_SCORE_SETTINGS, strongWarning: 65 };
  const submitted = {
    warning: ["25"],
    slowDown: ["50"],
    strongWarning: ["75"],
    multiplier: ["0"],
  };

  const preview = previewSettingsRebasedConfirmation({
    opened,
    submitted,
    latest,
  });

  assert.equal(preview.status, "suppressed");
  assert.equal(preview.suppressedReason, "invalid-submitted");
  assert.equal(preview.forecast, null);
  assert.equal(preview.readOnly, true);
  assert.equal(preview.saved, false);
  assert.ok(
    preview.problems.includes("Multiplier must be a finite number above 0."),
  );

  const html = renderPage(preview.view);
  assert.match(html, /forecast suppressed/i);
  assert.doesNotMatch(html, /<form|<button|type="submit"/);
});

test("does not mutate input objects", () => {
  const opened = { ...DEFAULT_SCORE_SETTINGS };
  const latest = { ...DEFAULT_SCORE_SETTINGS, strongWarning: 65 };
  const submitted = values({ ...DEFAULT_SCORE_SETTINGS, multiplier: 10 });
  const openedSnapshot = structuredClone(opened);
  const latestSnapshot = structuredClone(latest);
  const submittedSnapshot = structuredClone(submitted);

  const preview = previewSettingsRebasedConfirmation({
    opened,
    submitted,
    latest,
  });

  assert.equal(preview.status, "available");
  assert.deepEqual(opened, openedSnapshot);
  assert.deepEqual(latest, latestSnapshot);
  assert.deepEqual(submitted, submittedSnapshot);
});
