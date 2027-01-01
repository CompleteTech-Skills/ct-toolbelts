import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { explainLoadScoreChange } from "../packages/core/src/score-change-attribution.ts";
import { calculateLoadScoreSequence } from "../packages/core/src/score-load-sequence.ts";

const EPSILON = 1e-12;

const LEVELS = ["good", "warning", "slow-down", "strong-warning"];

function tool(tokens, extra = {}) {
  return {
    kind: "tool",
    tokens,
    loaded: true,
    definitionInContext: true,
    ...extra,
  };
}

function skill(tokens, extra = {}) {
  return {
    kind: "skill",
    tokens,
    loaded: true,
    ...extra,
  };
}

function tools(count, tokens, extra = {}) {
  return Array.from({ length: count }, () => tool(tokens, extra));
}

function assertClose(actual, expected, message) {
  assert.ok(
    Math.abs(actual - expected) <= EPSILON,
    `${message}: expected ${expected}, got ${actual}`,
  );
}

function expectedCrossedLevels(beforeLevel, afterLevel) {
  if (beforeLevel === null || afterLevel === null) return [];
  const start = LEVELS.indexOf(beforeLevel);
  const end = LEVELS.indexOf(afterLevel);
  if (start === end) return [];
  return start < end
    ? LEVELS.slice(start + 1, end + 1)
    : LEVELS.slice(end, start).reverse();
}

function expectedFirstReached(scores) {
  const reached = { warning: null, slowDown: null, strongWarning: null };
  for (let step = 0; step < scores.length; step += 1) {
    const rank = LEVELS.indexOf(scores[step].level);
    if (rank >= 1 && reached.warning === null) reached.warning = step;
    if (rank >= 2 && reached.slowDown === null) reached.slowDown = step;
    if (rank >= 3 && reached.strongWarning === null) {
      reached.strongWarning = step;
    }
  }
  return reached;
}

function rebuildPrefixes(initial, groups) {
  const prefixes = [
    {
      ...initial,
      items: initial.items.map((item) => ({ ...item })),
    },
  ];
  const additions = [];
  for (const group of groups) {
    for (const item of group) {
      additions.push({ ...item, resident: false });
    }
    prefixes.push({
      ...initial,
      items: [
        ...initial.items.map((item) => ({ ...item })),
        ...additions.map((item) => ({ ...item })),
      ],
    });
  }
  return prefixes;
}

function reconcileSequence(initial, groups) {
  const snapshot = structuredClone({ initial, groups });
  const sequence = calculateLoadScoreSequence({ initial, groups });
  const prefixes = rebuildPrefixes(initial, groups);
  const sequenceScores = [
    sequence.initial,
    ...sequence.steps.map((step) => step.score),
  ];

  assert.deepEqual(
    { initial, groups },
    snapshot,
    "sequence call must not mutate input",
  );
  assert.equal(sequenceScores.length, prefixes.length);

  const multiplier = initial.multiplier ?? 5;
  const capacity = sequence.initial.contextCapacity;
  const attributions = [];
  let sumRawDeltas = 0;
  let sumCountDeltas = 0;
  let sumTokenDeltas = 0;

  for (let index = 0; index < prefixes.length; index += 1) {
    const rebuiltScore = calculateLoadScore(prefixes[index]);
    assert.deepEqual(
      sequenceScores[index],
      rebuiltScore,
      `step ${index} must match prefix rebuilt from original measurement`,
    );
    assert.equal(
      rebuiltScore.contextCapacity,
      capacity,
      `step ${index} must keep context capacity fixed`,
    );
  }

  for (let step = 1; step < prefixes.length; step += 1) {
    const beforeInput = prefixes[step - 1];
    const afterInput = prefixes[step];
    const attribution = explainLoadScoreChange(beforeInput, afterInput);
    attributions.push(attribution);

    assert.deepEqual(attribution.before, sequenceScores[step - 1]);
    assert.deepEqual(attribution.after, sequenceScores[step]);
    assert.deepEqual(
      attribution.components.map((part) => part.name),
      ["item-count", "occupied-tokens", "available-capacity", "multiplier"],
    );

    const [countPart, tokenPart, capacityPart, multiplierPart] =
      attribution.components;
    const expectedCountDelta =
      (attribution.after.itemCount - attribution.before.itemCount) / 2;
    const expectedTokenDelta =
      (multiplier *
        100 *
        (attribution.after.tokensUsed - attribution.before.tokensUsed)) /
      (2 * capacity);

    assertClose(
      countPart.delta,
      expectedCountDelta,
      `step ${step} count delta`,
    );
    assertClose(
      tokenPart.delta,
      expectedTokenDelta,
      `step ${step} token delta`,
    );
    assert.equal(capacityPart.delta, 0, `step ${step} capacity delta`);
    assert.equal(multiplierPart.delta, 0, `step ${step} multiplier delta`);

    assert.equal(countPart.fromScore, attribution.before.rawScore);
    assert.equal(tokenPart.fromScore, countPart.toScore);
    assert.equal(capacityPart.fromScore, tokenPart.toScore);
    assert.equal(multiplierPart.fromScore, capacityPart.toScore);
    assert.equal(multiplierPart.toScore, attribution.after.rawScore);

    const stepRawSum = attribution.components.reduce(
      (sum, part) => sum + part.delta,
      0,
    );
    const stepRawDiff =
      attribution.after.rawScore - attribution.before.rawScore;
    assertClose(
      stepRawSum,
      stepRawDiff,
      `step ${step} raw component sum vs raw difference`,
    );

    assert.deepEqual(
      attribution.crossedLevels,
      expectedCrossedLevels(attribution.before.level, attribution.after.level),
      `step ${step} crossed levels`,
    );

    sumRawDeltas += stepRawSum;
    sumCountDeltas += countPart.delta;
    sumTokenDeltas += tokenPart.delta;
  }

  const last = sequenceScores.at(-1);
  assertClose(
    sumRawDeltas,
    last.rawScore - sequence.initial.rawScore,
    "sum of step raw changes vs endpoint difference",
  );
  assertClose(
    sumCountDeltas,
    (last.itemCount - sequence.initial.itemCount) / 2,
    "sum of count contributions vs endpoint count difference",
  );
  assertClose(
    sumTokenDeltas,
    (multiplier * 100 * (last.tokensUsed - sequence.initial.tokensUsed)) /
      (2 * capacity),
    "sum of token contributions vs endpoint token difference",
  );
  assert.deepEqual(sequence.firstReached, expectedFirstReached(sequenceScores));

  return { sequence, attributions };
}

