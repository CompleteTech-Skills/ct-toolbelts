import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateScoreMixedItemFit } from "../packages/core/src/score-mixed-item-fit.ts";
import { calculateStagedSkillGrowth } from "../packages/core/src/score-staged-skill-growth.ts";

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

function isCounted(item) {
  return (
    item.inContext !== false &&
    Boolean(item.loaded || item.resident || item.inContext) &&
    !(item.kind === "tool" && item.definitionInContext === false)
  );
}

function groupCount(group) {
  return group.items.filter(isCounted).length;
}

function groupTokens(group) {
  return group.items.filter(isCounted).reduce((sum, i) => sum + i.tokens, 0);
}

function replaySelection(initial, groups, selectedGroupIds) {
  const byId = new Map(groups.map((group) => [group.id, group]));
  return calculateLoadScore({
    ...initial,
    items: [
      ...initial.items,
      ...selectedGroupIds.flatMap((id) =>
        byId.get(id).items.map((item) => ({ ...item, resident: false })),
      ),
    ],
  });
}

function enumerateMixedFit(initial, groups, threshold = 25) {
  let maxItems = -1;
  let minTokens = Infinity;
  let optimumIds = [];
  let minCostIds = [];

  for (let mask = 0; mask < 1 << groups.length; mask += 1) {
    const selected = [];
    let itemCount = 0;
    let addedTokens = 0;
    for (let i = 0; i < groups.length; i += 1) {
      if ((mask & (1 << i)) !== 0) {
        selected.push(groups[i]);
        itemCount += groupCount(groups[i]);
        addedTokens += groupTokens(groups[i]);
      }
    }
    const score = calculateLoadScore({
      ...initial,
      items: [
        ...initial.items,
        ...selected.flatMap((group) =>
          group.items.map((item) => ({ ...item, resident: false })),
        ),
      ],
    });
    if (score.display !== "unknown" && Number(score.display) < threshold) {
      const ids = selected.map((group) => group.id).sort();
      if (itemCount > maxItems) {
        maxItems = itemCount;
        minTokens = addedTokens;
        optimumIds = [ids];
        minCostIds = [ids];
      } else if (itemCount === maxItems) {
        optimumIds.push(ids);
        if (addedTokens < minTokens) {
          minTokens = addedTokens;
          minCostIds = [ids];
        } else if (addedTokens === minTokens) {
          minCostIds.push(ids);
        }
      }
    }
  }

  return { maxItems, minTokens, optimumIds, minCostIds };
}

function assertMatchesEnumeration(initial, groups, threshold = 25) {
  const oracle = enumerateMixedFit(initial, groups, threshold);
  const actual = calculateScoreMixedItemFit(initial, groups, threshold);
  assert.equal(actual.threshold, threshold);
  assert.equal(actual.status, "fit");
  assert.equal(actual.maxItems, oracle.maxItems);

  const selectedSorted = [...actual.selectedGroupIds].sort();
  assert.ok(
    oracle.optimumIds.some(
      (ids) => JSON.stringify(ids) === JSON.stringify(selectedSorted),
    ),
    `selected groups [${actual.selectedGroupIds}] are not an enumerated optimum`,
  );

  const replayed = replaySelection(initial, groups, actual.selectedGroupIds);
  assert.equal(replayed.display, actual.display);
  assert.ok(Number(replayed.display) < threshold);
  assert.equal(
    actual.selectedGroupIds.reduce(
      (sum, id) => sum + groupCount(groups.find((g) => g.id === id)),
      0,
    ),
    actual.maxItems,
  );
  return { actual, oracle, replayed };
}

