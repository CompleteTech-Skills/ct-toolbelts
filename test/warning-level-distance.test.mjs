import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { DEFAULT_SCORE_SETTINGS } from "../packages/core/src/score-settings.ts";
import { describeWarningLevelDistance } from "../packages/picker/src/warning-level-distance.ts";

const options = { estimate: false, personPresent: true };
const scoreWithDisplay = (display) => ({
  itemCount: 1,
  tokensUsed: 1,
  contextCapacity: 100,
  percentUsed: 1,
  rawScore: Number(display),
  display,
  level:
    Number(display) >= 75
      ? "strong-warning"
      : Number(display) >= 50
        ? "slow-down"
        : Number(display) >= 25
          ? "warning"
          : "good",
});

function textOf(node) {
  if (typeof node === "string") return node;
  return node.children.map(textOf).join(" ");
}

test("shows each reached threshold and the one-decimal distance to a lower level", () => {
  for (const [threshold, shown, current, lower, target, distance] of [
    [25, "25", "Warning", "Good", "24.9", "0.1"],
    [50, "52.3", "Slow down", "Warning", "49.9", "2.4"],
    [75, "75", "Strong warning", "Slow down", "74.9", "0.1"],
  ]) {
    const result = describeWarningLevelDistance(
      scoreWithDisplay(shown),
      options,
      DEFAULT_SCORE_SETTINGS,
    );
    const rendered = textOf(result.section);
    assert.match(
      rendered,
      new RegExp(`${current} limit just reached: ${threshold}\\.`),
    );
    assert.match(
      rendered,
      new RegExp(`fall by ${distance} to ${target} to enter ${lower}\\.`),
    );
    assert.match(
      rendered,
      new RegExp(`At exactly ${threshold}, the score stays at ${current}\\.`),
    );
    assert.match(
      result.spokenText,
      new RegExp(`${current} limit just reached`),
    );
    assert.match(
      result.spokenText,
      new RegExp(`fall by ${distance} to ${target}`),
    );
    assert.match(result.spokenText, new RegExp(`exactly ${threshold}`));
  }
});

test("uses active custom limits and a displayed score rounded onto the boundary", () => {
  const settings = {
    warning: 30.5,
    slowDown: 60.5,
    strongWarning: 80.5,
    multiplier: 5,
  };
  const score = calculateLoadScore({
    items: [{ kind: "tool", tokens: 12_400, loaded: true }],
    totalContext: 100_000,
    multiplier: (30.46 * 2 - 1) / 12.4,
  });
  assert.equal(score.display, "30.5");
  const result = describeWarningLevelDistance(score, options, settings);
  const rendered = textOf(result.section);
  assert.equal(result.warning.level, "warning");
  assert.match(rendered, /Warning limit just reached: 30\.5\./);
  assert.match(rendered, /fall by 0\.1 to 30\.4 to enter Good\./);
  assert.match(rendered, /At exactly 30\.5, the score stays at Warning\./);
});

test("preserves message, estimate note, and confirmation state", () => {
  const result = describeWarningLevelDistance(
    scoreWithDisplay("80.5"),
    { estimate: true, personPresent: true },
    { warning: 30.5, slowDown: 60.5, strongWarning: 80.5, multiplier: 5 },
  );
  assert.equal(
    result.warning.message,
    "Hey bro, slow down. This may not perform as well as you think.",
  );
  assert.equal(
    result.warning.note,
    "Estimate: the agent did not report its context size.",
  );
  assert.equal(result.warning.confirm, "click");
  assert.match(result.spokenText, /Hey bro, slow down\./);
  assert.match(
    result.spokenText,
    /Estimate: the agent did not report its context size\./,
  );

  const waiting = describeWarningLevelDistance(
    scoreWithDisplay("80.5"),
    { estimate: false, personPresent: false },
    { warning: 30.5, slowDown: 60.5, strongWarning: 80.5, multiplier: 5 },
  );
  assert.equal(waiting.warning.confirm, "waiting");
  assert.match(waiting.spokenText, /Waiting for a person to confirm\./);
});

test("Good and unknown scores do not claim a threshold was reached", () => {
  const good = describeWarningLevelDistance(
    { ...scoreWithDisplay("24.9"), level: "good" },
    options,
    DEFAULT_SCORE_SETTINGS,
  );
  assert.equal(good.warning.label, "Good");
  assert.doesNotMatch(textOf(good.section), /limit just reached|fall by/);
  const unknown = describeWarningLevelDistance(
    {
      ...scoreWithDisplay("unknown"),
      contextCapacity: null,
      percentUsed: null,
      rawScore: null,
      level: null,
    },
    { estimate: true, personPresent: true },
    DEFAULT_SCORE_SETTINGS,
  );
  assert.equal(unknown.warning.label, "Unknown");
  assert.match(
    unknown.spokenText,
    /The context size is not known, so there is no score\./,
  );
  assert.doesNotMatch(textOf(unknown.section), /limit just reached|fall by/);
});
