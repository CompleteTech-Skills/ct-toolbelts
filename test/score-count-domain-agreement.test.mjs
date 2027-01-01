import test from "node:test";
import assert from "node:assert/strict";
import {
  calculateLoadScore,
  calculateResidentTokenTotal,
  exactLoadScoreRaw,
} from "../packages/core/src/load-score.ts";
import { describeScore } from "../packages/picker/src/score-warning.ts";
import { explainWarningCountVersusSpace } from "../packages/picker/src/warning-count-versus-space.ts";

const MAX = Number.MAX_SAFE_INTEGER;

function input(residentCount, items = [], capacity = {}) {
  return {
    items,
    residentTokens: 0,
    residentCount,
    ...capacity,
  };
}

test("all score entry points agree at and around the safe count limit", async (t) => {
  for (const capacity of [{}, { freeContext: 1000 }]) {
    await t.test(
      capacity.freeContext === undefined
        ? "unknown capacity"
        : "measured free space",
      () => {
        const retained = {
          kind: "skill",
          tokens: 0,
          loaded: false,
          resident: true,
        };
        const invisible = {
          kind: "tool",
          tokens: 0,
          loaded: true,
          definitionInContext: false,
        };
        const released = {
          kind: "skill",
          tokens: 0,
          loaded: false,
          resident: true,
          inContext: false,
        };

        const belowLimit = input(MAX - 1, [invisible, released], capacity);
        assert.equal(calculateLoadScore(belowLimit).itemCount, MAX - 1);
        const belowExact = exactLoadScoreRaw(belowLimit);
        if (belowExact !== null) {
          assert.equal(
            belowExact.numerator * 2n,
            BigInt(MAX - 1) * belowExact.denominator,
          );
        }
        assert.equal(calculateResidentTokenTotal(belowLimit), 0);

        for (const score of [
          (value) => calculateLoadScore(value).itemCount,
          (value) => {
            const exact = exactLoadScoreRaw(value);
            return exact === null
              ? MAX
              : Number((exact.numerator * 2n) / exact.denominator);
          },
          calculateResidentTokenTotal,
        ]) {
          assert.doesNotThrow(() =>
            score(input(MAX - 1, [retained, invisible, released], capacity)),
          );
          assert.throws(
            () => score(input(MAX, [retained], capacity)),
            RangeError,
          );
          assert.throws(() => score(input(MAX + 1, [], capacity)), RangeError);
        }

        const atLimit = input(
          MAX - 1,
          [retained, invisible, released],
          capacity,
        );
        assert.equal(calculateLoadScore(atLimit).itemCount, MAX);
        const exact = exactLoadScoreRaw(atLimit);
        if (exact !== null) {
          assert.equal(exact.numerator * 2n, BigInt(MAX) * exact.denominator);
        }
        assert.equal(calculateResidentTokenTotal(atLimit), 0);
      },
    );
  }
});

test("released measured residents do not count but still restore capacity", () => {
  for (const released of [
    {
      kind: "skill",
      tokens: 0,
      loaded: false,
      resident: true,
      inContext: false,
      residentTokens: 5,
    },
    {
      kind: "tool",
      tokens: 0,
      loaded: true,
      resident: true,
      definitionInContext: false,
      residentTokens: 5,
    },
  ]) {
    for (const capacity of [{}, { freeContext: 1000 }]) {
      const value = input(MAX, [released], capacity);
      assert.equal(calculateLoadScore(value).itemCount, MAX);
      assert.equal(calculateResidentTokenTotal(value), 5);
      const exact = exactLoadScoreRaw(value);
      if (capacity.freeContext === undefined) assert.equal(exact, null);
      else {
        assert.equal(calculateLoadScore(value).contextCapacity, 1005);
        assert.deepEqual(exact, {
          numerator: 9052235251014695955n,
          denominator: 2010n,
        });
      }
    }
  }
});

