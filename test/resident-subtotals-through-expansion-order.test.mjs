import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateScoreExpansionOrderRisk } from "../packages/core/src/score-expansion-order-risk.ts";
import { calculateScoreJointExpansion } from "../packages/core/src/score-joint-expansion.ts";

const LEVELS = ["good", "warning", "slow-down", "strong-warning"];

function buildRepresentation(measurement, entries, foldIds, plan) {
  const expandingIds = new Set(plan.map(({ id }) => id));
  for (const id of foldIds) {
    assert.ok(
      !expandingIds.has(id),
      `expanding item ${id} must never be folded into resident totals`,
    );
  }

  const folded = entries.filter(({ id }) => foldIds.has(id));
  const kept = entries.filter(({ id }) => !foldIds.has(id));
  const input = {
    ...measurement,
    items: kept.map(({ item }) => ({ ...item })),
    ...(folded.length > 0
      ? {
          residentCount: folded.length,
          residentTokens: folded.reduce(
            (sum, { item }) => sum + (item.residentTokens ?? item.tokens),
            0,
          ),
        }
      : {}),
  };

  const indexById = new Map(kept.map(({ id }, index) => [id, index]));
  const expansions = plan.map(({ id, additionalTokens }) => {
    const itemIndex = indexById.get(id);
    assert.notEqual(itemIndex, undefined, `missing expanding item: ${id}`);
    return { itemIndex, additionalTokens };
  });

  return { input, kept, expansions };
}

function remapById(order, entries) {
  return order.map(({ itemIndex, additionalTokens }) => ({
    id: entries[itemIndex].id,
    additionalTokens,
  }));
}

function sortedByIdentity(mappedOrder) {
  return [...mappedOrder].sort(
    (a, b) =>
      a.id.localeCompare(b.id) || a.additionalTokens - b.additionalTokens,
  );
}

function directPrefixScore(input, entries, mappedPrefix) {
  const additions = new Map();
  for (const { id, additionalTokens } of mappedPrefix) {
    additions.set(id, (additions.get(id) ?? 0) + additionalTokens);
  }
  const items = entries.map(({ id, item }) => {
    const add = additions.get(id) ?? 0;
    if (add === 0) return { ...item };
    return {
      ...item,
      tokens: item.tokens + add,
      ...(item.resident && item.residentTokens === undefined
        ? { residentTokens: item.tokens }
        : {}),
    };
  });
  return calculateLoadScore({ ...input, items });
}

function checkWitnessAgainstDirectScoring(
  label,
  targetLevel,
  witness,
  fullInput,
  fullEntries,
  variantInput,
  variantEntries,
) {
  assert.notEqual(witness, null, `${label}: expected witness`);
  const remappedOrder = remapById(witness.order, variantEntries);
  const targetRank = LEVELS.indexOf(targetLevel);

  let detectedStep = null;
  let detectedScore = null;

  for (
    let prefixLength = 0;
    prefixLength <= remappedOrder.length;
    prefixLength += 1
  ) {
    const prefix = remappedOrder.slice(0, prefixLength);
    const directFull = directPrefixScore(fullInput, fullEntries, prefix);
    const directVariant = directPrefixScore(
      variantInput,
      variantEntries,
      prefix,
    );
    assert.deepEqual(
      directVariant,
      directFull,
      `${label}: direct score mismatch at prefix ${prefixLength}`,
    );
    if (
      detectedStep === null &&
      prefixLength > 0 &&
      directFull.level !== null &&
      LEVELS.indexOf(directFull.level) >= targetRank
    ) {
      detectedStep = prefixLength;
      detectedScore = directFull;
    }
  }

  assert.equal(detectedStep, witness.step, `${label}: witness step`);
  assert.deepEqual(detectedScore, witness.score, `${label}: witness score`);
  return remappedOrder;
}

