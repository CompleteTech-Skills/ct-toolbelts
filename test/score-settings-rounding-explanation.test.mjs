import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SCORE_SETTINGS } from "../packages/core/src/score-settings.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  explainScoreSettingsRounding,
  scoreSettingsRoundingExplanationSection,
} from "../packages/picker/src/score-settings-rounding-explanation.ts";

test("fractional cutoffs show neighboring displays and the labels they select", () => {
  const preview = explainScoreSettingsRounding({
    warning: 25.1,
    slowDown: 25.2,
    strongWarning: 25.3,
    multiplier: 5,
  });

  assert.equal(preview.valid, true);
  assert.deepEqual(
    preview.cutoffs.map(({ label, cutoff, examples }) => [
      label,
      cutoff,
      examples.map(({ display, label: level }) => [display, level]),
    ]),
    [
      [
        "Warning",
        25.1,
        [
          ["25", "good"],
          ["25.1", "warning"],
          ["25.2", "slow-down"],
        ],
      ],
      [
        "Slow down",
        25.2,
        [
          ["25.1", "warning"],
          ["25.2", "slow-down"],
          ["25.3", "strong-warning"],
        ],
      ],
      [
        "Strong warning",
        25.3,
        [
          ["25.2", "slow-down"],
          ["25.3", "strong-warning"],
          ["25.4", "strong-warning"],
        ],
      ],
    ],
  );
  assert.ok(
    Math.abs(preview.cutoffs[0].examples[1].rawScore - 25.05) < 0.000001,
  );
});

test("half-up ties that display at a cutoff receive that cutoff's label", () => {
  const preview = explainScoreSettingsRounding({
    warning: 25.1,
    slowDown: 30,
    strongWarning: 40,
    multiplier: 5,
  });

  assert.equal(preview.valid, true);
  const tied = preview.cutoffs[0].examples[1];
  assert.equal(tied.display, "25.1");
  assert.equal(tied.label, "warning");
  assert.ok(tied.rawScore < 25.1);
  assert.ok(Math.abs(tied.rawScore - 25.05) < 0.000001);
});

test("defaults can be previewed without changing the settings fixture", () => {
  const stored = {
    warning: 15,
    slowDown: 30,
    strongWarning: 45,
    multiplier: 8,
  };
  const before = structuredClone(stored);
  const preview = explainScoreSettingsRounding({ ...DEFAULT_SCORE_SETTINGS });

  assert.equal(preview.valid, true);
  assert.deepEqual(preview.settings, DEFAULT_SCORE_SETTINGS);
  assert.deepEqual(stored, before);
});

test("invalid threshold order is rejected by the shared settings validator", () => {
  const preview = explainScoreSettingsRounding({
    warning: 30,
    slowDown: 25,
    strongWarning: 75,
    multiplier: 5,
  });

  assert.equal(preview.valid, false);
  assert.deepEqual(preview.cutoffs, []);
  assert.deepEqual(preview.problems, [
    "Warning limit must be lower than slow down limit.",
  ]);
});

test("changing only the multiplier keeps cutoffs and displayed examples stable", () => {
  const cutoffs = { warning: 25.1, slowDown: 50.2, strongWarning: 75.3 };
  const ordinary = explainScoreSettingsRounding({ ...cutoffs, multiplier: 5 });
  const changed = explainScoreSettingsRounding({ ...cutoffs, multiplier: 9 });

  assert.equal(ordinary.valid, true);
  assert.equal(changed.valid, true);
  assert.deepEqual(
    changed.cutoffs.map(({ cutoff, examples }) => [
      cutoff,
      examples.map(({ display, label }) => [display, label]),
    ]),
    ordinary.cutoffs.map(({ cutoff, examples }) => [
      cutoff,
      examples.map(({ display, label }) => [display, label]),
    ]),
  );
  assert.notEqual(
    ordinary.cutoffs[0].examples[0].rawScore,
    changed.cutoffs[0].examples[0].rawScore,
  );
});

test("consecutive one-tenth thresholds leave one display in the intermediate level", () => {
  const preview = explainScoreSettingsRounding({
    warning: 25.1,
    slowDown: 25.2,
    strongWarning: 25.3,
    multiplier: 5,
  });

  assert.equal(preview.valid, true);
  assert.equal(preview.cutoffs[0].examples[1].display, "25.1");
  assert.equal(preview.cutoffs[0].examples[1].label, "warning");
  assert.equal(preview.cutoffs[1].examples[1].display, "25.2");
  assert.equal(preview.cutoffs[1].examples[1].label, "slow-down");
  assert.equal(preview.cutoffs[2].examples[1].display, "25.3");
  assert.equal(preview.cutoffs[2].examples[1].label, "strong-warning");
});

test("scores below the one-item floor are marked unattainable", () => {
  const low = explainScoreSettingsRounding({
    warning: 0.1,
    slowDown: 0.2,
    strongWarning: 0.3,
    multiplier: 5,
  });
  assert.equal(low.valid, true);
  assert.deepEqual(
    low.cutoffs.flatMap(({ examples }) =>
      examples.map((row) => row.attainable),
    ),
    Array(9).fill(false),
  );
  const lowest = low.cutoffs[0].examples[0];
  assert.ok(Math.abs(lowest.rawScore - 0.02) < 0.000001);
  assert.equal(lowest.display, "unattainable");
  assert.equal(lowest.label, "unattainable");
  assert.equal(lowest.attainable, false);

  const nearFloor = explainScoreSettingsRounding({
    warning: 0.5,
    slowDown: 1,
    strongWarning: 2,
    multiplier: 5,
  });
  assert.equal(nearFloor.valid, true);
  assert.equal(nearFloor.cutoffs[0].examples[0].display, "unattainable");
  assert.equal(nearFloor.cutoffs[0].examples[1].display, "unattainable");
  assert.equal(nearFloor.cutoffs[0].examples[2].attainable, true);
  assert.equal(nearFloor.cutoffs[0].examples[2].display, "0.6");
});

test("renders read-only explanation and validation feedback", () => {
  const html = renderPage({
    title: "Preview",
    body: [
      scoreSettingsRoundingExplanationSection({
        warning: 25.1,
        slowDown: 25.2,
        strongWarning: 25.3,
        multiplier: 5,
      }),
    ],
    announcement: null,
  });
  assert.match(html, /rounded half up/);
  assert.match(html, /<td>25\.2<\/td>/);
  assert.doesNotMatch(html, /<form|<button|type="submit"/);

  const invalidHtml = renderPage({
    title: "Preview",
    body: [
      scoreSettingsRoundingExplanationSection({
        warning: 30,
        slowDown: 25,
        strongWarning: 75,
        multiplier: 5,
      }),
    ],
    announcement: null,
  });
  assert.match(invalidHtml, /Warning limit must be lower than slow down limit/);
  assert.doesNotMatch(invalidHtml, /<table/);
});
