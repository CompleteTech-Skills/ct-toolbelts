import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateScoreGroupOrderBounds } from "../packages/core/src/score-group-order-bounds.ts";
import { compareRetentionUncertainty } from "../packages/core/src/score-retention-uncertainty.ts";

const THRESHOLDS = [25, 50, 75];
const THRESHOLD_LEVEL = {
  25: "warning",
  50: "slow-down",
  75: "strong-warning",
};
const LEVEL_RANK = {
  good: 0,
  warning: 1,
  "slow-down": 2,
  "strong-warning": 3,
};

const tool = (tokens, extra = {}) => ({
  kind: "tool",
  tokens,
  loaded: true,
  ...extra,
});

const skill = (tokens, extra = {}) => ({
  kind: "skill",
  tokens,
  loaded: true,
  ...extra,
});

function permutations(values) {
  if (values.length < 2) return [values.slice()];
  return values.flatMap((value, index) =>
    permutations([...values.slice(0, index), ...values.slice(index + 1)]).map(
      (tail) => [value, ...tail],
    ),
  );
}

function subsets(values) {
  const result = [];
  for (let mask = 0; mask < 1 << values.length; mask += 1) {
    result.push(values.filter((_, bit) => (mask & (1 << bit)) !== 0));
  }
  return result;
}

function resolveRetention(input, uncertainIndexes, retainedIndexes) {
  const uncertain = new Set(uncertainIndexes);
  const retained = new Set(retainedIndexes);
  const { uncertainItemIndexes: _ignored, ...base } = input;
  return {
    ...base,
    items: input.items.map((item, index) => {
      if (!uncertain.has(index)) return item;
      return {
        ...item,
        inContext: retained.has(index),
        ...(item.resident && item.residentTokens === undefined
          ? {
              residentTokens:
                item.kind === "tool" && item.definitionInContext === false
                  ? 0
                  : item.tokens,
            }
          : {}),
      };
    }),
  };
}

function replayOrder(state, groups, order) {
  const byId = new Map(groups.map((group) => [group.id, group]));
  const scores = [];
  const added = [];
  scores.push(calculateLoadScore(state));
  for (const id of order) {
    const group = byId.get(id);
    assert.ok(group, `unknown witness group id: ${id}`);
    added.push(...group.items);
    scores.push(
      calculateLoadScore({
        ...state,
        items: [...state.items, ...added],
      }),
    );
  }
  return scores;
}

function firstCrossing(scores, threshold) {
  for (let length = 0; length < scores.length; length += 1) {
    if (Number(scores[length].display) >= threshold) return length;
  }
  return null;
}

function assertWitnessMatchesLevel(
  state,
  groups,
  threshold,
  witness,
  expectedCapacity,
) {
  const scores = replayOrder(state, groups, witness.order);
  const requiredRank = LEVEL_RANK[THRESHOLD_LEVEL[threshold]];
  for (let prefix = 0; prefix < witness.prefixLength; prefix += 1) {
    assert.equal(scores[prefix].contextCapacity, expectedCapacity);
    assert.ok(
      Number(scores[prefix].display) < threshold,
      `prefix ${prefix} reached ${scores[prefix].display} before ${witness.prefixLength} for threshold ${threshold}`,
    );
    assert.ok(
      LEVEL_RANK[scores[prefix].level] < requiredRank,
      `prefix ${prefix} level ${scores[prefix].level} reached ${THRESHOLD_LEVEL[threshold]} early`,
    );
  }
  const hit = scores[witness.prefixLength];
  assert.equal(hit.contextCapacity, expectedCapacity);
  assert.ok(
    Number(hit.display) >= threshold,
    `prefix ${witness.prefixLength} displayed ${hit.display}, expected >= ${threshold}`,
  );
  assert.ok(
    LEVEL_RANK[hit.level] >= requiredRank,
    `prefix ${witness.prefixLength} level ${hit.level}, expected >= ${THRESHOLD_LEVEL[threshold]}`,
  );
  for (
    let prefix = witness.prefixLength + 1;
    prefix < scores.length;
    prefix += 1
  ) {
    assert.equal(scores[prefix].contextCapacity, expectedCapacity);
  }
  return scores;
}

