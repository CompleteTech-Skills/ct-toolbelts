import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  describeScore,
  mayLoad,
  scoreWarningText,
} from "../packages/picker/src/score-warning.ts";

const loadedTools = (count, tokensEach) =>
  Array.from({ length: count }, () => ({
    kind: "tool",
    tokens: tokensEach,
    loaded: true,
  }));

const scoreAt = (score) =>
  calculateLoadScore({
    items: loadedTools(1, 12_400),
    totalContext: 100_000,
    multiplier: (score * 2 - 1) / 12.4,
  });

test("uses the displayed rounded score and level at every threshold", () => {
  for (const [below, at, belowLevel, atLevel] of [
    [24.94, 24.96, "good", "warning"],
    [49.94, 49.96, "warning", "slow-down"],
    [74.94, 74.96, "slow-down", "strong-warning"],
  ]) {
    const lowerScore = scoreAt(below);
    const upperScore = scoreAt(at);
    assert.equal(lowerScore.display, String(Math.floor(below * 10) / 10));
    assert.equal(lowerScore.level, belowLevel);
    assert.equal(upperScore.display, String(Math.round(at * 10) / 10));
    assert.equal(upperScore.level, atLevel);
  }
  assert.equal(scoreAt(24.94).display, "24.9");
  assert.equal(scoreAt(24.96).display, "25");
});

test("describes each level with distinct labels and symbols", () => {
  const levels = ["good", "warning", "slow-down", "strong-warning"];
  const warnings = levels.map((level) =>
    describeScore(
      { display: "25", level },
      { estimate: false, personPresent: true },
    ),
  );
  assert.deepEqual(
    warnings.map(({ label }) => label),
    ["Good", "Warning", "Slow down", "Strong warning"],
  );
  assert.equal(new Set(warnings.map(({ symbol }) => symbol)).size, 4);
  assert.ok(
    warnings.every(({ symbol }) => !/[\u{1F000}-\u{1FAFF}]/u.test(symbol)),
  );
  assert.deepEqual(
    warnings.map(({ message }) => message),
    [
      null,
      "Results may suffer with this much loaded.",
      "Hey bro, slow down. This may not perform as well as you think.",
      "Hey bro, slow down. This may not perform as well as you think.",
    ],
  );
});

test("requires a click only for a strong warning when a person is present", () => {
  const ordinary = describeScore(scoreAt(24.96), {
    estimate: false,
    personPresent: true,
  });
  assert.equal(ordinary.confirm, "none");
  assert.equal(mayLoad(ordinary, false), true);

  const strong = describeScore(scoreAt(74.96), {
    estimate: false,
    personPresent: true,
  });
  assert.equal(strong.confirm, "click");
  assert.equal(mayLoad(strong, false), false);
  assert.equal(mayLoad(strong, true), true);
  assert.equal(mayLoad(strong, "true"), false);

  const waiting = describeScore(scoreAt(74.96), {
    estimate: false,
    personPresent: false,
  });
  assert.equal(waiting.confirm, "waiting");
  assert.equal(mayLoad(waiting, true), false);
  assert.equal(mayLoad(waiting, false), false);
});

test("includes estimate and unknown notes in plain text", () => {
  const estimated = describeScore(scoreAt(24.96), {
    estimate: true,
    personPresent: false,
  });
  assert.equal(
    estimated.note,
    "Estimate: the agent did not report its context size.",
  );
  assert.match(
    scoreWarningText(estimated),
    /Estimate: the agent did not report its context size\./,
  );

  const unknown = describeScore(
    calculateLoadScore({ items: loadedTools(1, 100) }),
    { estimate: true, personPresent: true },
  );
  assert.equal(unknown.score, "unknown");
  assert.equal(unknown.level, null);
  assert.equal(unknown.label, "Unknown");
  assert.equal(unknown.confirm, "none");
  assert.ok(unknown.symbol);
  assert.match(
    scoreWarningText(unknown),
    /Estimate: the agent did not report its context size\./,
  );
  assert.match(
    scoreWarningText(unknown),
    /The context size is not known, so there is no score\./,
  );
  assert.equal(
    scoreWarningText(unknown),
    `unknown ${unknown.label} ${unknown.message ?? ""} ${unknown.note}`
      .replace(/\s+/g, " ")
      .trim(),
  );
});

test("formats the score, label and exact warning sentence", () => {
  const warning = describeScore(scoreAt(49.96), {
    estimate: false,
    personPresent: true,
  });
  assert.equal(
    scoreWarningText(warning),
    "50 Slow down Hey bro, slow down. This may not perform as well as you think.",
  );
  assert.equal(scoreAt(25).display, "25");
});
