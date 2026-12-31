import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";

const INITIAL_COUNT = 20;
const INITIAL_TOKENS = 300;
const INITIAL_FREE_CONTEXT = 32_000;

function expectedLedger({ count, tokens, capacity, multiplier = 5 }) {
  const rawScore = (count + multiplier * (tokens / capacity) * 100) / 2;
  const tenths = Math.floor(rawScore * 10 + 0.5);
  const display =
    tenths % 10 === 0
      ? String(tenths / 10)
      : `${Math.floor(tenths / 10)}.${tenths % 10}`;
  return {
    itemCount: count,
    tokensUsed: tokens,
    contextCapacity: capacity,
    percentUsed: (tokens / capacity) * 100,
    display,
    level:
      tenths >= 750
        ? "strong-warning"
        : tenths >= 500
          ? "slow-down"
          : tenths >= 250
            ? "warning"
            : "good",
  };
}

function assertLedger(actual, expected, label) {
  assert.equal(actual.itemCount, expected.itemCount, `${label}: item count`);
  assert.equal(
    actual.tokensUsed,
    expected.tokensUsed,
    `${label}: occupied tokens`,
  );
  assert.equal(
    actual.contextCapacity,
    expected.contextCapacity,
    `${label}: capacity`,
  );
  assert.ok(
    Math.abs(actual.percentUsed - expected.percentUsed) < 1e-12,
    `${label}: percent used`,
  );
  assert.equal(actual.display, expected.display, `${label}: display`);
  assert.equal(actual.level, expected.level, `${label}: level`);
}

function residentTool(name, tokens, residentTokens = tokens, overrides = {}) {
  return {
    kind: "tool",
    name,
    tokens,
    loaded: true,
    resident: true,
    residentTokens,
    ...overrides,
  };
}

test("expanded residents stay explicit across every unchanged-resident partition", () => {
  const initial = calculateLoadScore({
    items: Array.from({ length: INITIAL_COUNT }, (_, index) => ({
      kind: "tool",
      name: `initial-${index}`,
      tokens: INITIAL_TOKENS,
      loaded: true,
    })),
    freeContext: INITIAL_FREE_CONTEXT,
  });
  assertLedger(
    initial,
    expectedLedger({
      count: INITIAL_COUNT,
      tokens: INITIAL_COUNT * INITIAL_TOKENS,
      capacity: INITIAL_FREE_CONTEXT,
    }),
    "initial measurement",
  );
  assert.equal(initial.display, "56.9");

  // Three residents are represented explicitly because two expanded and one
  // was released. The other 17 have identical measured and current sizes.
  const unchangedCount = INITIAL_COUNT - 3;
  const explicitChanged = [
    residentTool("expanded-a", 900, INITIAL_TOKENS),
    residentTool("expanded-b", 650, INITIAL_TOKENS),
    residentTool("released", INITIAL_TOKENS, INITIAL_TOKENS, {
      inContext: false,
      loaded: false,
    }),
  ];
  const freshTool = {
    kind: "tool",
    name: "fresh-tool",
    tokens: 475,
    loaded: true,
  };
  const currentCount = unchangedCount + 2 + 1;
  const currentTokens = unchangedCount * INITIAL_TOKENS + 900 + 650 + 475;
  const measuredResidentTokens = INITIAL_COUNT * INITIAL_TOKENS;

  // Since unchanged residents are interchangeable in the public contract,
  // each possible number explicitly listed covers one distinct partition.
  for (let listedCount = 0; listedCount <= unchangedCount; listedCount += 1) {
    const omittedCount = unchangedCount - listedCount;
    const listedUnchanged = Array.from({ length: listedCount }, (_, index) =>
      residentTool(`listed-${listedCount}-${index}`, INITIAL_TOKENS),
    );
    const input = {
      items: [...listedUnchanged, ...explicitChanged, freshTool],
      freeContext: INITIAL_FREE_CONTEXT,
      residentCount: omittedCount,
      residentTokens: omittedCount * INITIAL_TOKENS,
    };
    const actual = calculateLoadScore(input);
    assertLedger(
      actual,
      expectedLedger({
        count: currentCount,
        tokens: currentTokens,
        capacity: INITIAL_FREE_CONTEXT + measuredResidentTokens,
      }),
      `old measurement, ${listedCount} unchanged residents listed`,
    );
  }

  // A fresh measurement sees the current sizes of the 19 remaining items.
  // Repartition the unchanged residents again while recording the changed
  // residents at their new measured sizes.
  const freshFreeContext = 29_500;
  const currentResidents = [
    ...Array.from({ length: unchangedCount }, (_, index) =>
      residentTool(`remeasured-${index}`, INITIAL_TOKENS),
    ),
    residentTool("remeasured-expanded-a", 900),
    residentTool("remeasured-expanded-b", 650),
    residentTool("remeasured-fresh", 475),
  ];
  const freshMeasuredCapacity = freshFreeContext + currentTokens;
  for (let listedCount = 0; listedCount <= unchangedCount; listedCount += 1) {
    const omittedCount = unchangedCount - listedCount;
    const items = [
      ...currentResidents.slice(0, listedCount),
      ...currentResidents.slice(unchangedCount),
    ];
    const actual = calculateLoadScore({
      items,
      freeContext: freshFreeContext,
      residentCount: omittedCount,
      residentTokens: omittedCount * INITIAL_TOKENS,
    });
    assertLedger(
      actual,
      expectedLedger({
        count: currentCount,
        tokens: currentTokens,
        capacity: freshMeasuredCapacity,
      }),
      `fresh measurement, ${listedCount} unchanged residents listed`,
    );
  }
});

test("equal current tokens preserve different original measured amounts", () => {
  const smallerMeasurement = calculateLoadScore({
    items: [residentTool("same-current-size", 900, 300)],
    freeContext: 10_000,
  });
  const largerMeasurement = calculateLoadScore({
    items: [residentTool("same-current-size", 900, 700)],
    freeContext: 10_000,
  });

  assert.equal(smallerMeasurement.tokensUsed, largerMeasurement.tokensUsed);
  assert.equal(smallerMeasurement.itemCount, largerMeasurement.itemCount);
  assert.equal(smallerMeasurement.contextCapacity, 10_300);
  assert.equal(largerMeasurement.contextCapacity, 10_700);
  assert.notEqual(smallerMeasurement.display, largerMeasurement.display);
  assertLedger(
    smallerMeasurement,
    expectedLedger({ count: 1, tokens: 900, capacity: 10_300 }),
    "300 measured tokens",
  );
  assertLedger(
    largerMeasurement,
    expectedLedger({ count: 1, tokens: 900, capacity: 10_700 }),
    "700 measured tokens",
  );
});
