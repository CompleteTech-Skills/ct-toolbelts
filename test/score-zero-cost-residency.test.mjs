import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";

const loadedTools = (count, tokens) =>
  Array.from({ length: count }, () => ({
    kind: "tool",
    tokens,
    loaded: true,
  }));

test("documented five examples serve as baseline controls", () => {
  const examples = [
    {
      input: { items: loadedTools(20, 900), totalContext: 1_000_000 },
      expected: {
        itemCount: 20,
        tokensUsed: 18_000,
        contextCapacity: 1_000_000,
        percentUsed: (18_000 / 1_000_000) * 100,
        rawScore: 14.5,
        display: "14.5",
        level: "good",
      },
    },
    {
      input: { items: loadedTools(20, 300), totalContext: 200_000 },
      expected: {
        itemCount: 20,
        tokensUsed: 6_000,
        contextCapacity: 200_000,
        percentUsed: 3,
        rawScore: 17.5,
        display: "17.5",
        level: "good",
      },
    },
    {
      input: { items: loadedTools(20, 900), totalContext: 200_000 },
      expected: {
        itemCount: 20,
        tokensUsed: 18_000,
        contextCapacity: 200_000,
        percentUsed: 9,
        rawScore: 32.5,
        display: "32.5",
        level: "warning",
      },
    },
    {
      input: { items: loadedTools(20, 300), freeContext: 32_000 },
      expected: {
        itemCount: 20,
        tokensUsed: 6_000,
        contextCapacity: 32_000,
        percentUsed: 18.75,
        rawScore: 56.875,
        display: "56.9",
        level: "slow-down",
      },
    },
    {
      input: { items: loadedTools(20, 900), freeContext: 60_000 },
      expected: {
        itemCount: 20,
        tokensUsed: 18_000,
        contextCapacity: 60_000,
        percentUsed: 30,
        rawScore: 85,
        display: "85",
        level: "strong-warning",
      },
    },
  ];

  for (const { input, expected } of examples) {
    assert.deepEqual(calculateLoadScore(input), expected);
  }
});

test("zero-token skills, visible tools, unseen definitions, and retained text vary independently", () => {
  const base = { kind: "tool", tokens: 500, loaded: true };
  const freeContext = 10_000;

  const cases = [
    {
      name: "loaded zero-token skill counts as one item",
      item: { kind: "skill", tokens: 0, loaded: true },
      itemCount: 2,
      rawScore: 13.5,
      display: "13.5",
    },
    {
      name: "unloaded zero-token skill is absent",
      item: { kind: "skill", tokens: 0, loaded: false },
      itemCount: 1,
      rawScore: 13,
      display: "13",
    },
    {
      name: "loaded zero-token skill explicitly marked out of context is absent",
      item: { kind: "skill", tokens: 0, loaded: true, inContext: false },
      itemCount: 1,
      rawScore: 13,
      display: "13",
    },
    {
      name: "loaded zero-token visible tool counts as one item",
      item: {
        kind: "tool",
        tokens: 0,
        loaded: true,
        definitionInContext: true,
      },
      itemCount: 2,
      rawScore: 13.5,
      display: "13.5",
    },
    {
      name: "unloaded zero-token tool with definition marker only is absent",
      item: {
        kind: "tool",
        tokens: 0,
        loaded: false,
        definitionInContext: true,
      },
      itemCount: 1,
      rawScore: 13,
      display: "13",
    },
    {
      name: "loaded zero-token tool with unseen definition is absent",
      item: {
        kind: "tool",
        tokens: 0,
        loaded: true,
        definitionInContext: false,
      },
      itemCount: 1,
      rawScore: 13,
      display: "13",
    },
    {
      name: "resident zero-token tool with unseen definition is absent",
      item: {
        kind: "tool",
        tokens: 0,
        loaded: true,
        resident: true,
        definitionInContext: false,
      },
      itemCount: 1,
      rawScore: 13,
      display: "13",
    },
    {
      name: "unloaded zero-token skill retained in context counts as one item",
      item: { kind: "skill", tokens: 0, loaded: false, inContext: true },
      itemCount: 2,
      rawScore: 13.5,
      display: "13.5",
    },
    {
      name: "unloaded zero-token tool retained in context counts as one item",
      item: { kind: "tool", tokens: 0, loaded: false, inContext: true },
      itemCount: 2,
      rawScore: 13.5,
      display: "13.5",
    },
    {
      name: "unloaded zero-token resident skill counts as one item",
      item: { kind: "skill", tokens: 0, loaded: false, resident: true },
      itemCount: 2,
      rawScore: 13.5,
      display: "13.5",
    },
  ];

  for (const scenario of cases) {
    assert.deepEqual(
      calculateLoadScore({
        items: [base, scenario.item],
        freeContext,
      }),
      {
        itemCount: scenario.itemCount,
        tokensUsed: 500,
        contextCapacity: 10_000,
        percentUsed: 5,
        rawScore: scenario.rawScore,
        display: scenario.display,
        level: "good",
      },
      scenario.name,
    );
  }
});

