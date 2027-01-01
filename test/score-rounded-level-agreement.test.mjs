import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  DEFAULT_SCORE_SETTINGS,
  scoreWithSettings,
} from "../packages/core/src/score-settings.ts";

const loadedTools = (count, tokensEach) =>
  Array.from({ length: count }, () => ({
    kind: "tool",
    tokens: tokensEach,
    loaded: true,
  }));

/**
 * Compute exact half-up rounded tenths using pure BigInt integer arithmetic.
 * All inputs are non-negative integers (tokens, capacity, count, multiplier).
 *
 *   rawScore = (count + multiplier * 100 * tokens / capacity) / 2
 *   tenths   = floor((20 * num + den) / (2 * den))
 */
function exactTenthsFromIntegers(count, tokens, capacity, multiplier) {
  const num =
    BigInt(count) * BigInt(capacity) +
    100n * BigInt(multiplier) * BigInt(tokens);
  const den = 2n * BigInt(capacity);
  const tenths = (20n * num + den) / (2n * den);
  const fractional = tenths % 10n;
  return {
    tenths,
    display: `${tenths / 10n}${fractional ? `.${fractional}` : ""}`,
  };
}

function classifyTenths(tenths, warningTenths, slowDownTenths, strongTenths) {
  if (tenths >= strongTenths) return "strong-warning";
  if (tenths >= slowDownTenths) return "slow-down";
  if (tenths >= warningTenths) return "warning";
  return "good";
}

function settingsToTenths(settings) {
  return {
    warning: BigInt(Math.round(settings.warning * 10)),
    slowDown: BigInt(Math.round(settings.slowDown * 10)),
    strongWarning: BigInt(Math.round(settings.strongWarning * 10)),
  };
}

function assertNumericFieldsMatch(actual, expected, label) {
  assert.equal(actual.itemCount, expected.itemCount, `${label}: itemCount`);
  assert.equal(actual.tokensUsed, expected.tokensUsed, `${label}: tokensUsed`);
  assert.equal(
    actual.contextCapacity,
    expected.contextCapacity,
    `${label}: contextCapacity`,
  );
  assert.equal(
    actual.percentUsed,
    expected.percentUsed,
    `${label}: percentUsed`,
  );
  assert.equal(actual.rawScore, expected.rawScore, `${label}: rawScore`);
  assert.equal(actual.display, expected.display, `${label}: display`);
}

test("five documented examples agree across default and consecutive-tenth limits", () => {
  const anchors = [
    {
      name: "20x900 in 1M total",
      input: { items: loadedTools(20, 900), totalContext: 1_000_000 },
      expectedTokens: 18_000,
      expectedCapacity: 1_000_000,
      expectedRaw: 14.5,
      expectedDisplay: "14.5",
      expectedTenths: 145n,
      defaultLevel: "good",
    },
    {
      name: "20x300 in 200K total",
      input: { items: loadedTools(20, 300), totalContext: 200_000 },
      expectedTokens: 6_000,
      expectedCapacity: 200_000,
      expectedRaw: 17.5,
      expectedDisplay: "17.5",
      expectedTenths: 175n,
      defaultLevel: "good",
    },
    {
      name: "20x900 in 200K total",
      input: { items: loadedTools(20, 900), totalContext: 200_000 },
      expectedTokens: 18_000,
      expectedCapacity: 200_000,
      expectedRaw: 32.5,
      expectedDisplay: "32.5",
      expectedTenths: 325n,
      defaultLevel: "warning",
    },
    {
      name: "20x300 with 32K free (56.875 rounds to 56.9)",
      input: { items: loadedTools(20, 300), freeContext: 32_000 },
      expectedTokens: 6_000,
      expectedCapacity: 32_000,
      expectedRaw: 56.875,
      expectedDisplay: "56.9",
      expectedTenths: 569n,
      defaultLevel: "slow-down",
    },
    {
      name: "20x900 with 60K free",
      input: { items: loadedTools(20, 900), freeContext: 60_000 },
      expectedTokens: 18_000,
      expectedCapacity: 60_000,
      expectedRaw: 85,
      expectedDisplay: "85",
      expectedTenths: 850n,
      defaultLevel: "strong-warning",
    },
  ];

  for (const anchor of anchors) {
    const direct = calculateLoadScore(anchor.input);
    const configuredDefault = scoreWithSettings(
      anchor.input,
      DEFAULT_SCORE_SETTINGS,
    );

    const exact = exactTenthsFromIntegers(
      20,
      anchor.expectedTokens,
      anchor.expectedCapacity,
      5,
    );
    assert.equal(exact.tenths, anchor.expectedTenths, anchor.name);
    assert.equal(exact.display, anchor.expectedDisplay, anchor.name);

    assert.equal(direct.rawScore, anchor.expectedRaw, anchor.name);
    assert.equal(direct.display, anchor.expectedDisplay, anchor.name);
    assert.equal(direct.level, anchor.defaultLevel, anchor.name);
    assert.deepEqual(configuredDefault, direct, anchor.name);

    // Move consecutive-tenth limits around the anchor and prove only level changes.
    const t = Number(anchor.expectedTenths);
    const shiftedWindows = [
      {
        warning: (t + 1) / 10,
        slowDown: (t + 2) / 10,
        strongWarning: (t + 3) / 10,
        expectedLevel: "good",
      },
      {
        warning: t / 10,
        slowDown: (t + 1) / 10,
        strongWarning: (t + 2) / 10,
        expectedLevel: "warning",
      },
      {
        warning: (t - 1) / 10,
        slowDown: t / 10,
        strongWarning: (t + 1) / 10,
        expectedLevel: "slow-down",
      },
      {
        warning: (t - 2) / 10,
        slowDown: (t - 1) / 10,
        strongWarning: t / 10,
        expectedLevel: "strong-warning",
      },
    ];

    for (const window of shiftedWindows) {
      const configured = scoreWithSettings(anchor.input, {
        warning: window.warning,
        slowDown: window.slowDown,
        strongWarning: window.strongWarning,
        multiplier: 5,
      });
      assertNumericFieldsMatch(
        configured,
        direct,
        `${anchor.name} window ${window.warning}/${window.slowDown}/${window.strongWarning}`,
      );
      assert.equal(
        configured.level,
        window.expectedLevel,
        `${anchor.name} window ${window.warning}/${window.slowDown}/${window.strongWarning}`,
      );
    }
  }
});

