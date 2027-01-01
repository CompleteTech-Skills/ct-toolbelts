import assert from "node:assert/strict";
import test from "node:test";
import {
  addDecimalNumbers,
  calculateLoadScore,
  exactLoadScoreRaw,
} from "../packages/core/src/load-score.ts";
import { calculateScoreExpansionOrderRisk } from "../packages/core/src/score-expansion-order-risk.ts";
import { calculateScoreGroupOrderBounds } from "../packages/core/src/score-group-order-bounds.ts";

const LEVELS = ["good", "warning", "slow-down", "strong-warning"];
const THRESHOLDS = [25, 50, 75];
const LEVEL_TO_THRESHOLD = new Map([
  ["warning", 25],
  ["slow-down", 50],
  ["strong-warning", 75],
]);

const loadedTools = (count, tokensEach) =>
  Array.from({ length: count }, () => ({
    kind: "tool",
    tokens: tokensEach,
    loaded: true,
  }));

const newSkill = (tokens) => ({
  kind: "skill",
  tokens,
  loaded: true,
});

function permutations(values) {
  if (values.length < 2) return [values];
  return values.flatMap((value, index) =>
    permutations([...values.slice(0, index), ...values.slice(index + 1)]).map(
      (tail) => [value, ...tail],
    ),
  );
}

function halfUpFromExact(exact) {
  assert.notEqual(exact, null);
  const tenths =
    (20n * exact.numerator + exact.denominator) / (2n * exact.denominator);
  const fractional = tenths % 10n;
  const display = `${tenths / 10n}${fractional ? `.${fractional}` : ""}`;
  const level =
    tenths >= 750n
      ? "strong-warning"
      : tenths >= 500n
        ? "slow-down"
        : tenths >= 250n
          ? "warning"
          : "good";
  return { tenths, display, level };
}

function assertMatchesHalfUp(input, score) {
  const exact = exactLoadScoreRaw(input);
  const rounded = halfUpFromExact(exact);
  assert.equal(score.display, rounded.display);
  assert.equal(score.level, rounded.level);
  assert.equal(score.rawScore === null, false);
  return rounded;
}

function applyExpansions(input, expansions) {
  const items = input.items.map((item) => ({ ...item }));
  for (const { itemIndex, additionalTokens } of expansions) {
    const current = items[itemIndex];
    items[itemIndex] = {
      ...current,
      tokens: addDecimalNumbers(current.tokens, additionalTokens),
      ...(current.resident && current.residentTokens === undefined
        ? { residentTokens: current.tokens }
        : {}),
    };
  }
  return { ...input, items };
}

function applyNewSkillGroups(input, groupsById, order) {
  const added = order.flatMap((id) => groupsById.get(id).items);
  return { ...input, items: [...input.items, ...added] };
}

function firstExpansionCrossing(input, order, targetLevel) {
  const targetRank = LEVELS.indexOf(targetLevel);
  for (let step = 1; step <= order.length; step += 1) {
    const nextInput = applyExpansions(input, order.slice(0, step));
    const score = calculateLoadScore(nextInput);
    assertMatchesHalfUp(nextInput, score);
    if (LEVELS.indexOf(score.level) >= targetRank) {
      return { step, score };
    }
  }
  return null;
}

function firstNewItemCrossing(input, groupsById, order, targetLevel) {
  const targetRank = LEVELS.indexOf(targetLevel);
  for (let prefixLength = 0; prefixLength <= order.length; prefixLength += 1) {
    const nextInput = applyNewSkillGroups(
      input,
      groupsById,
      order.slice(0, prefixLength),
    );
    const score = calculateLoadScore(nextInput);
    assertMatchesHalfUp(nextInput, score);
    if (LEVELS.indexOf(score.level) >= targetRank) {
      return { prefixLength, score };
    }
  }
  return null;
}

function makeGroups(expansions) {
  return expansions.map(({ itemIndex, additionalTokens }, index) => ({
    id: `g${index}_i${itemIndex}`,
    items: [newSkill(additionalTokens)],
  }));
}

