import assert from "node:assert/strict";
import test from "node:test";
import { explainLoadScoreChange } from "../packages/core/src/score-change-attribution.ts";
import {
  describeScore,
  mayLoad,
  scoreWarningText,
} from "../packages/picker/src/score-warning.ts";
import { warningTextWithConfirmationInstructions } from "../packages/picker/src/warning-confirmation-instructions.ts";
import { describeWarningTransition } from "../packages/picker/src/warning-transition-causes.ts";

const slowMessage =
  "Hey bro, slow down. This may not perform as well as you think.";
const good = { level: "good", label: "Good", symbol: "+", message: null };
const warning = {
  level: "warning",
  label: "Warning",
  symbol: "!",
  message: "Results may suffer with this much loaded.",
};
const slow = {
  level: "slow-down",
  label: "Slow down",
  symbol: ">",
  message: slowMessage,
};
const strong = {
  level: "strong-warning",
  label: "Strong warning",
  symbol: "!!",
  message: slowMessage,
};

const instructions = {
  none: null,
  click: "Confirm with a click before loading.",
  waiting:
    "Waiting for a person to confirm before loading, or request fewer items.",
};

// Each item contributes 50 hundredths. At 25,000 capacity one token
// contributes one hundredth, and at 50,000 it takes two tokens.
function snapshot(residentCount, capacity, hundredths, score, band) {
  const residentTokens =
    (hundredths - 50 * residentCount) * (capacity / 25_000);
  return {
    input: {
      items: [],
      residentCount,
      residentTokens,
      freeContext: capacity - residentTokens,
    },
    raw: hundredths / 100,
    expected: { score, ...band, note: null },
  };
}

function textOf(node) {
  return typeof node === "string" ? node : node.children.map(textOf).join(" ");
}

function checkWarning(score, expected, options, visible) {
  assert.equal(score.display, expected.score);
  assert.equal(score.level, expected.level);
  const confirm =
    expected.level !== "strong-warning"
      ? "none"
      : options.personPresent
        ? "click"
        : "waiting";
  const actual = describeScore(score, options);
  assert.deepEqual(actual, { ...expected, confirm });
  assert.deepEqual(visible, actual);
  assert.equal(mayLoad(actual, false), confirm === "none");

  const { label, symbol, message, note } = expected;
  const text = [expected.score, label, message, note].filter(Boolean).join(" ");
  assert.equal(scoreWarningText(actual), text);
  assert.equal(
    warningTextWithConfirmationInstructions(actual),
    [text, instructions[confirm]].filter(Boolean).join(" "),
  );
  return [`${symbol} ${label}: ${expected.score}`, message, note]
    .filter(Boolean)
    .join(" ");
}

function checkChange(prior, current, crossedLevels) {
  const change = explainLoadScoreChange(prior.input, current.input);
  assert.deepEqual(change.crossedLevels, crossedLevels);
  for (const [score, fixture] of [
    [change.before, prior],
    [change.after, current],
  ]) {
    if (fixture.raw === null) assert.equal(score.rawScore, null);
    else
      assert.ok(
        Math.abs(score.rawScore - fixture.raw) < 1e-9,
        `expected raw score near ${fixture.raw}`,
      );
  }

  for (const personPresent of [true, false]) {
    const options = { estimate: false, personPresent };
    const view = describeWarningTransition({
      prior: change.before,
      current: change.after,
      options,
    });
    const before = checkWarning(
      change.before,
      prior.expected,
      options,
      view.priorWarning,
    );
    const after = checkWarning(
      change.after,
      current.expected,
      options,
      view.currentWarning,
    );
    assert.deepEqual(
      view.section.children
        .filter((node) => node.tag === "section")
        .map(textOf),
      [`Prior warning ${before}`, `Current warning ${after}`],
    );
  }
  return change.components;
}

for (const [limit, belowDisplay, lower, upper] of [
  [25, "24.9", good, warning],
  [50, "49.9", warning, slow],
  [75, "74.9", slow, strong],
]) {
  const boundary = limit * 100;
  const smallBelow = snapshot(2, 25_000, boundary - 6, belowDisplay, lower);
  const largeBelow = snapshot(4, 50_000, boundary - 6, belowDisplay, lower);
  const tie = snapshot(2, 25_000, boundary - 5, String(limit), upper);
  const aboveTie = snapshot(4, 50_000, boundary - 4, String(limit), upper);

  test(`more space offsets extra items and tokens before the display reaches ${limit}`, () => {
    const parts = checkChange(smallBelow, largeBelow, []);
    assert.deepEqual(
      parts.map((part) => part.name),
      ["item-count", "occupied-tokens", "available-capacity", "multiplier"],
    );
    const [count, tokens, capacity, multiplier] = parts;
    assert.ok(count.fromScore < limit && count.toScore > limit);
    assert.ok(tokens.toScore > count.toScore);
    assert.ok(capacity.fromScore > limit && capacity.toScore < limit);
    assert.equal(multiplier.delta, 0);
  });

  test(`less space offsets fewer items and tokens and keeps the display at ${limit}`, () => {
    const start = snapshot(4, 50_000, boundary + 4, String(limit), upper);
    const end = snapshot(2, 25_000, boundary + 1, String(limit), upper);
    const [count, tokens, capacity] = checkChange(start, end, []);
    assert.ok(count.fromScore > limit);
    assert.ok(count.toScore < limit - 0.05);
    assert.ok(tokens.toScore < count.toScore);
    assert.ok(capacity.fromScore < limit && capacity.toScore > limit);
  });

  test(`only crossing the half-up boundary changes the warning at ${limit}`, () => {
    checkChange(largeBelow, tie, [upper.level]);
    checkChange(tie, largeBelow, [lower.level]);
    checkChange(aboveTie, smallBelow, [lower.level]);
  });
}

test("losing or regaining capacity information never invents a level crossing", () => {
  const known = snapshot(2, 25_000, 7_495, "75", strong);
  const unknown = {
    input: { items: [], residentCount: 4, residentTokens: 12_000 },
    raw: null,
    expected: {
      score: "unknown",
      level: null,
      label: "Unknown",
      symbol: "?",
      message: null,
      note: "The context size is not known, so there is no score.",
    },
  };
  for (const parts of [
    checkChange(known, unknown, []),
    checkChange(unknown, known, []),
  ]) {
    assert.equal(parts.length, 4);
    for (const { delta, fromScore, toScore } of parts) {
      assert.deepEqual([delta, fromScore, toScore], [null, null, null]);
    }
  }
});
