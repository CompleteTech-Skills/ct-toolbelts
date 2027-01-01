import assert from "node:assert/strict";
import test from "node:test";
import {
  addDecimalNumbers,
  calculateLoadScore,
  exactLoadScoreRaw,
} from "../packages/core/src/load-score.ts";
import { calculateScoreExpansionOrderRisk } from "../packages/core/src/score-expansion-order-risk.ts";
import { calculateScoreJointExpansion } from "../packages/core/src/score-joint-expansion.ts";
import { calculateWholeGroupDeferrals } from "../packages/core/src/score-whole-group-deferrals.ts";

const loadedTool = (tokens, extra = {}) => ({
  kind: "tool",
  tokens,
  loaded: true,
  ...extra,
});

const residentSkill = (tokens, extra = {}) => ({
  kind: "skill",
  tokens,
  loaded: false,
  inContext: true,
  resident: true,
  ...extra,
});

function replayPrefix(input, order, step) {
  const prefix = order.slice(0, step);
  let items = [...input.items];
  for (const expansion of prefix) {
    items = items.map((item, itemIndex) =>
      itemIndex === expansion.itemIndex
        ? {
            ...item,
            tokens: addDecimalNumbers(item.tokens, expansion.additionalTokens),
            ...(item.resident && item.residentTokens === undefined
              ? { residentTokens: item.tokens }
              : {}),
          }
        : item,
    );
  }
  return { ...input, items };
}

function replayDeferral(input, groups, groupIds) {
  const removed = new Set(
    groups
      .filter(({ id }) => groupIds.includes(id))
      .flatMap(({ itemIndexes }) => itemIndexes),
  );
  return calculateLoadScore({
    ...input,
    items: input.items.map((item, index) =>
      removed.has(index) ? { ...item, loaded: false } : item,
    ),
  });
}

function isRemovableItem(item) {
  return (
    item.loaded &&
    !item.resident &&
    item.inContext === undefined &&
    item.residentTokens === undefined &&
    !(item.kind === "tool" && item.definitionInContext === false)
  );
}

function bruteForceDeferrals(input, boundary, groups) {
  const baseline = calculateLoadScore(input);
  if (baseline.display === "unknown") {
    return { status: "unknown", count: null };
  }
  if (Number(baseline.display) < boundary) {
    return { status: "target-met", count: 0 };
  }
  const eligible = groups.filter(
    (group) =>
      group.itemIndexes.length > 0 &&
      group.itemIndexes.every((index) => isRemovableItem(input.items[index])),
  );
  let best = null;
  for (let mask = 1; mask < 1 << eligible.length; mask += 1) {
    const selected = eligible.filter((_, index) => mask & (1 << index));
    if (best !== null && selected.length >= best.count) continue;
    const score = replayDeferral(
      input,
      eligible,
      selected.map(({ id }) => id),
    );
    if (Number(score.display) < boundary) {
      best = { status: "possible", count: selected.length };
    }
  }
  return best ?? { status: "impossible", count: null };
}

function assertDeferralsMatchExhaustive(
  input,
  boundary,
  groups,
  expectedCapacity,
) {
  const actual = calculateWholeGroupDeferrals(input, boundary, groups);
  const expected = bruteForceDeferrals(input, boundary, groups);
  const eligibleIds = new Set(
    groups
      .filter(
        (group) =>
          group.itemIndexes.length > 0 &&
          group.itemIndexes.every((index) =>
            isRemovableItem(input.items[index]),
          ),
      )
      .map(({ id }) => id),
  );

  assert.equal(actual.status, expected.status);
  assert.equal(actual.count, expected.count);
  if (actual.status === "possible") {
    assert.equal(actual.groupIds.length, actual.count);
    for (const id of actual.groupIds) {
      assert.ok(eligibleIds.has(id), `deferred group ${id} must be removable`);
    }
    const replayed = replayDeferral(input, groups, actual.groupIds);
    assert.equal(replayed.display, actual.projectedScore);
    assert.ok(Number(replayed.display) < boundary);
    assert.equal(replayed.contextCapacity, expectedCapacity);
  }
  return actual;
}