function checkJointBoundsByEnumeration(input, groups) {
  const uncertainIndexes = input.uncertainItemIndexes ?? [];
  const retention = compareRetentionUncertainty(input);
  const noneState = resolveRetention(input, uncertainIndexes, []);
  const allState = resolveRetention(input, uncertainIndexes, uncertainIndexes);

  assert.deepEqual(calculateLoadScore(noneState), retention.noneRetained);
  assert.deepEqual(calculateLoadScore(allState), retention.allRetained);

  const expectedCapacity = retention.noneRetained.contextCapacity;
  assert.equal(retention.allRetained.contextCapacity, expectedCapacity);

  const noneBounds = calculateScoreGroupOrderBounds(noneState, groups);
  const allBounds = calculateScoreGroupOrderBounds(allState, groups);
  const groupIds = groups.map((group) => group.id);
  const allOrders = permutations(groupIds);
  const allSubsets = subsets(uncertainIndexes);

  for (let i = 0; i < THRESHOLDS.length; i += 1) {
    const threshold = THRESHOLDS[i];
    const reachable = [];
    for (const retained of allSubsets) {
      const state = resolveRetention(input, uncertainIndexes, retained);
      const subsetBounds = calculateScoreGroupOrderBounds(state, groups)[i];
      for (const order of allOrders) {
        const scores = replayOrder(state, groups, order);
        for (const score of scores) {
          assert.equal(score.contextCapacity, expectedCapacity);
        }
        const prefix = firstCrossing(scores, threshold);
        if (prefix !== null) {
          reachable.push({ retained, order, prefix });
        }
      }
      if (subsetBounds.status === "possible") {
        assertWitnessMatchesLevel(
          state,
          groups,
          threshold,
          subsetBounds.earliest,
          expectedCapacity,
        );
        assertWitnessMatchesLevel(
          state,
          groups,
          threshold,
          subsetBounds.latest,
          expectedCapacity,
        );
      }
    }

    const allBound = allBounds[i];
    const noneBound = noneBounds[i];
    assert.equal(allBound.threshold, threshold);
    assert.equal(noneBound.threshold, threshold);

    if (reachable.length === 0) {
      assert.equal(allBound.status, "impossible");
      assert.equal(allBound.earliest, null);
      assert.equal(allBound.latest, null);
      assert.equal(noneBound.status, "impossible");
      assert.equal(noneBound.earliest, null);
      assert.equal(noneBound.latest, null);
      continue;
    }

    const expectedEarliest = Math.min(
      ...reachable.map((entry) => entry.prefix),
    );
    assert.equal(allBound.status, "possible");
    assert.equal(allBound.earliest.prefixLength, expectedEarliest);
    assertWitnessMatchesLevel(
      allState,
      groups,
      threshold,
      allBound.earliest,
      expectedCapacity,
    );

    const noneReachable = reachable.filter(
      (entry) => entry.retained.length === 0,
    );
    if (noneReachable.length === 0) {
      assert.equal(noneBound.status, "impossible");
      assert.equal(noneBound.earliest, null);
      assert.equal(noneBound.latest, null);
    } else {
      const expectedLatest = Math.max(
        ...noneReachable.map((entry) => entry.prefix),
      );
      assert.equal(noneBound.status, "possible");
      assert.equal(noneBound.latest.prefixLength, expectedLatest);
      assert.ok(
        allBound.earliest.prefixLength <= noneBound.latest.prefixLength,
      );
      assertWitnessMatchesLevel(
        noneState,
        groups,
        threshold,
        noneBound.latest,
        expectedCapacity,
      );
    }
  }

  return { retention, noneBounds, allBounds, noneState, allState };
}