test("anchors baseline calculations in all five documented examples including 56.9", () => {
  const examples = [
    {
      capacity: 1_000_000,
      tokens: 900,
      rawScore: 14.5,
      display: "14.5",
      level: "good",
      threshold: 25,
    },
    {
      capacity: 200_000,
      tokens: 300,
      rawScore: 17.5,
      display: "17.5",
      level: "good",
      threshold: 25,
    },
    {
      capacity: 200_000,
      tokens: 900,
      rawScore: 32.5,
      display: "32.5",
      level: "warning",
      threshold: 50,
    },
    {
      capacity: 32_000,
      tokens: 300,
      rawScore: 56.875,
      display: "56.9",
      level: "slow-down",
      threshold: 75,
    },
    {
      capacity: 60_000,
      tokens: 900,
      rawScore: 85,
      display: "85",
      level: "strong-warning",
      threshold: 100,
    },
  ];

  for (const example of examples) {
    const initial = {
      totalContext: example.capacity,
      items: Array.from({ length: 20 }, () => tool(example.tokens)),
    };
    const score = calculateLoadScore(initial);
    assert.equal(score.itemCount, 20);
    assert.equal(score.tokensUsed, example.tokens * 20);
    assert.equal(score.contextCapacity, example.capacity);
    assert.equal(score.rawScore, example.rawScore);
    assert.equal(score.display, example.display);
    assert.equal(score.level, example.level);

    const staged = calculateStagedSkillGrowth({
      initial: { totalContext: example.capacity },
      items: initial.items.map((item, i) => ({ key: `tool-${i}`, item })),
      reads: [{ key: "tool-0", tokens: example.tokens }],
    });
    assert.deepEqual(staged.initial, score);
    assert.deepEqual(staged.steps[0].score, score);

    const groups = [
      { id: "pair", items: [tool(example.tokens), skill(example.tokens)] },
      { id: "single", items: [skill(example.tokens)] },
      { id: "small", items: [tool(example.tokens / 2)] },
    ];
    assertMatchesEnumeration(initial, groups, example.threshold);
  }
});

test("tracks mixed fit across definition reveal, skill expansion, and restoring contraction", () => {
  const fixedMeasurement = { freeContext: 900, multiplier: 5 };
  const startItems = [
    {
      key: "resident-skill",
      item: skill(40, { resident: true, residentTokens: 100 }),
    },
    { key: "code-tool", item: tool(0, { definitionInContext: false }) },
  ];

  const reads = [
    // Step 1: reveal the code-mode tool definition.
    { key: "code-tool", tokens: 20, definitionInContext: true },
    // Step 2: expand the resident skill.
    { key: "resident-skill", tokens: 65 },
    // Step 3: expand further, shrinking mixed fit again while staying below 25.
    { key: "resident-skill", tokens: 75 },
    // Step 4: contract the skill and hide the tool back to the original snapshot.
    { key: "resident-skill", tokens: 40 },
    { key: "code-tool", tokens: 0, definitionInContext: false },
  ];

  const staged = calculateStagedSkillGrowth({
    initial: fixedMeasurement,
    items: startItems,
    reads,
  });

  const groups = [
    { id: "pair", items: [tool(5), skill(5)] },
    { id: "tiny-skill", items: [skill(6)] },
    { id: "tiny-tool", items: [tool(12)] },
    {
      id: "mixed-with-hidden",
      items: [tool(50, { definitionInContext: false }), skill(10)],
    },
    {
      id: "hidden-only",
      items: [tool(40, { definitionInContext: false })],
    },
    {
      id: "unloaded-only",
      items: [skill(20, { loaded: false, inContext: false })],
    },
  ];

  const snapshots = [
    {
      label: "baseline",
      score: staged.initial,
      input: {
        ...fixedMeasurement,
        items: [
          skill(40, { resident: true, residentTokens: 100 }),
          tool(0, { definitionInContext: false }),
        ],
      },
    },
    {
      label: "definition-revealed",
      score: staged.steps[0].score,
      input: {
        ...fixedMeasurement,
        items: [
          skill(40, { resident: true, residentTokens: 100 }),
          tool(20, { definitionInContext: true }),
        ],
      },
    },
    {
      label: "skill-expanded-1",
      score: staged.steps[1].score,
      input: {
        ...fixedMeasurement,
        items: [
          skill(65, { resident: true, residentTokens: 100 }),
          tool(20, { definitionInContext: true }),
        ],
      },
    },
    {
      label: "skill-expanded-2",
      score: staged.steps[2].score,
      input: {
        ...fixedMeasurement,
        items: [
          skill(75, { resident: true, residentTokens: 100 }),
          tool(20, { definitionInContext: true }),
        ],
      },
    },
    {
      label: "skill-contracted",
      score: staged.steps[3].score,
      input: {
        ...fixedMeasurement,
        items: [
          skill(40, { resident: true, residentTokens: 100 }),
          tool(20, { definitionInContext: true }),
        ],
      },
    },
    {
      label: "restored",
      score: staged.steps[4].score,
      input: {
        ...fixedMeasurement,
        items: [
          skill(40, { resident: true, residentTokens: 100 }),
          tool(0, { definitionInContext: false }),
        ],
      },
    },
  ];

  const results = snapshots.map((snap) => {
    assert.deepEqual(snap.score, calculateLoadScore(snap.input));
    assert.equal(snap.score.contextCapacity, 1_000);
    const { actual, oracle } = assertMatchesEnumeration(snap.input, groups, 25);
    assert.equal(actual.selectedGroupIds.includes("hidden-only"), false);
    assert.equal(actual.selectedGroupIds.includes("unloaded-only"), false);
    return { label: snap.label, actual, oracle };
  });

  // Fit shrinks as the definition is revealed and the skill expands.
  assert.ok(results[0].actual.maxItems >= results[1].actual.maxItems);
  assert.ok(results[1].actual.maxItems >= results[2].actual.maxItems);
  assert.ok(results[2].actual.maxItems >= results[3].actual.maxItems);
  assert.ok(results[0].actual.maxItems > results[3].actual.maxItems);

  // Contraction restores the original choice exactly.
  assert.deepEqual(results[5].actual, results[0].actual);
});

