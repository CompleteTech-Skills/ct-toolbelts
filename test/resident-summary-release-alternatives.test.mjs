import test from "node:test";
import assert from "node:assert/strict";
import {
  calculateLoadScore,
  exactLoadScoreRaw,
} from "../packages/core/src/load-score.ts";
import { calculateMinimumReleaseCount } from "../packages/core/src/score-minimum-release-count.ts";
import { calculateUnavoidableRemovals } from "../packages/core/src/score-unavoidable-removals.ts";
import { calculateRemovalSubstitutes } from "../packages/core/src/score-removal-substitutes.ts";

function decimalFraction(value) {
  const [mantissa, exponentText] = value.toString().toLowerCase().split("e");
  const [whole, decimal = ""] = mantissa.split(".");
  const exponent = Number(exponentText ?? 0) - decimal.length;
  const digits = BigInt(whole + decimal);
  return exponent >= 0
    ? { num: digits * 10n ** BigInt(exponent), den: 1n }
    : { num: digits, den: 10n ** BigInt(-exponent) };
}

function isDisplayBelowBoundary(display, boundary) {
  const [whole, fractional = ""] = display.split(".");
  const tenths = BigInt(whole) * 10n + (fractional ? BigInt(fractional) : 0n);
  const b = decimalFraction(boundary);
  return tenths * b.den < b.num * 10n;
}

function isExactHalfUpTie(exact) {
  return (
    exact !== null &&
    (20n * exact.numerator) % (2n * exact.denominator) === exact.denominator
  );
}

function canSummarizeResident(item) {
  const measured = item.residentTokens ?? item.tokens;
  return (
    item.resident === true &&
    item.loaded === true &&
    item.inContext === undefined &&
    !(item.kind === "tool" && item.definitionInContext === false) &&
    measured === item.tokens
  );
}

function buildPartition({
  context,
  fixture,
  summarizedIds = [],
  eligibleIds = [],
  reverseExplicit = false,
}) {
  const summarizedSet = new Set(summarizedIds);
  const byId = new Map(fixture.map((entry) => [entry.id, entry]));

  for (const id of summarizedSet) {
    const entry = byId.get(id);
    assert.ok(entry, `Unknown fixture id to summarize: ${id}`);
    assert.equal(
      canSummarizeResident(entry.item),
      true,
      `Refusing to summarize item ${id} whose measured and current totals do not agree`,
    );
  }

  let residentCount = 0;
  let residentTokens = 0;
  const explicitEntries = [];

  for (const entry of fixture) {
    if (summarizedSet.has(entry.id)) {
      residentCount += 1;
      residentTokens += entry.item.tokens;
    } else {
      explicitEntries.push(entry);
    }
  }

  if (reverseExplicit) {
    explicitEntries.reverse();
  }

  const indexToId = explicitEntries.map((entry) => entry.id);
  const idToIndex = new Map(indexToId.map((id, index) => [id, index]));

  const eligibleIndexes = eligibleIds.map((id) => {
    assert.ok(
      idToIndex.has(id),
      `Eligible item ${id} must remain explicit in items`,
    );
    return idToIndex.get(id);
  });

  const input = {
    ...context,
    items: explicitEntries.map((entry) => ({ ...entry.item })),
    ...(residentCount > 0 ? { residentCount, residentTokens } : {}),
  };

  return { input, indexToId, idToIndex, eligibleIndexes };
}

function isEligibleItem(item) {
  return (
    item.loaded &&
    !item.resident &&
    item.inContext === undefined &&
    item.residentTokens === undefined &&
    !(item.kind === "tool" && item.definitionInContext === false)
  );
}

function filterEligibleIndexes(input, indexes) {
  const seen = new Set();
  return indexes.filter((index) => {
    if (
      !Number.isInteger(index) ||
      index < 0 ||
      index >= input.items.length ||
      seen.has(index)
    ) {
      return false;
    }
    seen.add(index);
    return isEligibleItem(input.items[index]);
  });
}

function scoreWithRemoved(input, removedIndexes, expectedCapacity) {
  const removed = new Set(removedIndexes);
  const scored = calculateLoadScore({
    ...input,
    items: input.items.map((item, index) =>
      removed.has(index) ? { ...item, loaded: false } : item,
    ),
  });
  assert.equal(
    scored.contextCapacity,
    expectedCapacity,
    "capacity must remain fixed while removing eligible additions",
  );
  return scored.display;
}

