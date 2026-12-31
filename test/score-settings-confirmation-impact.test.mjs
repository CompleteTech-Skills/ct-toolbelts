import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SCORE_SETTINGS } from "../packages/core/src/score-settings.ts";
import {
  scoreSettingsConfirmationImpact,
  scoreSettingsConfirmationImpactSection,
} from "../packages/picker/src/score-settings-confirmation-impact.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

const values = (settings) =>
  Object.fromEntries(
    Object.entries(settings).map(([key, value]) => [key, [String(value)]]),
  );

test("shows multiplier-driven confirmation changes as waiting and click separately", () => {
  const result = scoreSettingsConfirmationImpact(
    DEFAULT_SCORE_SETTINGS,
    values({ ...DEFAULT_SCORE_SETTINGS, multiplier: 20 }),
  );

  assert.equal(result.valid, true);
  const changed = result.rows.find(
    (row) => row.example === "20 tools of 900 tokens | 200K, at the start",
  );
  assert.ok(changed);
  assert.deepEqual(
    [changed.saved.level, changed.proposed.level],
    ["warning", "strong-warning"],
  );
  assert.deepEqual(
    [changed.waiting.saved, changed.waiting.proposed],
    ["none", "waiting"],
  );
  assert.deepEqual(
    [changed.click.saved, changed.click.proposed],
    ["none", "click"],
  );
  assert.equal(changed.impact, "starts");
});

test("simultaneous threshold edits can cancel, and half-up displayed scores set the level", () => {
  const cancelled = scoreSettingsConfirmationImpact(
    DEFAULT_SCORE_SETTINGS,
    values({ warning: 20, slowDown: 55, strongWarning: 75, multiplier: 5 }),
  );
  assert.equal(cancelled.valid, true);
  assert.ok(
    cancelled.rows.every(
      (row) => row.impact === "unchanged" || row.impact === "unknown",
    ),
  );

  const crossed = scoreSettingsConfirmationImpact(
    DEFAULT_SCORE_SETTINGS,
    values({ warning: 20, slowDown: 22, strongWarning: 25, multiplier: 5 }),
  );
  assert.equal(crossed.valid, true);
  const halfUp = crossed.rows.find(
    (row) => row.example === "9,784 tokens | 100K, rounds half up",
  );
  assert.ok(halfUp);
  assert.equal(halfUp.saved.display, "25");
  assert.equal(halfUp.proposed.display, "25");
  assert.equal(halfUp.saved.level, "warning");
  assert.equal(halfUp.proposed.level, "strong-warning");
  assert.equal(halfUp.impact, "starts");
});

test("reports starts and stops and treats unknown context separately from unchanged", () => {
  const started = scoreSettingsConfirmationImpact(
    DEFAULT_SCORE_SETTINGS,
    values({ ...DEFAULT_SCORE_SETTINGS, strongWarning: 55 }),
  );
  assert.equal(started.valid, true);
  const row = started.rows.find(
    (item) => item.example === "20 tools of 300 tokens | 32K, at the start",
  );
  assert.ok(row);
  assert.equal(row.impact, "starts");
  assert.deepEqual([row.saved.display, row.proposed.display], ["56.9", "56.9"]);

  const stopped = scoreSettingsConfirmationImpact(
    { ...DEFAULT_SCORE_SETTINGS, strongWarning: 55 },
    values(DEFAULT_SCORE_SETTINGS),
  );
  assert.equal(stopped.valid, true);
  assert.equal(
    stopped.rows.find((item) => item.example === row.example)?.impact,
    "stops",
  );

  const unknown = started.rows.find((item) => item.impact === "unknown");
  assert.equal(unknown?.example, "Context capacity unknown");
  assert.ok(started.rows.some((item) => item.impact === "unchanged"));
});

test("restoring defaults is an ordinary proposal and invalid drafts show existing feedback", () => {
  const restored = scoreSettingsConfirmationImpact(
    { warning: 20, slowDown: 40, strongWarning: 70, multiplier: 3 },
    values(DEFAULT_SCORE_SETTINGS),
  );
  assert.equal(restored.valid, true);
  assert.deepEqual(restored.proposedSettings, DEFAULT_SCORE_SETTINGS);

  const tinyMultiplier = scoreSettingsConfirmationImpact(
    { ...DEFAULT_SCORE_SETTINGS, multiplier: 0.0000001 },
    values(DEFAULT_SCORE_SETTINGS),
  );
  assert.equal(tinyMultiplier.valid, true);
  assert.equal(tinyMultiplier.rows.length, 7);
  assert.equal(tinyMultiplier.savedSettings.multiplier, 0.0000001);

  const invalid = scoreSettingsConfirmationImpact(DEFAULT_SCORE_SETTINGS, {
    warning: ["50"],
    slowDown: ["40"],
    strongWarning: ["75"],
    multiplier: ["5"],
  });
  assert.equal(invalid.valid, false);
  assert.deepEqual(invalid.problems, [
    "Warning limit must be lower than slow down limit.",
  ]);
  assert.deepEqual(invalid.rows, []);
});

test("saved settings require numeric values accepted by the core checker", () => {
  const invalid = scoreSettingsConfirmationImpact(
    { ...DEFAULT_SCORE_SETTINGS, multiplier: "5" },
    values(DEFAULT_SCORE_SETTINGS),
  );

  assert.equal(invalid.valid, false);
  assert.deepEqual(invalid.rows, []);
  assert.deepEqual(invalid.problems, [
    "Saved settings: Multiplier must be a finite number above 0.",
  ]);
});

test("section is read-only and renders levels, confirmation changes, unknown, and validation", () => {
  const html = renderPage({
    title: "Impact",
    body: [
      scoreSettingsConfirmationImpactSection(
        DEFAULT_SCORE_SETTINGS,
        values({ ...DEFAULT_SCORE_SETTINGS, multiplier: 20 }),
      ),
    ],
    announcement: null,
  });
  assert.match(html, /Confirmation impact of proposed score settings/);
  assert.match(html, /No confirmation → Waiting request/);
  assert.match(html, /No confirmation → Click confirmation/);
  assert.match(html, /Warning/);
  assert.match(html, /Strong warning/);
  assert.match(html, /Context capacity unknown/);
  assert.doesNotMatch(html, /<form|<button|type="submit"/);

  const invalidHtml = renderPage({
    title: "Impact",
    body: [
      scoreSettingsConfirmationImpactSection(DEFAULT_SCORE_SETTINGS, {
        warning: ["50"],
        slowDown: ["40"],
        strongWarning: ["75"],
        multiplier: ["5"],
      }),
    ],
    announcement: null,
  });
  assert.match(
    invalidHtml,
    /Warning limit must be lower than slow down limit\./,
  );
});
