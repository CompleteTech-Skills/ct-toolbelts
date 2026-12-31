import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SCORE_SETTINGS } from "../packages/core/src/score-settings.ts";
import { scoreSettingsNearestExamples } from "../packages/picker/src/score-settings-nearest-example.ts";

test("returns closest documented examples on both sides of each proposed boundary", () => {
  const result = scoreSettingsNearestExamples(DEFAULT_SCORE_SETTINGS);

  assert.equal(result.valid, true);
  assert.equal(
    result.contextLabel,
    "Documented worked examples (not current session data)",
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
  assert.equal(result.boundaries[0].belowLabel, "Nearest example below");
  assert.equal(
    result.boundaries[0].equalLabel,
    "No example exactly at this boundary",
  );
});

test("keeps ties and places a displayed score exactly on the boundary in equal", () => {
  const result = scoreSettingsNearestExamples({
    warning: 32.5,
    slowDown: 56.9,
    strongWarning: 85,
    multiplier: 5,
  });

  assert.equal(result.valid, true);
  assert.deepEqual(
    result.boundaries.map(({ equal }) =>
      equal.map((item) => item.score.display),
    ),
    [["32.5"], ["56.9"], ["85"]],
  );
  assert.deepEqual(
    result.examples.find(({ name }) => name.includes("32K")).score.display,
    "56.9",
  );
});

test("retains every example tied for the nearest score on a side", () => {
  const result = scoreSettingsNearestExamples({
    warning: 10.1,
    slowDown: 20,
    strongWarning: 30,
    multiplier: 0.01,
  });

  assert.equal(result.valid, true);
  assert.equal(result.boundaries[0].below.length, 3);
  assert.ok(
    result.boundaries[0].below.every(({ score }) => score.display === "10"),
  );
});

test("uses the proposed multiplier to find nearest examples", () => {
  const result = scoreSettingsNearestExamples({
    ...DEFAULT_SCORE_SETTINGS,
    multiplier: 10,
  });

  assert.equal(result.valid, true);
  assert.equal(result.examples[1].score.display, "25");
  assert.equal(result.examples[2].score.display, "55");
  assert.deepEqual(
    result.boundaries[0].equal.map(({ score }) => score.display),
    ["25"],
  );
});

test("reports invalid ordering without scoring or mutating proposed settings", () => {
  const proposed = { ...DEFAULT_SCORE_SETTINGS, warning: 50, slowDown: 40 };
  const before = structuredClone(proposed);
  const result = scoreSettingsNearestExamples(proposed);

  assert.equal(result.valid, false);
  assert.deepEqual(result.boundaries, []);
  assert.match(
    result.problems[0],
    /Warning limit must be lower than slow down limit/,
  );
  assert.deepEqual(proposed, before);
});

test("restored defaults produce the documented five displays", () => {
  const result = scoreSettingsNearestExamples({ ...DEFAULT_SCORE_SETTINGS });

  assert.equal(result.valid, true);
  assert.deepEqual(
    result.examples.map(({ score }) => score.display),
    ["14.5", "17.5", "32.5", "56.9", "85"],
  );
});