function bruteEnumerateByIds(partition, boundary) {
  const { input, indexToId, eligibleIndexes } = partition;
  const baseline = calculateLoadScore(input);

  if (baseline.display === "unknown") {
    return {
      status: "unknown",
      count: null,
      projectedScore: "unknown",
      requiredIds: [],
      interchangeableIds: [],
      excludedIds: [],
      optimalPlans: [],
      baseline,
    };
  }

  if (isDisplayBelowBoundary(baseline.display, boundary)) {
    return {
      status: "target-met",
      count: 0,
      projectedScore: baseline.display,
      requiredIds: [],
      interchangeableIds: [],
      excludedIds: [],
      optimalPlans: [],
      baseline,
    };
  }

  const eligible = filterEligibleIndexes(input, eligibleIndexes);
  assert.ok(
    eligible.length <= 12,
    `Keep brute-force enumeration sets small (got ${eligible.length})`,
  );

  let bestCount = null;
  const optimalIndexSets = [];
  const totalMasks = 1 << eligible.length;

  for (let mask = 1; mask < totalMasks; mask += 1) {
    const removed = [];
    for (let bit = 0; bit < eligible.length; bit += 1) {
      if (mask & (1 << bit)) removed.push(eligible[bit]);
    }
    const display = scoreWithRemoved(input, removed, baseline.contextCapacity);
    if (isDisplayBelowBoundary(display, boundary)) {
      if (bestCount === null || removed.length < bestCount) {
        bestCount = removed.length;
        optimalIndexSets.length = 0;
      }
      if (removed.length === bestCount) {
        optimalIndexSets.push({ removed, display });
      }
    }
  }

  if (bestCount === null) {
    const allRemovedDisplay = scoreWithRemoved(
      input,
      eligible,
      baseline.contextCapacity,
    );
    return {
      status: "impossible",
      count: null,
      projectedScore: allRemovedDisplay,
      requiredIds: [],
      interchangeableIds: [],
      excludedIds: [],
      optimalPlans: [],
      baseline,
    };
  }

  const requiredIds = [];
  const interchangeableIds = [];
  const excludedIds = [];
  for (const index of eligible) {
    const id = indexToId[index];
    const appearances = optimalIndexSets.filter((plan) =>
      plan.removed.includes(index),
    ).length;
    if (appearances === optimalIndexSets.length) {
      requiredIds.push(id);
    } else if (appearances === 0) {
      excludedIds.push(id);
    } else {
      interchangeableIds.push(id);
    }
  }

  const optimalPlans = optimalIndexSets
    .map(({ removed, display }) => {
      const removedSet = new Set(removed);
      const kept = eligible.filter((index) => !removedSet.has(index));
      const substitutes = removed.map((removedIndex) => ({
        removedId: indexToId[removedIndex],
        replacementIds: kept
          .filter((candidateIndex) => {
            const swapped = removed.map((idx) =>
              idx === removedIndex ? candidateIndex : idx,
            );
            const swappedDisplay = scoreWithRemoved(
              input,
              swapped,
              baseline.contextCapacity,
            );
            return isDisplayBelowBoundary(swappedDisplay, boundary);
          })
          .map((candidateIndex) => indexToId[candidateIndex])
          .sort(),
      }));
      substitutes.sort((a, b) => a.removedId.localeCompare(b.removedId));
      return {
        removedIds: removed.map((index) => indexToId[index]).sort(),
        display,
        substitutes,
      };
    })
    .sort((a, b) =>
      a.removedIds.join(",").localeCompare(b.removedIds.join(",")),
    );

  return {
    status: "possible",
    count: bestCount,
    projectedScore: optimalPlans[0].display,
    requiredIds: requiredIds.sort(),
    interchangeableIds: interchangeableIds.sort(),
    excludedIds: excludedIds.sort(),
    optimalPlans,
    baseline,
  };
}

