import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateLoadScoreSequence } from "../packages/core/src/score-load-sequence.ts";

const tool = (tokens, extra = {}) => ({
  kind: "tool",
  tokens,
  loaded: true,
  ...extra,
});

function checkPrefixes(initial, groups) {
  const actual = calculateLoadScoreSequence({ initial, groups });
  const items = [...initial.items];
  const scores = [calculateLoadScore(initial)];
  assert.deepEqual(actual.initial, scores[0]);
  assert.equal(actual.steps.length, groups.length);
  for (const [index, group] of groups.entries()) {
    for (const item of group) items.push({ ...item, resident: false });
    const score = calculateLoadScore({ ...initial, items });
    scores.push(score);
    assert.deepEqual(actual.steps[index], { step: index + 1, score });
  }

  function firstAt(threshold) {
    const step = scores.findIndex(
      ({ display }) => Number(display) >= threshold,
    );
    return step === -1 ? null : step;
  }
  assert.deepEqual(actual.firstReached, {
    warning: firstAt(25),
    slowDown: firstAt(50),
    strongWarning: firstAt(75),
  });
  return actual;
}

test("opposite quarter-token estimates preserve all five twenty-tool examples", () => {
  for (const [context, tokens, raw, display] of [
    [{ totalContext: 1_000_000 }, 900, 14.5, "14.5"],
    [{ totalContext: 200_000 }, 300, 17.5, "17.5"],
    [{ totalContext: 200_000 }, 900, 32.5, "32.5"],
    [{ totalContext: 32_000 }, 300, 56.875, "56.9"],
    [{ freeContext: 60_000 }, 900, 85, "85"],
  ]) {
    const groups = Array.from({ length: 20 }, (_, i) => [
      tool(tokens + (i % 2 === 0 ? 0.25 : -0.25)),
    ]);
    const { steps } = checkPrefixes({ items: [], ...context }, groups);
    const final = steps.at(-1).score;
    assert.equal(final.itemCount, 20);
    assert.equal(final.tokensUsed, 20 * tokens);
    assert.equal(final.rawScore, raw);
    assert.equal(final.display, display);
  }
});

test("exact decimal ties and their neighbours choose distinct levels at 25, 50 and 75", () => {
  // With two items the raw score is (2 + tokens) / 2. The smaller addend
  // falls just short of each tie even though both sums round to the same Number.
  for (const [base, threshold, level] of [
    [47.8, 25, "warning"],
    [97.8, 50, "slow-down"],
    [147.8, 75, "strong-warning"],
  ]) {
    const initial = { items: [], totalContext: 100, multiplier: 1 };
    const run = (delta) =>
      checkPrefixes(initial, [[tool(base)], [], [tool(delta)]]).steps.at(-1)
        .score;
    const tie = run(0.1);
    const below = run(0.09999999999999999);
    assert.equal(tie.tokensUsed, below.tokensUsed);
    assert.equal(tie.display, String(threshold));
    assert.equal(tie.level, level);
    assert.equal(below.display, String(threshold - 0.1));
    assert.notEqual(below.level, level);
  }
});

test("the exact measured capacity survives growth below the precision of its numeric value", () => {
  const initial = {
    items: [tool(47.8, { resident: true, residentTokens: 1e-18 })],
    freeContext: 100,
    multiplier: 1,
  };
  const { steps } = checkPrefixes(initial, [[tool(0.1)], []]);
  assert.equal(steps[0].score.contextCapacity, 100);
  assert.equal(steps[0].score.display, "24.9");
});

