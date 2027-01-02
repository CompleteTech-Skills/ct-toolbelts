import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateKnownRetainedCountBounds } from "../packages/core/src/score-known-retained-count.ts";

function isPresent(item) {
  return (
    item.inContext !== false &&
    (item.loaded || item.resident || item.inContext) &&
    !(item.kind === "tool" && item.definitionInContext === false)
  );
}

function isUnchangedMeasuredResident(item) {
  if (!item.resident || !isPresent(item)) return false;
  const measured = item.residentTokens ?? item.tokens;
  return measured === item.tokens;
}

/**
 * Compact the specified unchanged measured resident entries into
 * residentCount / residentTokens while keeping all other items explicit and
 * remapping eligibleItemIndexes and item IDs to the new positions.
 */
function compactResidents(fixture, compactedIds) {
  const compactSet = new Set(compactedIds);
  const eligibleIds = new Set(
    fixture.eligibleItemIndexes.map((index) => fixture.entries[index].id),
  );
  let residentCount = fixture.residentCount ?? 0;
  let residentTokens = fixture.residentTokens ?? 0;

  const entries = [];
  for (const entry of fixture.entries) {
    if (compactSet.has(entry.id)) {
      if (!isUnchangedMeasuredResident(entry.item)) {
        throw new Error(
          `Cannot compact item ${entry.id}: not an unchanged measured resident`,
        );
      }
      residentCount += 1;
      residentTokens += entry.item.residentTokens ?? entry.item.tokens;
      continue;
    }
    entries.push({ id: entry.id, item: { ...entry.item } });
  }

  const eligibleItemIndexes = [];
  for (let index = 0; index < entries.length; index += 1) {
    if (eligibleIds.has(entries[index].id)) {
      eligibleItemIndexes.push(index);
    }
  }

  return {
    entries,
    freeContext: fixture.freeContext,
    totalContext: fixture.totalContext,
    multiplier: fixture.multiplier,
    residentCount,
    residentTokens,
    eligibleItemIndexes,
    retainedCount: fixture.retainedCount,
  };
}

function toBoundsInput(fixture) {
  const input = {
    items: fixture.entries.map((entry) => entry.item),
    eligibleItemIndexes: fixture.eligibleItemIndexes,
    retainedCount: fixture.retainedCount,
  };
  if (fixture.freeContext !== undefined) {
    input.freeContext = fixture.freeContext;
  }
  if (fixture.totalContext !== undefined) {
    input.totalContext = fixture.totalContext;
  }
  if (fixture.multiplier !== undefined) {
    input.multiplier = fixture.multiplier;
  }
  if (fixture.residentCount !== undefined) {
    input.residentCount = fixture.residentCount;
    input.residentTokens = fixture.residentTokens;
  }
  return input;
}

function evaluateFixture(fixture) {
  const bounds = calculateKnownRetainedCountBounds(toBoundsInput(fixture));
  const idsFor = (indexes) => indexes.map((index) => fixture.entries[index].id);
  return {
    bounds,
    minimumIds: idsFor(bounds.minimum.itemIndexes),
    maximumIds: idsFor(bounds.maximum.itemIndexes),
  };
}

function assertBoundsEquivalent(actual, expected, label) {
  assert.deepEqual(
    actual.bounds.minimum.score,
    expected.bounds.minimum.score,
    `${label}: minimum score`,
  );
  assert.deepEqual(
    actual.bounds.maximum.score,
    expected.bounds.maximum.score,
    `${label}: maximum score`,
  );
  assert.equal(
    actual.bounds.minimum.score.contextCapacity,
    expected.bounds.minimum.score.contextCapacity,
    `${label}: minimum capacity`,
  );
  assert.equal(
    actual.bounds.maximum.score.contextCapacity,
    expected.bounds.maximum.score.contextCapacity,
    `${label}: maximum capacity`,
  );
  assert.equal(
    actual.bounds.minimum.score.display,
    expected.bounds.minimum.score.display,
    `${label}: minimum display`,
  );
  assert.equal(
    actual.bounds.maximum.score.display,
    expected.bounds.maximum.score.display,
    `${label}: maximum display`,
  );
  assert.equal(
    actual.bounds.minimum.score.level,
    expected.bounds.minimum.score.level,
    `${label}: minimum level`,
  );
  assert.equal(
    actual.bounds.maximum.score.level,
    expected.bounds.maximum.score.level,
    `${label}: maximum level`,
  );
  assert.deepEqual(
    actual.minimumIds,
    expected.minimumIds,
    `${label}: minimum selected identities`,
  );
  assert.deepEqual(
    actual.maximumIds,
    expected.maximumIds,
    `${label}: maximum selected identities`,
  );
}