test("enumerates group orders and retained subsets for joint earliest and latest warnings", () => {
  const input = {
    items: [
      skill(60, { loaded: false, inContext: false }),
      tool(90, { loaded: false, inContext: false }),
      skill(40, { loaded: true }),
    ],
    totalContext: 1_000,
    uncertainItemIndexes: [0, 1],
  };
  const groups = [
    { id: "alpha", items: [tool(70), skill(20)] },
    { id: "beta", items: [tool(110)] },
    { id: "gamma", items: [tool(30)] },
  ];

  const { retention, noneBounds, allBounds } = checkJointBoundsByEnumeration(
    input,
    groups,
  );
  assert.equal(retention.noneRetained.display, "10.5");
  assert.equal(retention.allRetained.display, "49");
  assert.equal(retention.levelsDiffer, true);
  assert.equal(allBounds[0].earliest.prefixLength, 0);
  assert.equal(noneBounds[0].latest.prefixLength, 2);
  assert.equal(allBounds[1].earliest.prefixLength, 1);
  assert.equal(noneBounds[1].latest.prefixLength, 3);
  assert.equal(allBounds[2].earliest.prefixLength, 1);
  assert.equal(noneBounds[2].status, "impossible");
});

test("handles thresholds reached before additions under all or only retained choices", () => {
  const alreadyWarning = {
    items: [
      tool(120, { loaded: true }),
      skill(80, { loaded: false, inContext: false }),
    ],
    totalContext: 1_000,
    uncertainItemIndexes: [1],
  };
  const groups = [
    { id: "small", items: [tool(5)] },
    { id: "mid", items: [tool(20)] },
  ];
  const { noneBounds, allBounds } = checkJointBoundsByEnumeration(
    alreadyWarning,
    groups,
  );
  assert.deepEqual(noneBounds[0], {
    threshold: 25,
    status: "possible",
    earliest: { prefixLength: 0, order: [] },
    latest: { prefixLength: 0, order: [] },
  });
  assert.deepEqual(allBounds[0], {
    threshold: 25,
    status: "possible",
    earliest: { prefixLength: 0, order: [] },
    latest: { prefixLength: 0, order: [] },
  });

  const retainedCrossesBeforeAdditions = {
    items: [
      tool(90, { loaded: true }),
      skill(100, { loaded: false, inContext: false }),
    ],
    totalContext: 1_000,
    uncertainItemIndexes: [1],
  };
  const crossed = checkJointBoundsByEnumeration(
    retainedCrossesBeforeAdditions,
    [
      { id: "g1", items: [tool(30)] },
      { id: "g2", items: [tool(40)] },
    ],
  );
  assert.equal(crossed.retention.noneRetained.level, "good");
  assert.equal(crossed.retention.allRetained.level, "warning");
  assert.equal(crossed.allBounds[0].earliest.prefixLength, 0);
  assert.deepEqual(crossed.allBounds[0].earliest.order, []);
  assert.equal(crossed.noneBounds[0].latest.prefixLength, 1);
});

test("replays skipped levels directly from good to strong-warning", () => {
  const input = {
    items: [skill(10, { loaded: false, inContext: false })],
    totalContext: 1_000,
    uncertainItemIndexes: [0],
  };
  const groups = [
    { id: "tiny", items: [tool(5)] },
    { id: "huge", items: [tool(320)] },
    { id: "note", items: [skill(10)] },
  ];

  const { allBounds, allState, noneBounds, noneState } =
    checkJointBoundsByEnumeration(input, groups);
  for (let i = 0; i < THRESHOLDS.length; i += 1) {
    assert.equal(allBounds[i].earliest.prefixLength, 1);
    assert.equal(allBounds[i].earliest.order[0], "huge");
    assert.equal(noneBounds[i].latest.prefixLength, 3);
    assert.equal(noneBounds[i].latest.order[2], "huge");
  }

  const allScores = replayOrder(allState, groups, allBounds[0].earliest.order);
  assert.equal(allScores[0].level, "good");
  assert.equal(allScores[1].level, "strong-warning");

  const noneScores = replayOrder(noneState, groups, noneBounds[0].latest.order);
  assert.equal(noneScores[0].level, "good");
  assert.equal(noneScores[1].level, "good");
  assert.equal(noneScores[2].level, "good");
  assert.equal(noneScores[3].level, "strong-warning");
});