function verifyEquivalentRepresentations(
  measurement,
  entries,
  plan,
  foldSubsets,
  expected,
) {
  const full = buildRepresentation(measurement, entries, new Set(), plan);
  const fullJoint = calculateScoreJointExpansion(full.input, full.expansions);
  const fullRisk = calculateScoreExpansionOrderRisk(
    full.input,
    full.expansions,
  );

  assert.deepEqual(fullJoint.baseline, calculateLoadScore(full.input));
  assert.deepEqual(fullRisk.baseline, fullJoint.baseline);

  const expectedOrderSet = sortedByIdentity(plan);

  for (const foldIds of foldSubsets) {
    const foldSet = new Set(foldIds);
    const label =
      foldIds.length === 0 ? "listed" : `folded(${foldIds.join(",")})`;
    const variant = buildRepresentation(measurement, entries, foldSet, plan);
    const variantJoint = calculateScoreJointExpansion(
      variant.input,
      variant.expansions,
    );
    const variantRisk = calculateScoreExpansionOrderRisk(
      variant.input,
      variant.expansions,
    );

    assert.deepEqual(
      variantJoint.baseline,
      fullJoint.baseline,
      `${label}: joint baseline`,
    );
    assert.deepEqual(
      variantJoint.steps.map((step) => ({
        step: step.step,
        id: variant.kept[step.itemIndex].id,
        additionalTokens: step.additionalTokens,
        score: step.score,
      })),
      fullJoint.steps.map((step) => ({
        step: step.step,
        id: full.kept[step.itemIndex].id,
        additionalTokens: step.additionalTokens,
        score: step.score,
      })),
      `${label}: joint steps`,
    );
    assert.deepEqual(
      variantJoint.finalScore,
      fullJoint.finalScore,
      `${label}: joint finalScore`,
    );
    assert.deepEqual(
      variantJoint.firstCrossing === null
        ? null
        : {
            ...variantJoint.firstCrossing,
            itemIndex: undefined,
            id: variant.kept[variantJoint.firstCrossing.itemIndex].id,
          },
      fullJoint.firstCrossing === null
        ? null
        : {
            ...fullJoint.firstCrossing,
            itemIndex: undefined,
            id: full.kept[fullJoint.firstCrossing.itemIndex].id,
          },
      `${label}: joint firstCrossing`,
    );

    assert.deepEqual(
      variantRisk.baseline,
      fullRisk.baseline,
      `${label}: risk baseline`,
    );
    assert.equal(
      variantRisk.levels.length,
      fullRisk.levels.length,
      `${label}: level count`,
    );

    for (let i = 0; i < fullRisk.levels.length; i += 1) {
      const fullLevel = fullRisk.levels[i];
      const variantLevel = variantRisk.levels[i];
      assert.equal(variantLevel.level, fullLevel.level, `${label}: level name`);
      assert.equal(
        variantLevel.status,
        fullLevel.status,
        `${label} ${variantLevel.level}: status`,
      );
      assert.equal(
        variantLevel.earliest?.step ?? null,
        fullLevel.earliest?.step ?? null,
        `${label} ${variantLevel.level}: earliest step`,
      );
      assert.equal(
        variantLevel.latest?.step ?? null,
        fullLevel.latest?.step ?? null,
        `${label} ${variantLevel.level}: latest step`,
      );
      assert.deepEqual(
        variantLevel.earliest?.score ?? null,
        fullLevel.earliest?.score ?? null,
        `${label} ${variantLevel.level}: earliest score`,
      );
      assert.deepEqual(
        variantLevel.latest?.score ?? null,
        fullLevel.latest?.score ?? null,
        `${label} ${variantLevel.level}: latest score`,
      );

      if (variantLevel.status === "possible") {
        const earliestOrder = checkWitnessAgainstDirectScoring(
          `${label} ${variantLevel.level} earliest`,
          variantLevel.level,
          variantLevel.earliest,
          full.input,
          full.kept,
          variant.input,
          variant.kept,
        );
        const latestOrder = checkWitnessAgainstDirectScoring(
          `${label} ${variantLevel.level} latest`,
          variantLevel.level,
          variantLevel.latest,
          full.input,
          full.kept,
          variant.input,
          variant.kept,
        );

        // Compare by original identity multiset and monotonicity so tied witnesses
        // remain independent of shifted array indices.
        assert.deepEqual(
          sortedByIdentity(earliestOrder),
          expectedOrderSet,
          `${label} ${variantLevel.level} earliest: items`,
        );
        assert.deepEqual(
          sortedByIdentity(latestOrder),
          expectedOrderSet,
          `${label} ${variantLevel.level} latest: items`,
        );
        for (let j = 1; j < earliestOrder.length; j += 1) {
          assert.ok(
            earliestOrder[j - 1].additionalTokens >=
              earliestOrder[j].additionalTokens,
            `${label} ${variantLevel.level} earliest: descending sizes`,
          );
          assert.ok(
            latestOrder[j - 1].additionalTokens <=
              latestOrder[j].additionalTokens,
            `${label} ${variantLevel.level} latest: ascending sizes`,
          );
        }
      }
    }
  }

  if (expected) {
    assert.equal(fullJoint.baseline.display, expected.baselineDisplay);
    assert.equal(fullJoint.baseline.level, expected.baselineLevel);
    assert.equal(
      fullJoint.firstCrossing?.score.display ?? null,
      expected.jointCrossingDisplay,
    );
    assert.equal(
      fullJoint.firstCrossing?.to ?? null,
      expected.jointCrossingLevel,
    );
    assert.deepEqual(
      fullRisk.levels.map(({ level, status, earliest, latest }) => ({
        level,
        status,
        earliestStep: earliest?.step ?? null,
        earliestDisplay: earliest?.score.display ?? null,
        latestStep: latest?.step ?? null,
        latestDisplay: latest?.score.display ?? null,
      })),
      expected.levels,
    );
  }
}