function compareIdLists(a, b, idOrder) {
  for (let i = 0; i < Math.min(a.length, b.length); i += 1) {
    const diff = idOrder.get(a[i]) - idOrder.get(b[i]);
    if (diff !== 0) return diff;
  }
  return a.length - b.length;
}

function bruteForceBounds(fixture) {
  const input = toBoundsInput(fixture);
  const eligible = fixture.eligibleItemIndexes;
  const k = fixture.retainedCount;
  const idOrder = new Map(
    fixture.entries.map((entry, index) => [entry.id, index]),
  );
  const candidates = [];

  for (let mask = 0; mask < 1 << eligible.length; mask += 1) {
    const chosen = [];
    for (let bit = 0; bit < eligible.length; bit += 1) {
      if (mask & (1 << bit)) chosen.push(eligible[bit]);
    }
    if (chosen.length !== k) continue;
    const chosenSet = new Set(chosen);
    const score = calculateLoadScore({
      ...input,
      items: input.items.map((item, index) =>
        eligible.includes(index)
          ? { ...item, inContext: chosenSet.has(index) }
          : item,
      ),
    });
    candidates.push({
      score,
      ids: chosen.map((index) => fixture.entries[index].id),
    });
  }

  candidates.sort(
    (a, b) =>
      a.score.rawScore - b.score.rawScore ||
      compareIdLists(a.ids, b.ids, idOrder),
  );
  return {
    minimum: candidates[0],
    maximum: candidates.at(-1),
  };
}

function makeDocumentedResidents() {
  return Array.from({ length: 20 }, (_, index) => ({
    id: `resident-${index}`,
    item: {
      kind: "tool",
      tokens: 300,
      loaded: true,
      resident: true,
    },
  }));
}

test("documented 26000 free and 6000 resident example stays unchanged under compaction", () => {
  const fixture = {
    entries: makeDocumentedResidents(),
    freeContext: 26_000,
    eligibleItemIndexes: [],
    retainedCount: 0,
  };
  const baseline = evaluateFixture(fixture);

  assert.equal(baseline.bounds.minimum.score.itemCount, 20);
  assert.equal(baseline.bounds.minimum.score.tokensUsed, 6_000);
  assert.equal(baseline.bounds.minimum.score.contextCapacity, 32_000);
  assert.equal(baseline.bounds.minimum.score.display, "56.9");
  assert.equal(baseline.bounds.minimum.score.level, "slow-down");
  assert.deepEqual(baseline.bounds.maximum, baseline.bounds.minimum);

  // Matches scoring the same load before it loads (32,000 free, 0 resident).
  const preLoad = calculateLoadScore({
    items: fixture.entries.map((entry) => ({
      kind: "tool",
      tokens: 300,
      loaded: true,
    })),
    freeContext: 32_000,
  });
  assert.deepEqual(baseline.bounds.minimum.score, preLoad);

  // Full compaction: all 20 measured residents moved to residentCount / residentTokens.
  const full = compactResidents(
    fixture,
    fixture.entries.map((entry) => entry.id),
  );
  assert.equal(full.entries.length, 0);
  assert.equal(full.residentCount, 20);
  assert.equal(full.residentTokens, 6_000);
  assertBoundsEquivalent(evaluateFixture(full), baseline, "full compaction");

  // Half compaction: 10 explicit, 10 compacted.
  const half = compactResidents(
    fixture,
    fixture.entries.slice(0, 10).map((entry) => entry.id),
  );
  assert.equal(half.entries.length, 10);
  assert.equal(half.residentCount, 10);
  assert.equal(half.residentTokens, 3_000);
  assertBoundsEquivalent(evaluateFixture(half), baseline, "half compaction");
});