test("integer-ratio half-up ties around consecutive-tenth limits agree with both paths", () => {
  // With 1 loaded tool, multiplier = 5, and totalContext = 1_000_000:
  //   rawScore = (1 + 500 * tokens / 1_000_000) / 2 = 0.5 + tokens / 4000
  // Exact half-up tie for target tenth T (in tenths, e.g. 569 for 56.9):
  //   rawScore = (2*T - 1) / 20  =>  tokens = 200 * (2*T - 1) - 2000
  // Stepping by -1 token sits strictly below the tie; +1 token sits strictly above.
  const capacity = 1_000_000;
  const multiplier = 5;
  const tieTokensFor = (tenths) => 200 * (2 * tenths - 1) - 2000;

  const limitTrios = [
    { warning: 24.9, slowDown: 25, strongWarning: 25.1 },
    { warning: 49.9, slowDown: 50, strongWarning: 50.1 },
    { warning: 56.8, slowDown: 56.9, strongWarning: 57 },
    { warning: 74.9, slowDown: 75, strongWarning: 75.1 },
    { warning: 84.9, slowDown: 85, strongWarning: 85.1 },
  ];

  for (const trio of limitTrios) {
    const customSettings = { ...trio, multiplier };
    const defaultTenths = settingsToTenths(DEFAULT_SCORE_SETTINGS);
    const customTenths = settingsToTenths(customSettings);
    const seenCustomLevels = new Set();

    for (const boundary of [trio.warning, trio.slowDown, trio.strongWarning]) {
      const targetTenths = Math.round(boundary * 10);
      const tieTokens = tieTokensFor(targetTenths);

      for (const delta of [-1, 0, 1]) {
        const tokens = tieTokens + delta;
        const input = {
          items: [{ kind: "tool", tokens, loaded: true }],
          totalContext: capacity,
        };
        const expected = exactTenthsFromIntegers(
          1,
          tokens,
          capacity,
          multiplier,
        );
        const expectedDisplay =
          delta < 0
            ? `${Math.floor((targetTenths - 1) / 10)}${(targetTenths - 1) % 10 ? `.${(targetTenths - 1) % 10}` : ""}`
            : `${Math.floor(targetTenths / 10)}${targetTenths % 10 ? `.${targetTenths % 10}` : ""}`;
        assert.equal(expected.display, expectedDisplay);

        const direct = calculateLoadScore({ ...input, multiplier });
        const viaDefaults = scoreWithSettings(input, DEFAULT_SCORE_SETTINGS);
        const viaCustom = scoreWithSettings(input, customSettings);

        // Both paths with default settings match exact BigInt rounding and each other.
        assert.equal(direct.display, expected.display);
        assert.equal(
          direct.level,
          classifyTenths(
            expected.tenths,
            defaultTenths.warning,
            defaultTenths.slowDown,
            defaultTenths.strongWarning,
          ),
        );
        assert.deepEqual(viaDefaults, direct);

        // Custom consecutive-tenth limits only move the level.
        assertNumericFieldsMatch(
          viaCustom,
          direct,
          `trio ${trio.warning}/${trio.slowDown}/${trio.strongWarning} target=${targetTenths} delta=${delta}`,
        );
        assert.equal(
          viaCustom.level,
          classifyTenths(
            expected.tenths,
            customTenths.warning,
            customTenths.slowDown,
            customTenths.strongWarning,
          ),
        );
        seenCustomLevels.add(viaCustom.level);
      }
    }

    assert.deepEqual(
      seenCustomLevels,
      new Set(["good", "warning", "slow-down", "strong-warning"]),
    );
  }
});