function evaluatePartitionByIds(partition, boundary) {
  const { input, indexToId, idToIndex, eligibleIndexes } = partition;
  const snapshot = structuredClone(input);
  const baseline = calculateLoadScore(input);

  const minimum = calculateMinimumReleaseCount(
    input,
    boundary,
    eligibleIndexes,
  );
  const unavoidable = calculateUnavoidableRemovals(
    input,
    boundary,
    eligibleIndexes,
  );

  assert.deepEqual(input, snapshot, "functions must not mutate input");
  assert.equal(unavoidable.status, minimum.status);
  assert.equal(unavoidable.count, minimum.count);
  assert.equal(unavoidable.projectedScore, minimum.projectedScore);

  const mappedUnavoidable = {
    status: unavoidable.status,
    count: unavoidable.count,
    projectedScore: unavoidable.projectedScore,
    requiredIds: unavoidable.requiredIndexes.map((i) => indexToId[i]).sort(),
    interchangeableIds: unavoidable.interchangeableIndexes
      .map((i) => indexToId[i])
      .sort(),
    excludedIds: unavoidable.excludedIndexes.map((i) => indexToId[i]).sort(),
  };

  const oracle = bruteEnumerateByIds(partition, boundary);

  assert.equal(mappedUnavoidable.status, oracle.status);
  assert.equal(mappedUnavoidable.count, oracle.count);
  assert.deepEqual(mappedUnavoidable.requiredIds, oracle.requiredIds);
  assert.deepEqual(
    mappedUnavoidable.interchangeableIds,
    oracle.interchangeableIds,
  );
  assert.deepEqual(mappedUnavoidable.excludedIds, oracle.excludedIds);

  if (oracle.status === "possible") {
    assert.ok(
      isDisplayBelowBoundary(minimum.projectedScore, boundary),
      `projectedScore ${minimum.projectedScore} must be strictly below ${boundary}`,
    );
    const plans = oracle.optimalPlans.map((plan) => {
      const removedIndexes = plan.removedIds.map((id) => idToIndex.get(id));
      const subResult = calculateRemovalSubstitutes(
        input,
        boundary,
        eligibleIndexes,
        removedIndexes,
      );
      assert.deepEqual(input, snapshot, "substitutes must not mutate input");
      assert.equal(subResult.status, "possible");
      assert.equal(subResult.minimumCount, oracle.count);
      assert.equal(subResult.projectedScore, plan.display);

      const mappedSubstitutes = subResult.substitutes
        .map((entry) => ({
          removedId: indexToId[entry.removedIndex],
          replacementIds: entry.replacementIndexes
            .map((idx) => indexToId[idx])
            .sort(),
        }))
        .sort((a, b) => a.removedId.localeCompare(b.removedId));

      assert.deepEqual(mappedSubstitutes, plan.substitutes);
      return {
        removedIds: plan.removedIds,
        projectedScore: subResult.projectedScore,
        substitutes: mappedSubstitutes,
      };
    });

    return {
      baseline: {
        itemCount: baseline.itemCount,
        tokensUsed: baseline.tokensUsed,
        contextCapacity: baseline.contextCapacity,
        display: baseline.display,
        level: baseline.level,
      },
      minimum: {
        status: minimum.status,
        count: minimum.count,
      },
      unavoidable: {
        status: mappedUnavoidable.status,
        count: mappedUnavoidable.count,
        requiredIds: mappedUnavoidable.requiredIds,
        interchangeableIds: mappedUnavoidable.interchangeableIds,
        excludedIds: mappedUnavoidable.excludedIds,
      },
      plans,
    };
  }

  const emptySub = calculateRemovalSubstitutes(
    input,
    boundary,
    eligibleIndexes,
    [],
  );
  assert.equal(emptySub.status, oracle.status);
  assert.equal(emptySub.minimumCount, oracle.count);
  assert.equal(emptySub.projectedScore, oracle.projectedScore);
  assert.deepEqual(emptySub.substitutes, []);

  return {
    baseline: {
      itemCount: baseline.itemCount,
      tokensUsed: baseline.tokensUsed,
      contextCapacity: baseline.contextCapacity,
      display: baseline.display,
      level: baseline.level,
    },
    minimum: {
      status: minimum.status,
      count: minimum.count,
      projectedScore: minimum.projectedScore,
    },
    unavoidable: {
      status: mappedUnavoidable.status,
      count: mappedUnavoidable.count,
      projectedScore: mappedUnavoidable.projectedScore,
      requiredIds: [],
      interchangeableIds: [],
      excludedIds: [],
    },
    plans: [],
  };
}