test("ignores concealed code-mode tool definitions in uncertain items and groups", () => {
  const input = {
    items: [
      {
        kind: "tool",
        tokens: 800,
        loaded: false,
        inContext: false,
        definitionInContext: false,
      },
      skill(120, { loaded: false, inContext: false }),
    ],
    totalContext: 2_000,
    uncertainItemIndexes: [0, 1],
  };
  const groups = [
    {
      id: "hidden",
      items: [tool(900, { definitionInContext: false })],
    },
    { id: "visible-a", items: [tool(150)] },
    { id: "visible-b", items: [skill(100)] },
  ];

  const { retention, allState, noneState, allBounds, noneBounds } =
    checkJointBoundsByEnumeration(input, groups);
  assert.equal(retention.noneRetained.itemCount, 0);
  assert.equal(retention.noneRetained.tokensUsed, 0);
  assert.equal(retention.allRetained.itemCount, 1);
  assert.equal(retention.allRetained.tokensUsed, 120);
  assert.equal(retention.allRetained.display, "15.5");

  const hiddenOnlyScore = calculateLoadScore({
    ...allState,
    items: [...allState.items, ...groups[0].items],
  });
  assert.deepEqual(hiddenOnlyScore, retention.allRetained);

  const visibleScore = calculateLoadScore({
    ...noneState,
    items: [...noneState.items, ...groups[0].items, ...groups[1].items],
  });
  assert.equal(visibleScore.itemCount, 1);
  assert.equal(visibleScore.tokensUsed, 150);

  assert.equal(allBounds[0].earliest.prefixLength, 1);
  assert.equal(allBounds[0].earliest.order[0], "visible-a");
  assert.equal(noneBounds[0].latest.prefixLength, 3);
  assert.equal(noneBounds[0].latest.order[0], "hidden");
});

test("keeps unknown capacity unknown for both retention endpoints and order bounds", () => {
  const cases = [
    {
      name: "missing capacity",
      input: {
        items: [skill(100, { loaded: false, inContext: false })],
        uncertainItemIndexes: [0],
      },
    },
    {
      name: "zero totalContext",
      input: {
        items: [skill(100, { loaded: false, inContext: false })],
        totalContext: 0,
        uncertainItemIndexes: [0],
      },
    },
    {
      name: "zero freeContext",
      input: {
        items: [skill(100, { loaded: false, inContext: false })],
        freeContext: 0,
        uncertainItemIndexes: [0],
      },
    },
  ];
  const groups = [
    { id: "g1", items: [tool(200)] },
    { id: "g2", items: [skill(150)] },
  ];

  for (const { input } of cases) {
    const retention = compareRetentionUncertainty(input);
    assert.equal(retention.noneRetained.display, "unknown");
    assert.equal(retention.allRetained.display, "unknown");
    assert.equal(retention.noneRetained.level, null);
    assert.equal(retention.allRetained.level, null);
    assert.equal(retention.levelsDiffer, false);

    const noneState = resolveRetention(input, input.uncertainItemIndexes, []);
    const allState = resolveRetention(
      input,
      input.uncertainItemIndexes,
      input.uncertainItemIndexes,
    );
    for (const bound of [
      ...calculateScoreGroupOrderBounds(noneState, groups),
      ...calculateScoreGroupOrderBounds(allState, groups),
    ]) {
      assert.equal(bound.status, "unknown");
      assert.equal(bound.earliest, null);
      assert.equal(bound.latest, null);
    }
  }
});

