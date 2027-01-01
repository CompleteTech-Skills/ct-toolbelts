import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateLoadScoreSequence } from "../packages/core/src/score-load-sequence.ts";

const tool = (tokens, extra = {}) => ({
  kind: "tool",
  tokens,
  loaded: true,
  definitionInContext: true,
  ...extra,
});

function assertMatchesDirect(initial, groups) {
  const actual = calculateLoadScoreSequence({ initial, groups });
  const accumulated = [...initial.items];
  const expected = [];
  for (const group of groups) {
    accumulated.push(...group.map((item) => ({ ...item, resident: false })));
    expected.push(calculateLoadScore({ ...initial, items: accumulated }));
  }
  assert.deepEqual(
    actual.steps.map(({ score }) => score),
    expected,
  );

  const thresholds = [250, 500, 750];
  const reached = thresholds.map((threshold) => {
    if (
      actual.initial.level &&
      ["warning", "slow-down", "strong-warning"].indexOf(
        actual.initial.level,
      ) >=
        threshold / 250 - 1
    )
      return 0;
    const step = expected.findIndex((score) => {
      const rank = { good: 0, warning: 1, "slow-down": 2, "strong-warning": 3 };
      return score.level !== null && rank[score.level] >= threshold / 250;
    });
    return step < 0 ? null : step + 1;
  });
  assert.deepEqual(
    [
      actual.firstReached.warning,
      actual.firstReached.slowDown,
      actual.firstReached.strongWarning,
    ],
    reached,
  );
}

test("the five documented examples match direct scoring at every prefix with aggregate residents", () => {
  const examples = [
    { capacity: 1_000_000, tokens: 900, target: "14.5" },
    { capacity: 200_000, tokens: 300, target: "17.5" },
    { capacity: 200_000, tokens: 900, target: "32.5" },
    { capacity: 32_000, tokens: 300, target: "56.9" },
    { freeContext: 60_000, tokens: 900, target: "85" },
  ];
  for (const example of examples) {
    const initial = {
      items: [],
      residentCount: 0,
      residentTokens: 0,
      totalContext: example.capacity,
      freeContext: example.freeContext,
    };
    const groups = [
      Array.from({ length: 7 }, () => tool(example.tokens)),
      [],
      Array.from({ length: 13 }, () => tool(example.tokens)),
    ];
    assertMatchesDirect(initial, groups);
    const result = calculateLoadScoreSequence({ initial, groups });
    assert.equal(result.steps.at(-1).score.display, example.target);
  }
});

test("mixes listed and unlisted residents and handles empty groups", () => {
  const listedResident = {
    kind: "skill",
    tokens: 80,
    loaded: false,
    resident: true,
  };
  const retained = { kind: "tool", tokens: 50, loaded: false, inContext: true };
  const initial = {
    items: [listedResident, retained, tool(20, { loaded: false })],
    residentCount: 3,
    residentTokens: 120,
    freeContext: 500,
  };
  assertMatchesDirect(initial, [[], [tool(100)], [], [tool(30)]]);
});

test("preserves half-up boundaries for total and measured free capacity", () => {
  for (const initial of [
    {
      items: [],
      residentCount: 1,
      residentTokens: 9_780,
      totalContext: 100_000,
    },
    { items: [], residentCount: 1, residentTokens: 9_780, freeContext: 90_220 },
  ]) {
    assertMatchesDirect(initial, [[tool(16)], [tool(1)]]);
  }
});

test("falls back for fractional and complex whole-token inputs", () => {
  const fraction = {
    items: [],
    residentCount: 1,
    residentTokens: 0.5,
    totalContext: 100,
  };
  assertMatchesDirect(fraction, [[tool(1)], [tool(2)]]);

  const complex = {
    items: [tool(10, { inContext: true })],
    residentCount: 2,
    residentTokens: 20,
    totalContext: 100,
  };
  assertMatchesDirect(complex, [[tool(1)], [], [tool(2)]]);
});

test("reads each group token once for a long whole-token sequence", () => {
  let tokenReads = 0;
  const count = 20_000;
  const group = Array.from(
    { length: count },
    (_, index) =>
      new Proxy(tool(index % 3), {
        get(target, property, receiver) {
          if (property === "tokens") tokenReads += 1;
          return Reflect.get(target, property, receiver);
        },
      }),
  );
  const result = calculateLoadScoreSequence({
    initial: {
      items: [],
      residentCount: 4,
      residentTokens: 400,
      totalContext: 1_000_000,
    },
    groups: Array.from({ length: count / 20 }, (_, index) =>
      group.slice(index * 20, (index + 1) * 20),
    ),
  });
  assert.equal(result.steps.length, count / 20);
  assert.equal(result.steps.at(-1).score.itemCount, count + 4);
  assert.equal(tokenReads, count);
});