function verifyAgainstEnumeration(input, expansions) {
  const baseline = calculateLoadScore(input);
  assertMatchesHalfUp(input, baseline);

  const groups = makeGroups(expansions);
  const groupsById = new Map(groups.map((group) => [group.id, group]));
  const expansionRisk = calculateScoreExpansionOrderRisk(input, expansions);
  const groupBounds = calculateScoreGroupOrderBounds(input, groups);

  assert.deepEqual(expansionRisk.baseline, baseline);
  assert.deepEqual(
    groupBounds.map(({ threshold }) => threshold),
    THRESHOLDS,
  );

  const expansionOrders = permutations(expansions);
  const groupOrders = permutations(groups.map(({ id }) => id));
  const baselineRank = LEVELS.indexOf(baseline.level);

  const comparisons = [];

  for (let index = 0; index < THRESHOLDS.length; index += 1) {
    const threshold = THRESHOLDS[index];
    const level = LEVELS[index + 1];
    const groupBound = groupBounds[index];

    if (index + 1 <= baselineRank) {
      assert.equal(groupBound.status, "possible");
      assert.deepEqual(groupBound.earliest, { prefixLength: 0, order: [] });
      assert.deepEqual(groupBound.latest, { prefixLength: 0, order: [] });
      assert.equal(
        expansionRisk.levels.some((entry) => entry.level === level),
        false,
      );
      continue;
    }

    const expansionBound = expansionRisk.levels.find(
      (entry) => entry.level === level,
    );
    assert.ok(expansionBound, `missing expansion bound for ${level}`);
    assert.equal(LEVEL_TO_THRESHOLD.get(level), threshold);

    const expCrossings = expansionOrders
      .map((order) => ({
        order,
        crossing: firstExpansionCrossing(input, order, level),
      }))
      .filter(({ crossing }) => crossing !== null);

    if (expCrossings.length === 0) {
      assert.equal(expansionBound.status, "impossible");
      assert.equal(expansionBound.earliest, null);
      assert.equal(expansionBound.latest, null);
    } else {
      const expectedEarliest = Math.min(
        ...expCrossings.map(({ crossing }) => crossing.step),
      );
      const expectedLatest = Math.max(
        ...expCrossings.map(({ crossing }) => crossing.step),
      );
      assert.equal(expansionBound.status, "possible");
      assert.equal(expansionBound.earliest.step, expectedEarliest);
      assert.equal(expansionBound.latest.step, expectedLatest);

      for (const witness of [expansionBound.earliest, expansionBound.latest]) {
        const replayed = firstExpansionCrossing(input, witness.order, level);
        assert.notEqual(replayed, null);
        assert.equal(replayed.step, witness.step);
        assert.deepEqual(replayed.score, witness.score);
        assert.equal(replayed.score.contextCapacity, baseline.contextCapacity);
        assert.equal(replayed.score.itemCount, baseline.itemCount);
      }
    }

    const groupCrossings = groupOrders
      .map((order) => ({
        order,
        crossing: firstNewItemCrossing(input, groupsById, order, level),
      }))
      .filter(({ crossing }) => crossing !== null);

    if (groupCrossings.length === 0) {
      assert.equal(groupBound.status, "impossible");
      assert.equal(groupBound.earliest, null);
      assert.equal(groupBound.latest, null);
    } else {
      const expectedEarliest = Math.min(
        ...groupCrossings.map(({ crossing }) => crossing.prefixLength),
      );
      const expectedLatest = Math.max(
        ...groupCrossings.map(({ crossing }) => crossing.prefixLength),
      );
      assert.equal(groupBound.status, "possible");
      assert.equal(groupBound.earliest.prefixLength, expectedEarliest);
      assert.equal(groupBound.latest.prefixLength, expectedLatest);

      for (const witness of [groupBound.earliest, groupBound.latest]) {
        const replayed = firstNewItemCrossing(
          input,
          groupsById,
          witness.order,
          level,
        );
        assert.notEqual(replayed, null);
        assert.equal(replayed.prefixLength, witness.prefixLength);
        assert.ok(
          LEVELS.indexOf(replayed.score.level) >= LEVELS.indexOf(level),
        );
        assert.equal(replayed.score.contextCapacity, baseline.contextCapacity);
        assert.equal(
          replayed.score.itemCount,
          baseline.itemCount + witness.prefixLength,
        );
      }
    }

    if (expansionBound.status === "possible") {
      assert.equal(groupBound.status, "possible");
      assert.ok(
        groupBound.earliest.prefixLength <= expansionBound.earliest.step,
      );
      assert.ok(groupBound.latest.prefixLength <= expansionBound.latest.step);
    }

    comparisons.push({ level, expansionBound, groupBound });
  }

  return { baseline, expansionRisk, groupBounds, comparisons };
}

