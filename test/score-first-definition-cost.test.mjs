import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateFirstDefinitionCost } from "../packages/core/src/score-first-definition-cost.ts";

const hiddenTool = (tokens = 0, extra = {}) => ({
  kind: "tool",
  tokens,
  loaded: true,
  definitionInContext: false,
  ...extra,
});

const visibleTool = (tokens, extra = {}) => ({
  kind: "tool",
  tokens,
  loaded: true,
  definitionInContext: true,
  ...extra,
});

test("first disclosure of a hidden tool adds one item and its visible tokens", () => {
  const input = {
    items: [visibleTool(500), hiddenTool(900)],
    totalContext: 10_000,
    multiplier: 5,
  };
  const snapshotCopy = structuredClone(input);

  const result = calculateFirstDefinitionCost(input, 1, 900);

  assert.deepEqual(input, snapshotCopy);
  assert.equal(result.firstDisclosure, true);
  assert.equal(result.itemCountDelta, 1);
  assert.equal(result.tokenDelta, 900);
  assert.deepEqual(result.before, calculateLoadScore(input));
  assert.deepEqual(
    result.after,
    calculateLoadScore({
      ...input,
      items: [visibleTool(500), visibleTool(900)],
    }),
  );
  assert.equal(result.countChange.name, "item-count");
  assert.equal(result.countChange.delta, 1);
  assert.equal(result.countChange.scoreDelta, 0.5);
  assert.equal(result.tokenChange.name, "tokens");
  assert.equal(result.tokenChange.delta, 900);
  assert.ok(Math.abs(result.tokenChange.scoreDelta - 22.5) < 1e-12);
  assert.ok(Math.abs(result.rawScoreDelta - 23) < 1e-12);
  assert.deepEqual(result.crossedLevels, ["warning"]);
});

test("repeat disclosure leaves count, tokens, and score unchanged", () => {
  const input = {
    items: [visibleTool(900), visibleTool(300)],
    totalContext: 20_000,
    multiplier: 5,
  };

  const result = calculateFirstDefinitionCost(input, 1, 300);

  assert.equal(result.firstDisclosure, false);
  assert.equal(result.itemCountDelta, 0);
  assert.equal(result.tokenDelta, 0);
  assert.equal(result.rawScoreDelta, 0);
  assert.equal(result.countChange.scoreDelta, 0);
  assert.equal(result.tokenChange.scoreDelta, 0);
  assert.deepEqual(result.before, result.after);
  assert.deepEqual(result.crossedLevels, []);
});

test("larger replacement adds only the token delta without adding another item", () => {
  const input = {
    items: [visibleTool(300)],
    totalContext: 10_000,
    multiplier: 5,
  };

  const result = calculateFirstDefinitionCost(input, 0, 900);

  assert.equal(result.firstDisclosure, false);
  assert.equal(result.itemCountDelta, 0);
  assert.equal(result.tokenDelta, 600);
  assert.equal(result.countChange.scoreDelta, 0);
  assert.equal(result.tokenChange.scoreDelta, 15);
  assert.equal(result.rawScoreDelta, 15);
  assert.equal(result.before.display, "8");
  assert.equal(result.after.display, "23");
});

test("keeps original freeContext measurement and resident contributions fixed", () => {
  // Hidden resident tool without explicit residentTokens was not part of measured capacity.
  const hiddenResident = {
    items: [hiddenTool(400, { loaded: false, resident: true })],
    freeContext: 9_600,
    multiplier: 5,
  };
  const disclosed = calculateFirstDefinitionCost(hiddenResident, 0, 400);
  assert.equal(disclosed.before.contextCapacity, 9_600);
  assert.equal(disclosed.after.contextCapacity, 9_600);
  assert.equal(disclosed.firstDisclosure, true);
  assert.equal(disclosed.itemCountDelta, 1);
  assert.equal(disclosed.tokenDelta, 400);

  // Visible resident tool without explicit residentTokens keeps its original measured tokens.
  const visibleResident = {
    items: [visibleTool(200, { loaded: false, resident: true })],
    freeContext: 9_800,
    multiplier: 5,
  };
  const resized = calculateFirstDefinitionCost(visibleResident, 0, 500);
  assert.equal(resized.before.contextCapacity, 10_000);
  assert.equal(resized.after.contextCapacity, 10_000);
  assert.equal(resized.firstDisclosure, false);
  assert.equal(resized.itemCountDelta, 0);
  assert.equal(resized.tokenDelta, 300);

  // Explicit residentTokens stays unchanged.
  const explicitResident = {
    items: [
      visibleTool(200, {
        loaded: false,
        resident: true,
        residentTokens: 150,
      }),
    ],
    freeContext: 9_850,
    multiplier: 5,
  };
  const replaced = calculateFirstDefinitionCost(explicitResident, 0, 600);
  assert.equal(replaced.before.contextCapacity, 10_000);
  assert.equal(replaced.after.contextCapacity, 10_000);
  assert.equal(replaced.tokenDelta, 400);
});

