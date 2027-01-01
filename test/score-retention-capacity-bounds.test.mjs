import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateFirstWarningCapacities } from "../packages/core/src/score-first-warning-capacity.ts";
import { compareRetentionUncertainty } from "../packages/core/src/score-retention-uncertainty.ts";

const LEVELS = [25, 50, 75];

const loadedTools = (count, tokensEach) =>
  Array.from({ length: count }, () => ({
    kind: "tool",
    tokens: tokensEach,
    loaded: true,
  }));

const examples = [
  {
    items: loadedTools(20, 900),
    totalContext: 1_000_000,
    raw: 14.5,
    display: "14.5",
    level: "good",
  },
  {
    items: loadedTools(20, 300),
    totalContext: 200_000,
    raw: 17.5,
    display: "17.5",
    level: "good",
  },
  {
    items: loadedTools(20, 900),
    totalContext: 200_000,
    raw: 32.5,
    display: "32.5",
    level: "warning",
  },
  {
    items: loadedTools(20, 300),
    freeContext: 32_000,
    raw: 56.875,
    display: "56.9",
    level: "slow-down",
  },
  {
    items: loadedTools(20, 900),
    freeContext: 60_000,
    raw: 85,
    display: "85",
    level: "strong-warning",
  },
];

test("retention endpoint projections bound every subset's free-space requirement", () => {
  const fixtures = [
    {
      name: "mixed retained items and code-mode definitions",
      items: [
        resident("skill", 12, 30),
        uncertain("skill", 70, 115),
        uncertain("tool", 40, 95),
        uncertain("skill", 55, 80),
        { kind: "tool", tokens: 900, loaded: true, definitionInContext: false },
        { kind: "tool", tokens: 25, loaded: true, definitionInContext: true },
      ],
      uncertainItemIndexes: [1, 2, 3],
      freeContext: 18,
      sweepLimit: 2_000,
    },
    {
      name: "zero free space satisfies a level",
      items: [resident("skill", 0, 200), uncertain("tool", 0, 90)],
      uncertainItemIndexes: [1],
      freeContext: 0,
      sweepLimit: 500,
    },
    {
      name: "item count makes the strong warning unavoidable",
      items: [
        ...Array.from({ length: 150 }, () => ({
          kind: "tool",
          tokens: 0,
          loaded: true,
        })),
        uncertain("skill", 1, 15),
        uncertain("tool", 2, 25),
      ],
      uncertainItemIndexes: [150, 151],
      freeContext: 0,
      sweepLimit: 500,
    },
  ];

  for (const fixture of fixtures) {
    const base = { items: fixture.items, freeContext: fixture.freeContext };
    const measuredTokens = fixture.items
      .filter((item) => item.resident)
      .reduce((sum, item) => sum + item.residentTokens, 0);
    const comparison = compareRetentionUncertainty({
      ...base,
      uncertainItemIndexes: fixture.uncertainItemIndexes,
    });
    const endpointInputs = [
      retentionInput(base, fixture.uncertainItemIndexes, false),
      retentionInput(base, fixture.uncertainItemIndexes, true),
    ];

    assert.equal(
      comparison.noneRetained.contextCapacity,
      fixture.freeContext + measuredTokens,
      fixture.name,
    );
    assert.equal(
      comparison.allRetained.contextCapacity,
      fixture.freeContext + measuredTokens,
      fixture.name,
    );
    assert.equal(
      comparison.noneRetained.itemCount,
      calculateLoadScore(endpointInputs[0]).itemCount,
      fixture.name,
    );
    assert.equal(
      comparison.allRetained.itemCount,
      calculateLoadScore(endpointInputs[1]).itemCount,
      fixture.name,
    );

    const endpointRequirements = endpointInputs.map((input) =>
      sweepRequirements(input, fixture.sweepLimit),
    );
    for (const mask of masks(fixture.uncertainItemIndexes.length)) {
      const subset = retentionInput(base, fixture.uncertainItemIndexes, mask);
      // Changing retention changes the scored contents, while explicitly measured
      // resident sizes keep the capacity baseline at the original measurement.
      assert.equal(
        calculateLoadScore({ ...subset, freeContext: fixture.freeContext })
          .contextCapacity,
        fixture.freeContext + measuredTokens,
        `${fixture.name}: subset ${mask}`,
      );
      const required = sweepRequirements(subset, fixture.sweepLimit);

      for (const [index, threshold] of LEVELS.entries()) {
        const endpoints = [
          endpointRequirements[0][index],
          endpointRequirements[1][index],
        ].map((value) => (value === null ? Infinity : value));
        const subsetRequirement =
          required[index] === null ? Infinity : required[index];
        assert.ok(
          subsetRequirement >= Math.min(...endpoints) &&
            subsetRequirement <= Math.max(...endpoints),
          `${fixture.name}: subset ${mask}, level ${threshold}; requirement ${subsetRequirement} not between endpoint requirements ${endpoints}`,
        );
      }

      if (
        fixture.name === "zero free space satisfies a level" &&
        mask.every(Boolean) === false
      ) {
        assert.equal(required[0], 0);
      }
    }

    const calculatedEndpoints = endpointInputs.map((input) =>
      calculateFirstWarningCapacities(input),
    );
    for (let endpoint = 0; endpoint < endpointInputs.length; endpoint += 1) {
      assert.deepEqual(
        calculatedEndpoints[endpoint].map((result) => result.availableContext),
        endpointRequirements[endpoint],
        `${fixture.name}: endpoint ${endpoint} helper agrees with independent sweep`,
      );
    }
  }

  const unavoidable = compareRetentionUncertainty({
    items: fixtures[2].items,
    freeContext: 0,
    uncertainItemIndexes: fixtures[2].uncertainItemIndexes,
  });
  assert.equal(unavoidable.noneRetained.itemCount, 150);
  assert.equal(unavoidable.noneRetained.level, "strong-warning");
  assert.equal(
    sweepRequirements(
      retentionInput(fixtures[2], fixtures[2].uncertainItemIndexes, false),
      500,
    )[2],
    null,
  );
});