test("anchors arithmetic to all five documented examples", () => {
  const examples = [
    {
      tokens: 900,
      totalContext: 1_000_000,
      rawScore: 14.5,
      display: "14.5",
      level: "good",
    },
    {
      tokens: 300,
      totalContext: 200_000,
      rawScore: 17.5,
      display: "17.5",
      level: "good",
    },
    {
      tokens: 900,
      totalContext: 200_000,
      rawScore: 32.5,
      display: "32.5",
      level: "warning",
    },
    {
      tokens: 300,
      totalContext: 32_000,
      rawScore: 56.875,
      display: "56.9",
      level: "slow-down",
    },
    {
      tokens: 900,
      totalContext: 60_000,
      rawScore: 85,
      display: "85",
      level: "strong-warning",
    },
  ];

  for (const { tokens, totalContext, rawScore, display, level } of examples) {
    const items = Array.from({ length: 20 }, () => tool(tokens));
    const input = { items, totalContext };
    const retention = compareRetentionUncertainty(input);
    assert.equal(retention.noneRetained.rawScore, rawScore);
    assert.equal(retention.noneRetained.display, display);
    assert.equal(retention.noneRetained.level, level);
    assert.deepEqual(retention.allRetained, retention.noneRetained);
    assert.equal(retention.levelsDiffer, false);

    const groups = items.map((item, index) => ({
      id: `g${String(index).padStart(2, "0")}`,
      items: [item],
    }));
    const bounds = calculateScoreGroupOrderBounds(
      { items: [], totalContext },
      groups,
    );
    for (const bound of bounds) {
      const expected = THRESHOLD_LEVEL[bound.threshold];
      if (LEVEL_RANK[level] >= LEVEL_RANK[expected]) {
        assert.equal(bound.status, "possible");
        assert.ok(bound.earliest.prefixLength <= groups.length);
        assert.equal(bound.latest.prefixLength, bound.earliest.prefixLength);
        assertWitnessMatchesLevel(
          { items: [], totalContext },
          groups,
          bound.threshold,
          bound.earliest,
          totalContext,
        );
      } else {
        assert.equal(bound.status, "impossible");
        assert.equal(bound.earliest, null);
        assert.equal(bound.latest, null);
      }
    }
  }
});

test("enforces half-up rounding boundaries at 25, 50, and 75 across retention and order", () => {
  const boundaries = [
    {
      threshold: 25,
      belowLevel: "good",
      atLevel: "warning",
      baseItems: 48,
      belowTokens: 17.6,
      atTokens: 18,
      baseDisplay: "24",
      belowDisplay: "24.9",
      atDisplay: "25",
    },
    {
      threshold: 50,
      belowLevel: "warning",
      atLevel: "slow-down",
      baseItems: 98,
      belowTokens: 17.6,
      atTokens: 18,
      baseDisplay: "49",
      belowDisplay: "49.9",
      atDisplay: "50",
    },
    {
      threshold: 75,
      belowLevel: "slow-down",
      atLevel: "strong-warning",
      baseItems: 148,
      belowTokens: 17.6,
      atTokens: 18,
      baseDisplay: "74",
      belowDisplay: "74.9",
      atDisplay: "75",
    },
  ];

  // Using totalContext = 10_000 and multiplier = 5, 1 item adds 0.5 and 1 token adds 0.025.
  // Adding 1 item with 17.6 tokens adds 0.94 (-> .94 -> rounds down to .9); 18 tokens adds 0.95 (-> .95 -> rounds up).
  for (const {
    threshold,
    belowLevel,
    atLevel,
    baseItems,
    belowTokens,
    atTokens,
    baseDisplay,
    belowDisplay,
    atDisplay,
  } of boundaries) {
    const initial = {
      items: Array.from({ length: baseItems }, () => tool(0)),
      totalContext: 10_000,
    };
    const baseScore = calculateLoadScore(initial);
    assert.equal(baseScore.display, baseDisplay);
    assert.equal(baseScore.level, belowLevel);

    const belowRetention = compareRetentionUncertainty({
      items: [
        ...initial.items,
        { kind: "skill", tokens: belowTokens, loaded: false, inContext: false },
      ],
      totalContext: 10_000,
      uncertainItemIndexes: [baseItems],
    });
    assert.equal(belowRetention.noneRetained.display, baseDisplay);
    assert.equal(belowRetention.allRetained.display, belowDisplay);
    assert.equal(belowRetention.allRetained.level, belowLevel);
    assert.equal(belowRetention.levelsDiffer, false);

    const atRetention = compareRetentionUncertainty({
      items: [
        ...initial.items,
        { kind: "skill", tokens: atTokens, loaded: false, inContext: false },
      ],
      totalContext: 10_000,
      uncertainItemIndexes: [baseItems],
    });
    assert.equal(atRetention.noneRetained.display, baseDisplay);
    assert.equal(atRetention.allRetained.display, atDisplay);
    assert.equal(atRetention.allRetained.level, atLevel);
    assert.equal(atRetention.levelsDiffer, true);

    const bounds = calculateScoreGroupOrderBounds(initial, [
      { id: "below", items: [tool(belowTokens)] },
      { id: "at", items: [tool(atTokens)] },
    ]);
    const index = THRESHOLDS.indexOf(threshold);
    assert.equal(bounds[index].status, "possible");
    assert.equal(bounds[index].earliest.prefixLength, 1);
    assert.deepEqual(bounds[index].earliest.order, ["at", "below"]);
    assert.equal(bounds[index].latest.prefixLength, 2);
    assert.deepEqual(bounds[index].latest.order, ["below", "at"]);
    assertWitnessMatchesLevel(
      initial,
      [
        { id: "below", items: [tool(belowTokens)] },
        { id: "at", items: [tool(atTokens)] },
      ],
      threshold,
      bounds[index].earliest,
      10_000,
    );
    assertWitnessMatchesLevel(
      initial,
      [
        { id: "below", items: [tool(belowTokens)] },
        { id: "at", items: [tool(atTokens)] },
      ],
      threshold,
      bounds[index].latest,
      10_000,
    );
  }
});