function assertEquivalentPartitions({
  context,
  fixture,
  boundary,
  eligibleIds,
  partitions,
}) {
  const results = partitions.map((spec) => {
    const partition = buildPartition({
      context,
      fixture,
      summarizedIds: spec.summarizedIds,
      eligibleIds,
      reverseExplicit: spec.reverseExplicit ?? false,
    });
    return {
      name: spec.name,
      result: evaluatePartitionByIds(partition, boundary),
    };
  });

  const reference = results[0];
  for (const current of results.slice(1)) {
    assert.deepEqual(
      current.result,
      reference.result,
      `Partition "${current.name}" must match "${reference.name}"`,
    );
  }

  return reference.result;
}

test("20-tool 32K baseline keeps release outcomes identical when unchanged residents are folded", () => {
  const residents = Array.from({ length: 20 }, (_, i) => ({
    id: `res-${String(i).padStart(2, "0")}`,
    item: { kind: "tool", tokens: 300, loaded: true, resident: true },
  }));
  const allResidentIds = residents.map((entry) => entry.id);

  // At 20 resident tools * 300 = 6,000 tokens and 26,000 free, capacity is 32,000
  // and baseline display is "56.9" (slow-down). With no eligible additions,
  // meeting 56.9 is impossible and meeting 57 is already met.
  const impossible = assertEquivalentPartitions({
    context: { freeContext: 26_000, multiplier: 5 },
    fixture: residents,
    boundary: 56.9,
    eligibleIds: [],
    partitions: [
      { name: "all-explicit", summarizedIds: [] },
      { name: "half-folded", summarizedIds: allResidentIds.slice(0, 10) },
      { name: "all-folded", summarizedIds: allResidentIds },
    ],
  });
  assert.equal(impossible.baseline.itemCount, 20);
  assert.equal(impossible.baseline.tokensUsed, 6_000);
  assert.equal(impossible.baseline.contextCapacity, 32_000);
  assert.equal(impossible.baseline.display, "56.9");
  assert.equal(impossible.baseline.level, "slow-down");
  assert.equal(impossible.minimum.status, "impossible");

  const met = assertEquivalentPartitions({
    context: { freeContext: 26_000, multiplier: 5 },
    fixture: residents,
    boundary: 57,
    eligibleIds: [],
    partitions: [
      { name: "all-explicit", summarizedIds: [] },
      { name: "half-folded", summarizedIds: allResidentIds.slice(10) },
      { name: "all-folded", summarizedIds: allResidentIds },
    ],
  });
  assert.equal(met.minimum.status, "target-met");
  assert.equal(met.minimum.count, 0);
});

test("20-tool 32K example with explicit eligible additions matches across resident partitions", () => {
  // 15 resident tools (4,500 tokens) + 5 explicit loaded eligible additions (1,500 tokens)
  // with freeContext 27,500 -> capacity 32,000, tokensUsed 6,000, display "56.9".
  const residents = Array.from({ length: 15 }, (_, i) => ({
    id: `res-${String(i).padStart(2, "0")}`,
    item: { kind: "tool", tokens: 300, loaded: true, resident: true },
  }));
  const additions = Array.from({ length: 5 }, (_, i) => ({
    id: `add-${i}`,
    item: { kind: "tool", tokens: 300, loaded: true },
  }));
  const fixture = [...residents, ...additions];
  const allResidentIds = residents.map((entry) => entry.id);
  const eligibleIds = additions.map((entry) => entry.id);

  // Removing 1 tool (300 tokens): score = (19 + 5 * 5700 / 32000 * 100) / 2 = 54.03125 -> "54"
  const outcome = assertEquivalentPartitions({
    context: { freeContext: 27_500, multiplier: 5 },
    fixture,
    boundary: 55,
    eligibleIds,
    partitions: [
      { name: "all-explicit", summarizedIds: [] },
      { name: "first-7-folded", summarizedIds: allResidentIds.slice(0, 7) },
      { name: "all-15-folded", summarizedIds: allResidentIds },
      {
        name: "all-15-folded-reversed",
        summarizedIds: allResidentIds,
        reverseExplicit: true,
      },
    ],
  });

  assert.equal(outcome.baseline.display, "56.9");
  assert.equal(outcome.baseline.contextCapacity, 32_000);
  assert.equal(outcome.minimum.status, "possible");
  assert.equal(outcome.minimum.count, 1);
  assert.deepEqual(outcome.unavoidable.requiredIds, []);
  assert.deepEqual(outcome.unavoidable.interchangeableIds, eligibleIds);
  assert.deepEqual(outcome.unavoidable.excludedIds, []);
  assert.equal(outcome.plans.length, 5);
});

