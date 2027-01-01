import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_SCORE_SETTINGS,
  scoreWithSettings,
} from "../packages/core/src/score-settings.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  previewScoreSettingsJointSequence,
  scoreSettingsJointSequenceSection,
} from "../packages/picker/src/score-settings-joint-sequence.ts";

const LEVEL_RANK = {
  good: 0,
  warning: 1,
  "slow-down": 2,
  "strong-warning": 3,
};

const WARNING_LEVELS = [
  { key: "warning", label: "Warning", rank: 1 },
  { key: "slowDown", label: "Slow down", rank: 2 },
  { key: "strongWarning", label: "Strong warning", rank: 3 },
];

const tool = (tokens) => ({ kind: "tool", loaded: true, tokens });

function edit(label, base, changes) {
  const settings = { ...base, ...changes };
  return {
    label,
    kind: "edit",
    values: Object.fromEntries(
      Object.entries(settings).map(([key, value]) => [key, [String(value)]]),
    ),
  };
}

function sharedSequence() {
  return {
    initial: {
      items: [tool(1000)],
      totalContext: 10_000,
    },
    groups: [[tool(2200)], [tool(200)], [tool(200)]],
  };
}

function expectedPoints(sequence, settings) {
  const prefixItems = sequence.initial.items.map((item) => ({ ...item }));
  const scoredSteps = [
    scoreWithSettings({ ...sequence.initial, items: prefixItems }, settings),
  ];

  for (const group of sequence.groups) {
    prefixItems.push(...group.map((item) => ({ ...item, resident: false })));
    scoredSteps.push(
      scoreWithSettings({ ...sequence.initial, items: prefixItems }, settings),
    );
  }

  return WARNING_LEVELS.map(({ key, label, rank }) => {
    const firstIndex = scoredSteps.findIndex(
      (score) => score.level !== null && LEVEL_RANK[score.level] >= rank,
    );
    if (firstIndex === -1) {
      return { key, label, status: "never-reached", step: null, score: null };
    }
    return {
      key,
      label,
      status: firstIndex === 0 ? "already-reached" : "reached",
      step: firstIndex,
      score: scoredSteps[firstIndex],
    };
  });
}

function assertRowMatchesPrefix(row, sequence) {
  const expected = expectedPoints(sequence, row.settings);
  assert.equal(row.points.length, expected.length);
  for (let i = 0; i < expected.length; i++) {
    assert.equal(row.points[i].key, expected[i].key);
    assert.equal(row.points[i].label, expected[i].label);
    assert.equal(row.points[i].status, expected[i].status);
    assert.equal(row.points[i].step, expected[i].step);
    assert.deepEqual(row.points[i].score, expected[i].score);
  }
}

function assertDisplayedPointText(html, point) {
  if (point.status === "never-reached") {
    assert.match(html, /Never reached/);
  } else if (point.status === "already-reached") {
    assert.match(
      html,
      new RegExp(
        `Already reached at the start \\(score ${point.score.display.replace(".", "\\.")}\\)`,
      ),
    );
  } else if (point.status === "reached") {
    assert.match(
      html,
      new RegExp(
        `Group ${point.step} \\(score ${point.score.display.replace(".", "\\.")}\\)`,
      ),
    );
  }
}

function runPreview(input, sequence) {
  const before = structuredClone({ input, sequence });
  const preview = previewScoreSettingsJointSequence(input, sequence);
  const html = renderNodes([
    scoreSettingsJointSequenceSection(input, sequence),
  ]);
  assert.deepEqual({ input, sequence }, before);
  assert.equal(preview.readOnly, true);
  assert.match(html, /read-only/i);
  assert.doesNotMatch(html, /<(form|button|input|select|a)\b/i);
  return { preview, html };
}

