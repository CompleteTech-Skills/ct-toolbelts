import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateLoadScoreMixedSequence } from "../packages/core/src/score-mixed-sequence.ts";
import { calculateScoreGroupOrderBounds } from "../packages/core/src/score-group-order-bounds.ts";

const THRESHOLDS = [25, 50, 75];

const tool = (tokens, extra = {}) => ({
  kind: "tool",
  tokens,
  loaded: true,
  definitionInContext: true,
  ...extra,
});

const skill = (tokens, extra = {}) => ({
  kind: "skill",
  tokens,
  loaded: true,
  ...extra,
});

/**
 * Replays mixed history and reconstructs the resulting baseline while keeping
 * the original measured capacity frozen.
 */
function runTurnoverAndReconstruct(
  initial,
  initialItems,
  historyBatches,
  finalItems,
) {
  const history = calculateLoadScoreMixedSequence({
    initial,
    items: initialItems,
    batches: historyBatches,
  });
  const reconstructed = {
    ...initial,
    items: finalItems.map(({ item }) => ({ ...item })),
  };
  assert.deepEqual(
    calculateLoadScore(reconstructed),
    history.steps.at(-1).score,
  );
  return { history, reconstructed, finalItems };
}

/**
 * Replays an order of groups as sequential addition batches and verifies every
 * step matches the direct prefix score. Returns the first prefix index (0 for
 * baseline) whose displayed score meets or exceeds threshold, or null.
 */
function replayOrderAndCompare(
  baseline,
  baselineItems,
  groups,
  order,
  threshold,
) {
  const byId = new Map(groups.map((group) => [group.id, group]));
  const batches = order.map((id) => ({
    additions: byId.get(id).items.map((item, itemIndex) => ({
      key: `${id}:${itemIndex}`,
      item: { ...item },
    })),
  }));
  const { items: _ignored, ...measurement } = baseline;
  const sequence = calculateLoadScoreMixedSequence({
    initial: measurement,
    items: baselineItems,
    batches,
  });

  const directInitial = calculateLoadScore(baseline);
  assert.deepEqual(sequence.initial, directInitial);

  let firstBatch = null;
  let firstDirect = null;
  if (Number(sequence.initial.display) >= threshold) firstBatch = 0;
  if (Number(directInitial.display) >= threshold) firstDirect = 0;

  for (let prefix = 1; prefix <= order.length; prefix += 1) {
    const added = order
      .slice(0, prefix)
      .flatMap((id) =>
        byId.get(id).items.map((item) => ({ ...item, resident: false })),
      );
    const direct = calculateLoadScore({
      ...measurement,
      items: [...baseline.items, ...added],
    });
    const stepScore = sequence.steps[prefix - 1].score;
    assert.deepEqual(stepScore, direct);
    if (firstBatch === null && Number(stepScore.display) >= threshold) {
      firstBatch = prefix;
    }
    if (firstDirect === null && Number(direct.display) >= threshold) {
      firstDirect = prefix;
    }
  }

  assert.equal(firstBatch, firstDirect);
  return firstBatch;
}

function assertBoundsMatchReplays(baseline, baselineItems, groups) {
  const bounds = calculateScoreGroupOrderBounds(baseline, groups);
  assert.deepEqual(
    bounds.map((bound) => bound.threshold),
    THRESHOLDS,
  );
  const baseScore = calculateLoadScore(baseline);

  for (const bound of bounds) {
    if (baseScore.contextCapacity === null || baseScore.contextCapacity === 0) {
      assert.equal(bound.status, "unknown");
      assert.equal(bound.earliest, null);
      assert.equal(bound.latest, null);
      continue;
    }

    if (bound.status === "impossible") {
      assert.equal(bound.earliest, null);
      assert.equal(bound.latest, null);
      assert.equal(
        replayOrderAndCompare(
          baseline,
          baselineItems,
          groups,
          groups.map((group) => group.id),
          bound.threshold,
        ),
        null,
      );
      continue;
    }

    assert.equal(bound.status, "possible");
    assert.ok(bound.earliest !== null);
    assert.ok(bound.latest !== null);
    assert.ok(bound.earliest.prefixLength <= bound.latest.prefixLength);

    if (Number(baseScore.display) >= bound.threshold) {
      assert.equal(bound.earliest.prefixLength, 0);
      assert.deepEqual(bound.earliest.order, []);
      assert.equal(bound.latest.prefixLength, 0);
      assert.deepEqual(bound.latest.order, []);
      assert.equal(
        replayOrderAndCompare(
          baseline,
          baselineItems,
          groups,
          [],
          bound.threshold,
        ),
        0,
      );
      continue;
    }

    assert.equal(
      replayOrderAndCompare(
        baseline,
        baselineItems,
        groups,
        bound.earliest.order,
        bound.threshold,
      ),
      bound.earliest.prefixLength,
    );
    assert.equal(
      replayOrderAndCompare(
        baseline,
        baselineItems,
        groups,
        bound.latest.order,
        bound.threshold,
      ),
      bound.latest.prefixLength,
    );
  }

  return bounds;
}