test("calibrates all five documented loads before expansion and deferral", () => {
  const examples = [
    {
      input: {
        items: Array.from({ length: 20 }, () => loadedTool(900)),
        totalContext: 1_000_000,
      },
      rawScore: 14.5,
      display: "14.5",
      level: "good",
      capacity: 1_000_000,
    },
    {
      input: {
        items: Array.from({ length: 20 }, () => loadedTool(300)),
        totalContext: 200_000,
      },
      rawScore: 17.5,
      display: "17.5",
      level: "good",
      capacity: 200_000,
    },
    {
      input: {
        items: Array.from({ length: 20 }, () => loadedTool(900)),
        totalContext: 200_000,
      },
      rawScore: 32.5,
      display: "32.5",
      level: "warning",
      capacity: 200_000,
    },
    {
      input: {
        items: Array.from({ length: 20 }, () => loadedTool(300)),
        freeContext: 32_000,
      },
      rawScore: 56.875,
      display: "56.9",
      level: "slow-down",
      capacity: 32_000,
    },
    {
      input: {
        items: Array.from({ length: 20 }, () => loadedTool(900)),
        freeContext: 60_000,
      },
      rawScore: 85,
      display: "85",
      level: "strong-warning",
      capacity: 60_000,
    },
  ];

  for (const example of examples) {
    const score = calculateLoadScore(example.input);
    assert.equal(score.rawScore, example.rawScore);
    assert.equal(score.display, example.display);
    assert.equal(score.level, example.level);
    assert.equal(score.contextCapacity, example.capacity);

    const risk = calculateScoreExpansionOrderRisk(example.input, []);
    assert.equal(risk.baseline.display, example.display);
    assert.equal(risk.baseline.level, example.level);
    assert.equal(risk.baseline.contextCapacity, example.capacity);
    assert.ok(risk.levels.every(({ status }) => status === "impossible"));

    const groups = [
      { id: "batch-a", itemIndexes: [0, 1, 2, 3, 4] },
      { id: "batch-b", itemIndexes: [5, 6, 7, 8, 9] },
      { id: "batch-c", itemIndexes: [10, 11, 12, 13, 14] },
    ];
    assertDeferralsMatchExhaustive(example.input, 25, groups, example.capacity);
  }
});

test("replays earliest and latest warning crossings with fixed free space and resident contribution", () => {
  const input = {
    items: [
      residentSkill(200),
      residentSkill(200),
      residentSkill(200),
      loadedTool(120),
      loadedTool(250),
      loadedTool(180),
      loadedTool(90),
      loadedTool(500, { definitionInContext: false }),
    ],
    freeContext: 19_400,
  };
  const expectedCapacity = 20_000;
  const expansions = [
    { itemIndex: 0, additionalTokens: 150 },
    { itemIndex: 1, additionalTokens: 250 },
    { itemIndex: 2, additionalTokens: 500 },
  ];
  const groups = [
    { id: "pair-small", itemIndexes: [3, 6] },
    { id: "single-mid", itemIndexes: [4] },
    { id: "single-small", itemIndexes: [5] },
    { id: "ineligible-resident", itemIndexes: [0] },
    { id: "ineligible-hidden", itemIndexes: [7] },
  ];

  const risk = calculateScoreExpansionOrderRisk(input, expansions);
  assert.equal(risk.baseline.level, "good");
  assert.equal(risk.baseline.display, "19");
  assert.equal(risk.baseline.contextCapacity, expectedCapacity);

  const warning = risk.levels.find(({ level }) => level === "warning");
  assert.equal(warning.status, "possible");
  assert.ok(warning.earliest.step < warning.latest.step);

  for (const witness of [warning.earliest, warning.latest]) {
    const prefixInput = replayPrefix(input, witness.order, witness.step);
    const replayedScore = calculateLoadScore(prefixInput);
    const jointScore = calculateScoreJointExpansion(
      input,
      witness.order.slice(0, witness.step),
    ).finalScore;

    assert.deepEqual(replayedScore, witness.score);
    assert.deepEqual(jointScore, witness.score);
    assert.equal(replayedScore.level, "warning");
    assert.equal(replayedScore.contextCapacity, expectedCapacity);

    for (const boundary of [25, 22, 18, 1]) {
      assertDeferralsMatchExhaustive(
        prefixInput,
        boundary,
        groups,
        expectedCapacity,
      );
    }
  }
});