test("mandatory, interchangeable, and excluded items plus all one-for-one substitutions match across partitions", () => {
  // Capacity = 120 + (40 + 30 + 10) = 200.
  // Items: 3 residents (total 80) + 5 explicit additions (50, 30, 30, 20, 4).
  // Total = 8 items, 214 tokens.
  const fixture = [
    {
      id: "res-a",
      item: { kind: "tool", tokens: 40, loaded: true, resident: true },
    },
    {
      id: "res-b",
      item: { kind: "tool", tokens: 30, loaded: true, resident: true },
    },
    {
      id: "res-c",
      item: { kind: "tool", tokens: 10, loaded: true, resident: true },
    },
    { id: "add-big", item: { kind: "tool", tokens: 50, loaded: true } },
    { id: "add-tie-1", item: { kind: "tool", tokens: 30, loaded: true } },
    { id: "add-tie-2", item: { kind: "tool", tokens: 30, loaded: true } },
    { id: "add-small", item: { kind: "tool", tokens: 20, loaded: true } },
    { id: "add-tiny", item: { kind: "tool", tokens: 4, loaded: true } },
  ];
  const eligibleIds = [
    "add-big",
    "add-tie-1",
    "add-tie-2",
    "add-small",
    "add-tiny",
  ];

  // Removing 2 items (count = 6):
  // - add-big + add-tie-1 (or add-tie-2): removed 80 -> remaining 134 -> (6 + 5*134/200*100)/2 = 170.5
  // - add-big + add-small: removed 70 -> remaining 144 -> (6 + 5*144/200*100)/2 = 183
  // - add-big + add-tiny: removed 54 -> remaining 160 -> (6 + 5*160/200*100)/2 = 203
  // - add-tie-1 + add-tie-2: removed 60 -> remaining 154 -> (6 + 5*154/200*100)/2 = 195.5
  // Boundary 190 -> count 2, mandatory: add-big, interchangeable: add-tie-1, add-tie-2, add-small, excluded: add-tiny.
  const outcome = assertEquivalentPartitions({
    context: { freeContext: 120, multiplier: 5 },
    fixture,
    boundary: 190,
    eligibleIds,
    partitions: [
      { name: "none-folded", summarizedIds: [] },
      { name: "res-a-folded", summarizedIds: ["res-a"] },
      { name: "res-b-c-folded", summarizedIds: ["res-b", "res-c"] },
      {
        name: "all-residents-folded",
        summarizedIds: ["res-a", "res-b", "res-c"],
      },
      {
        name: "all-residents-folded-reversed",
        summarizedIds: ["res-a", "res-b", "res-c"],
        reverseExplicit: true,
      },
    ],
  });

  assert.equal(outcome.minimum.status, "possible");
  assert.equal(outcome.minimum.count, 2);
  assert.deepEqual(outcome.unavoidable.requiredIds, ["add-big"]);
  assert.deepEqual(outcome.unavoidable.interchangeableIds, [
    "add-small",
    "add-tie-1",
    "add-tie-2",
  ]);
  assert.deepEqual(outcome.unavoidable.excludedIds, ["add-tiny"]);
  assert.deepEqual(
    outcome.plans.map((plan) => plan.removedIds),
    [
      ["add-big", "add-small"],
      ["add-big", "add-tie-1"],
      ["add-big", "add-tie-2"],
    ],
  );
  // In plan [add-big, add-small], add-big has no substitute, while add-small can be replaced by either tied item.
  const bigSmallPlan = outcome.plans.find(
    (plan) => plan.removedIds[1] === "add-small",
  );
  assert.deepEqual(bigSmallPlan.substitutes, [
    { removedId: "add-big", replacementIds: [] },
    { removedId: "add-small", replacementIds: ["add-tie-1", "add-tie-2"] },
  ]);
});