test("new items cross warnings earlier than expanding counted items with fixed resident capacity", () => {
  const input = {
    items: [
      { kind: "skill", tokens: 40, loaded: true },
      {
        kind: "skill",
        tokens: 60,
        loaded: false,
        inContext: true,
        resident: true,
      },
      { kind: "skill", tokens: 30, loaded: true },
      { kind: "skill", tokens: 20, loaded: true },
    ],
    freeContext: 1_940,
  };
  const expansions = [
    { itemIndex: 0, additionalTokens: 16 },
    { itemIndex: 1, additionalTokens: 12 },
    { itemIndex: 2, additionalTokens: 10 },
    { itemIndex: 3, additionalTokens: 8 },
  ];

  const { baseline, comparisons } = verifyAgainstEnumeration(input, expansions);
  assert.equal(baseline.contextCapacity, 2_000);
  assert.equal(baseline.itemCount, 4);
  assert.equal(baseline.display, "20.8");
  assert.equal(baseline.level, "good");

  const warning = comparisons.find(({ level }) => level === "warning");
  assert.ok(warning);
  assert.equal(warning.expansionBound.status, "possible");
  assert.equal(warning.groupBound.status, "possible");
  assert.equal(warning.expansionBound.earliest.step, 3);
  assert.equal(warning.expansionBound.latest.step, 4);
  assert.equal(warning.groupBound.earliest.prefixLength, 2);
  assert.equal(warning.groupBound.latest.prefixLength, 3);
  assert.ok(
    warning.groupBound.earliest.prefixLength <
      warning.expansionBound.earliest.step,
  );
  assert.ok(
    warning.groupBound.latest.prefixLength < warning.expansionBound.latest.step,
  );

  // Every step k with k new skills raises the raw score by exactly k / 2 over expansion.
  const expandedAll = calculateLoadScore(applyExpansions(input, expansions));
  const groups = makeGroups(expansions);
  const groupsById = new Map(groups.map((group) => [group.id, group]));
  const addedAll = calculateLoadScore(
    applyNewSkillGroups(
      input,
      groupsById,
      groups.map(({ id }) => id),
    ),
  );
  assert.equal(addedAll.contextCapacity, 2_000);
  assert.equal(expandedAll.contextCapacity, 2_000);
  assert.equal(addedAll.tokensUsed, expandedAll.tokensUsed);
  assert.equal(addedAll.itemCount - expandedAll.itemCount, expansions.length);
  assert.equal(addedAll.rawScore - expandedAll.rawScore, expansions.length / 2);
});

test("verifies a jump over two levels and unreachable thresholds", () => {
  const jumpInput = {
    items: [{ kind: "skill", tokens: 0, loaded: true }],
    totalContext: 1_000,
    multiplier: 5,
  };
  const jumpExpansions = [{ itemIndex: 0, additionalTokens: 400 }];
  const jump = verifyAgainstEnumeration(jumpInput, jumpExpansions);
  assert.equal(jump.baseline.display, "0.5");
  assert.equal(jump.baseline.level, "good");
  for (const { expansionBound, groupBound } of jump.comparisons) {
    assert.equal(expansionBound.status, "possible");
    assert.equal(expansionBound.earliest.step, 1);
    assert.equal(expansionBound.latest.step, 1);
    assert.equal(expansionBound.earliest.score.level, "strong-warning");
    assert.equal(groupBound.status, "possible");
    assert.equal(groupBound.earliest.prefixLength, 1);
    assert.equal(groupBound.latest.prefixLength, 1);
  }

  // Expansion cannot reach warning (score 24.5), while one new skill crosses at 25.
  const splitInput = {
    items: [{ kind: "skill", tokens: 0, loaded: true }],
    totalContext: 1_000,
    multiplier: 5,
  };
  const splitExpansions = [{ itemIndex: 0, additionalTokens: 96 }];
  const split = verifyAgainstEnumeration(splitInput, splitExpansions);
  const splitWarning = split.comparisons.find(
    ({ level }) => level === "warning",
  );
  assert.equal(splitWarning.expansionBound.status, "impossible");
  assert.equal(splitWarning.groupBound.status, "possible");
  assert.equal(splitWarning.groupBound.earliest.prefixLength, 1);
  assert.equal(splitWarning.groupBound.latest.prefixLength, 1);
  const splitSlowDown = split.comparisons.find(
    ({ level }) => level === "slow-down",
  );
  assert.equal(splitSlowDown.expansionBound.status, "impossible");
  assert.equal(splitSlowDown.groupBound.status, "impossible");
});

