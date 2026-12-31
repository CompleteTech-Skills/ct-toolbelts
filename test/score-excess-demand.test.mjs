import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";

const loadedTools = (count, tokensEach) =>
  Array.from({ length: count }, () => ({
    kind: "tool",
    tokens: tokensEach,
    loaded: true,
  }));

test("anchors arithmetic to the five documented examples", () => {
  const examples = [
    {
      name: "20 tools of 900 tokens in 1M at start",
      input: { items: loadedTools(20, 900), totalContext: 1_000_000 },
      expected: {
        itemCount: 20,
        tokensUsed: 18_000,
        contextCapacity: 1_000_000,
        percentUsed: 1.8,
        rawScore: 14.5,
        display: "14.5",
        level: "good",
      },
    },
    {
      name: "20 tools of 300 tokens in 200K at start",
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
      name: "20 tools of 900 tokens in 200K at start",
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
      name: "20 tools of 300 tokens with 32K free later",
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
      name: "20 tools of 900 tokens with 60K free later",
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

  for (const { name, input, expected } of examples) {
    const actual = calculateLoadScore(input);
    assert.equal(actual.itemCount, expected.itemCount, name);
    assert.equal(actual.tokensUsed, expected.tokensUsed, name);
    assert.equal(actual.contextCapacity, expected.contextCapacity, name);
    assert.ok(
      Math.abs(actual.percentUsed - expected.percentUsed) <= 1e-12,
      `${name}: expected percentUsed ${expected.percentUsed}, got ${actual.percentUsed}`,
    );
    assert.equal(actual.rawScore, expected.rawScore, name);
    assert.equal(actual.display, expected.display, name);
    assert.equal(actual.level, expected.level, name);
  }
});

test("grows an incoming tool through full and beyond full with a retained unloaded skill", () => {
  const retainedSkill = {
    kind: "skill",
    tokens: 200,
    loaded: false,
    inContext: true,
  };

  // Starting window of 1000 tokens; itemCount = 2; multiplier = 5.
  // rawScore = (2 + 5 * percentUsed) / 2.
  const steps = [
    {
      incomingTokens: 700,
      tokensUsed: 900,
      percentUsed: 90,
      rawScore: 226,
      display: "226",
    },
    {
      incomingTokens: 800,
      tokensUsed: 1_000,
      percentUsed: 100,
      rawScore: 251,
      display: "251",
    },
    {
      incomingTokens: 801,
      tokensUsed: 1_001,
      percentUsed: 100.1,
      rawScore: 251.25,
      // Half-up tie at .25 rounds to .3, not round-half-to-even .2.
      display: "251.3",
    },
    {
      incomingTokens: 1_000,
      tokensUsed: 1_200,
      percentUsed: 120,
      rawScore: 301,
      display: "301",
    },
    {
      incomingTokens: 1_800,
      tokensUsed: 2_000,
      percentUsed: 200,
      rawScore: 501,
      display: "501",
    },
  ];

  let previousPercent = -Infinity;
  let previousRawScore = -Infinity;
  let previousDisplayed = -Infinity;

  for (const step of steps) {
    const incomingTool = {
      kind: "tool",
      tokens: step.incomingTokens,
      loaded: true,
    };
    const result = calculateLoadScore({
      items: [retainedSkill, incomingTool],
      totalContext: 1_000,
    });

    assert.deepEqual(
      result,
      {
        itemCount: 2,
        tokensUsed: step.tokensUsed,
        contextCapacity: 1_000,
        percentUsed: step.percentUsed,
        rawScore: step.rawScore,
        display: step.display,
        level: "strong-warning",
      },
      `incomingTokens=${step.incomingTokens}`,
    );

    assert.ok(result.percentUsed > previousPercent);
    assert.ok(result.rawScore > previousRawScore);
    assert.ok(Number(result.display) > previousDisplayed);
    previousPercent = result.percentUsed;
    previousRawScore = result.rawScore;
    previousDisplayed = Number(result.display);
  }
});

test("matches measured free space plus resident tokens to an equivalent starting window", () => {
  const steps = [
    {
      incomingTokens: 700,
      tokensUsed: 900,
      percentUsed: 90,
      rawScore: 226,
      display: "226",
    },
    {
      incomingTokens: 800,
      tokensUsed: 1_000,
      percentUsed: 100,
      rawScore: 251,
      display: "251",
    },
    {
      incomingTokens: 801,
      tokensUsed: 1_001,
      percentUsed: 100.1,
      rawScore: 251.25,
      display: "251.3",
    },
    {
      incomingTokens: 1_000,
      tokensUsed: 1_200,
      percentUsed: 120,
      rawScore: 301,
      display: "301",
    },
    {
      incomingTokens: 1_800,
      tokensUsed: 2_000,
      percentUsed: 200,
      rawScore: 501,
      display: "501",
    },
  ];

  const residentSkill = {
    kind: "skill",
    tokens: 200,
    loaded: false,
    resident: true,
  };
  const startingSkill = {
    kind: "skill",
    tokens: 200,
    loaded: false,
    inContext: true,
  };

  for (const step of steps) {
    const incomingTool = {
      kind: "tool",
      tokens: step.incomingTokens,
      loaded: true,
    };
    const expected = {
      itemCount: 2,
      tokensUsed: step.tokensUsed,
      contextCapacity: 1_000,
      percentUsed: step.percentUsed,
      rawScore: step.rawScore,
      display: step.display,
      level: "strong-warning",
    };

    const fromFreeListed = calculateLoadScore({
      items: [residentSkill, incomingTool],
      freeContext: 800,
    });
    const fromFreeUnlisted = calculateLoadScore({
      items: [incomingTool],
      freeContext: 800,
      residentTokens: 200,
      residentCount: 1,
    });
    const fromStartWindow = calculateLoadScore({
      items: [startingSkill, incomingTool],
      totalContext: 1_000,
    });

    assert.deepEqual(fromFreeListed, expected);
    assert.deepEqual(fromFreeUnlisted, expected);
    assert.deepEqual(fromStartWindow, expected);
  }
});

test("uses the displayed half-up tenth to determine the level above 100 percent used", () => {
  // Retained unloaded skill (200) + incoming tool (1050) in 1000 capacity:
  // itemCount = 2, tokensUsed = 1250, percentUsed = 125.
  // rawScore = (2 + multiplier * 125) / 2 = 1 + 62.5 * multiplier.
  const probes = [
    {
      multiplier: 0.38304,
      rawScore: 24.94,
      display: "24.9",
      level: "good",
    },
    {
      multiplier: 0.3832,
      rawScore: 24.95,
      display: "25",
      level: "warning",
    },
    {
      multiplier: 0.78304,
      rawScore: 49.94,
      display: "49.9",
      level: "warning",
    },
    {
      multiplier: 0.7832,
      rawScore: 49.95,
      display: "50",
      level: "slow-down",
    },
    {
      multiplier: 1.18304,
      rawScore: 74.94,
      display: "74.9",
      level: "slow-down",
    },
    {
      multiplier: 1.1832,
      rawScore: 74.95,
      display: "75",
      level: "strong-warning",
    },
  ];

  const residentSkill = {
    kind: "skill",
    tokens: 200,
    loaded: false,
    resident: true,
  };
  const startingSkill = {
    kind: "skill",
    tokens: 200,
    loaded: false,
    inContext: true,
  };
  const incomingTool = { kind: "tool", tokens: 1_050, loaded: true };

  for (const probe of probes) {
    const fromStartWindow = calculateLoadScore({
      items: [startingSkill, incomingTool],
      totalContext: 1_000,
      multiplier: probe.multiplier,
    });
    const fromFreeWindow = calculateLoadScore({
      items: [residentSkill, incomingTool],
      freeContext: 800,
      multiplier: probe.multiplier,
    });

    assert.equal(fromStartWindow.percentUsed, 125);
    assert.ok(
      Math.abs(fromStartWindow.rawScore - probe.rawScore) <= 1e-12,
      `multiplier=${probe.multiplier}: expected ${probe.rawScore}, got ${fromStartWindow.rawScore}`,
    );
    assert.equal(fromStartWindow.display, probe.display);
    assert.equal(fromStartWindow.level, probe.level);
    assert.deepEqual(fromFreeWindow, fromStartWindow);
  }
});

test("distinguishes zero capacity from positive but insufficient space", () => {
  const retainedSkill = {
    kind: "skill",
    tokens: 200,
    loaded: false,
    inContext: true,
  };
  const residentSkill = {
    kind: "skill",
    tokens: 200,
    loaded: false,
    resident: true,
  };
  const incomingTool = { kind: "tool", tokens: 100, loaded: true };

  // Zero capacity returns an unscored unknown result.
  assert.deepEqual(
    calculateLoadScore({
      items: [retainedSkill, incomingTool],
      totalContext: 0,
    }),
    {
      itemCount: 2,
      tokensUsed: 300,
      contextCapacity: 0,
      percentUsed: null,
      rawScore: null,
      display: "unknown",
      level: null,
    },
  );

  assert.deepEqual(
    calculateLoadScore({
      items: [incomingTool],
      totalContext: 1_000,
      freeContext: 0,
    }),
    {
      itemCount: 1,
      tokensUsed: 100,
      contextCapacity: 0,
      percentUsed: null,
      rawScore: null,
      display: "unknown",
      level: null,
    },
  );

  // Zero free space with a resident unloaded skill still has positive capacity (200).
  // percentUsed = (300 / 200) * 100 = 150; rawScore = (2 + 5 * 150) / 2 = 376.
  assert.deepEqual(
    calculateLoadScore({
      items: [residentSkill, incomingTool],
      freeContext: 0,
    }),
    {
      itemCount: 2,
      tokensUsed: 300,
      contextCapacity: 200,
      percentUsed: 150,
      rawScore: 376,
      display: "376",
      level: "strong-warning",
    },
  );

  // Small positive starting window is scored above 100 percent, not unknown.
  // percentUsed = (300 / 10) * 100 = 3000; rawScore = (2 + 5 * 3000) / 2 = 7501.
  assert.deepEqual(
    calculateLoadScore({
      items: [retainedSkill, incomingTool],
      totalContext: 10,
    }),
    {
      itemCount: 2,
      tokensUsed: 300,
      contextCapacity: 10,
      percentUsed: 3000,
      rawScore: 7501,
      display: "7501",
      level: "strong-warning",
    },
  );

  // Small positive free space with no resident items is also scored above 100 percent.
  // percentUsed = (100 / 10) * 100 = 1000; rawScore = (1 + 5 * 1000) / 2 = 2500.5.
  assert.deepEqual(
    calculateLoadScore({
      items: [incomingTool],
      freeContext: 10,
    }),
    {
      itemCount: 1,
      tokensUsed: 100,
      contextCapacity: 10,
      percentUsed: 1000,
      rawScore: 2500.5,
      display: "2500.5",
      level: "strong-warning",
    },
  );
});
