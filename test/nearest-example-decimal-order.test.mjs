import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_SCORE_SETTINGS,
  scoreLevelForDisplayedScore,
} from "../packages/core/src/score-settings.ts";
import { scoreSettingsNearestExamples } from "../packages/picker/src/score-settings-nearest-example.ts";

function assertLevelAgreement(result) {
  assert.equal(result.valid, true);
  const { settings, examples, boundaries } = result;
  const [warning, slowDown, strongWarning] = boundaries;

  for (const example of examples) {
    const level = scoreLevelForDisplayedScore(example.score.display, settings);
    assert.equal(example.score.level, level);

    const inWarningEqual = warning.equal.some((e) => e.name === example.name);
    const inSlowDownEqual = slowDown.equal.some((e) => e.name === example.name);
    const inStrongEqual = strongWarning.equal.some(
      (e) => e.name === example.name,
    );

    if (inStrongEqual) {
      assert.equal(level, "strong-warning");
    } else if (inSlowDownEqual) {
      assert.equal(level, "slow-down");
    } else if (inWarningEqual) {
      assert.equal(level, "warning");
    }
  }
}

test("returns exact nearest examples for the five documented defaults", () => {
  const result = scoreSettingsNearestExamples(DEFAULT_SCORE_SETTINGS);

  assert.equal(result.valid, true);
  assert.equal(result.examples.length, 5);
  assert.deepEqual(
    result.examples.map(({ score }) => score.display),
    ["14.5", "17.5", "32.5", "56.9", "85"],
  );
  assert.deepEqual(
    result.boundaries.map(({ key, limit, below, equal, above }) => [
      key,
      limit,
      below.map(({ score }) => score.display),
      equal.map(({ score }) => score.display),
      above.map(({ score }) => score.display),
    ]),
    [
      ["warning", 25, ["17.5"], [], ["32.5"]],
      ["slowDown", 50, ["32.5"], [], ["56.9"]],
      ["strongWarning", 75, ["56.9"], [], ["85"]],
    ],
  );
  assertLevelAgreement(result);
});

test("selects only the greatest example below a very large upper limit", () => {
  const result = scoreSettingsNearestExamples({
    warning: 25,
    slowDown: 50,
    strongWarning: 1e20,
    multiplier: 5,
  });

  assert.equal(result.valid, true);
  const strong = result.boundaries[2];
  assert.equal(strong.limit, 1e20);
  assert.deepEqual(
    strong.below.map(({ score }) => score.display),
    ["85"],
  );
  assert.deepEqual(strong.equal, []);
  assert.deepEqual(strong.above, []);
  assert.equal(strong.aboveLabel, "No example above this boundary");
  assertLevelAgreement(result);
});

test("selects nearest examples accurately at very large multipliers and exponential limits", () => {
  const result = scoreSettingsNearestExamples({
    warning: 9e19,
    slowDown: 4.5e20,
    strongWarning: 1.5e21,
    multiplier: 1e20,
  });

  assert.equal(result.valid, true);
  assert.deepEqual(
    result.examples.map(({ score }) => score.display),
    [
      "90000000000000000010",
      "150000000000000000010",
      "450000000000000000010",
      "937500000000000000010",
      "1500000000000000000010",
    ],
  );
  assert.deepEqual(
    result.boundaries.map(({ key, below, equal, above }) => [
      key,
      below.map(({ score }) => score.display),
      equal.map(({ score }) => score.display),
      above.map(({ score }) => score.display),
    ]),
    [
      ["warning", [], [], ["90000000000000000010"]],
      ["slowDown", ["150000000000000000010"], [], ["450000000000000000010"]],
      [
        "strongWarning",
        ["937500000000000000010"],
        [],
        ["1500000000000000000010"],
      ],
    ],
  );
  assertLevelAgreement(result);
});

test("handles exact hits including exponential notation limits and agrees with level classifier", () => {
  const result = scoreSettingsNearestExamples({
    warning: 3.25e1,
    slowDown: 5.69e1,
    strongWarning: 8.5e1,
    multiplier: 5,
  });

  assert.equal(result.valid, true);
  assert.deepEqual(
    result.boundaries.map(({ key, below, equal, above }) => [
      key,
      below.map(({ score }) => score.display),
      equal.map(({ score }) => score.display),
      above.map(({ score }) => score.display),
    ]),
    [
      ["warning", ["17.5"], ["32.5"], ["56.9"]],
      ["slowDown", ["32.5"], ["56.9"], ["85"]],
      ["strongWarning", ["56.9"], ["85"], []],
    ],
  );
  assert.equal(
    result.boundaries[0].equalLabel,
    "Example exactly at this boundary",
  );
  assertLevelAgreement(result);
});

test("handles empty below and above sides when all examples fall beyond limits", () => {
  const allAbove = scoreSettingsNearestExamples({
    warning: 1e-1,
    slowDown: 5,
    strongWarning: 10,
    multiplier: 5,
  });

  assert.equal(allAbove.valid, true);
  for (const boundary of allAbove.boundaries) {
    assert.deepEqual(boundary.below, []);
    assert.equal(boundary.belowLabel, "No example below this boundary");
    assert.deepEqual(boundary.equal, []);
    assert.deepEqual(
      boundary.above.map(({ score }) => score.display),
      ["14.5"],
    );
  }
  assertLevelAgreement(allAbove);

  const allBelow = scoreSettingsNearestExamples({
    warning: 100,
    slowDown: 200,
    strongWarning: 1e308,
    multiplier: 5,
  });

  assert.equal(allBelow.valid, true);
  for (const boundary of allBelow.boundaries) {
    assert.deepEqual(
      boundary.below.map(({ score }) => score.display),
      ["85"],
    );
    assert.deepEqual(boundary.equal, []);
    assert.deepEqual(boundary.above, []);
    assert.equal(boundary.aboveLabel, "No example above this boundary");
  }
  assertLevelAgreement(allBelow);
});

test("includes all true ties in example order", () => {
  const result = scoreSettingsNearestExamples({
    warning: 10.1,
    slowDown: 20,
    strongWarning: 30,
    multiplier: 0.01,
  });

  assert.equal(result.valid, true);
  const tiedBelow = result.boundaries[0].below;
  assert.deepEqual(
    tiedBelow.map(({ name }) => name),
    [
      "20 tools of 900 tokens | 1M, at the start",
      "20 tools of 300 tokens | 200K, at the start",
      "20 tools of 900 tokens | 200K, at the start",
    ],
  );
  assert.ok(tiedBelow.every(({ score }) => score.display === "10"));
  assertLevelAgreement(result);
});

test("rejects invalid settings without returning examples or mutating input", () => {
  const cases = [
    null,
    { ...DEFAULT_SCORE_SETTINGS, warning: 50, slowDown: 50 },
    { ...DEFAULT_SCORE_SETTINGS, slowDown: 80, strongWarning: 75 },
    { ...DEFAULT_SCORE_SETTINGS, warning: 10.12 },
    { ...DEFAULT_SCORE_SETTINGS, multiplier: 0 },
    { ...DEFAULT_SCORE_SETTINGS, strongWarning: Number.POSITIVE_INFINITY },
    { ...DEFAULT_SCORE_SETTINGS, extra: 1 },
  ];

  for (const proposed of cases) {
    const before = structuredClone(proposed);
    const result = scoreSettingsNearestExamples(proposed);
    assert.equal(result.valid, false);
    assert.deepEqual(result.examples, []);
    assert.deepEqual(result.boundaries, []);
    assert.ok(result.problems.length > 0);
    assert.deepEqual(proposed, before);
  }
});