test("reconciles consecutive groups across all five settled examples", async (t) => {
  const examples = [
    {
      name: "14.5 at 1M total context",
      initial: { items: [], totalContext: 1_000_000 },
      groups: [tools(7, 900), tools(6, 900), tools(7, 900)],
      rawScore: 14.5,
      display: "14.5",
      level: "good",
      reached: { warning: null, slowDown: null, strongWarning: null },
    },
    {
      name: "17.5 at 200K total context",
      initial: { items: [], totalContext: 200_000 },
      groups: [tools(7, 300), tools(6, 300), tools(7, 300)],
      rawScore: 17.5,
      display: "17.5",
      level: "good",
      reached: { warning: null, slowDown: null, strongWarning: null },
    },
    {
      name: "32.5 at 200K total context",
      initial: { items: [], totalContext: 200_000 },
      groups: [tools(7, 900), tools(6, 900), tools(7, 900)],
      rawScore: 32.5,
      display: "32.5",
      level: "warning",
      reached: { warning: 3, slowDown: null, strongWarning: null },
    },
    {
      name: "56.875 displayed as 56.9 at 32K free context",
      initial: { items: [], freeContext: 32_000 },
      groups: [tools(7, 300), tools(6, 300), tools(7, 300)],
      rawScore: 56.875,
      display: "56.9",
      level: "slow-down",
      reached: { warning: 2, slowDown: 3, strongWarning: null },
    },
    {
      name: "85 at 60K free context",
      initial: { items: [], freeContext: 60_000 },
      groups: [tools(7, 900), tools(6, 900), tools(7, 900)],
      rawScore: 85,
      display: "85",
      level: "strong-warning",
      reached: { warning: 1, slowDown: 2, strongWarning: 3 },
    },
  ];

  for (const example of examples) {
    await t.test(example.name, () => {
      const { sequence } = reconcileSequence(example.initial, example.groups);
      const endpoint = sequence.steps.at(-1).score;

      assertClose(endpoint.rawScore, example.rawScore, "endpoint rawScore");
      assert.equal(endpoint.display, example.display);
      assert.equal(endpoint.level, example.level);
      assert.deepEqual(sequence.firstReached, example.reached);
    });
  }
});

test("reconciles retained text, invisible tool definition, zero-cost items, and a two-level jump", () => {
  const initial = {
    items: [
      skill(400, { loaded: false, inContext: true, resident: true }),
      skill(500, { loaded: false, inContext: false }),
    ],
    freeContext: 10_000,
  };
  const groups = [
    [tool(800, { definitionInContext: false })],
    [skill(0), tool(0)],
    [tool(2_000, { resident: true })],
    [],
  ];

  const { sequence, attributions } = reconcileSequence(initial, groups);

  assert.equal(sequence.initial.contextCapacity, 10_400);
  assert.equal(sequence.initial.itemCount, 1);
  assert.equal(sequence.initial.tokensUsed, 400);
  assert.equal(sequence.initial.level, "good");

  // Step 1: invisible code-mode tool definition contributes nothing.
  assert.deepEqual(
    attributions[0].components.map((part) => part.delta),
    [0, 0, 0, 0],
  );
  assert.deepEqual(attributions[0].crossedLevels, []);

  // Step 2: two zero-cost items add count only (2 / 2 = +1).
  assertClose(attributions[1].components[0].delta, 1, "zero-cost count delta");
  assert.equal(attributions[1].components[1].delta, 0);
  assert.equal(attributions[1].components[2].delta, 0);
  assert.equal(attributions[1].components[3].delta, 0);
  assert.deepEqual(attributions[1].crossedLevels, []);

  // Step 3: added item flagged resident stays non-resident; crosses warning and slow-down together.
  assert.equal(sequence.steps[2].score.contextCapacity, 10_400);
  assertClose(attributions[2].components[0].delta, 0.5, "step 3 count delta");
  assertClose(
    attributions[2].components[1].delta,
    (5 * 100 * 2_000) / (2 * 10_400),
    "step 3 token delta",
  );
  assert.deepEqual(attributions[2].crossedLevels, ["warning", "slow-down"]);
  assert.deepEqual(sequence.firstReached, {
    warning: 3,
    slowDown: 3,
    strongWarning: null,
  });

  // Step 4: empty group leaves all components and display unchanged.
  assert.deepEqual(
    attributions[3].components.map((part) => part.delta),
    [0, 0, 0, 0],
  );
  assert.deepEqual(attributions[3].crossedLevels, []);
});