test("previously measured item falling to zero stays counted and restores measured resident space", () => {
  const shrunk = calculateLoadScore({
    items: [
      {
        kind: "tool",
        tokens: 0,
        loaded: true,
        resident: true,
        residentTokens: 400,
      },
      { kind: "skill", tokens: 600, loaded: true },
    ],
    freeContext: 1_600,
  });

  assert.deepEqual(shrunk, {
    itemCount: 2,
    tokensUsed: 600,
    contextCapacity: 2_000,
    percentUsed: 30,
    rawScore: 76,
    display: "76",
    level: "strong-warning",
  });

  const withoutSnapshot = calculateLoadScore({
    items: [
      { kind: "tool", tokens: 0, loaded: true, resident: true },
      { kind: "skill", tokens: 600, loaded: true },
    ],
    freeContext: 1_600,
  });

  assert.deepEqual(withoutSnapshot, {
    itemCount: 2,
    tokensUsed: 600,
    contextCapacity: 1_600,
    percentUsed: 37.5,
    rawScore: 94.75,
    display: "94.8",
    level: "strong-warning",
  });
});

test("previously measured item leaving context drops from count while restoring measured resident space", () => {
  const leftWithSnapshot = calculateLoadScore({
    items: [
      {
        kind: "tool",
        tokens: 0,
        loaded: false,
        resident: true,
        inContext: false,
        residentTokens: 400,
      },
      { kind: "skill", tokens: 600, loaded: true },
    ],
    freeContext: 1_600,
  });

  assert.deepEqual(leftWithSnapshot, {
    itemCount: 1,
    tokensUsed: 600,
    contextCapacity: 2_000,
    percentUsed: 30,
    rawScore: 75.5,
    display: "75.5",
    level: "strong-warning",
  });

  const unseenWithSnapshot = calculateLoadScore({
    items: [
      {
        kind: "tool",
        tokens: 0,
        loaded: true,
        resident: true,
        definitionInContext: false,
        residentTokens: 400,
      },
      { kind: "skill", tokens: 600, loaded: true },
    ],
    freeContext: 1_600,
  });

  assert.deepEqual(unseenWithSnapshot, {
    itemCount: 1,
    tokensUsed: 600,
    contextCapacity: 2_000,
    percentUsed: 30,
    rawScore: 75.5,
    display: "75.5",
    level: "strong-warning",
  });

  const leftWithoutSnapshot = calculateLoadScore({
    items: [
      {
        kind: "tool",
        tokens: 400,
        loaded: false,
        resident: true,
        inContext: false,
      },
      { kind: "skill", tokens: 600, loaded: true },
    ],
    freeContext: 1_600,
  });

  assert.deepEqual(leftWithoutSnapshot, {
    itemCount: 1,
    tokensUsed: 600,
    contextCapacity: 1_600,
    percentUsed: 37.5,
    rawScore: 94.25,
    display: "94.3",
    level: "strong-warning",
  });
});