test("zero-token residents contribute to count and fold without altering alternatives", () => {
  // Capacity = 100 + 20 = 120.
  // Two zero-token residents still increase itemCount by 2 (1.0 score points).
  const fixture = [
    {
      id: "res-zero-1",
      item: { kind: "tool", tokens: 0, loaded: true, resident: true },
    },
    {
      id: "res-zero-2",
      item: { kind: "skill", tokens: 0, loaded: true, resident: true },
    },
    {
      id: "res-main",
      item: { kind: "tool", tokens: 20, loaded: true, resident: true },
    },
    { id: "add-a", item: { kind: "tool", tokens: 20, loaded: true } },
    { id: "add-b", item: { kind: "tool", tokens: 12, loaded: true } },
    { id: "add-c", item: { kind: "tool", tokens: 12, loaded: true } },
    { id: "add-d", item: { kind: "tool", tokens: 2, loaded: true } },
  ];
  const eligibleIds = ["add-a", "add-b", "add-c", "add-d"];

  // Baseline: 7 items, 66 tokens, capacity 120 -> (7 + 5*66/120*100)/2 = 141.
  // Remove 1 (6 items):
  // - add-a: 46 tokens -> (6 + 5*46/120*100)/2 = 98.833... -> "98.8"
  // - add-b / add-c: 54 tokens -> (6 + 5*54/120*100)/2 = 115.5
  // - add-d: 64 tokens -> (6 + 5*64/120*100)/2 = 136.333... -> "136.3"
  const outcome = assertEquivalentPartitions({
    context: { freeContext: 100, multiplier: 5 },
    fixture,
    boundary: 120,
    eligibleIds,
    partitions: [
      { name: "none-folded", summarizedIds: [] },
      { name: "zero-only-folded", summarizedIds: ["res-zero-1", "res-zero-2"] },
      { name: "one-zero-and-main", summarizedIds: ["res-zero-1", "res-main"] },
      {
        name: "all-residents-folded",
        summarizedIds: ["res-zero-1", "res-zero-2", "res-main"],
      },
    ],
  });

  assert.equal(outcome.baseline.itemCount, 7);
  assert.equal(outcome.baseline.tokensUsed, 66);
  assert.equal(outcome.baseline.contextCapacity, 120);
  assert.equal(outcome.minimum.count, 1);
  assert.deepEqual(outcome.unavoidable.requiredIds, []);
  assert.deepEqual(outcome.unavoidable.interchangeableIds, [
    "add-a",
    "add-b",
    "add-c",
  ]);
  assert.deepEqual(outcome.unavoidable.excludedIds, ["add-d"]);
});

test("retained skill stays explicit and ineligible while unchanged residents fold around it", () => {
  // Capacity = 150 + (20 + 30) = 200.
  // retained-skill is in context and not removable even if passed in eligibleIds.
  const fixture = [
    {
      id: "res-1",
      item: { kind: "tool", tokens: 20, loaded: true, resident: true },
    },
    {
      id: "res-2",
      item: { kind: "tool", tokens: 30, loaded: true, resident: true },
    },
    {
      id: "retained-skill",
      item: { kind: "skill", tokens: 20, loaded: true, inContext: true },
    },
    { id: "add-1", item: { kind: "tool", tokens: 30, loaded: true } },
    { id: "add-2", item: { kind: "tool", tokens: 20, loaded: true } },
    { id: "add-3", item: { kind: "tool", tokens: 10, loaded: true } },
  ];

  // Explicitly pass retained-skill in eligibleIds to confirm it is ignored by all three functions.
  const eligibleIds = ["retained-skill", "add-1", "add-2", "add-3"];

  // Also confirm retained-skill cannot be summarized.
  assert.throws(() =>
    buildPartition({
      context: { freeContext: 150, multiplier: 5 },
      fixture,
      summarizedIds: ["retained-skill"],
      eligibleIds,
    }),
  );

  // Baseline: 6 items, 130 tokens, capacity 200 -> (6 + 5*130/200*100)/2 = 165.5
  // Remove 1 (5 items):
  // - add-1 (30): 100 tokens -> (5 + 5*100/200*100)/2 = 127.5
  // - add-2 (20): 110 tokens -> (5 + 5*110/200*100)/2 = 140
  // - add-3 (10): 120 tokens -> (5 + 5*120/200*100)/2 = 152.5
  const outcome = assertEquivalentPartitions({
    context: { freeContext: 150, multiplier: 5 },
    fixture,
    boundary: 145,
    eligibleIds,
    partitions: [
      { name: "none-folded", summarizedIds: [] },
      { name: "res-1-folded", summarizedIds: ["res-1"] },
      { name: "both-residents-folded", summarizedIds: ["res-1", "res-2"] },
    ],
  });

  assert.equal(outcome.minimum.count, 1);
  assert.deepEqual(outcome.unavoidable.requiredIds, []);
  assert.deepEqual(outcome.unavoidable.interchangeableIds, ["add-1", "add-2"]);
  assert.deepEqual(outcome.unavoidable.excludedIds, ["add-3"]);
});