test("chooses lower cost among equal-count optima deterministically", () => {
  const initial = {
    totalContext: 1_000,
    multiplier: 5,
    items: [skill(10)],
  };
  const groups = [
    { id: "expensive-a", items: [tool(40)] },
    { id: "cheap-b", items: [tool(20)] },
    { id: "medium-c", items: [skill(30)] },
    { id: "heavy-pair", items: [tool(35), skill(35)] },
  ];

  const { actual, oracle, replayed } = assertMatchesEnumeration(
    initial,
    groups,
    25,
  );
  const selectedSorted = [...actual.selectedGroupIds].sort();
  assert.ok(
    oracle.minCostIds.some(
      (ids) => JSON.stringify(ids) === JSON.stringify(selectedSorted),
    ),
    `expected a minimum-cost selection, got [${actual.selectedGroupIds}]`,
  );

  // Reversing input order yields the exact same result.
  const reversed = calculateScoreMixedItemFit(
    initial,
    [...groups].reverse(),
    25,
  );
  assert.deepEqual(reversed, actual);

  // Equal counts and equal costs with distinct items also remain order-independent.
  const tiedGroups = [
    { id: "d", items: [tool(15), skill(5)] },
    { id: "b", items: [skill(10), tool(10)] },
    { id: "a", items: [tool(20)] },
    { id: "c", items: [skill(20)] },
  ];
  const forward = assertMatchesEnumeration(initial, tiedGroups, 25).actual;
  const backward = calculateScoreMixedItemFit(
    initial,
    [...tiedGroups].reverse(),
    25,
  );
  assert.deepEqual(backward, forward);
  assert.equal(replayed.display, actual.display);
});