test("combined zero-token items and retained residents preserve exact counts, tokens, and half-up display", () => {
  const result = calculateLoadScore({
    items: [
      { kind: "skill", tokens: 0, loaded: true },
      { kind: "tool", tokens: 0, loaded: true, definitionInContext: true },
      { kind: "tool", tokens: 900, loaded: true, definitionInContext: false },
      { kind: "skill", tokens: 0, loaded: false, inContext: true },
      { kind: "skill", tokens: 500, loaded: false, inContext: false },
      {
        kind: "tool",
        tokens: 200,
        loaded: false,
        resident: true,
        inContext: true,
        residentTokens: 300,
      },
      {
        kind: "skill",
        tokens: 0,
        loaded: false,
        resident: true,
        inContext: false,
        residentTokens: 200,
      },
    ],
    freeContext: 1_500,
  });

  // Present: zero-token skill, visible zero-token tool, retained zero-token skill,
  // and resident tool with 200 current tokens (4 items, 200 tokens used).
  // Capacity restores 300 + 200 = 500 resident tokens onto 1_500 free space.
  // rawScore = (4 + 5 * (200 / 2_000) * 100) / 2 = (4 + 50) / 2 = 27.
  assert.deepEqual(result, {
    itemCount: 4,
    tokensUsed: 200,
    contextCapacity: 2_000,
    percentUsed: 10,
    rawScore: 27,
    display: "27",
    level: "warning",
  });

  const roundedUp = calculateLoadScore({
    items: [
      { kind: "skill", tokens: 0, loaded: true },
      {
        kind: "tool",
        tokens: 200,
        loaded: false,
        resident: true,
        inContext: true,
        residentTokens: 300,
      },
    ],
    freeContext: 1_300,
  });

  // capacity = 1_300 + 300 = 1_600, percentUsed = 12.5
  // rawScore = (2 + 5 * 12.5) / 2 = 64.5 / 2 = 32.25 -> "32.3"
  assert.deepEqual(roundedUp, {
    itemCount: 2,
    tokensUsed: 200,
    contextCapacity: 1_600,
    percentUsed: 12.5,
    rawScore: 32.25,
    display: "32.3",
    level: "warning",
  });
});

test("a single zero-token item adds half a point and crosses warning thresholds", () => {
  const thresholds = [
    {
      tokens: 960,
      before: { rawScore: 24.5, display: "24.5", level: "good" },
      after: { rawScore: 25, display: "25", level: "warning" },
    },
    {
      tokens: 1_960,
      before: { rawScore: 49.5, display: "49.5", level: "warning" },
      after: { rawScore: 50, display: "50", level: "slow-down" },
    },
    {
      tokens: 2_960,
      before: { rawScore: 74.5, display: "74.5", level: "slow-down" },
      after: { rawScore: 75, display: "75", level: "strong-warning" },
    },
  ];

  for (const { tokens, before, after } of thresholds) {
    const baseItem = { kind: "tool", tokens, loaded: true };
    const withoutZeroTokenItem = calculateLoadScore({
      items: [baseItem, { kind: "skill", tokens: 0, loaded: false }],
      totalContext: 10_000,
    });
    assert.deepEqual(withoutZeroTokenItem, {
      itemCount: 1,
      tokensUsed: tokens,
      contextCapacity: 10_000,
      percentUsed: (tokens / 10_000) * 100,
      ...before,
    });

    const withZeroTokenItem = calculateLoadScore({
      items: [baseItem, { kind: "skill", tokens: 0, loaded: true }],
      totalContext: 10_000,
    });
    assert.deepEqual(withZeroTokenItem, {
      itemCount: 2,
      tokensUsed: tokens,
      contextCapacity: 10_000,
      percentUsed: (tokens / 10_000) * 100,
      ...after,
    });
  }
});