test("sequential compaction keeps uncertain unequal items and a growing resident explicit with remapped indexes", () => {
  const documented = makeDocumentedResidents();
  const growingResident = {
    id: "growing-skill",
    item: {
      kind: "skill",
      tokens: 950,
      loaded: true,
      resident: true,
      residentTokens: 300,
    },
  };
  const zeroTokenResident = {
    id: "zero-resident",
    item: {
      kind: "tool",
      tokens: 0,
      loaded: true,
      resident: true,
      residentTokens: 0,
    },
  };
  const uncertainItems = [
    {
      id: "uncertain-large",
      item: { kind: "skill", tokens: 620, loaded: false },
    },
    {
      id: "uncertain-tiny",
      item: { kind: "tool", tokens: 75, loaded: false },
    },
    {
      id: "uncertain-medium",
      item: { kind: "skill", tokens: 340, loaded: false },
    },
    {
      id: "uncertain-small",
      item: { kind: "tool", tokens: 180, loaded: false },
    },
  ];

  // Interleave residents, uncertain items, zero-token resident, and growing
  // resident so every compaction step forces index remapping.
  const entries = [
    ...documented.slice(0, 5),
    uncertainItems[0],
    ...documented.slice(5, 10),
    growingResident,
    uncertainItems[1],
    zeroTokenResident,
    ...documented.slice(10, 15),
    uncertainItems[2],
    ...documented.slice(15, 20),
    uncertainItems[3],
  ];

  const eligibleItemIndexes = entries.flatMap((entry, index) =>
    entry.id.startsWith("uncertain-") ? [index] : [],
  );
  const fixture = {
    entries,
    freeContext: 26_000,
    eligibleItemIndexes,
    retainedCount: 2,
  };

  const baseline = evaluateFixture(fixture);
  // Capacity = 26,000 free + 6,000 documented + 300 growing measured + 0 zero = 32,300.
  assert.equal(baseline.bounds.minimum.score.contextCapacity, 32_300);
  assert.equal(baseline.bounds.maximum.score.contextCapacity, 32_300);
  // Count = 20 documented + 1 growing + 1 zero + 2 retained = 24.
  assert.equal(baseline.bounds.minimum.score.itemCount, 24);
  assert.equal(baseline.bounds.maximum.score.itemCount, 24);
  assert.deepEqual(baseline.minimumIds, ["uncertain-tiny", "uncertain-small"]);
  assert.deepEqual(baseline.maximumIds, [
    "uncertain-large",
    "uncertain-medium",
  ]);
  // Tokens = 6,000 + 950 (current growing) + 0 + min/max uncertain pair.
  assert.equal(baseline.bounds.minimum.score.tokensUsed, 7_205);
  assert.equal(baseline.bounds.maximum.score.tokensUsed, 7_910);

  // Guard: compaction helper refuses to compact the growing resident.
  assert.throws(
    () => compactResidents(fixture, [growingResident.id]),
    /not an unchanged measured resident/,
  );

  // Compact one unchanged resident at a time, including the zero-token resident,
  // remapping eligibleItemIndexes after every single step.
  const toCompactIds = [...documented.map((e) => e.id), zeroTokenResident.id];
  let current = fixture;
  for (let step = 0; step < toCompactIds.length; step += 1) {
    current = compactResidents(current, [toCompactIds[step]]);
    assert.ok(
      current.entries.some((entry) => entry.id === growingResident.id),
      `step ${step}: growing resident stays explicit`,
    );
    for (const uncertain of uncertainItems) {
      assert.ok(
        current.entries.some((entry) => entry.id === uncertain.id),
        `step ${step}: ${uncertain.id} stays explicit`,
      );
    }
    const result = evaluateFixture(current);
    assertBoundsEquivalent(result, baseline, `sequential step ${step + 1}`);
  }

  assert.equal(current.residentCount, 21);
  assert.equal(current.residentTokens, 6_000);
  assert.equal(current.entries.length, 5); // 1 growing + 4 uncertain

  // Negative control: dropping the zero-token resident from residentCount lowers
  // the item count and score compared to the exact baseline.
  const missingZero = {
    ...current,
    residentCount: current.residentCount - 1,
  };
  const missingZeroResult = evaluateFixture(missingZero);
  assert.equal(missingZeroResult.bounds.minimum.score.itemCount, 23);
  assert.notEqual(
    missingZeroResult.bounds.minimum.score.rawScore,
    baseline.bounds.minimum.score.rawScore,
  );

  // Negative control: erroneously compacting the growing resident at its
  // measured size loses its post-measurement growth from tokensUsed.
  const badCompactMeasured = {
    ...current,
    entries: current.entries.filter((entry) => entry.id !== growingResident.id),
    eligibleItemIndexes: current.entries
      .filter((entry) => entry.id !== growingResident.id)
      .map((_, index) => index),
    residentCount: current.residentCount + 1,
    residentTokens: current.residentTokens + 300,
  };
  const badMeasuredResult = evaluateFixture(badCompactMeasured);
  assert.equal(badMeasuredResult.bounds.minimum.score.contextCapacity, 32_300);
  assert.equal(badMeasuredResult.bounds.minimum.score.tokensUsed, 6_555);
  assert.notEqual(
    badMeasuredResult.bounds.minimum.score.tokensUsed,
    baseline.bounds.minimum.score.tokensUsed,
  );

  // Negative control: erroneously compacting the growing resident at its
  // current grown size inflates contextCapacity above the frozen measurement.
  const badCompactCurrent = {
    ...badCompactMeasured,
    residentTokens: current.residentTokens + 950,
  };
  const badCurrentResult = evaluateFixture(badCompactCurrent);
  assert.equal(badCurrentResult.bounds.minimum.score.contextCapacity, 32_950);
  assert.notEqual(
    badCurrentResult.bounds.minimum.score.contextCapacity,
    baseline.bounds.minimum.score.contextCapacity,
  );
});