test("uses half-up display boundaries even when repeated additions leave the display unchanged", () => {
  const initial = {
    items: [skill(9_779)],
    totalContext: 100_000,
  };
  const groups = [
    [tool(1_000, { definitionInContext: false })],
    [skill(500, { loaded: false })],
    [skill(0)],
  ];

  const { sequence, attributions } = reconcileSequence(initial, groups);

  assert.equal(sequence.initial.display, "24.9");
  assert.equal(sequence.initial.level, "good");
  assert.equal(sequence.steps[0].score.display, "24.9");
  assert.equal(sequence.steps[1].score.display, "24.9");
  assert.deepEqual(attributions[0].crossedLevels, []);
  assert.deepEqual(attributions[1].crossedLevels, []);

  // Zero-token counted addition moves from 24.9475 ("24.9") to 25.4475 ("25.4").
  assert.equal(sequence.steps[2].score.display, "25.4");
  assert.deepEqual(attributions[2].crossedLevels, ["warning"]);
  assert.deepEqual(sequence.firstReached, {
    warning: 3,
    slowDown: null,
    strongWarning: null,
  });

  // Exact half-up boundary: 24.94975 -> "24.9" (good), 24.95 -> "25" (warning), 24.95025 -> "25" (warning).
  const below = { items: [skill(9_779.9)], totalContext: 100_000 };
  const exact = { items: [skill(9_780)], totalContext: 100_000 };
  const above = { items: [skill(9_780.1)], totalContext: 100_000 };

  const toBoundary = explainLoadScoreChange(below, exact);
  assert.equal(toBoundary.before.display, "24.9");
  assert.equal(toBoundary.after.display, "25");
  assert.deepEqual(toBoundary.crossedLevels, ["warning"]);
  assert.equal(toBoundary.components[0].delta, 0);
  assertClose(
    toBoundary.components[1].delta,
    (5 * 100 * 0.1) / (2 * 100_000),
    "half-up boundary token delta",
  );

  const pastBoundary = explainLoadScoreChange(exact, above);
  assert.equal(pastBoundary.before.display, "25");
  assert.equal(pastBoundary.after.display, "25");
  assert.deepEqual(pastBoundary.crossedLevels, []);
  assertClose(
    pastBoundary.components[1].delta,
    (5 * 100 * 0.1) / (2 * 100_000),
    "past half-up boundary token delta",
  );
});

test("keeps a custom multiplier fixed and attributes only count and token changes", () => {
  const initial = {
    items: [skill(500, { resident: true })],
    freeContext: 19_500,
    multiplier: 8,
  };
  const groups = [[tool(1_000)], [skill(500), tool(500)]];

  const { sequence, attributions } = reconcileSequence(initial, groups);

  assert.equal(sequence.initial.contextCapacity, 20_000);
  assert.equal(attributions[0].components[3].delta, 0);
  assert.equal(attributions[1].components[3].delta, 0);
  assertClose(
    attributions[0].components[1].delta,
    (8 * 100 * 1_000) / (2 * 20_000),
    "custom multiplier step 1 token delta",
  );
  assertClose(
    attributions[1].components[1].delta,
    (8 * 100 * 1_000) / (2 * 20_000),
    "custom multiplier step 2 token delta",
  );
});

test("keeps attribution unavailable across every step when capacity is unknown", () => {
  const initial = { items: [] };
  const groups = [[tool(900)], [skill(300)]];
  const sequence = calculateLoadScoreSequence({ initial, groups });
  const prefixes = rebuildPrefixes(initial, groups);

  assert.equal(sequence.initial.display, "unknown");
  assert.deepEqual(sequence.firstReached, {
    warning: null,
    slowDown: null,
    strongWarning: null,
  });

  for (let step = 1; step < prefixes.length; step += 1) {
    const attribution = explainLoadScoreChange(
      prefixes[step - 1],
      prefixes[step],
    );
    assert.equal(attribution.before.display, "unknown");
    assert.equal(attribution.after.display, "unknown");
    assert.ok(attribution.components.every((part) => part.delta === null));
    assert.deepEqual(attribution.crossedLevels, []);
  }
});