test("default and custom classifications agree for non-default multipliers across identical item lists", () => {
  // With count = 3, multiplier = 2, totalContext = 100_000:
  //   rawScore = (3 + 200 * tokens / 100_000) / 2 = 1.5 + tokens / 1000
  // Exact half-up tie for target tenth T:
  //   rawScore = (2*T - 1) / 20  =>  tokens = 50 * (2*T - 1) - 1500
  const capacity = 100_000;
  const multiplier = 2;
  const baseItems = [
    { kind: "skill", tokens: 400, loaded: true },
    { kind: "tool", tokens: 600, loaded: true },
  ];
  const baseTokens = 1_000;

  const customSettings = {
    warning: 49.9,
    slowDown: 50,
    strongWarning: 50.1,
    multiplier,
  };
  const defaultWithMultiplier = {
    ...DEFAULT_SCORE_SETTINGS,
    multiplier,
  };
  const defaultTenths = settingsToTenths(defaultWithMultiplier);
  const customTenths = settingsToTenths(customSettings);

  for (const targetTenths of [499, 500, 501]) {
    const tieTotalTokens = 50 * (2 * targetTenths - 1) - 1500;
    for (const delta of [-1, 0, 1]) {
      const thirdToolTokens = tieTotalTokens + delta - baseTokens;
      const items = [
        ...baseItems,
        { kind: "tool", tokens: thirdToolTokens, loaded: true },
      ];
      const input = { items, totalContext: capacity };
      const expected = exactTenthsFromIntegers(
        3,
        tieTotalTokens + delta,
        capacity,
        multiplier,
      );

      const direct = calculateLoadScore({ ...input, multiplier });
      const configuredDefault = scoreWithSettings(input, defaultWithMultiplier);
      const configuredCustom = scoreWithSettings(input, customSettings);

      assert.equal(direct.display, expected.display);
      assert.equal(
        direct.level,
        classifyTenths(
          expected.tenths,
          defaultTenths.warning,
          defaultTenths.slowDown,
          defaultTenths.strongWarning,
        ),
      );
      assert.deepEqual(configuredDefault, direct);
      assertNumericFieldsMatch(configuredCustom, direct, "non-default mult");
      assert.equal(
        configuredCustom.level,
        classifyTenths(
          expected.tenths,
          customTenths.warning,
          customTenths.slowDown,
          customTenths.strongWarning,
        ),
      );
    }
  }
});