test("thresholds just across an exact half-up rounding boundary agree across resident partitions", () => {
  // Capacity = 800 + (100 + 100) = 1,000, multiplier = 5.
  // Baseline: 2 residents (200 tokens) + 1 explicit addition (11 tokens) -> 3 items, 211 tokens.
  // Removing add-11 leaves 2 items, 200 tokens -> (2 + 5*200/1000*100)/2 = 51.
  // Use 0-token residents with 11-token addition for the exact 3.75 half-up tie:
  //   2 items (res-zero + add-11): tokens = 11, capacity = 1,000
  //   rawScore = (2 + 5*11/1000*100)/2 = 3.75 (exact decimal tie -> displays "3.8")
  const fixture = [
    {
      id: "res-zero-a",
      item: { kind: "tool", tokens: 0, loaded: true, resident: true },
    },
    {
      id: "res-zero-b",
      item: { kind: "tool", tokens: 0, loaded: true, resident: true },
    },
    { id: "add-11", item: { kind: "tool", tokens: 11, loaded: true } },
    { id: "add-0", item: { kind: "tool", tokens: 0, loaded: true } },
  ];
  const eligibleIds = ["add-11", "add-0"];

  // Verify the exact half-up tie when add-0 and res-zero-b are removed/omitted.
  const exactAfterRemovingOne = exactLoadScoreRaw({
    items: [
      { kind: "tool", tokens: 0, loaded: true, resident: true },
      { kind: "tool", tokens: 11, loaded: true },
    ],
    freeContext: 1_000,
    multiplier: 5,
  });
  assert.equal(isExactHalfUpTie(exactAfterRemovingOne), true);
  assert.equal(
    calculateLoadScore({
      items: [
        { kind: "tool", tokens: 0, loaded: true, resident: true },
        { kind: "tool", tokens: 11, loaded: true },
      ],
      freeContext: 1_000,
      multiplier: 5,
    }).display,
    "3.8",
  );

  // Removing add-0 leaves 3 items (2 zero residents + add-11) -> (3 + 5*11/1000*100)/2 = 4.25 -> "4.3" (exact tie).
  // Removing add-11 leaves 3 items (2 zero residents + add-0) -> (3 + 0)/2 = 1.5 -> "1.5".
  const partitions = [
    { name: "none-folded", summarizedIds: [] },
    { name: "one-folded", summarizedIds: ["res-zero-a"] },
    { name: "both-folded", summarizedIds: ["res-zero-a", "res-zero-b"] },
  ];

  const exactAtTie = assertEquivalentPartitions({
    context: { freeContext: 1_000, multiplier: 5 },
    fixture,
    boundary: 4.3,
    eligibleIds,
    partitions,
  });
  // Display "4.3" is NOT strictly below 4.3, so only add-11 satisfies boundary 4.3.
  assert.equal(exactAtTie.minimum.count, 1);
  assert.deepEqual(exactAtTie.unavoidable.requiredIds, ["add-11"]);
  assert.deepEqual(exactAtTie.unavoidable.excludedIds, ["add-0"]);

  const justAboveTie = assertEquivalentPartitions({
    context: { freeContext: 1_000, multiplier: 5 },
    fixture,
    boundary: 4.31,
    eligibleIds,
    partitions,
  });
  // Display "4.3" IS strictly below 4.31, so both add-11 and add-0 are interchangeable.
  assert.equal(justAboveTie.minimum.count, 1);
  assert.deepEqual(justAboveTie.unavoidable.requiredIds, []);
  assert.deepEqual(justAboveTie.unavoidable.interchangeableIds, [
    "add-0",
    "add-11",
  ]);
  assert.deepEqual(justAboveTie.unavoidable.excludedIds, []);
});

