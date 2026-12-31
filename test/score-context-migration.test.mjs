import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";

const scenarios = [
  {
    name: "20 tools of 900 tokens in 1M window",
    itemTokens: 900,
    capacity: 1_000_000,
    initialTokens: 18_000,
    initialDisplay: "14.5",
    initialLevel: "good",
    expandedDisplay: "15.3",
    expandedLevel: "good",
    multiplier: 5,
  },
  {
    name: "20 tools of 300 tokens in 200K window",
    itemTokens: 300,
    capacity: 200_000,
    initialTokens: 6_000,
    initialDisplay: "17.5",
    initialLevel: "good",
    expandedDisplay: "19.5",
    expandedLevel: "good",
    multiplier: 5,
  },
  {
    name: "20 tools of 900 tokens in 200K window",
    itemTokens: 900,
    capacity: 200_000,
    initialTokens: 18_000,
    initialDisplay: "32.5",
    initialLevel: "warning",
    expandedDisplay: "34.5",
    expandedLevel: "warning",
    multiplier: 5,
  },
  {
    name: "20 tools of 300 tokens with 32K free later",
    itemTokens: 300,
    capacity: 32_000,
    initialTokens: 6_000,
    initialDisplay: "56.9",
    initialLevel: "slow-down",
    expandedDisplay: "66.8",
    expandedLevel: "slow-down",
    multiplier: 5,
  },
  {
    name: "20 tools of 900 tokens with 60K free later",
    itemTokens: 900,
    capacity: 60_000,
    initialTokens: 18_000,
    initialDisplay: "85",
    initialLevel: "strong-warning",
    expandedDisplay: "74.5",
    expandedLevel: "slow-down",
    multiplier: 4,
  },
];

function tools(itemTokens) {
  return Array.from({ length: 20 }, (_, index) => ({
    kind: "tool",
    tokens: itemTokens,
    loaded: true,
    ...(index === 0 ? { id: "released-resident" } : {}),
  }));
}

function assertKnownScore(actual, expected, label) {
  assert.equal(actual.itemCount, expected.count, `${label}: item count`);
  assert.equal(actual.tokensUsed, expected.tokens, `${label}: tokens`);
  assert.equal(actual.contextCapacity, expected.capacity, `${label}: capacity`);
  assert.equal(actual.percentUsed, (expected.tokens / expected.capacity) * 100);
  assert.equal(actual.display, expected.display, `${label}: half-up display`);
  assert.equal(actual.level, expected.level, `${label}: level`);
}

test("all five decision examples survive context measurement migration and report loss", () => {
  for (const scenario of scenarios) {
    const { name, itemTokens, capacity, initialTokens } = scenario;
    const initialItems = [
      ...tools(itemTokens),
      // This tool is loaded by the host but its hidden definition takes no context.
      {
        kind: "tool",
        tokens: 4_000,
        loaded: true,
        definitionInContext: false,
      },
      // The skill is selected but its text has not entered context yet.
      { kind: "skill", tokens: 400, loaded: false, inContext: false },
    ];

    const initial = calculateLoadScore({
      items: initialItems,
      totalContext: capacity,
    });
    assertKnownScore(
      initial,
      {
        count: 20,
        tokens: initialTokens,
        capacity,
        display: scenario.initialDisplay,
        level: scenario.initialLevel,
      },
      `${name}: initial total window`,
    );

    const free = capacity - initialTokens;
    const explicitlyMeasured = calculateLoadScore({
      items: [
        ...tools(itemTokens).map((item) => ({ ...item, resident: true })),
        {
          kind: "tool",
          tokens: 4_000,
          loaded: true,
          definitionInContext: false,
        },
        { kind: "skill", tokens: 400, loaded: false, inContext: false },
      ],
      freeContext: free,
    });
    assertKnownScore(
      explicitlyMeasured,
      {
        count: 20,
        tokens: initialTokens,
        capacity,
        display: scenario.initialDisplay,
        level: scenario.initialLevel,
      },
      `${name}: explicit residents`,
    );

    const aggregateResidents = [
      {
        kind: "tool",
        tokens: itemTokens,
        loaded: false,
        resident: true,
        inContext: true,
        residentTokens: itemTokens,
      },
      {
        kind: "tool",
        tokens: 4_000,
        loaded: true,
        definitionInContext: false,
      },
      { kind: "skill", tokens: 400, loaded: false, inContext: false },
    ];
    const aggregated = calculateLoadScore({
      items: aggregateResidents,
      freeContext: free,
      residentTokens: initialTokens - itemTokens,
      residentCount: 19,
    });
    assertKnownScore(
      aggregated,
      {
        count: 20,
        tokens: initialTokens,
        capacity,
        display: scenario.initialDisplay,
        level: scenario.initialLevel,
      },
      `${name}: aggregate residents`,
    );

    const lostReport = calculateLoadScore({
      items: aggregateResidents,
      residentTokens: initialTokens - itemTokens,
      residentCount: 19,
    });
    assert.deepEqual(lostReport, {
      itemCount: 20,
      tokensUsed: initialTokens,
      contextCapacity: null,
      percentUsed: null,
      rawScore: null,
      display: "unknown",
      level: null,
    });

    const recovered = calculateLoadScore({
      items: [
        ...tools(itemTokens).map((item) => ({ ...item, resident: true })),
        {
          kind: "tool",
          tokens: 4_000,
          loaded: true,
          definitionInContext: false,
        },
        { kind: "skill", tokens: 400, loaded: false, inContext: false },
      ],
      freeContext: free,
    });
    assertKnownScore(
      recovered,
      {
        count: 20,
        tokens: initialTokens,
        capacity,
        display: scenario.initialDisplay,
        level: scenario.initialLevel,
      },
      `${name}: recovered equivalent measurement`,
    );

    // The first tool was unloaded but its text remains. A skill expands into
    // context; the hidden tool definition stays excluded from the score.
    const postItems = [
      ...tools(itemTokens).map((item, index) =>
        index === 0
          ? { ...item, loaded: false, resident: true, inContext: true }
          : { ...item, resident: true },
      ),
      {
        kind: "tool",
        tokens: 4_000,
        loaded: true,
        definitionInContext: false,
      },
      { kind: "skill", tokens: 1_200, loaded: true, inContext: true },
    ];
    const expanded = calculateLoadScore({
      items: postItems,
      freeContext: free,
      multiplier: scenario.multiplier,
    });
    assertKnownScore(
      expanded,
      {
        count: 21,
        tokens: initialTokens + 1_200,
        capacity,
        display: scenario.expandedDisplay,
        level: scenario.expandedLevel,
      },
      `${name}: expanded skill and retained text`,
    );

    const equivalentAgain = calculateLoadScore({
      items: postItems,
      freeContext: free,
      multiplier: scenario.multiplier,
    });
    assertKnownScore(
      equivalentAgain,
      {
        count: 21,
        tokens: initialTokens + 1_200,
        capacity,
        display: scenario.expandedDisplay,
        level: scenario.expandedLevel,
      },
      `${name}: recovered equivalent observation`,
    );
  }
});