test("ordinary loads count present new and resident items once", () => {
  const value = {
    items: [
      { kind: "skill", tokens: 20, loaded: true },
      {
        kind: "skill",
        tokens: 30,
        loaded: false,
        resident: true,
        residentTokens: 25,
      },
      {
        kind: "skill",
        tokens: 0,
        loaded: false,
        resident: true,
        inContext: false,
        residentTokens: 5,
      },
    ],
    residentCount: 1,
    residentTokens: 10,
    freeContext: 960,
  };
  const score = calculateLoadScore(value);
  assert.equal(score.itemCount, 3);
  assert.equal(score.tokensUsed, 60);
  assert.equal(calculateResidentTokenTotal(value), 40);
  assert.equal(score.contextCapacity, 1000);
  assert.equal(score.display, "16.5");
  const exact = exactLoadScoreRaw(value);
  assert.equal(exact.numerator * 2n, 33n * exact.denominator);
});

test("display adjustment is applied before the shared safe-count check", () => {
  const value = input(
    MAX,
    [{ kind: "skill", tokens: 7, loaded: true, resident: true }],
    {
      totalContext: 1000,
    },
  );
  assert.throws(() => calculateLoadScore(value), RangeError);
  assert.throws(() => exactLoadScoreRaw(value), RangeError);
  assert.throws(() => calculateResidentTokenTotal(value), RangeError);
  const adjusted = calculateLoadScore(value, -1);
  assert.equal(adjusted.itemCount, MAX);
  assert.equal(adjusted.tokensUsed, 7);
  assert.equal(calculateResidentTokenTotal(value, -1), 7);
  assert.ok(exactLoadScoreRaw(value, -1));

  const freeSpaceInput = {
    ...value,
    totalContext: undefined,
    freeContext: 1000,
  };
  const freeSpaceScore = calculateLoadScore(freeSpaceInput, -1);
  const warning = describeScore(freeSpaceScore, {
    estimate: false,
    personPresent: false,
  });
  assert.doesNotThrow(() =>
    explainWarningCountVersusSpace(freeSpaceScore, warning, {
      input: freeSpaceInput,
      itemCountAdjustment: -1,
    }),
  );
});

test("resident-token validation counts present nonresident items", () => {
  const nonresident = { kind: "skill", tokens: 0, loaded: true };
  const overflow = input(MAX, [nonresident], { totalContext: 1000 });
  assert.throws(() => calculateLoadScore(overflow), RangeError);
  assert.throws(() => exactLoadScoreRaw(overflow), RangeError);
  assert.throws(() => calculateResidentTokenTotal(overflow), RangeError);

  const adjusted = input(0, [nonresident], { totalContext: 1000 });
  const score = calculateLoadScore(adjusted, -1);
  assert.equal(score.itemCount, 0);
  assert.equal(calculateResidentTokenTotal(adjusted, -1), 0);
  assert.ok(exactLoadScoreRaw(adjusted, -1));
});

test("keeps exact example fractions and half-up display levels", () => {
  const tools = (count, tokens) =>
    Array.from({ length: count }, () => ({
      kind: "tool",
      tokens,
      loaded: true,
    }));
  const examples = [
    [tools(20, 900), { totalContext: 1_000_000 }, 29n, 2n, "14.5"],
    [tools(20, 300), { totalContext: 200_000 }, 35n, 2n, "17.5"],
    [tools(20, 900), { totalContext: 200_000 }, 65n, 2n, "32.5"],
    [tools(20, 300), { freeContext: 32_000 }, 455n, 8n, "56.9"],
    [tools(20, 900), { freeContext: 60_000 }, 85n, 1n, "85"],
  ];

  for (const [items, capacity, numerator, denominator, display] of examples) {
    const exact = exactLoadScoreRaw({ items, ...capacity });
    assert.ok(exact);
    assert.equal(exact.numerator * denominator, numerator * exact.denominator);
    const result = calculateLoadScore({ items, ...capacity });
    assert.equal(result.display, display);
  }

  const tie = calculateLoadScore({
    items: [{ kind: "tool", tokens: 50, loaded: true }],
    residentTokens: 50,
    residentCount: 1,
    totalContext: 100,
    multiplier: 0.005,
  });
  assert.equal(tie.display, "1.3");
  assert.equal(tie.level, "good");
});