test("predicts attainable crossings at 25, 50, and 75 after resident expansion, retained unload, and clear", () => {
  const initial = { freeContext: 10_400 };
  const initialItems = [
    { key: "res", item: skill(600, { resident: true }) },
    { key: "temp", item: tool(800) },
  ];
  const historyBatches = [
    { changes: [{ key: "res", item: skill(800) }] },
    { removals: ["temp"] },
    { clears: ["temp"] },
  ];
  const finalItems = [
    {
      key: "res",
      item: skill(800, { resident: true, residentTokens: 600 }),
    },
    { key: "temp", item: tool(800, { loaded: false, inContext: false }) },
  ];

  const { history, reconstructed } = runTurnoverAndReconstruct(
    initial,
    initialItems,
    historyBatches,
    finalItems,
  );

  // Resident expansion kept original measured capacity (10_400 + 600).
  assert.equal(history.initial.contextCapacity, 11_000);
  assert.equal(history.steps[0].score.contextCapacity, 11_000);
  assert.equal(history.steps[0].score.tokensUsed, 1_600);
  // Retained unload keeps counting until cleared.
  assert.equal(history.steps[1].score.itemCount, 2);
  assert.equal(history.steps[1].score.tokensUsed, 1_600);
  assert.equal(history.steps[2].score.itemCount, 1);
  assert.equal(history.steps[2].score.tokensUsed, 800);
  assert.equal(history.steps[2].score.contextCapacity, 11_000);
  assert.equal(Number(history.steps[2].score.display) < 25, true);

  const groups = [
    { id: "small-a", items: [tool(150)] },
    { id: "small-b", items: [tool(200)] },
    { id: "mid", items: [tool(400), tool(100)] },
    { id: "heavy", items: [tool(1_400)] },
    { id: "extra", items: [tool(1_000)] },
  ];

  const bounds = assertBoundsMatchReplays(reconstructed, finalItems, groups);
  assert.equal(bounds[0].status, "possible");
  assert.ok(bounds[0].earliest.prefixLength < bounds[0].latest.prefixLength);
  assert.equal(bounds[1].status, "possible");
  assert.ok(bounds[1].earliest.prefixLength < bounds[1].latest.prefixLength);
  assert.equal(bounds[2].status, "possible");
  assert.ok(bounds[2].earliest.prefixLength < bounds[2].latest.prefixLength);
});

