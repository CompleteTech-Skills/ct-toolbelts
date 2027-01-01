import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateUnavoidableRemovals } from "../packages/core/src/score-unavoidable-removals.ts";

function makeTool(id, tokens, extra = {}) {
  return { id, item: { kind: "tool", tokens, loaded: true, ...extra } };
}

function makeSkill(id, tokens, extra = {}) {
  return { id, item: { kind: "skill", tokens, loaded: true, ...extra } };
}

function buildRepresentations(
  unchangedResidents,
  explicitEntries,
  contextOptions,
  partlySummarizedCount,
) {
  const sumTokens = (entries) =>
    entries.reduce((total, entry) => total + entry.item.tokens, 0);

  const listedEntries = [...unchangedResidents, ...explicitEntries];
  const keptResidents = unchangedResidents.slice(partlySummarizedCount);
  const partialEntries = [...keptResidents, ...explicitEntries];
  const fullEntries = [...explicitEntries];

  return [
    {
      name: "listed",
      ids: listedEntries.map((entry) => entry.id),
      input: {
        items: listedEntries.map((entry) => ({ ...entry.item })),
        ...contextOptions,
      },
    },
    {
      name: "partly-summarized",
      ids: partialEntries.map((entry) => entry.id),
      input: {
        items: partialEntries.map((entry) => ({ ...entry.item })),
        residentCount: partlySummarizedCount,
        residentTokens: sumTokens(
          unchangedResidents.slice(0, partlySummarizedCount),
        ),
        ...contextOptions,
      },
    },
    {
      name: "fully-summarized",
      ids: fullEntries.map((entry) => entry.id),
      input: {
        items: fullEntries.map((entry) => ({ ...entry.item })),
        residentCount: unchangedResidents.length,
        residentTokens: sumTokens(unchangedResidents),
        ...contextOptions,
      },
    },
  ];
}

function eligibleIndexesForIds(ids, eligibleIds, includeNonEligible = []) {
  const indexById = new Map(ids.map((id, index) => [id, index]));
  const indexes = [];
  for (const id of eligibleIds) {
    if (indexById.has(id)) indexes.push(indexById.get(id));
  }
  for (const index of includeNonEligible) {
    indexes.push(index);
  }
  return indexes;
}

function translateRemovals(result, ids) {
  return {
    status: result.status,
    count: result.count,
    projectedScore: result.projectedScore,
    required: result.requiredIndexes.map((index) => ids[index]),
    interchangeable: result.interchangeableIndexes.map((index) => ids[index]),
    excluded: result.excludedIndexes.map((index) => ids[index]),
  };
}

function assertEquivalentAcrossRepresentations(
  representations,
  boundary,
  eligibleIds,
  expected,
  extraIndexes = [],
) {
  let referenceScore = null;
  let referenceRemovals = null;

  for (const rep of representations) {
    const score = calculateLoadScore(rep.input);
    const indexes = eligibleIndexesForIds(rep.ids, eligibleIds, extraIndexes);
    const snapshotBefore = structuredClone(rep.input);
    const result = calculateUnavoidableRemovals(rep.input, boundary, indexes);
    const translated = translateRemovals(result, rep.ids);

    // Ensure the formula never mutates caller inputs.
    assert.deepEqual(rep.input, snapshotBefore, `${rep.name} input mutated`);

    // Ensure every returned index maps to a real fixture identity.
    for (const id of [
      ...translated.required,
      ...translated.interchangeable,
      ...translated.excluded,
    ]) {
      assert.ok(id !== undefined, `${rep.name} returned unmapped index`);
    }

    if (referenceScore === null) {
      referenceScore = score;
      referenceRemovals = translated;
    } else {
      assert.deepEqual(score, referenceScore, `${rep.name} score mismatch`);
      assert.deepEqual(
        translated,
        referenceRemovals,
        `${rep.name} removals mismatch`,
      );
    }

    if (result.status === "possible") {
      const removedIds = new Set(translated.required);
      const remainingToPick = result.count - removedIds.size;
      for (let i = 0; i < remainingToPick; i += 1) {
        removedIds.add(translated.interchangeable[i]);
      }
      const projected = calculateLoadScore({
        ...rep.input,
        items: rep.input.items.map((item, index) =>
          removedIds.has(rep.ids[index]) ? { ...item, loaded: false } : item,
        ),
      });
      assert.equal(
        projected.display,
        result.projectedScore,
        `${rep.name} projected display mismatch`,
      );
      assert.ok(
        Number(projected.display) < boundary,
        `${rep.name} projected display not below boundary`,
      );
    }
  }

  if (expected.score) {
    assert.equal(referenceScore.itemCount, expected.score.itemCount);
    assert.equal(referenceScore.tokensUsed, expected.score.tokensUsed);
    assert.equal(
      referenceScore.contextCapacity,
      expected.score.contextCapacity,
    );
    assert.equal(referenceScore.display, expected.score.display);
    assert.equal(referenceScore.level, expected.score.level);
  }
  if (expected.removals) {
    assert.deepEqual(referenceRemovals, expected.removals);
  }
}