test("mixed retained and newly loaded items add measured residents back to free space once", () => {
  // Retained items:
  //   1) unloaded resident skill still in context: 300 tokens (measured 300)
  //   2) loaded resident tool with prior measurement: current 500 tokens, residentTokens 400
  //   3) deferred code-mode tool (excluded from count & tokens): 999 tokens
  // Newly loaded items:
  //   4) loaded skill: 200 tokens
  //   5) loaded tool: variable tokens chosen to hit exact half-up ties around 56.9
  // Measured residents added back to freeContext ONCE: 300 + 400 = 700.
  // Total items counted: 1 (retained skill) + 1 (resident tool) + 1 (new skill) + 1 (new tool) = 4.
  //
  // Choose freeContext = 999_300 so capacity = 999_300 + 700 = 1_000_000.
  // With count = 4, multiplier = 5, capacity = 1_000_000:
  //   rawScore = (4 + 500 * tokens / 1_000_000) / 2 = 2 + tokens / 4000
  // Exact half-up tie for target tenth T:
  //   tokens = 200 * (2*T - 1) - 8000
  const freeContext = 999_300;
  const measuredResidents = 700;
  const expectedCapacity = freeContext + measuredResidents;
  const fixedCountedTokens = 300 + 500 + 200;
  const multiplier = 5;

  const customSettings = {
    warning: 56.8,
    slowDown: 56.9,
    strongWarning: 57,
    multiplier,
  };
  const defaultTenths = settingsToTenths(DEFAULT_SCORE_SETTINGS);
  const customTenths = settingsToTenths(customSettings);

  for (const targetTenths of [568, 569, 570]) {
    const tieTotalTokens = 200 * (2 * targetTenths - 1) - 8000;
    for (const delta of [-1, 0, 1]) {
      const totalTokens = tieTotalTokens + delta;
      const newToolTokens = totalTokens - fixedCountedTokens;
      const input = {
        items: [
          { kind: "skill", tokens: 300, loaded: false, resident: true },
          {
            kind: "tool",
            tokens: 500,
            loaded: true,
            resident: true,
            residentTokens: 400,
          },
          {
            kind: "tool",
            tokens: 999,
            loaded: true,
            definitionInContext: false,
          },
          { kind: "skill", tokens: 200, loaded: true },
          { kind: "tool", tokens: newToolTokens, loaded: true },
        ],
        freeContext,
      };
      const expected = exactTenthsFromIntegers(
        4,
        totalTokens,
        expectedCapacity,
        multiplier,
      );

      const direct = calculateLoadScore(input);
      const viaDefaults = scoreWithSettings(input, DEFAULT_SCORE_SETTINGS);
      const viaCustom = scoreWithSettings(input, customSettings);

      assert.equal(direct.itemCount, 4);
      assert.equal(direct.tokensUsed, totalTokens);
      assert.equal(direct.contextCapacity, expectedCapacity);
      assert.equal(direct.display, expected.display);
      assert.equal(
        direct.level,
        classifyTenths(
          expected.tenths,
          defaultTenths.warning,
          defaultTenths.slowDown,
          defaultTenths.strongWarning,
        ),
      );
      assert.deepEqual(viaDefaults, direct);
      assertNumericFieldsMatch(viaCustom, direct, "mixed residents");
      assert.equal(
        viaCustom.level,
        classifyTenths(
          expected.tenths,
          customTenths.warning,
          customTenths.slowDown,
          customTenths.strongWarning,
        ),
      );
    }
  }

  // Unlisted resident items match listed resident items identically.
  const listed = {
    items: [
      { kind: "skill", tokens: 300, loaded: false, resident: true },
      { kind: "tool", tokens: 400, loaded: false, resident: true },
      { kind: "tool", tokens: 17_300, loaded: true },
    ],
    freeContext: 59_300,
  };
  const unlisted = {
    items: [{ kind: "tool", tokens: 17_300, loaded: true }],
    freeContext: 59_300,
    residentTokens: 700,
    residentCount: 2,
  };
  const custom = {
    warning: 56.8,
    slowDown: 56.9,
    strongWarning: 57,
    multiplier: 5,
  };
  assert.deepEqual(calculateLoadScore(unlisted), calculateLoadScore(listed));
  assert.deepEqual(
    scoreWithSettings(unlisted, custom),
    scoreWithSettings(listed, custom),
  );
});

test("unknown window keeps level null and display unknown across default and custom limits", () => {
  const inputs = [
    {
      name: "no capacity given with mixed items",
      input: {
        items: [
          { kind: "skill", tokens: 300, loaded: false, resident: true },
          { kind: "tool", tokens: 500, loaded: true },
        ],
      },
      expectedCount: 2,
      expectedTokens: 800,
      expectedCapacity: null,
    },
    {
      name: "zero totalContext",
      input: {
        items: loadedTools(2, 400),
        totalContext: 0,
      },
      expectedCount: 2,
      expectedTokens: 800,
      expectedCapacity: 0,
    },
    {
      name: "zero freeContext with no residents",
      input: {
        items: loadedTools(2, 400),
        freeContext: 0,
      },
      expectedCount: 2,
      expectedTokens: 800,
      expectedCapacity: 0,
    },
  ];

  const customSettings = {
    warning: 0.1,
    slowDown: 0.2,
    strongWarning: 0.3,
    multiplier: 5,
  };

  for (const scenario of inputs) {
    const direct = calculateLoadScore(scenario.input);
    const viaDefaults = scoreWithSettings(
      scenario.input,
      DEFAULT_SCORE_SETTINGS,
    );
    const viaCustom = scoreWithSettings(scenario.input, customSettings);

    assert.equal(direct.itemCount, scenario.expectedCount, scenario.name);
    assert.equal(direct.tokensUsed, scenario.expectedTokens, scenario.name);
    assert.equal(
      direct.contextCapacity,
      scenario.expectedCapacity,
      scenario.name,
    );
    assert.equal(direct.percentUsed, null, scenario.name);
    assert.equal(direct.rawScore, null, scenario.name);
    assert.equal(direct.display, "unknown", scenario.name);
    assert.equal(direct.level, null, scenario.name);

    assert.deepEqual(viaDefaults, direct, scenario.name);
    assert.deepEqual(viaCustom, direct, scenario.name);
  }
});