test("handles retained text after unload for both hidden and visible tools", () => {
  const retainedHidden = {
    items: [
      {
        kind: "tool",
        tokens: 200,
        loaded: false,
        inContext: true,
        definitionInContext: false,
      },
    ],
    totalContext: 10_000,
    multiplier: 5,
  };
  const shown = calculateFirstDefinitionCost(retainedHidden, 0, 500);
  assert.equal(shown.firstDisclosure, true);
  assert.equal(shown.before.itemCount, 0);
  assert.equal(shown.after.itemCount, 1);
  assert.equal(shown.itemCountDelta, 1);
  assert.equal(shown.tokenDelta, 500);

  const retainedVisible = {
    items: [
      {
        kind: "tool",
        tokens: 200,
        loaded: false,
        inContext: true,
        definitionInContext: true,
      },
    ],
    totalContext: 10_000,
    multiplier: 5,
  };
  const replaced = calculateFirstDefinitionCost(retainedVisible, 0, 500);
  assert.equal(replaced.firstDisclosure, false);
  assert.equal(replaced.itemCountDelta, 0);
  assert.equal(replaced.tokenDelta, 300);
});

test("handles unknown context capacity cleanly", () => {
  const input = {
    items: [hiddenTool(0)],
  };
  const result = calculateFirstDefinitionCost(input, 0, 450);
  assert.equal(result.firstDisclosure, true);
  assert.equal(result.itemCountDelta, 1);
  assert.equal(result.tokenDelta, 450);
  assert.equal(result.before.display, "unknown");
  assert.equal(result.after.display, "unknown");
  assert.equal(result.rawScoreDelta, null);
  assert.equal(result.countChange.scoreDelta, null);
  assert.equal(result.tokenChange.scoreDelta, null);
  assert.deepEqual(result.crossedLevels, []);
});

test("handles zero multiplier with count-only score increase", () => {
  const input = {
    items: [hiddenTool(0)],
    totalContext: 10_000,
    multiplier: 0,
  };
  const result = calculateFirstDefinitionCost(input, 0, 5_000);
  assert.equal(result.firstDisclosure, true);
  assert.equal(result.itemCountDelta, 1);
  assert.equal(result.tokenDelta, 5_000);
  assert.equal(result.countChange.scoreDelta, 0.5);
  assert.equal(result.tokenChange.scoreDelta, 0);
  assert.equal(result.rawScoreDelta, 0.5);
  assert.equal(result.after.display, "0.5");
});

test("detects half-up rounding threshold crossings", () => {
  // Warning threshold: 24.95 rounds half up to 25.
  // With count = 1, totalContext = 1000, multiplier = 5:
  //   score = (1 + 5 * (t / 1000) * 100) / 2 = 0.5 + 0.25 * t
  //   t = 97.8 -> raw = 24.95 -> display = "25" (warning)
  //   t = 97.7 -> raw = 24.925 -> display = "24.9" (good)
  const crossWarning = calculateFirstDefinitionCost(
    {
      items: [hiddenTool(0)],
      totalContext: 1_000,
      multiplier: 5,
    },
    0,
    97.8,
  );
  assert.equal(crossWarning.before.display, "0");
  assert.equal(crossWarning.after.rawScore, 24.95);
  assert.equal(crossWarning.after.display, "25");
  assert.equal(crossWarning.after.level, "warning");
  assert.deepEqual(crossWarning.crossedLevels, ["warning"]);

  // Just below half-up tie stays good.
  const belowWarning = calculateFirstDefinitionCost(
    {
      items: [hiddenTool(0)],
      totalContext: 1_000,
      multiplier: 5,
    },
    0,
    97.7,
  );
  assert.equal(belowWarning.after.display, "24.9");
  assert.equal(belowWarning.after.level, "good");
  assert.deepEqual(belowWarning.crossedLevels, []);

  // Slow-down threshold: 49.95 rounds half up to 50.
  const crossSlowDown = calculateFirstDefinitionCost(
    {
      items: [visibleTool(197.7)],
      totalContext: 1_000,
      multiplier: 5,
    },
    0,
    197.8,
  );
  assert.equal(crossSlowDown.before.display, "49.9");
  assert.equal(crossSlowDown.before.level, "warning");
  assert.equal(crossSlowDown.after.display, "50");
  assert.equal(crossSlowDown.after.level, "slow-down");
  assert.deepEqual(crossSlowDown.crossedLevels, ["slow-down"]);

  // Strong-warning threshold: 74.95 rounds half up to 75.
  const crossStrong = calculateFirstDefinitionCost(
    {
      items: [visibleTool(297.7)],
      totalContext: 1_000,
      multiplier: 5,
    },
    0,
    297.8,
  );
  assert.equal(crossStrong.before.display, "74.9");
  assert.equal(crossStrong.before.level, "slow-down");
  assert.equal(crossStrong.after.display, "75");
  assert.equal(crossStrong.after.level, "strong-warning");
  assert.deepEqual(crossStrong.crossedLevels, ["strong-warning"]);
});

