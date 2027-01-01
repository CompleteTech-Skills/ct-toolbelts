import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  applyUsageContext,
  getScoreInput,
  startUsageContext,
} from "../packages/core/src/usage-context-bridge.ts";
import {
  describeScore,
  scoreWarningText,
} from "../packages/picker/src/score-warning.ts";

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

function reading(freeSpace) {
  return {
    phase: "mid-session",
    report: { totalWindow: freeSpace === null ? 25_000 : null, freeSpace },
    userSetting: null,
  };
}

function forecast(tokens, freeSpace, estimated = false) {
  const start = startUsageContext({
    report: { totalWindow: 32_000, freeSpace: null },
    userSetting: null,
  });
  const items = [
    { kind: "skill", name: "guide", tokens: 500, resident: true },
    {
      kind: "tool",
      serverId: "docs",
      name: "lookup",
      tokens: 750,
      resident: false,
    },
    { kind: "skill", name: "index", tokens: tokens - 1_250, resident: false },
  ];
  const usage = estimated
    ? {
        events: items.map(({ tokens, ...item }) => ({
          ...item,
          event: "loaded",
          text: "x".repeat(4 * tokens),
        })),
      }
    : {
        basis: "reported",
        items: items.map((item) => ({ ...item, loaded: true })),
      };
  return applyUsageContext(start, usage, reading(freeSpace));
}

function remeasure(before, freeSpace) {
  // The bridge ignores chat-only readings. A cleared, empty skill carries
  // the fresh measurement without adding a scored item or occupying space.
  const after = applyUsageContext(
    before,
    {
      basis: "reported",
      items: [
        {
          kind: "skill",
          name: "checkpoint",
          loaded: false,
          inContext: false,
          tokens: 0,
          resident: true,
          residentTokens: 0,
        },
      ],
    },
    reading(freeSpace),
  );
  assert.deepEqual(after.context.items, before.context.items);
  return after;
}

function preview(state, tokens, capacity, freeSpace, residents) {
  const { input, ...options } = getScoreInput(state);
  assert.equal(input.freeContext, freeSpace ?? undefined);
  assert.deepEqual(
    input.items
      .filter((item) => item.loaded && item.resident)
      .map((item) => item.residentTokens),
    residents,
  );
  const score = calculateLoadScore(input);
  assert.equal(score.itemCount, 3);
  assert.equal(score.tokensUsed, tokens);
  assert.equal(score.contextCapacity, capacity);
  return { score, options };
}

function checkPresentation({ score, options }, display, band, note = null) {
  const spoken = [display, band.label, band.message, note]
    .filter(Boolean)
    .join(" ");
  const results = [];
  for (const personPresent of [true, false]) {
    const visible = describeScore(score, { ...options, personPresent });
    const confirm =
      band.level === "strong-warning"
        ? personPresent
          ? "click"
          : "waiting"
        : "none";
    assert.deepEqual(visible, { score: display, ...band, note, confirm });
    const text = scoreWarningText(visible);
    assert.equal(text, spoken);
    results.push({ visible, text });
  }
  return results;
}

// Three items at capacity 25,000 score 1.5 + tokens / 100. One extra
// available token puts the very same load just below each half-up tie.
for (const [tokens, below, lowerBand, at, upperBand] of [
  [2_345, "24.9", good, "25", warning],
  [4_845, "49.9", warning, "50", slow],
  [7_345, "74.9", slow, "75", strong],
]) {
  const allResidents = [500, 750, tokens - 1_250];
  for (const [capacity, display, band] of [
    [25_001, below, lowerBand],
    [25_000, at, upperBand],
  ]) {
    test(`measuring forecast items preserves ${display} ${band.label} and its announcement`, () => {
      const initialFree = capacity - 500;
      const freshFree = capacity - tokens;
      const state = forecast(tokens, initialFree);
      const before = preview(state, tokens, capacity, initialFree, [500]);
      const first = checkPresentation(before, display, band);
      const after = preview(
        remeasure(state, freshFree),
        tokens,
        capacity,
        freshFree,
        allResidents,
      );
      assert.deepEqual(after.score, before.score);
      assert.deepEqual(checkPresentation(after, display, band), first);
    });
  }

  test(`losing one token of capacity during remeasurement crosses the half-up boundary at ${at}`, () => {
    const state = forecast(tokens, 24_501);
    const before = preview(state, tokens, 25_001, 24_501, [500]);
    checkPresentation(before, below, lowerBand);
    const freshFree = 25_000 - tokens;
    const after = preview(
      remeasure(state, freshFree),
      tokens,
      25_000,
      freshFree,
      allResidents,
    );
    assert.ok(before.score.rawScore < Number(at) - 0.05);
    assert.ok(Math.abs(after.score.rawScore - (Number(at) - 0.05)) < 1e-12);
    checkPresentation(after, at, upperBand);
  });
}

const itemEstimate = "Estimate: item sizes are estimated.";
for (const [initialFree, residents, initialNote] of [
  [24_500, [500], itemEstimate],
  [
    null,
    [],
    "Estimate: item sizes are estimated and free space is estimated from the reported window.",
  ],
]) {
  const basis =
    initialFree === null ? "a window estimate" : "measured free space";
  test(`remeasuring from ${basis} preserves the item estimate in the strong warning`, () => {
    const state = forecast(7_345, initialFree, true);
    const before = preview(state, 7_345, 25_000, initialFree, residents);
    checkPresentation(before, "75", strong, initialNote);
    const after = preview(
      remeasure(state, 17_655),
      7_345,
      25_000,
      17_655,
      [500, 750, 6_095],
    );
    assert.deepEqual(after.score, before.score);
    // The checkpoint reports no new sizes for the three estimated items.
    assert.equal(after.options.usageBasis, "reported");
    assert.equal(after.options.usageEstimate, true);
    assert.equal(after.options.contextEstimate, false);
    checkPresentation(after, "75", strong, itemEstimate);
  });
}
