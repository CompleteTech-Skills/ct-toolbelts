import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";

const examples = [
  {
    name: "1M window",
    tokensPerItem: 900,
    context: { totalContext: 1_000_000 },
    capacity: 1_000_000,
    rawScore: 14.5,
    display: "14.5",
    level: "good",
  },
  {
    name: "200K window with 300-token items",
    tokensPerItem: 300,
    context: { totalContext: 200_000 },
    capacity: 200_000,
    rawScore: 17.5,
    display: "17.5",
    level: "good",
  },
  {
    name: "200K window with 900-token items",
    tokensPerItem: 900,
    context: { totalContext: 200_000 },
    capacity: 200_000,
    rawScore: 32.5,
    display: "32.5",
    level: "warning",
  },
  {
    name: "32K free window",
    tokensPerItem: 300,
    context: { freeContext: 32_000 },
    capacity: 32_000,
    rawScore: 56.875,
    display: "56.9",
    level: "slow-down",
  },
  {
    name: "60K free window",
    tokensPerItem: 900,
    context: { freeContext: 60_000 },
    capacity: 60_000,
    rawScore: 85,
    display: "85",
    level: "strong-warning",
  },
];

function itemsFor(example, skillIndex = -1, residentTokens) {
  return Array.from({ length: 20 }, (_, index) => ({
    kind: index === skillIndex ? "skill" : "tool",
    tokens: example.tokensPerItem,
    loaded: true,
    ...(index === 0 && residentTokens !== undefined
      ? { resident: true, residentTokens }
      : {}),
  }));
}

function assertScore(actual, expected, label) {
  assert.equal(actual.itemCount, expected.itemCount, `${label}: count`);
  assert.equal(actual.tokensUsed, expected.tokensUsed, `${label}: tokens`);
  assert.equal(
    actual.contextCapacity,
    expected.contextCapacity,
    `${label}: capacity`,
  );
  assert.equal(
    actual.percentUsed,
    expected.percentUsed,
    `${label}: percentage`,
  );
  assert.equal(actual.rawScore, expected.rawScore, `${label}: raw score`);
  assert.equal(actual.display, expected.display, `${label}: display`);
  assert.equal(actual.level, expected.level, `${label}: level`);
}

test("each of the five score examples is unchanged by one tool-to-skill substitution", () => {
  for (const example of examples) {
    const expected = {
      itemCount: 20,
      tokensUsed: 20 * example.tokensPerItem,
      contextCapacity: example.capacity,
      percentUsed: ((20 * example.tokensPerItem) / example.capacity) * 100,
      rawScore: example.rawScore,
      display: example.display,
      level: example.level,
    };

    for (let skillIndex = 0; skillIndex < 20; skillIndex += 1) {
      const actual = calculateLoadScore({
        items: itemsFor(example, skillIndex),
        ...example.context,
      });
      assertScore(actual, expected, `${example.name}, skill at ${skillIndex}`);
    }
  }
});

test("measured free space adds the prior resident occupancy exactly once", () => {
  const example = examples[4];
  const actual = calculateLoadScore({
    items: itemsFor(example, 0, 3_000),
    freeContext: 57_000,
  });

  assertScore(
    actual,
    {
      itemCount: 20,
      tokensUsed: 18_000,
      contextCapacity: 60_000,
      percentUsed: 30,
      rawScore: 85,
      display: "85",
      level: "strong-warning",
    },
    "measured resident skill",
  );
});

test("a retained unloaded skill counts while an equally sized absent tool definition does not", () => {
  const common = [
    { kind: "skill", tokens: 900, loaded: false, inContext: true },
    ...Array.from({ length: 18 }, () => ({
      kind: "tool",
      tokens: 900,
      loaded: true,
    })),
  ];
  const retained = calculateLoadScore({
    items: [...common, { kind: "tool", tokens: 900, loaded: true }],
    totalContext: 200_000,
  });
  const absent = calculateLoadScore({
    items: [
      ...common,
      {
        kind: "tool",
        tokens: 900,
        loaded: true,
        definitionInContext: false,
      },
    ],
    totalContext: 200_000,
  });

  assertScore(
    retained,
    {
      itemCount: 20,
      tokensUsed: 18_000,
      contextCapacity: 200_000,
      percentUsed: (18_000 / 200_000) * 100,
      rawScore: 32.5,
      display: "32.5",
      level: "warning",
    },
    "retained unloaded skill",
  );
  assertScore(
    absent,
    {
      itemCount: 19,
      tokensUsed: 17_100,
      contextCapacity: 200_000,
      percentUsed: (17_100 / 200_000) * 100,
      rawScore: 30.875,
      display: "30.9",
      level: "warning",
    },
    "absent tool definition",
  );
});

test("losing an absent tool at an exact half-up boundary changes the shown level", () => {
  const presentItems = [
    { kind: "skill", tokens: 5_880, loaded: true },
    ...Array.from({ length: 18 }, () => ({
      kind: "tool",
      tokens: 0,
      loaded: true,
    })),
    { kind: "tool", tokens: 100, loaded: true },
  ];
  const present = calculateLoadScore({
    items: presentItems,
    totalContext: 100_000,
  });
  const absent = calculateLoadScore({
    items: [
      presentItems[0],
      ...presentItems.slice(1, -1),
      {
        kind: "tool",
        tokens: 100,
        loaded: true,
        definitionInContext: false,
      },
    ],
    totalContext: 100_000,
  });

  assertScore(
    present,
    {
      itemCount: 20,
      tokensUsed: 5_980,
      contextCapacity: 100_000,
      percentUsed: (5_980 / 100_000) * 100,
      rawScore: 24.95,
      display: "25",
      level: "warning",
    },
    "tool definition present at tie",
  );
  assertScore(
    absent,
    {
      itemCount: 19,
      tokensUsed: 5_880,
      contextCapacity: 100_000,
      percentUsed: (5_880 / 100_000) * 100,
      rawScore: 24.2,
      display: "24.2",
      level: "good",
    },
    "tool definition absent",
  );
});