test("issue baseline: twenty resident tools and 26,000 free tokens match across compaction forms", () => {
  const unchangedResidents = Array.from({ length: 20 }, (_, i) =>
    makeTool(`resident_tool_${i + 1}`, 300, { resident: true }),
  );
  const representations = buildRepresentations(
    unchangedResidents,
    [],
    { freeContext: 26_000 },
    12,
  );
  const residentIds = unchangedResidents.map((entry) => entry.id);

  assertEquivalentAcrossRepresentations(representations, 75, residentIds, {
    score: {
      itemCount: 20,
      tokensUsed: 6_000,
      contextCapacity: 32_000,
      display: "56.9",
      level: "slow-down",
    },
    removals: {
      status: "target-met",
      count: 0,
      projectedScore: "56.9",
      required: [],
      interchangeable: [],
      excluded: [],
    },
  });

  assertEquivalentAcrossRepresentations(representations, 50, residentIds, {
    score: {
      itemCount: 20,
      tokensUsed: 6_000,
      contextCapacity: 32_000,
      display: "56.9",
      level: "slow-down",
    },
    removals: {
      status: "impossible",
      count: null,
      projectedScore: "56.9",
      required: [],
      interchangeable: [],
      excluded: [],
    },
  });
});

test("issue fixture with unequal and tied newly eligible candidates preserves identity roles", () => {
  const unchangedResidents = Array.from({ length: 20 }, (_, i) =>
    makeTool(`resident_tool_${i + 1}`, 300, { resident: true }),
  );
  const newlyEligible = [
    makeTool("large_tool", 5_000),
    makeTool("tied_a", 1_200),
    makeTool("tied_b", 1_200),
    makeTool("small_tool", 100),
  ];
  const representations = buildRepresentations(
    unchangedResidents,
    newlyEligible,
    { freeContext: 26_000 },
    10,
  );

  // Supply non-sequential caller order plus duplicates and invalid indexes.
  const eligibleIds = ["tied_b", "small_tool", "large_tool", "tied_a"];
  assertEquivalentAcrossRepresentations(
    representations,
    75,
    eligibleIds,
    {
      score: {
        itemCount: 24,
        tokensUsed: 13_500,
        contextCapacity: 32_000,
        display: "117.5",
        level: "strong-warning",
      },
      removals: {
        status: "possible",
        count: 2,
        projectedScore: "68",
        required: ["large_tool"],
        interchangeable: ["tied_b", "tied_a"],
        excluded: ["small_tool"],
      },
    },
    [-1, 999, 1.5],
  );
});