test("all legal partitions of unchanged measured residents match exact bounds and brute-force subsets", async (t) => {
  const unchangedResidents = [
    {
      id: "res-a",
      item: { kind: "tool", tokens: 300, loaded: true, resident: true },
    },
    {
      id: "res-zero",
      item: {
        kind: "skill",
        tokens: 0,
        loaded: true,
        resident: true,
        residentTokens: 0,
      },
    },
    {
      id: "res-b",
      item: {
        kind: "skill",
        tokens: 250,
        loaded: true,
        resident: true,
        residentTokens: 250,
      },
    },
    {
      id: "res-c",
      item: { kind: "tool", tokens: 150, loaded: true, resident: true },
    },
  ];
  const growingResident = {
    id: "res-growing",
    item: {
      kind: "skill",
      tokens: 800,
      loaded: true,
      resident: true,
      residentTokens: 200,
    },
  };
  const uncertainItems = [
    { id: "u-1", item: { kind: "skill", tokens: 410, loaded: false } },
    { id: "u-2", item: { kind: "tool", tokens: 90, loaded: false } },
    { id: "u-3", item: { kind: "skill", tokens: 260, loaded: false } },
    { id: "u-4", item: { kind: "tool", tokens: 30, loaded: false } },
  ];

  const baseEntries = [
    unchangedResidents[0],
    uncertainItems[0],
    unchangedResidents[1],
    growingResident,
    uncertainItems[1],
    unchangedResidents[2],
    uncertainItems[2],
    unchangedResidents[3],
    uncertainItems[3],
  ];
  const baseEligible = baseEntries.flatMap((entry, index) =>
    entry.id.startsWith("u-") ? [index] : [],
  );

  for (
    let retainedCount = 0;
    retainedCount <= uncertainItems.length;
    retainedCount += 1
  ) {
    await t.test(
      `retainedCount=${retainedCount} across all 16 partitions`,
      () => {
        const fixture = {
          entries: baseEntries,
          freeContext: 4_000,
          eligibleItemIndexes: baseEligible,
          retainedCount,
        };
        const baseline = evaluateFixture(fixture);
        const brute = bruteForceBounds(fixture);

        // Confirm baseline itself agrees with exhaustive subset enumeration.
        assert.deepEqual(baseline.bounds.minimum.score, brute.minimum.score);
        assert.deepEqual(baseline.bounds.maximum.score, brute.maximum.score);
        assert.deepEqual(baseline.minimumIds, brute.minimum.ids);
        assert.deepEqual(baseline.maximumIds, brute.maximum.ids);

        // Check every legal subset of unchanged measured residents compacted.
        const partitionCount = 1 << unchangedResidents.length;
        for (let mask = 0; mask < partitionCount; mask += 1) {
          const compactedIds = unchangedResidents.flatMap((entry, bit) =>
            mask & (1 << bit) ? [entry.id] : [],
          );
          const compacted = compactResidents(fixture, compactedIds);
          const result = evaluateFixture(compacted);
          assertBoundsEquivalent(
            result,
            baseline,
            `retainedCount=${retainedCount} mask=${mask.toString(2).padStart(4, "0")}`,
          );
        }
      },
    );
  }
});