test("verifies half-up rounding threshold boundary for expansion vs new skill", () => {
  // With 1 resident skill at 0 tokens, totalContext 1000, multiplier 5:
  // Raw score = (itemCount + 0.5 * tokens) / 2.
  // Adding 97.8 tokens via expansion gives (1 + 48.9) / 2 = 24.95 -> displays "25" (warning).
  // Adding 97.6 tokens via expansion gives (1 + 48.8) / 2 = 24.9 -> displays "24.9" (good).
  // Adding 97.6 tokens as a new skill gives (2 + 48.8) / 2 = 25.4 -> displays "25.4" (warning).
  const input = {
    items: [{ kind: "skill", tokens: 0, loaded: true }],
    totalContext: 1_000,
    multiplier: 5,
  };

  const exactHalfUp = verifyAgainstEnumeration(input, [
    { itemIndex: 0, additionalTokens: 97.8 },
  ]);
  const warningAtHalfUp = exactHalfUp.comparisons.find(
    ({ level }) => level === "warning",
  );
  assert.equal(warningAtHalfUp.expansionBound.status, "possible");
  assert.equal(warningAtHalfUp.expansionBound.earliest.score.display, "25");
  assert.equal(warningAtHalfUp.expansionBound.earliest.score.level, "warning");

  const justBelow = verifyAgainstEnumeration(input, [
    { itemIndex: 0, additionalTokens: 97.6 },
  ]);
  const warningBelow = justBelow.comparisons.find(
    ({ level }) => level === "warning",
  );
  assert.equal(warningBelow.expansionBound.status, "impossible");
  assert.equal(warningBelow.groupBound.status, "possible");
  assert.equal(warningBelow.groupBound.earliest.prefixLength, 1);
  assert.equal(
    calculateLoadScore({
      ...input,
      items: [{ kind: "skill", tokens: 97.6, loaded: true }],
    }).display,
    "24.9",
  );
  assert.equal(
    calculateLoadScore({
      ...input,
      items: [...input.items, newSkill(97.6)],
    }).display,
    "25.4",
  );
});

test("anchors comparison in all five documented examples including 56.9 and 60K free space", () => {
  const examples = [
    {
      name: "20x900 in 1M total (14.5)",
      input: { items: loadedTools(20, 900), totalContext: 1_000_000 },
      expectedDisplay: "14.5",
      expectedRaw: 14.5,
      expectedLevel: "good",
      expansions: [
        { itemIndex: 0, additionalTokens: 15_000 },
        { itemIndex: 1, additionalTokens: 10_000 },
        { itemIndex: 2, additionalTokens: 12_000 },
      ],
    },
    {
      name: "20x300 in 200K total (17.5)",
      input: { items: loadedTools(20, 300), totalContext: 200_000 },
      expectedDisplay: "17.5",
      expectedRaw: 17.5,
      expectedLevel: "good",
      expansions: [
        { itemIndex: 0, additionalTokens: 2_500 },
        { itemIndex: 1, additionalTokens: 2_000 },
        { itemIndex: 2, additionalTokens: 1_000 },
      ],
    },
    {
      name: "20x900 in 200K total (32.5)",
      input: { items: loadedTools(20, 900), totalContext: 200_000 },
      expectedDisplay: "32.5",
      expectedRaw: 32.5,
      expectedLevel: "warning",
      expansions: [
        { itemIndex: 0, additionalTokens: 6_000 },
        { itemIndex: 1, additionalTokens: 4_000 },
        { itemIndex: 2, additionalTokens: 4_000 },
      ],
    },
    {
      name: "20x300 with 32K free (56.9)",
      input: { items: loadedTools(20, 300), freeContext: 32_000 },
      expectedDisplay: "56.9",
      expectedRaw: 56.875,
      expectedLevel: "slow-down",
      expansions: [
        { itemIndex: 0, additionalTokens: 1_000 },
        { itemIndex: 1, additionalTokens: 800 },
        { itemIndex: 2, additionalTokens: 600 },
      ],
    },
    {
      name: "20x900 with 60K free (85)",
      input: { items: loadedTools(20, 900), freeContext: 60_000 },
      expectedDisplay: "85",
      expectedRaw: 85,
      expectedLevel: "strong-warning",
      expansions: [
        { itemIndex: 0, additionalTokens: 500 },
        { itemIndex: 1, additionalTokens: 500 },
      ],
    },
  ];

  for (const example of examples) {
    const { baseline, groupBounds, expansionRisk } = verifyAgainstEnumeration(
      example.input,
      example.expansions,
    );
    assert.equal(baseline.display, example.expectedDisplay, example.name);
    assert.equal(baseline.rawScore, example.expectedRaw, example.name);
    assert.equal(baseline.level, example.expectedLevel, example.name);

    if (example.expectedLevel === "slow-down") {
      assert.equal(groupBounds[0].earliest.prefixLength, 0);
      assert.equal(groupBounds[1].earliest.prefixLength, 0);
      assert.equal(expansionRisk.levels.length, 1);
      assert.equal(expansionRisk.levels[0].level, "strong-warning");
    }
    if (example.expectedLevel === "strong-warning") {
      assert.deepEqual(expansionRisk.levels, []);
      assert.ok(
        groupBounds.every(
          ({ status, earliest, latest }) =>
            status === "possible" &&
            earliest.prefixLength === 0 &&
            latest.prefixLength === 0,
        ),
      );
    }
  }
});