test("divergent resident is kept explicit and only unchanged residents are summarized", () => {
  // res-divergent was 300 tokens at measurement (residentTokens: 300), now 500 tokens.
  // freeContext is 700, so capacity = 700 + (300 + 200) = 1,200 (measured residents only).
  // Current tokensUsed = 500 + 200 + 180 + 120 = 1,000.
  const fixture = [
    {
      id: "res-unchanged-1",
      item: { kind: "tool", tokens: 120, loaded: true, resident: true },
    },
    {
      id: "res-unchanged-2",
      item: {
        kind: "tool",
        tokens: 80,
        loaded: true,
        resident: true,
        residentTokens: 80,
      },
    },
    {
      id: "res-divergent",
      item: {
        kind: "tool",
        tokens: 500,
        loaded: true,
        resident: true,
        residentTokens: 300,
      },
    },
    { id: "add-1", item: { kind: "tool", tokens: 180, loaded: true } },
    { id: "add-2", item: { kind: "tool", tokens: 120, loaded: true } },
  ];
  const eligibleIds = ["add-1", "add-2"];

  // Summarizing the divergent resident is refused by our helper.
  assert.throws(() =>
    buildPartition({
      context: { freeContext: 700, multiplier: 5 },
      fixture,
      summarizedIds: ["res-divergent"],
      eligibleIds,
    }),
  );

  // Summarizing only the unchanged residents keeps capacity, score, and alternatives identical.
  const outcome = assertEquivalentPartitions({
    context: { freeContext: 700, multiplier: 5 },
    fixture,
    boundary: 185,
    eligibleIds,
    partitions: [
      { name: "none-folded", summarizedIds: [] },
      { name: "unchanged-1-folded", summarizedIds: ["res-unchanged-1"] },
      {
        name: "all-unchanged-folded",
        summarizedIds: ["res-unchanged-1", "res-unchanged-2"],
      },
    ],
  });

  assert.equal(outcome.baseline.itemCount, 5);
  assert.equal(outcome.baseline.tokensUsed, 1_000);
  assert.equal(outcome.baseline.contextCapacity, 1_200);
  assert.equal(outcome.minimum.status, "possible");
  assert.equal(outcome.minimum.count, 1);

  // Negative control: folding res-divergent as measured (300) loses its current 200 tokens,
  // and folding it as current (500) inflates capacity by 200 tokens.
  const actualBaseline = calculateLoadScore(
    buildPartition({
      context: { freeContext: 700, multiplier: 5 },
      fixture,
      summarizedIds: [],
      eligibleIds,
    }).input,
  );
  const foldedAsMeasured = calculateLoadScore({
    freeContext: 700,
    multiplier: 5,
    residentCount: 3,
    residentTokens: 120 + 80 + 300,
    items: [
      { kind: "tool", tokens: 180, loaded: true },
      { kind: "tool", tokens: 120, loaded: true },
    ],
  });
  const foldedAsCurrent = calculateLoadScore({
    freeContext: 700,
    multiplier: 5,
    residentCount: 3,
    residentTokens: 120 + 80 + 500,
    items: [
      { kind: "tool", tokens: 180, loaded: true },
      { kind: "tool", tokens: 120, loaded: true },
    ],
  });
  assert.notEqual(foldedAsMeasured.tokensUsed, actualBaseline.tokensUsed);
  assert.notEqual(
    foldedAsCurrent.contextCapacity,
    actualBaseline.contextCapacity,
  );
});