test("only the measurement affects capacity through growth, retention and unseen definitions", () => {
  const initial = {
    items: [
      {
        kind: "skill",
        loaded: true,
        tokens: 25.75,
        resident: true,
        residentTokens: 4.25,
      },
      tool(1.5, { loaded: false, inContext: true, resident: true }),
      tool(10.25, { inContext: false, resident: true, residentTokens: 2.5 }),
    ],
    residentCount: 2,
    residentTokens: 3.5,
    freeContext: 88.25,
    totalContext: 1_000,
  };
  const groups = [
    [],
    [
      tool(2.1, { resident: true, loaded: false }),
      tool(9.3, { definitionInContext: false }),
    ],
    [
      tool(31.25, { resident: true, residentTokens: 10.5 }),
      { kind: "skill", tokens: 0.2, loaded: false, inContext: true },
      tool(99.9, { inContext: false }),
    ],
    [],
    [tool(8.8, { definitionInContext: true })],
  ];
  for (const multiplier of [0, 1.75, 5]) {
    const { steps } = checkPrefixes({ ...initial, multiplier }, groups);
    assert.ok(steps.every(({ score }) => score.contextCapacity === 100));
    assert.equal(steps.at(-1).score.itemCount, 7);
    assert.equal(steps.at(-1).score.tokensUsed, 71);
  }
});

test("missing and zero capacity keep counting fractional additions without warnings", () => {
  for (const context of [{}, { freeContext: 0, totalContext: 100 }]) {
    const { steps } = checkPrefixes({ items: [], ...context }, [
      [tool(100.25, { resident: true })],
      [],
      [tool(0.1)],
    ]);
    assert.equal(steps.at(-1).score.tokensUsed, 100.35);
    assert.ok(steps.every(({ score }) => score.display === "unknown"));
  }
});

test("fractional prefixes retain indexed errors, token validation and count limits", () => {
  const run = (groups, initial = {}) =>
    calculateLoadScoreSequence({ initial: { items: [], ...initial }, groups });
  const first = [tool(0.25)];
  assert.throws(() => run([first, , []]), /groups\[1\] is missing/);
  assert.throws(
    () => run([first, [tool(0.1), undefined]]),
    /groups\[1\]\[1\] is missing/,
  );
  assert.throws(
    () => run([first, [tool(-0.1), undefined]]),
    /groups\[1\]\[1\] is missing/,
  );
  assert.throws(
    () => run([first, [tool(NaN, { definitionInContext: false })]]),
    /item tokens/,
  );
  assert.throws(
    () => run([first, [tool(-0.1, { loaded: false })]]),
    /item tokens/,
  );
  assert.throws(
    () =>
      run([first], {
        residentCount: Number.MAX_SAFE_INTEGER,
        residentTokens: 0.1,
      }),
    /item count/,
  );
  assert.throws(
    () => run([first, [tool(Number.MAX_VALUE)], [tool(Number.MAX_VALUE)]]),
    /tokensUsed/,
  );
});

test("ten thousand fractional groups take bounded validation work including copied items", () => {
  const length = 10_000;
  const initial = {
    items: [tool(1.75, { resident: true, residentTokens: 0.25 })],
    freeContext: 999.75,
  };
  const groups = Array.from({ length }, () => [
    tool(0.1, { resident: true }),
    { kind: "skill", tokens: 0.2, loaded: false, inContext: true },
    tool(0.3, { definitionInContext: false }),
  ]);

  // A getter on the original item misses repeated scoring of its spread copy.
  // Count validations of the recurring token value and stop a quadratic run early.
  const isFinite = Number.isFinite;
  let checks = 0;
  let result;
  try {
    Number.isFinite = (value) => {
      if (value === 0.1 && ++checks > 3 * length) {
        assert.fail("fractional token validation exceeded three passes");
      }
      return isFinite(value);
    };
    result = calculateLoadScoreSequence({ initial, groups });
  } finally {
    Number.isFinite = isFinite;
  }
  assert.ok(checks >= length);
  assert.equal(result.steps.length, length);
  const final = result.steps.at(-1).score;
  assert.equal(final.contextCapacity, 1_000);
  assert.equal(final.itemCount, 20_001);
  assert.equal(final.tokensUsed, 3_001.75);
  assert.equal(final.display, "10750.9");
});