test("enforces half-up rounding ties strictly below 25, 50, and 75", () => {
  // With totalContext = 1,000, multiplier = 5, 1 item:
  // rawScore = (1 + 0.5 * tokens) / 2
  // rawScore = T - 0.05  => tokens = 4 * T - 2.2 (rounds half-up to T)
  // rawScore = T - 0.055 => tokens = 4 * T - 2.22 (displays T - 0.1)
  const cases = [
    {
      threshold: 25,
      tieTokens: 97.8,
      belowTokens: 97.78,
      belowDisplay: "24.9",
    },
    {
      threshold: 50,
      tieTokens: 197.8,
      belowTokens: 197.78,
      belowDisplay: "49.9",
    },
    {
      threshold: 75,
      tieTokens: 297.8,
      belowTokens: 297.78,
      belowDisplay: "74.9",
    },
  ];

  for (const { threshold, tieTokens, belowTokens, belowDisplay } of cases) {
    const initial = { items: [], totalContext: 1_000, multiplier: 5 };
    const tieGroup = { id: "rounds-to-threshold", items: [tool(tieTokens)] };
    const belowGroup = { id: "stays-below", items: [tool(belowTokens)] };

    const tieScore = calculateLoadScore({ ...initial, items: tieGroup.items });
    assert.equal(tieScore.display, String(threshold));

    const belowScore = calculateLoadScore({
      ...initial,
      items: belowGroup.items,
    });
    assert.equal(belowScore.display, belowDisplay);

    const { actual } = assertMatchesEnumeration(
      initial,
      [tieGroup, belowGroup],
      threshold,
    );
    assert.equal(actual.maxItems, 1);
    assert.deepEqual(actual.selectedGroupIds, ["stays-below"]);
    assert.equal(actual.display, belowDisplay);

    // A baseline snapshot already displaying the threshold returns at-boundary.
    const staged = calculateStagedSkillGrowth({
      initial: { totalContext: 1_000, multiplier: 5 },
      items: [{ key: "tool-a", item: tool(0, { definitionInContext: false }) }],
      reads: [{ key: "tool-a", tokens: tieTokens, definitionInContext: true }],
    });
    assert.equal(staged.steps[0].score.display, String(threshold));
    const atBoundary = calculateScoreMixedItemFit(
      { items: [tool(tieTokens)], totalContext: 1_000, multiplier: 5 },
      [belowGroup],
      threshold,
    );
    assert.deepEqual(atBoundary, {
      threshold,
      status: "at-boundary",
      maxItems: 0,
      selectedGroupIds: [],
      display: String(threshold),
    });
  }
});

test("keeps unknown capacity separate across staged reveals and all thresholds", () => {
  const staged = calculateStagedSkillGrowth({
    initial: { multiplier: 5 },
    items: [
      { key: "skill-a", item: skill(50) },
      { key: "code-tool", item: tool(0, { definitionInContext: false }) },
    ],
    reads: [
      { key: "code-tool", tokens: 30, definitionInContext: true },
      { key: "skill-a", tokens: 120 },
      { key: "skill-a", tokens: 50 },
    ],
  });

  const groups = [
    { id: "pair", items: [tool(10), skill(10)] },
    { id: "single", items: [tool(20)] },
  ];

  const snapshots = [
    { items: [skill(50), tool(0, { definitionInContext: false })] },
    { items: [skill(50), tool(30, { definitionInContext: true })] },
    { items: [skill(120), tool(30, { definitionInContext: true })] },
    { items: [skill(50), tool(30, { definitionInContext: true })] },
  ];

  for (let i = 0; i < snapshots.length; i += 1) {
    const score = i === 0 ? staged.initial : staged.steps[i - 1].score;
    assert.equal(score.display, "unknown");
    assert.equal(score.contextCapacity, null);
    assert.equal(score.level, null);
    if (i > 0) {
      assert.deepEqual(staged.steps[i - 1].crossings, {
        upward: [],
        downward: [],
      });
    }
    for (const threshold of [25, 50, 75]) {
      assert.deepEqual(
        calculateScoreMixedItemFit(snapshots[i], groups, threshold),
        {
          threshold,
          status: "unknown",
          maxItems: null,
          selectedGroupIds: [],
          display: "unknown",
        },
      );
    }
  }

  // Zero capacity is also treated as unknown.
  assert.deepEqual(
    calculateScoreMixedItemFit(
      { items: [skill(10)], totalContext: 0 },
      groups,
      25,
    ),
    {
      threshold: 25,
      status: "unknown",
      maxItems: null,
      selectedGroupIds: [],
      display: "unknown",
    },
  );
});