test("zero free space scores when measured residents restore positive capacity", () => {
  const shrunkPresent = calculateLoadScore({
    items: [
      {
        kind: "skill",
        tokens: 0,
        loaded: true,
        resident: true,
        residentTokens: 500,
      },
    ],
    freeContext: 0,
  });

  assert.deepEqual(shrunkPresent, {
    itemCount: 1,
    tokensUsed: 0,
    contextCapacity: 500,
    percentUsed: 0,
    rawScore: 0.5,
    display: "0.5",
    level: "good",
  });

  const leftContext = calculateLoadScore({
    items: [
      {
        kind: "tool",
        tokens: 0,
        loaded: false,
        resident: true,
        inContext: false,
        residentTokens: 500,
      },
    ],
    freeContext: 0,
  });

  assert.deepEqual(leftContext, {
    itemCount: 0,
    tokensUsed: 0,
    contextCapacity: 500,
    percentUsed: 0,
    rawScore: 0,
    display: "0",
    level: "good",
  });

  const reducedCurrent = calculateLoadScore({
    items: [
      {
        kind: "tool",
        tokens: 250,
        loaded: true,
        resident: true,
        residentTokens: 500,
      },
    ],
    freeContext: 0,
  });

  assert.deepEqual(reducedCurrent, {
    itemCount: 1,
    tokensUsed: 250,
    contextCapacity: 500,
    percentUsed: 50,
    rawScore: 125.5,
    display: "125.5",
    level: "strong-warning",
  });

  const zeroMeasuredCapacity = calculateLoadScore({
    items: [{ kind: "skill", tokens: 0, loaded: true, resident: true }],
    freeContext: 0,
  });

  assert.deepEqual(zeroMeasuredCapacity, {
    itemCount: 1,
    tokensUsed: 0,
    contextCapacity: 0,
    percentUsed: null,
    rawScore: null,
    display: "unknown",
    level: null,
  });
});

test("unknown capacity still distinguishes zero-token present items from absent items", () => {
  const result = calculateLoadScore({
    items: [
      { kind: "skill", tokens: 0, loaded: true },
      { kind: "tool", tokens: 0, loaded: true, definitionInContext: true },
      { kind: "tool", tokens: 0, loaded: true, definitionInContext: false },
      { kind: "skill", tokens: 0, loaded: false, inContext: true },
      { kind: "skill", tokens: 0, loaded: false, inContext: false },
      {
        kind: "tool",
        tokens: 0,
        loaded: true,
        resident: true,
        residentTokens: 400,
      },
      {
        kind: "tool",
        tokens: 0,
        loaded: false,
        resident: true,
        inContext: false,
        residentTokens: 400,
      },
    ],
  });

  assert.deepEqual(result, {
    itemCount: 4,
    tokensUsed: 0,
    contextCapacity: null,
    percentUsed: null,
    rawScore: null,
    display: "unknown",
    level: null,
  });
});

test("multiplier remains configurable for resident restoration and half-up rounding", () => {
  const input = {
    items: [
      {
        kind: "tool",
        tokens: 0,
        loaded: true,
        resident: true,
        residentTokens: 500,
      },
      { kind: "skill", tokens: 250, loaded: true },
      { kind: "tool", tokens: 900, loaded: true, definitionInContext: false },
    ],
    freeContext: 1_500,
  };

  assert.deepEqual(calculateLoadScore({ ...input, multiplier: 0 }), {
    itemCount: 2,
    tokensUsed: 250,
    contextCapacity: 2_000,
    percentUsed: 12.5,
    rawScore: 1,
    display: "1",
    level: "good",
  });

  assert.deepEqual(calculateLoadScore({ ...input, multiplier: 2 }), {
    itemCount: 2,
    tokensUsed: 250,
    contextCapacity: 2_000,
    percentUsed: 12.5,
    rawScore: 13.5,
    display: "13.5",
    level: "good",
  });

  assert.deepEqual(calculateLoadScore({ ...input, multiplier: 4 }), {
    itemCount: 2,
    tokensUsed: 250,
    contextCapacity: 2_000,
    percentUsed: 12.5,
    rawScore: 26,
    display: "26",
    level: "warning",
  });

  assert.deepEqual(calculateLoadScore({ ...input, multiplier: 3 }), {
    itemCount: 2,
    tokensUsed: 250,
    contextCapacity: 2_000,
    percentUsed: 12.5,
    rawScore: 19.75,
    display: "19.8",
    level: "good",
  });
});