test("rejects stale un-remapped indexes and invalid resident summary pairs after compaction", () => {
  const fixture = {
    entries: [
      {
        id: "res-1",
        item: { kind: "tool", tokens: 300, loaded: true, resident: true },
      },
      {
        id: "res-2",
        item: { kind: "tool", tokens: 300, loaded: true, resident: true },
      },
      { id: "u-1", item: { kind: "skill", tokens: 200, loaded: false } },
      { id: "u-2", item: { kind: "tool", tokens: 100, loaded: false } },
    ],
    freeContext: 10_000,
    eligibleItemIndexes: [2, 3],
    retainedCount: 1,
  };

  const compacted = compactResidents(fixture, ["res-1"]);
  assert.deepEqual(compacted.eligibleItemIndexes, [1, 2]);

  // Using stale pre-compaction index [2, 3] goes out of bounds.
  assert.throws(
    () =>
      calculateKnownRetainedCountBounds({
        items: compacted.entries.map((entry) => entry.item),
        freeContext: compacted.freeContext,
        residentCount: compacted.residentCount,
        residentTokens: compacted.residentTokens,
        eligibleItemIndexes: fixture.eligibleItemIndexes,
        retainedCount: fixture.retainedCount,
      }),
    RangeError,
  );

  // Providing residentCount=0 with nonzero residentTokens is refused.
  assert.throws(
    () =>
      calculateKnownRetainedCountBounds({
        items: compacted.entries.map((entry) => entry.item),
        freeContext: compacted.freeContext,
        residentCount: 0,
        residentTokens: 300,
        eligibleItemIndexes: compacted.eligibleItemIndexes,
        retainedCount: fixture.retainedCount,
      }),
    RangeError,
  );

  // Providing residentTokens without residentCount is refused.
  assert.throws(
    () =>
      calculateKnownRetainedCountBounds({
        items: compacted.entries.map((entry) => entry.item),
        freeContext: compacted.freeContext,
        residentTokens: 300,
        eligibleItemIndexes: compacted.eligibleItemIndexes,
        retainedCount: fixture.retainedCount,
      }),
    RangeError,
  );
});
