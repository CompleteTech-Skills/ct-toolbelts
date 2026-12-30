import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";

const CAPACITY = 10_000;
const baseline = [
  ...Array.from({ length: 46 }, () => ({
    kind: "skill",
    tokens: 0.25,
    loaded: true,
  })),
  { kind: "tool", tokens: 6.5, loaded: true },
];

function assertCheckpoint(name, items, context, expected) {
  const score = calculateLoadScore({ items, ...context });
  assert.equal(score.itemCount, expected.count, `${name}: item count`);
  assert.equal(score.tokensUsed, expected.used, `${name}: used tokens`);
  assert.equal(
    score.contextCapacity,
    expected.capacity,
    `${name}: context capacity`,
  );
  assert.equal(score.rawScore, expected.raw, `${name}: raw score`);
  assert.equal(score.display, expected.display, `${name}: displayed score`);
  assert.equal(score.level, expected.level, `${name}: level`);
}

function runCycle(definitionTokens, expectedReveal) {
  const hiddenTool = {
    kind: "tool",
    tokens: definitionTokens,
    loaded: true,
    definitionInContext: false,
  };
  const beforeMeasurement = [...baseline, hiddenTool];

  assertCheckpoint(
    "definition absent",
    beforeMeasurement,
    { totalContext: CAPACITY },
    {
      count: 47,
      used: 18,
      capacity: CAPACITY,
      raw: 23.95,
      display: "24",
      level: "good",
    },
  );

  const revealed = { ...hiddenTool, definitionInContext: true };
  assertCheckpoint(
    "definition revealed",
    [...baseline, revealed],
    { totalContext: CAPACITY },
    expectedReveal,
  );

  const measuredItems = [
    ...baseline.map((item) => ({ ...item, resident: true })),
    { ...revealed, resident: true },
  ];
  const measuredUsed = 18 + definitionTokens;
  const freeAtMeasurement = CAPACITY - measuredUsed;
  assertCheckpoint(
    "measurement marked",
    measuredItems,
    { freeContext: freeAtMeasurement },
    { ...expectedReveal, capacity: freeAtMeasurement + measuredUsed },
  );

  const unloadedRetained = [
    ...measuredItems.slice(0, -1),
    {
      ...measuredItems.at(-1),
      loaded: false,
      inContext: true,
      residentTokens: definitionTokens,
    },
  ];
  assertCheckpoint(
    "unloaded with definition text retained",
    unloadedRetained,
    { freeContext: freeAtMeasurement },
    { ...expectedReveal, capacity: freeAtMeasurement + measuredUsed },
  );

  const cleared = [
    ...unloadedRetained.slice(0, -1),
    {
      ...unloadedRetained.at(-1),
      inContext: false,
      residentTokens: 0,
    },
  ];
  const freeAfterClear = CAPACITY - 18;
  assertCheckpoint(
    "definition text cleared",
    cleared,
    { freeContext: freeAfterClear },
    {
      count: 47,
      used: 18,
      capacity: freeAfterClear + 18,
      raw: 23.95,
      display: "24",
      level: "good",
    },
  );
}

test("looked-up tool moves from hidden to retained and cleared across measurements", () => {
  runCycle(20, {
    count: 48,
    used: 38,
    capacity: CAPACITY,
    raw: 24.95,
    display: "25",
    level: "warning",
  });
  runCycle(18, {
    count: 48,
    used: 36,
    capacity: CAPACITY,
    raw: 24.9,
    display: "24.9",
    level: "good",
  });
});