test("distinguishes equal displayed scores with different remaining headroom across a half-up boundary", () => {
  const baseInput = {
    items: [residentSkill(292), loadedTool(44), loadedTool(44)],
    freeContext: 99_708,
  };
  const expectedCapacity = 100_000;
  const groups = [
    { id: "t1", itemIndexes: [1] },
    { id: "t2", itemIndexes: [2] },
  ];

  const halfUpRisk = calculateScoreExpansionOrderRisk(baseInput, [
    { itemIndex: 0, additionalTokens: 9_000 },
  ]);
  const aboveRisk = calculateScoreExpansionOrderRisk(baseInput, [
    { itemIndex: 0, additionalTokens: 9_036 },
  ]);

  const halfUpWarning = halfUpRisk.levels.find(
    ({ level }) => level === "warning",
  );
  const aboveWarning = aboveRisk.levels.find(
    ({ level }) => level === "warning",
  );

  assert.equal(halfUpWarning.earliest.score.display, "25");
  assert.equal(aboveWarning.earliest.score.display, "25");
  assert.equal(halfUpWarning.earliest.score.level, "warning");
  assert.equal(aboveWarning.earliest.score.level, "warning");

  const halfUpPrefix = replayPrefix(
    baseInput,
    halfUpWarning.earliest.order,
    halfUpWarning.earliest.step,
  );
  const abovePrefix = replayPrefix(
    baseInput,
    aboveWarning.earliest.order,
    aboveWarning.earliest.step,
  );

  const halfUpExact = exactLoadScoreRaw(halfUpPrefix);
  const aboveExact = exactLoadScoreRaw(abovePrefix);
  // 24.95 rounds half-up to "25"; 25.04 rounds down to "25".
  assert.equal(halfUpExact.numerator * 20n, halfUpExact.denominator * 499n);
  assert.equal(aboveExact.numerator * 25n, aboveExact.denominator * 626n);
  assert.ok(
    halfUpExact.numerator * aboveExact.denominator <
      aboveExact.numerator * halfUpExact.denominator,
  );

  // Removing one tool drops 24.95 to 24.34 ("24.3"), strictly below 24.4,
  // but drops 25.04 to 24.43 ("24.4"), which still meets the 24.4 display.
  assert.equal(replayDeferral(halfUpPrefix, groups, ["t1"]).display, "24.3");
  assert.equal(replayDeferral(abovePrefix, groups, ["t1"]).display, "24.4");

  const halfUpResult = assertDeferralsMatchExhaustive(
    halfUpPrefix,
    24.4,
    groups,
    expectedCapacity,
  );
  const aboveResult = assertDeferralsMatchExhaustive(
    abovePrefix,
    24.4,
    groups,
    expectedCapacity,
  );

  assert.equal(halfUpResult.count, 1);
  assert.equal(aboveResult.count, 2);
});

test("uses a nondefault multiplier during order-risk crossings and group deferrals", () => {
  const input = {
    items: [
      residentSkill(400),
      residentSkill(400),
      residentSkill(400),
      loadedTool(300),
      loadedTool(500),
      loadedTool(250),
      loadedTool(150),
    ],
    freeContext: 18_800,
    multiplier: 2.5,
  };
  const expectedCapacity = 20_000;
  const expansions = [
    { itemIndex: 0, additionalTokens: 200 },
    { itemIndex: 1, additionalTokens: 400 },
    { itemIndex: 2, additionalTokens: 1_200 },
  ];
  const groups = [
    { id: "g-alpha", itemIndexes: [3] },
    { id: "g-beta", itemIndexes: [4] },
    { id: "g-gamma", itemIndexes: [5, 6] },
    { id: "g-resident", itemIndexes: [0] },
  ];

  const risk = calculateScoreExpansionOrderRisk(input, expansions);
  assert.equal(risk.baseline.display, "18.5");
  assert.equal(risk.baseline.level, "good");
  assert.equal(risk.baseline.contextCapacity, expectedCapacity);

  // With the default multiplier of 5 the same baseline already warns.
  const defaultBaseline = calculateLoadScore({ ...input, multiplier: 5 });
  assert.equal(defaultBaseline.level, "warning");

  const warning = risk.levels.find(({ level }) => level === "warning");
  assert.equal(warning.status, "possible");
  assert.ok(warning.earliest.step < warning.latest.step);

  for (const witness of [warning.earliest, warning.latest]) {
    const prefixInput = replayPrefix(input, witness.order, witness.step);
    const replayedScore = calculateLoadScore(prefixInput);
    assert.deepEqual(replayedScore, witness.score);
    assert.equal(replayedScore.contextCapacity, expectedCapacity);

    for (const boundary of [25, 22, 18]) {
      assertDeferralsMatchExhaustive(
        prefixInput,
        boundary,
        groups,
        expectedCapacity,
      );
    }
  }
});

test("reports unknown for omitted and zero context capacity", () => {
  const unknownInputs = [
    {
      items: [residentSkill(200), loadedTool(100)],
    },
    {
      items: [residentSkill(200), loadedTool(100)],
      totalContext: 0,
    },
  ];
  const groups = [{ id: "tool-group", itemIndexes: [1] }];

  for (const input of unknownInputs) {
    const risk = calculateScoreExpansionOrderRisk(input, [
      { itemIndex: 0, additionalTokens: 500 },
    ]);
    assert.equal(risk.baseline.display, "unknown");
    assert.equal(risk.baseline.level, null);
    assert.ok(
      risk.levels.every(
        ({ status, earliest, latest }) =>
          status === "unknown" && earliest === null && latest === null,
      ),
    );
    assert.deepEqual(calculateWholeGroupDeferrals(input, 25, groups), {
      status: "unknown",
      count: null,
      groupIds: [],
      projectedScore: "unknown",
    });
  }
});