test("partial compaction preserves expansion-order bounds and exact threshold crossings", () => {
  // Measured resident tokens:
  //   bg-a (400) + bg-b (500) + bg-c (500) + growing-lead (300) + retained-skill (600) = 2,300
  // contextCapacity = 17,700 + 2,300 = 20,000
  // Counted items = 8 (hidden-tool excluded). Default multiplier = 5.
  // score = (8 + 5 * tokens / 20,000 * 100) / 2 = 4 + tokens / 80
  // Baseline tokens = 400 + 500 + 500 + 800 + 600 + 200 + 100 + 100 = 3,200 -> 44 (warning)
  const entries = [
    {
      id: "bg-a",
      item: {
        kind: "tool",
        tokens: 400,
        loaded: true,
        resident: true,
        residentTokens: 400,
      },
    },
    {
      id: "growing-lead",
      item: {
        kind: "skill",
        tokens: 800,
        loaded: true,
        resident: true,
        residentTokens: 300,
      },
    },
    {
      id: "bg-b",
      item: {
        kind: "tool",
        tokens: 500,
        loaded: true,
        resident: true,
        residentTokens: 500,
      },
    },
    {
      id: "retained-skill",
      item: {
        kind: "skill",
        tokens: 600,
        loaded: false,
        inContext: true,
        resident: true,
        residentTokens: 600,
      },
    },
    {
      id: "fg-tie-1",
      item: { kind: "skill", tokens: 200, loaded: true },
    },
    {
      id: "hidden-tool",
      item: {
        kind: "tool",
        tokens: 999,
        loaded: true,
        definitionInContext: false,
      },
    },
    {
      id: "bg-c",
      item: {
        kind: "skill",
        tokens: 500,
        loaded: true,
        resident: true,
        residentTokens: 500,
      },
    },
    {
      id: "fg-small",
      item: { kind: "skill", tokens: 100, loaded: true },
    },
    {
      id: "fg-tie-2",
      item: { kind: "skill", tokens: 100, loaded: true },
    },
  ];

  // fg-tie-1 and growing-lead are tied at +480 so index shifts test tie independence.
  // Joint order step 1: 3,200 + 480 = 3,680 -> 50 exactly (slow-down).
  // Descending order step 3: 3,200 + 1,520 + 480 + 480 = 5,680 -> 75 exactly (strong-warning).
  const plan = [
    { id: "fg-tie-1", additionalTokens: 480 },
    { id: "fg-small", additionalTokens: 120 },
    { id: "growing-lead", additionalTokens: 480 },
    { id: "fg-tie-2", additionalTokens: 1_520 },
  ];

  verifyEquivalentRepresentations(
    { freeContext: 17_700 },
    entries,
    plan,
    [
      [],
      ["bg-a"],
      ["bg-b", "bg-c"],
      ["bg-a", "bg-b", "bg-c"],
      ["bg-a", "bg-c", "retained-skill"],
    ],
    {
      baselineDisplay: "44",
      baselineLevel: "warning",
      jointCrossingDisplay: "50",
      jointCrossingLevel: "slow-down",
      levels: [
        {
          level: "slow-down",
          status: "possible",
          earliestStep: 1,
          earliestDisplay: "63",
          latestStep: 2,
          latestDisplay: "51.5",
        },
        {
          level: "strong-warning",
          status: "possible",
          earliestStep: 3,
          earliestDisplay: "75",
          latestStep: 4,
          latestDisplay: "76.5",
        },
      ],
    },
  );
});