test("warning boundary keeps a grown measured skill explicit and preserves mandatory releases", () => {
  const unchangedResidents = Array.from({ length: 10 }, (_, i) =>
    makeTool(`unchanged_${i + 1}`, 300, { resident: true }),
  );
  const grownSkill = makeSkill("grown_skill", 900, {
    resident: true,
    residentTokens: 300,
  });
  const newlyEligible = [
    makeTool("large_tool", 5_000),
    makeTool("tied_a", 2_000),
    makeTool("tied_b", 2_000),
    makeTool("small_tool", 100),
  ];
  const explicitEntries = [grownSkill, ...newlyEligible];
  const representations = buildRepresentations(
    unchangedResidents,
    explicitEntries,
    { freeContext: 80_000 },
    6,
  );

  // Include grown_skill and resident indexes as caller requests; they must be ignored.
  const eligibleIds = [
    "grown_skill",
    "large_tool",
    "tied_a",
    "tied_b",
    "small_tool",
    "unchanged_1",
  ];
  assertEquivalentAcrossRepresentations(representations, 25, eligibleIds, {
    score: {
      itemCount: 15,
      tokensUsed: 13_000,
      contextCapacity: 83_300,
      display: "46.5",
      level: "warning",
    },
    removals: {
      status: "possible",
      count: 2,
      projectedScore: "24.5",
      required: ["large_tool"],
      interchangeable: ["tied_a", "tied_b"],
      excluded: ["small_tool"],
    },
  });

  // Folding the grown skill into the resident summary distorts capacity or usage.
  const foldedAtCurrentSize = calculateLoadScore({
    items: newlyEligible.map((entry) => ({ ...entry.item })),
    residentCount: unchangedResidents.length + 1,
    residentTokens: 3_000 + 900,
    freeContext: 80_000,
  });
  const foldedAtMeasuredSize = calculateLoadScore({
    items: newlyEligible.map((entry) => ({ ...entry.item })),
    residentCount: unchangedResidents.length + 1,
    residentTokens: 3_000 + 300,
    freeContext: 80_000,
  });
  assert.equal(foldedAtCurrentSize.contextCapacity, 83_900);
  assert.equal(foldedAtMeasuredSize.tokensUsed, 12_400);
  assert.notEqual(foldedAtCurrentSize.contextCapacity, 83_300);
  assert.notEqual(foldedAtMeasuredSize.tokensUsed, 13_000);
});

test("twenty residents with one grown skill and 26,000 free tokens match across compaction forms", () => {
  const unchangedResidents = Array.from({ length: 19 }, (_, i) =>
    makeTool(`resident_tool_${i + 1}`, 300, { resident: true }),
  );
  const grownSkill = makeSkill("grown_skill", 900, {
    resident: true,
    residentTokens: 300,
  });
  const newlyEligible = [
    makeTool("large_tool", 5_000),
    makeTool("tied_a", 1_200),
    makeTool("tied_b", 1_200),
    makeTool("small_tool", 100),
  ];
  const representations = buildRepresentations(
    unchangedResidents,
    [grownSkill, ...newlyEligible],
    { freeContext: 26_000 },
    10,
  );

  const eligibleIds = [
    "tied_a",
    "large_tool",
    "grown_skill",
    "small_tool",
    "tied_b",
  ];
  assertEquivalentAcrossRepresentations(representations, 75, eligibleIds, {
    score: {
      itemCount: 24,
      tokensUsed: 14_100,
      contextCapacity: 32_000,
      display: "122.2",
      level: "strong-warning",
    },
    removals: {
      status: "possible",
      count: 2,
      projectedScore: "72.7",
      required: ["large_tool"],
      interchangeable: ["tied_a", "tied_b"],
      excluded: ["small_tool"],
    },
  });
});

test("unknown capacity returns unknown across all resident compaction representations", () => {
  const unchangedResidents = Array.from({ length: 20 }, (_, i) =>
    makeTool(`resident_tool_${i + 1}`, 300, { resident: true }),
  );
  const newlyEligible = [
    makeTool("large_tool", 5_000),
    makeTool("tied_a", 1_200),
    makeTool("tied_b", 1_200),
    makeTool("small_tool", 100),
  ];
  const missingCapacity = buildRepresentations(
    unchangedResidents,
    newlyEligible,
    {},
    10,
  );
  const eligibleIds = ["large_tool", "tied_a", "tied_b", "small_tool"];

  assertEquivalentAcrossRepresentations(missingCapacity, 50, eligibleIds, {
    score: {
      itemCount: 24,
      tokensUsed: 13_500,
      contextCapacity: null,
      display: "unknown",
      level: null,
    },
    removals: {
      status: "unknown",
      count: null,
      projectedScore: "unknown",
      required: [],
      interchangeable: [],
      excluded: [],
    },
  });

  const zeroCapacity = buildRepresentations(
    [],
    [makeTool("only_candidate", 500)],
    { freeContext: 0 },
    0,
  );
  assertEquivalentAcrossRepresentations(zeroCapacity, 25, ["only_candidate"], {
    score: {
      itemCount: 1,
      tokensUsed: 500,
      contextCapacity: 0,
      display: "unknown",
      level: null,
    },
    removals: {
      status: "unknown",
      count: null,
      projectedScore: "unknown",
      required: [],
      interchangeable: [],
      excluded: [],
    },
  });
});