test("handles unknown and zero capacity consistently across both APIs", () => {
  const inputs = [
    { items: loadedTools(1, 100) },
    { items: loadedTools(1, 100), freeContext: 0 },
    { items: loadedTools(1, 100), totalContext: 0 },
  ];
  const expansions = [{ itemIndex: 0, additionalTokens: 500 }];
  const groups = makeGroups(expansions);

  for (const input of inputs) {
    const expRisk = calculateScoreExpansionOrderRisk(input, expansions);
    const grpBounds = calculateScoreGroupOrderBounds(input, groups);

    assert.equal(expRisk.baseline.display, "unknown");
    assert.equal(expRisk.baseline.level, null);
    assert.ok(
      expRisk.levels.every(
        ({ status, earliest, latest }) =>
          status === "unknown" && earliest === null && latest === null,
      ),
    );
    assert.ok(
      grpBounds.every(
        ({ status, earliest, latest }) =>
          status === "unknown" && earliest === null && latest === null,
      ),
    );
  }
});

test("handles zero multiplier where only new items advance warning levels", () => {
  const input = {
    items: loadedTools(48, 100),
    totalContext: 10_000,
    multiplier: 0,
  };
  const expansions = [
    { itemIndex: 0, additionalTokens: 5_000 },
    { itemIndex: 1, additionalTokens: 4_000 },
    { itemIndex: 2, additionalTokens: 3_000 },
  ];

  const { baseline, comparisons } = verifyAgainstEnumeration(input, expansions);
  assert.equal(baseline.display, "24");
  assert.equal(baseline.level, "good");

  const warning = comparisons.find(({ level }) => level === "warning");
  assert.equal(warning.expansionBound.status, "impossible");
  assert.equal(warning.groupBound.status, "possible");
  assert.equal(warning.groupBound.earliest.prefixLength, 2);
  assert.equal(warning.groupBound.latest.prefixLength, 2);
});

test("keeps inputs pure without mutating caller objects", () => {
  const input = Object.freeze({
    items: Object.freeze([
      Object.freeze({ kind: "skill", tokens: 100, loaded: true }),
      Object.freeze({
        kind: "skill",
        tokens: 200,
        loaded: false,
        inContext: true,
        resident: true,
      }),
    ]),
    freeContext: 1_800,
  });
  const expansions = Object.freeze([
    Object.freeze({ itemIndex: 0, additionalTokens: 50 }),
    Object.freeze({ itemIndex: 1, additionalTokens: 100 }),
  ]);
  const groups = Object.freeze([
    Object.freeze({
      id: "s0",
      items: Object.freeze([Object.freeze(newSkill(50))]),
    }),
    Object.freeze({
      id: "s1",
      items: Object.freeze([Object.freeze(newSkill(100))]),
    }),
  ]);

  const expResult = calculateScoreExpansionOrderRisk(input, expansions);
  const grpResult = calculateScoreGroupOrderBounds(input, groups);
  assert.equal(expResult.baseline.contextCapacity, 2_000);
  assert.equal(grpResult.length, 3);
});