test("zero free space preserves warning steps across resident summary partitions", () => {
  // Measured resident tokens:
  //   bg-a (400) + bg-b (800) + bg-c (500) + growing-lead (100) + retained-skill (200) = 2,000
  // contextCapacity = 0 + 2,000 = 2,000
  // Counted items = 7 (hidden-tool excluded). multiplier = 0.2.
  // score = (7 + 0.2 * tokens / 2,000 * 100) / 2 = 3.5 + 0.005 * tokens
  // Baseline tokens = 400 + 800 + 500 + 400 + 200 + 100 + 100 = 2,500 -> 16 (good)
  const entries = [
    {
      id: "bg-a",
      item: {
        kind: "tool",
        tokens: 400,
        loaded: true,
        resident: true,
        residentTokens: 400,
      },
    },
    {
      id: "growing-lead",
      item: {
        kind: "skill",
        tokens: 400,
        loaded: true,
        resident: true,
        residentTokens: 100,
      },
    },
    {
      id: "bg-b",
      item: {
        kind: "tool",
        tokens: 800,
        loaded: true,
        resident: true,
        residentTokens: 800,
      },
    },
    {
      id: "hidden-tool",
      item: {
        kind: "tool",
        tokens: 900,
        loaded: true,
        definitionInContext: false,
      },
    },
    {
      id: "fg-tie-1",
      item: { kind: "skill", tokens: 100, loaded: true },
    },
    {
      id: "retained-skill",
      item: {
        kind: "skill",
        tokens: 200,
        loaded: false,
        inContext: true,
        resident: true,
        residentTokens: 200,
      },
    },
    {
      id: "bg-c",
      item: {
        kind: "skill",
        tokens: 500,
        loaded: true,
        resident: true,
        residentTokens: 500,
      },
    },
    {
      id: "fg-tie-2",
      item: { kind: "skill", tokens: 100, loaded: true },
    },
  ];

  // Ascending order hits every displayed threshold exactly:
  //   step 1: 4,300 -> 25 (warning)
  //   step 2: 9,300 -> 50 (slow-down)
  //   step 3: 14,300 -> 75 (strong-warning)
  const plan = [
    { id: "growing-lead", additionalTokens: 1_800 },
    { id: "fg-tie-1", additionalTokens: 5_000 },
    { id: "fg-tie-2", additionalTokens: 5_000 },
  ];

  verifyEquivalentRepresentations(
    { freeContext: 0, multiplier: 0.2 },
    entries,
    plan,
    [
      [],
      ["bg-a"],
      ["bg-b", "bg-c"],
      ["bg-a", "bg-b", "bg-c"],
      ["bg-b", "retained-skill"],
    ],
    {
      baselineDisplay: "16",
      baselineLevel: "good",
      jointCrossingDisplay: "25",
      jointCrossingLevel: "warning",
      levels: [
        {
          level: "warning",
          status: "possible",
          earliestStep: 1,
          earliestDisplay: "41",
          latestStep: 1,
          latestDisplay: "25",
        },
        {
          level: "slow-down",
          status: "possible",
          earliestStep: 2,
          earliestDisplay: "66",
          latestStep: 2,
          latestDisplay: "50",
        },
        {
          level: "strong-warning",
          status: "possible",
          earliestStep: 3,
          earliestDisplay: "75",
          latestStep: 3,
          latestDisplay: "75",
        },
      ],
    },
  );
});