test("uses exact decimal arithmetic for tokenDelta", () => {
  const result = calculateFirstDefinitionCost(
    {
      items: [visibleTool(0.1)],
      totalContext: 10,
      multiplier: 1,
    },
    0,
    0.3,
  );
  assert.equal(result.tokenDelta, 0.2);
});

test("keeps a small token change when other items make the total imprecise", () => {
  const result = calculateFirstDefinitionCost(
    {
      items: [{ kind: "skill", tokens: 1e16, loaded: true }, hiddenTool(0)],
      totalContext: 2e16,
      multiplier: 1,
    },
    1,
    1,
  );

  assert.equal(result.before.tokensUsed, 1e16);
  assert.equal(result.after.tokensUsed, 1e16);
  assert.equal(result.tokenDelta, 1);
});

test("verifies the five documented examples by revealing tools in succession", () => {
  const cases = [
    [20, 900, { totalContext: 1_000_000 }, 14.5, "14.5"],
    [20, 300, { totalContext: 200_000 }, 17.5, "17.5"],
    [20, 900, { totalContext: 200_000 }, 32.5, "32.5"],
    [20, 300, { freeContext: 32_000 }, 56.875, "56.9"],
    [20, 900, { freeContext: 60_000 }, 85, "85"],
  ];

  for (const [
    count,
    tokensEach,
    context,
    expectedRaw,
    expectedDisplay,
  ] of cases) {
    let items = Array.from({ length: count }, () => hiddenTool(0));
    let last;
    for (let i = 0; i < count; i += 1) {
      const step = calculateFirstDefinitionCost(
        { items, ...context },
        i,
        tokensEach,
      );
      assert.equal(step.firstDisclosure, true);
      assert.equal(step.itemCountDelta, 1);
      assert.equal(step.tokenDelta, tokensEach);
      assert.ok(Math.abs(step.countChange.scoreDelta - 0.5) < 1e-12);
      assert.equal(step.countChange.fromScore, step.before.rawScore);
      assert.equal(step.tokenChange.fromScore, step.countChange.toScore);
      assert.equal(step.tokenChange.toScore, step.after.rawScore);
      items = items.map((item, idx) =>
        idx === i ? visibleTool(tokensEach) : item,
      );
      last = step;
    }
    assert.equal(last.after.rawScore, expectedRaw);
    assert.equal(last.after.display, expectedDisplay);
  }
});

test("rejects unrelated targets and invalid inputs", () => {
  const base = {
    items: [
      { kind: "skill", tokens: 200, loaded: true },
      { kind: "tool", tokens: 300, loaded: false },
      {
        kind: "tool",
        tokens: 300,
        loaded: true,
        inContext: false,
        definitionInContext: false,
      },
      hiddenTool(0),
    ],
    totalContext: 10_000,
  };

  // Skill target
  assert.throws(() => calculateFirstDefinitionCost(base, 0, 200), RangeError);
  // Unloaded, non-resident, non-retained tool
  assert.throws(() => calculateFirstDefinitionCost(base, 1, 300), RangeError);
  // Explicitly excluded from context
  assert.throws(() => calculateFirstDefinitionCost(base, 2, 300), RangeError);
  // Out-of-range and non-integer indices
  assert.throws(() => calculateFirstDefinitionCost(base, -1, 100), RangeError);
  assert.throws(() => calculateFirstDefinitionCost(base, 4, 100), RangeError);
  assert.throws(() => calculateFirstDefinitionCost(base, 3.5, 100), RangeError);
  // Invalid visibleTokens
  assert.throws(() => calculateFirstDefinitionCost(base, 3, -1), RangeError);
  assert.throws(() => calculateFirstDefinitionCost(base, 3, NaN), RangeError);
  assert.throws(
    () => calculateFirstDefinitionCost(base, 3, Infinity),
    RangeError,
  );
});