test("preserves the measured denominator across retention choices and resident group items", () => {
  const input = {
    items: [
      {
        kind: "skill",
        tokens: 180,
        loaded: false,
        inContext: false,
        resident: true,
        residentTokens: 120,
      },
      {
        kind: "tool",
        tokens: 90,
        loaded: false,
        inContext: false,
        resident: true,
        residentTokens: 80,
      },
      {
        kind: "tool",
        tokens: 400,
        loaded: false,
        inContext: false,
        definitionInContext: false,
        resident: true,
      },
      skill(50, { loaded: false, inContext: false }),
    ],
    freeContext: 1_000,
    residentTokens: 100,
    residentCount: 1,
    uncertainItemIndexes: [0, 1, 2, 3],
  };
  const groups = [
    { id: "res-group", items: [tool(120, { resident: true })] },
    { id: "plain-group", items: [skill(100)] },
  ];

  // Expected measured capacity = freeContext (1000) + unlisted (100) + residentTokens (120 + 80 + 0) = 1300.
  const retention = compareRetentionUncertainty(input);
  assert.equal(retention.noneRetained.contextCapacity, 1_300);
  assert.equal(retention.allRetained.contextCapacity, 1_300);
  assert.equal(retention.noneRetained.itemCount, 1);
  assert.equal(retention.noneRetained.tokensUsed, 100);
  assert.equal(retention.allRetained.itemCount, 4);
  assert.equal(retention.allRetained.tokensUsed, 420);

  // Verify the measured denominator stays at 1300 when comparing against groups without resident markers.
  const nonResidentGroups = groups.map((group) => ({
    ...group,
    items: group.items.map((item) => ({ ...item, resident: false })),
  }));
  const noneState = resolveRetention(input, input.uncertainItemIndexes, []);
  const allState = resolveRetention(
    input,
    input.uncertainItemIndexes,
    input.uncertainItemIndexes,
  );
  for (const state of [noneState, allState]) {
    const bounds = calculateScoreGroupOrderBounds(state, groups);
    for (let i = 0; i < THRESHOLDS.length; i += 1) {
      if (bounds[i].status !== "possible") continue;
      assertWitnessMatchesLevel(
        state,
        nonResidentGroups,
        THRESHOLDS[i],
        bounds[i].earliest,
        1_300,
      );
      assertWitnessMatchesLevel(
        state,
        nonResidentGroups,
        THRESHOLDS[i],
        bounds[i].latest,
        1_300,
      );
    }
  }
});