test("anchors turnover baseline checks in all five documented examples from decisions.md", () => {
  const examples = [
    {
      name: "20 tools of 900 tokens in 1M total context",
      measurement: { totalContext: 1_000_000 },
      itemTokens: 900,
      expectedDisplay: "14.5",
      expectedStatus: ["impossible", "impossible", "impossible"],
    },
    {
      name: "20 tools of 300 tokens in 200K total context",
      measurement: { totalContext: 200_000 },
      itemTokens: 300,
      expectedDisplay: "17.5",
      expectedStatus: ["impossible", "impossible", "impossible"],
    },
    {
      name: "20 tools of 900 tokens in 200K total context",
      measurement: { totalContext: 200_000 },
      itemTokens: 900,
      expectedDisplay: "32.5",
      expectedStatus: ["possible", "impossible", "impossible"],
    },
    {
      name: "20 tools of 300 tokens in 32K total context",
      measurement: { totalContext: 32_000 },
      itemTokens: 300,
      expectedDisplay: "56.9",
      expectedStatus: ["possible", "possible", "impossible"],
    },
    {
      name: "20 tools of 900 tokens in 60K free context",
      measurement: { freeContext: 60_000 },
      itemTokens: 900,
      expectedDisplay: "85",
      expectedStatus: ["possible", "possible", "possible"],
    },
  ];

  for (const example of examples) {
    // Verify the exact decisions.md anchor before running turnover.
    const anchor = calculateLoadScore({
      ...example.measurement,
      items: Array.from({ length: 20 }, () => tool(example.itemTokens)),
    });
    assert.equal(anchor.display, example.expectedDisplay, example.name);

    const measuredCapacity = anchor.contextCapacity;
    // Construct a freeContext or totalContext turnover whose capacity stays anchored.
    const initial =
      example.measurement.freeContext !== undefined
        ? { freeContext: example.measurement.freeContext - example.itemTokens }
        : { totalContext: example.measurement.totalContext };
    const initialItems = [
      { key: "res", item: skill(example.itemTokens, { resident: true }) },
      { key: "drop", item: tool(example.itemTokens) },
    ];
    const expandedTokens = example.itemTokens * 2;
    const historyBatches = [
      { changes: [{ key: "res", item: skill(expandedTokens) }] },
      { removals: ["drop"] },
      { clears: ["drop"] },
    ];
    const finalItems = [
      {
        key: "res",
        item: skill(expandedTokens, {
          resident: true,
          residentTokens: example.itemTokens,
        }),
      },
      {
        key: "drop",
        item: tool(example.itemTokens, { loaded: false, inContext: false }),
      },
    ];

    const { history, reconstructed } = runTurnoverAndReconstruct(
      initial,
      initialItems,
      historyBatches,
      finalItems,
    );
    assert.equal(
      history.steps.at(-1).score.contextCapacity,
      measuredCapacity,
      example.name,
    );

    // Remaining 18 tools of example.itemTokens in varied group sizes bring the
    // total back to 20 items (one expanded resident skill + 19? No: 18 tools +
    // 1 skill of 2*tokens = 19 items, 20*tokens). Compare against bounds.
    const groups = [
      { id: "g1", items: [tool(example.itemTokens)] },
      {
        id: "g2",
        items: [tool(example.itemTokens), tool(example.itemTokens)],
      },
      {
        id: "g3",
        items: [
          tool(example.itemTokens),
          tool(example.itemTokens),
          tool(example.itemTokens),
        ],
      },
      {
        id: "g4",
        items: Array.from({ length: 4 }, () => tool(example.itemTokens)),
      },
      {
        id: "g5",
        items: Array.from({ length: 4 }, () => tool(example.itemTokens)),
      },
      {
        id: "g6",
        items: Array.from({ length: 4 }, () => tool(example.itemTokens)),
      },
    ];
    const bounds = assertBoundsMatchReplays(reconstructed, finalItems, groups);
    assert.deepEqual(
      bounds.map((bound) => bound.status),
      example.expectedStatus,
      example.name,
    );
  }
});

test("reports initial crossings with prefixLength 0 when post-turnover baseline already meets thresholds", () => {
  const initial = { freeContext: 800 };
  const initialItems = [
    { key: "res", item: skill(200, { resident: true }) },
    { key: "old", item: tool(150) },
  ];
  const historyBatches = [
    { changes: [{ key: "res", item: skill(280) }] },
    { removals: ["old"] },
    { clears: ["old"] },
  ];
  const finalItems = [
    { key: "res", item: skill(280, { resident: true, residentTokens: 200 }) },
    { key: "old", item: tool(150, { loaded: false, inContext: false }) },
  ];

  const { history, reconstructed } = runTurnoverAndReconstruct(
    initial,
    initialItems,
    historyBatches,
    finalItems,
  );
  // (1 + 5 * 280 / 1000 * 100) / 2 = (1 + 140) / 2 = 70.5 -> already >= 25 and >= 50.
  assert.equal(history.steps.at(-1).score.display, "70.5");

  const groups = [
    { id: "light", items: [tool(10)] },
    { id: "push", items: [tool(100)] },
  ];
  const bounds = assertBoundsMatchReplays(reconstructed, finalItems, groups);
  assert.equal(bounds[0].earliest.prefixLength, 0);
  assert.equal(bounds[1].earliest.prefixLength, 0);
  assert.equal(bounds[2].status, "possible");
  assert.equal(bounds[2].earliest.prefixLength, 1);
  assert.deepEqual(bounds[2].earliest.order, ["push", "light"]);
  assert.equal(bounds[2].latest.prefixLength, 2);
  assert.deepEqual(bounds[2].latest.order, ["light", "push"]);
});

test("returns unknown bounds when context space is missing or zero after turnover", () => {
  for (const initial of [{}, { totalContext: 0 }]) {
    const initialItems = [
      { key: "res", item: skill(200, { resident: true }) },
      { key: "old", item: tool(100) },
    ];
    const historyBatches = [
      { changes: [{ key: "res", item: skill(300) }] },
      { removals: ["old"] },
      { clears: ["old"] },
    ];
    const finalItems = [
      { key: "res", item: skill(300, { resident: true, residentTokens: 200 }) },
      { key: "old", item: tool(100, { loaded: false, inContext: false }) },
    ];

    const { reconstructed } = runTurnoverAndReconstruct(
      initial,
      initialItems,
      historyBatches,
      finalItems,
    );
    const groups = [{ id: "a", items: [tool(50)] }];
    const bounds = assertBoundsMatchReplays(reconstructed, finalItems, groups);
    assert.ok(bounds.every((bound) => bound.status === "unknown"));
    assert.equal(
      replayOrderAndCompare(reconstructed, finalItems, groups, ["a"], 25),
      null,
    );
  }
});