test("five documented examples and displayed half-up levels remain controls", () => {
  for (const example of examples) {
    const { raw, display, level, ...input } = example;
    const score = calculateLoadScore(input);
    assert.equal(score.rawScore, raw);
    assert.equal(score.display, display);
    assert.equal(score.level, level);
  }

  const ties = [
    { tokens: 48_900, capacity: 500_000, expected: "25", level: "warning" },
    { tokens: 98_900, capacity: 500_000, expected: "50", level: "slow-down" },
    {
      tokens: 148_900,
      capacity: 500_000,
      expected: "75",
      level: "strong-warning",
    },
  ];
  for (const tie of ties) {
    const score = calculateLoadScore({
      items: loadedTools(1, tie.tokens),
      totalContext: tie.capacity,
    });
    assert.equal(score.display, tie.expected);
    assert.equal(score.level, tie.level);
  }
});

function resident(kind, tokens, measured) {
  return {
    kind,
    tokens,
    loaded: false,
    resident: true,
    inContext: false,
    residentTokens: measured,
  };
}

function uncertain(kind, tokens, measured) {
  return {
    kind,
    tokens,
    loaded: false,
    resident: true,
    inContext: false,
    residentTokens: measured,
  };
}

function retentionInput(input, indexes, retain) {
  const retained =
    typeof retain === "boolean" ? indexes.map(() => retain) : retain;
  return {
    ...input,
    items: input.items.map((item, index) => {
      const uncertainPosition = indexes.indexOf(index);
      return uncertainPosition < 0
        ? item
        : { ...item, inContext: retained[uncertainPosition] };
    }),
  };
}

function masks(count) {
  return Array.from({ length: 2 ** count }, (_, mask) =>
    Array.from({ length: count }, (_unused, bit) => Boolean(mask & (1 << bit))),
  );
}

function sweepRequirements(input, limit) {
  const result = LEVELS.map(() => null);
  for (let free = 0; free <= limit; free += 1) {
    const score = calculateLoadScore({ ...input, freeContext: free });
    if (score.display === "unknown") continue;
    for (let index = 0; index < LEVELS.length; index += 1) {
      if (result[index] === null && Number(score.display) < LEVELS[index]) {
        result[index] = free;
      }
    }
    if (result.every((value) => value !== null)) break;
  }
  return result;
}
