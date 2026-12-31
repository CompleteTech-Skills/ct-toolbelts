import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateLoadScoreSequence } from "../packages/core/src/score-load-sequence.ts";

const tool = (tokens, extra = {}) => ({
  kind: "tool",
  tokens,
  loaded: true,
  ...extra,
});

function assertMatchesFullRescoring(input, result) {
  let items = [...input.initial.items];
  assert.deepEqual(result.initial, calculateLoadScore(input.initial));
  for (let index = 0; index < input.groups.length; index += 1) {
    items.push(
      ...input.groups[index].map((item) => ({ ...item, resident: false })),
    );
    assert.deepEqual(
      result.steps[index].score,
      calculateLoadScore({ ...input.initial, items }),
      `prefix ${index + 1}`,
    );
  }
}

test("matches independent full rescoring at every prefix of the five examples", () => {
  const cases = [
    { capacity: 1_000_000, tokens: 900, target: "14.5" },
    { capacity: 200_000, tokens: 300, target: "17.5" },
    { capacity: 200_000, tokens: 900, target: "32.5" },
    { capacity: 32_000, tokens: 300, target: "56.9" },
    { freeContext: 60_000, tokens: 900, target: "85" },
  ];

  for (const example of cases) {
    const input = {
      initial: {
        items: [],
        totalContext: example.capacity,
        freeContext: example.freeContext,
      },
      groups: [
        Array.from({ length: 7 }, () => tool(example.tokens)),
        [],
        Array.from({ length: 13 }, () => tool(example.tokens)),
      ],
    };
    const result = calculateLoadScoreSequence(input);
    assertMatchesFullRescoring(input, result);
    assert.equal(result.steps.at(-1).score.display, example.target);
  }
});

test("preserves half-up boundaries and all reached levels", () => {
  const input = {
    initial: { items: [tool(9_780)], totalContext: 100_000 },
    groups: [[tool(16)], Array.from({ length: 100 }, () => tool(900))],
  };
  const result = calculateLoadScoreSequence(input);
  assertMatchesFullRescoring(input, result);
  assert.equal(result.initial.display, "25");
  assert.equal(result.steps[0].score.display, "25.5");
  assert.deepEqual(result.firstReached, {
    warning: 0,
    slowDown: 2,
    strongWarning: 2,
  });
});

test("preserves unknown capacity and free space plus measured residents", () => {
  const unknownInput = {
    initial: { items: [] },
    groups: [[tool(0)], [tool(900)], []],
  };
  const unknown = calculateLoadScoreSequence(unknownInput);
  assertMatchesFullRescoring(unknownInput, unknown);
  assert.equal(unknown.steps.at(-1).score.display, "unknown");

  const resident = tool(900, { loaded: false, resident: true });
  const freeInput = {
    initial: {
      items: [resident, tool(250, { loaded: false })],
      freeContext: 10_000,
    },
    groups: [[tool(500)], [tool(700, { resident: true })]],
  };
  assertMatchesFullRescoring(freeInput, calculateLoadScoreSequence(freeInput));
});

test("keeps retained text, unseen definitions, and fractional inputs on equivalent paths", () => {
  const retained = tool(120, { loaded: false, inContext: true });
  const input = {
    initial: { items: [retained], totalContext: 10_000 },
    groups: [
      [tool(100, { definitionInContext: false })],
      [tool(0.25), tool(50, { definitionInContext: true })],
    ],
  };
  const result = calculateLoadScoreSequence(input);
  assertMatchesFullRescoring(input, result);
  assert.equal(result.steps[0].score.itemCount, 1);
  assert.equal(result.steps[1].score.tokensUsed, 170.25);
});

test("falls back for inherited and non-enumerable presence fields on initial items", () => {
  class InheritedPresenceItem {
    kind = "tool";
    tokens = 100;
    loaded = true;

    get definitionInContext() {
      return false;
    }
  }
  const hiddenPresenceItem = tool(100);
  Object.defineProperty(hiddenPresenceItem, "definitionInContext", {
    value: false,
  });

  for (const item of [new InheritedPresenceItem(), hiddenPresenceItem]) {
    const input = {
      initial: { items: [item], totalContext: 1_000 },
      groups: [[]],
    };
    const result = calculateLoadScoreSequence(input);
    assertMatchesFullRescoring(input, result);
    assert.equal(result.initial.display, "0");
    assert.equal(result.steps[0].score.display, "0");
    assert.equal(result.steps[0].score.itemCount, 0);
  }
});

test("preserves indexed errors for missing group and item slots", () => {
  const missingGroup = [];
  missingGroup.length = 2;
  assert.throws(
    () =>
      calculateLoadScoreSequence({
        initial: { items: [], totalContext: 1_000 },
        groups: missingGroup,
      }),
    /groups\[0\] is missing/,
  );

  const missingItemGroup = [tool(1)];
  missingItemGroup.length = 2;
  assert.throws(
    () =>
      calculateLoadScoreSequence({
        initial: { items: [], totalContext: 1_000 },
        groups: [missingItemGroup],
      }),
    /groups\[0\]\[1\] is missing/,
  );
});

test("whole-token prefix aggregation visits each input item a bounded number of times", () => {
  const length = 2_000;
  let tokenReads = 0;
  const groups = Array.from({ length }, () => [
    {
      kind: "tool",
      loaded: true,
      get tokens() {
        tokenReads += 1;
        return 1;
      },
    },
  ]);
  const result = calculateLoadScoreSequence({
    initial: { items: [], totalContext: 1_000_000 },
    groups,
  });

  assert.equal(result.steps.length, length);
  assert.ok(tokenReads <= length * 2, `read tokens ${tokenReads} times`);
});