test("same load groups move cleanly from invalid threshold combination to repaired multiplier edit and restored defaults", () => {
  const saved = { ...DEFAULT_SCORE_SETTINGS };
  const sequence = sharedSequence();
  const savedBefore = structuredClone(saved);
  const groupsBefore = structuredClone(sequence.groups);
  const initialBefore = structuredClone(sequence.initial);

  // 1. Two edits that are each valid on their own but cross warning and slowDown together.
  const invalidRun = runPreview(
    {
      base: saved,
      left: edit("Raise warning", saved, { warning: 45 }),
      right: edit("Lower slow down", saved, { slowDown: 40 }),
    },
    sequence,
  );
  assert.deepEqual(
    invalidRun.preview.rows.map((row) => row.source),
    ["base", "left", "right"],
  );
  assert.equal(invalidRun.preview.problems.length, 1);
  assert.match(
    invalidRun.preview.problems[0],
    /Combined preview unavailable\. Warning limit must be lower than slow down limit\./,
  );
  assert.doesNotMatch(invalidRun.html, /<th scope="row">Combined<\/th>/);
  assert.match(
    invalidRun.html,
    /Warning limit must be lower than slow down limit/,
  );

  for (const row of invalidRun.preview.rows) {
    assertRowMatchesPrefix(row, sequence);
    for (const point of row.points) {
      assertDisplayedPointText(invalidRun.html, point);
    }
  }
  // Confirm the base row starts in warning and group 1 skips slow down directly to strong warning.
  assert.equal(invalidRun.preview.rows[0].points[0].status, "already-reached");
  assert.equal(invalidRun.preview.rows[0].points[0].step, 0);
  assert.equal(invalidRun.preview.rows[0].points[1].step, 1);
  assert.equal(invalidRun.preview.rows[0].points[2].step, 1);
  // Confirm left row skips both warning and slow down at group 1.
  assert.deepEqual(
    invalidRun.preview.rows[1].points.map((point) => point.step),
    [1, 1, 1],
  );

  // 2. Repaired threshold combination paired with a multiplier edit.
  const repairedRun = runPreview(
    {
      base: saved,
      left: edit("Ordered limits", saved, { warning: 30, slowDown: 55 }),
      right: edit("Lower multiplier", saved, { multiplier: 3 }),
    },
    sequence,
  );
  assert.deepEqual(repairedRun.preview.problems, []);
  assert.deepEqual(
    repairedRun.preview.rows.map((row) => row.source),
    ["base", "left", "right", "combined"],
  );
  assert.deepEqual(repairedRun.preview.rows[3].settings, {
    warning: 30,
    slowDown: 55,
    strongWarning: 75,
    multiplier: 3,
  });
  assert.doesNotMatch(repairedRun.html, /Combined preview unavailable/i);
  assert.doesNotMatch(
    repairedRun.html,
    /Warning limit must be lower than slow down limit/i,
  );
  assert.match(repairedRun.html, /<th scope="row">Combined<\/th>/);

  for (const row of repairedRun.preview.rows) {
    assertRowMatchesPrefix(row, sequence);
    for (const point of row.points) {
      assertDisplayedPointText(repairedRun.html, point);
    }
  }
  // With the lower multiplier, strong warning is never reached in either multiplier row.
  assert.equal(repairedRun.preview.rows[2].points[2].status, "never-reached");
  assert.equal(repairedRun.preview.rows[3].points[2].status, "never-reached");
  assert.deepEqual(
    repairedRun.preview.rows[3].points.map((point) => point.step),
    [1, 3, null],
  );

  // 3. Restoring defaults on the same load groups clears everything back to DEFAULT_SCORE_SETTINGS.
  const resetRun = runPreview(
    {
      base: saved,
      left: { kind: "reset", label: "Restore defaults" },
      right: { kind: "reset", label: "Confirm defaults" },
    },
    sequence,
  );
  assert.deepEqual(resetRun.preview.problems, []);
  assert.deepEqual(
    resetRun.preview.rows.map((row) => row.source),
    ["base", "left", "right", "combined"],
  );
  assert.deepEqual(resetRun.preview.rows[3].settings, DEFAULT_SCORE_SETTINGS);
  assert.doesNotMatch(resetRun.html, /Combined preview unavailable/i);
  assert.doesNotMatch(
    resetRun.html,
    /Warning limit must be lower than slow down limit/i,
  );
  assert.match(resetRun.html, /Restore defaults \(restore defaults\)/);

  for (const row of resetRun.preview.rows) {
    assertRowMatchesPrefix(row, sequence);
    for (const point of row.points) {
      assertDisplayedPointText(resetRun.html, point);
    }
  }

  // Original saved settings and sequence inputs remain untouched across the entire flow.
  assert.deepEqual(saved, savedBefore);
  assert.deepEqual(sequence.groups, groupsBefore);
  assert.deepEqual(sequence.initial, initialBefore);
});

test("invalid slow down and strong warning combination does not leak into a later valid preview", () => {
  const saved = { ...DEFAULT_SCORE_SETTINGS };
  const sequence = sharedSequence();
  const savedBefore = structuredClone(saved);
  const groupsBefore = structuredClone(sequence.groups);

  const invalidRun = runPreview(
    {
      base: saved,
      left: edit("Raise slow down", saved, { slowDown: 70 }),
      right: edit("Lower strong warning", saved, { strongWarning: 65 }),
    },
    sequence,
  );
  assert.deepEqual(
    invalidRun.preview.rows.map((row) => row.source),
    ["base", "left", "right"],
  );
  assert.equal(invalidRun.preview.problems.length, 1);
  assert.match(
    invalidRun.preview.problems[0],
    /Combined preview unavailable\. Slow down limit must be lower than strong warning limit\./,
  );
  assert.doesNotMatch(invalidRun.html, /<th scope="row">Combined<\/th>/);
  for (const row of invalidRun.preview.rows) {
    assertRowMatchesPrefix(row, sequence);
  }

  const followUp = runPreview(
    {
      base: saved,
      left: edit("Ordered upper limits", saved, {
        slowDown: 60,
        strongWarning: 85,
      }),
      right: edit("Lower multiplier", saved, { multiplier: 3 }),
    },
    sequence,
  );
  assert.deepEqual(followUp.preview.problems, []);
  assert.deepEqual(
    followUp.preview.rows.map((row) => row.source),
    ["base", "left", "right", "combined"],
  );
  assert.doesNotMatch(
    followUp.html,
    /Slow down limit must be lower than strong warning limit/i,
  );
  assert.doesNotMatch(followUp.html, /Combined preview unavailable/i);
  for (const row of followUp.preview.rows) {
    assertRowMatchesPrefix(row, sequence);
  }
  assert.equal(followUp.preview.rows[3].points[2].status, "never-reached");
  assert.deepEqual(saved, savedBefore);
  assert.deepEqual(sequence.groups, groupsBefore);
});