test("ignores invisible tool definitions in both baseline turnover and grouped additions", () => {
  const initial = { freeContext: 9_500 };
  const initialItems = [
    { key: "res", item: skill(500, { resident: true }) },
    { key: "old", item: tool(400) },
    { key: "hidden-base", item: tool(2_000, { definitionInContext: false }) },
  ];
  const historyBatches = [
    { changes: [{ key: "res", item: skill(700) }] },
    { removals: ["old"] },
    { clears: ["old"] },
  ];
  const finalItems = [
    {
      key: "res",
      item: skill(700, { resident: true, residentTokens: 500 }),
    },
    { key: "old", item: tool(400, { loaded: false, inContext: false }) },
    { key: "hidden-base", item: tool(2_000, { definitionInContext: false }) },
  ];

  const { history, reconstructed } = runTurnoverAndReconstruct(
    initial,
    initialItems,
    historyBatches,
    finalItems,
  );
  assert.equal(history.steps.at(-1).score.itemCount, 1);
  assert.equal(history.steps.at(-1).score.tokensUsed, 700);
  assert.equal(history.steps.at(-1).score.contextCapacity, 10_000);
  assert.equal(Number(history.steps.at(-1).score.display) < 25, true);

  const groups = [
    { id: "invisible", items: [tool(5_000, { definitionInContext: false })] },
    {
      id: "mixed",
      items: [tool(500), tool(4_000, { definitionInContext: false })],
    },
    { id: "small", items: [tool(200)] },
  ];

  const bounds = assertBoundsMatchReplays(reconstructed, finalItems, groups);
  // Invisible-only group contributes 0, so it must come last in earliest and first in latest.
  assert.equal(bounds[0].earliest.order.at(-1), "invisible");
  assert.equal(bounds[0].latest.order[0], "invisible");
});

test("matches half-up tie crossings at 25, 50, and 75 after turnover", () => {
  const cases = [
    { threshold: 25, targetSum: 958, expectedDisplay: "25" },
    { threshold: 50, targetSum: 1_958, expectedDisplay: "50" },
    { threshold: 75, targetSum: 2_958, expectedDisplay: "75" },
  ];

  for (const tie of cases) {
    // At capacity 10_000 and multiplier 5, 2 items totalling targetSum give:
    //   (2 + 5 * targetSum / 10_000 * 100) / 2 = threshold - 0.05 (exact .95 tie).
    const baseExpanded = tie.targetSum - 10;
    const residentInit = 100;
    const initial = { freeContext: 10_000 - residentInit };
    const initialItems = [
      { key: "res", item: skill(residentInit, { resident: true }) },
      { key: "temp", item: tool(50) },
    ];
    const historyBatches = [
      { changes: [{ key: "res", item: skill(baseExpanded) }] },
      { removals: ["temp"] },
      { clears: ["temp"] },
    ];
    const finalItems = [
      {
        key: "res",
        item: skill(baseExpanded, {
          resident: true,
          residentTokens: residentInit,
        }),
      },
      { key: "temp", item: tool(50, { loaded: false, inContext: false }) },
    ];

    const { history, reconstructed } = runTurnoverAndReconstruct(
      initial,
      initialItems,
      historyBatches,
      finalItems,
    );
    assert.equal(history.steps.at(-1).score.contextCapacity, 10_000);
    assert.equal(history.steps.at(-1).score.level !== null, true);

    const groups = [
      { id: "tie", items: [tool(10)] },
      { id: "short", items: [tool(9)] },
    ];
    const tieScore = calculateLoadScore({
      ...reconstructed,
      items: [...reconstructed.items, tool(10)],
    });
    assert.ok(Math.abs(tieScore.rawScore - (tie.threshold - 0.05)) < 1e-12);
    assert.equal(tieScore.display, tie.expectedDisplay);

    const shortScore = calculateLoadScore({
      ...reconstructed,
      items: [...reconstructed.items, tool(9)],
    });
    assert.equal(Number(shortScore.display) < tie.threshold, true);

    const bounds = assertBoundsMatchReplays(reconstructed, finalItems, groups);
    const bound = bounds.find((entry) => entry.threshold === tie.threshold);
    assert.equal(bound.status, "possible");
    assert.equal(bound.earliest.prefixLength, 1);
    assert.deepEqual(bound.earliest.order, ["tie", "short"]);
    assert.equal(bound.latest.prefixLength, 2);
    assert.deepEqual(bound.latest.order, ["short", "tie"]);
  }
});
