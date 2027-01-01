import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateReleaseRetentionEnvelope } from "../packages/core/src/score-release-retention-envelope.ts";
import { calculateUnavoidableRemovals } from "../packages/core/src/score-unavoidable-removals.ts";

const tools = (tokens) =>
  tokens.map((value) => ({ kind: "tool", tokens: value, loaded: true }));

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
  const fraction = decimalFraction(boundary);
  return tenths * fraction.den < fraction.num * 10n;
}

function projectEndpoint(input, retained) {
  const uncertain = new Set(input.uncertainItemIndexes);
  return {
    ...input,
    items: input.items.map((item, index) =>
      uncertain.has(index)
        ? {
            ...item,
            inContext: retained,
            ...(item.resident && item.residentTokens === undefined
              ? {
                  residentTokens:
                    item.kind === "tool" && item.definitionInContext === false
                      ? 0
                      : item.tokens,
                }
              : {}),
          }
        : item,
    ),
  };
}

function filterEligible(input, indexes) {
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
    const item = input.items[index];
    return (
      item.loaded &&
      !item.resident &&
      item.inContext === undefined &&
      item.residentTokens === undefined &&
      !(item.kind === "tool" && item.definitionInContext === false)
    );
  });
}

function bruteUnavoidable(projected, displayedBoundary, eligibleItemIndexes) {
  const baseline = calculateLoadScore(projected);
  if (baseline.display === "unknown") {
    return {
      status: "unknown",
      count: null,
      projectedScore: "unknown",
      requiredIndexes: [],
      interchangeableIndexes: [],
      excludedIndexes: [],
    };
  }
  if (isDisplayBelowBoundary(baseline.display, displayedBoundary)) {
    return {
      status: "target-met",
      count: 0,
      projectedScore: baseline.display,
      requiredIndexes: [],
      interchangeableIndexes: [],
      excludedIndexes: [],
    };
  }

  const eligible = filterEligible(projected, eligibleItemIndexes);
  let bestCount = null;
  let bestScore = null;
  let allRemovedScore = baseline.display;
  const optimalSets = [];

  for (let mask = 1; mask < 1 << eligible.length; mask += 1) {
    const removed = eligible.filter((_, bit) => mask & (1 << bit));
    const removedSet = new Set(removed);
    const score = calculateLoadScore({
      ...projected,
      items: projected.items.map((item, index) =>
        removedSet.has(index) ? { ...item, loaded: false } : item,
      ),
    });
    if (removed.length === eligible.length) {
      allRemovedScore = score.display;
    }
    if (!isDisplayBelowBoundary(score.display, displayedBoundary)) continue;
    if (bestCount === null || removed.length < bestCount) {
      bestCount = removed.length;
      bestScore = score.display;
      optimalSets.length = 0;
    }
    if (removed.length === bestCount) {
      optimalSets.push(removedSet);
    }
  }

  if (bestCount === null) {
    return {
      status: "impossible",
      count: null,
      projectedScore: allRemovedScore,
      requiredIndexes: [],
      interchangeableIndexes: [],
      excludedIndexes: [],
    };
  }

  const requiredIndexes = [];
  const interchangeableIndexes = [];
  const excludedIndexes = [];
  for (const index of eligible) {
    const appearances = optimalSets.filter((set) => set.has(index)).length;
    if (appearances === optimalSets.length) {
      requiredIndexes.push(index);
    } else if (appearances === 0) {
      excludedIndexes.push(index);
    } else {
      interchangeableIndexes.push(index);
    }
  }

  return {
    status: "possible",
    count: bestCount,
    projectedScore: bestScore,
    requiredIndexes,
    interchangeableIndexes,
    excludedIndexes,
  };
}

function analyzeBothEndpoints(input) {
  const envelope = calculateReleaseRetentionEnvelope(input);
  const uncertain = new Set(input.uncertainItemIndexes);

  const inspect = (endpoint, retained) => {
    const projected = projectEndpoint(input, retained);
    const unavoidable = calculateUnavoidableRemovals(
      projected,
      input.displayedBoundary,
      input.eligibleItemIndexes,
    );
    assert.equal(unavoidable.status, endpoint.minimumRelease.status);
    assert.equal(unavoidable.count, endpoint.minimumRelease.count);
    assert.equal(
      unavoidable.projectedScore,
      endpoint.minimumRelease.projectedScore,
    );
    for (const index of [
      ...unavoidable.requiredIndexes,
      ...unavoidable.interchangeableIndexes,
      ...unavoidable.excludedIndexes,
    ]) {
      assert.equal(
        uncertain.has(index),
        false,
        `uncertain item ${index} must never be suggested for release`,
      );
    }
    return { endpoint, projected, unavoidable };
  };

  return {
    noneRetained: inspect(envelope.noneRetained, false),
    allRetained: inspect(envelope.allRetained, true),
  };
}

function deepFreeze(value) {
  if (value && typeof value === "object") {
    Object.freeze(value);
    for (const child of Object.values(value)) {
      deepFreeze(child);
    }
  }
  return value;
}

test("combines envelope and unavoidable removals across the five documented baselines", () => {
  const examples = [
    {
      items: tools(Array(20).fill(900)),
      totalContext: 1_000_000,
      displayedBoundary: 14.5,
      score: "14.5",
    },
    {
      items: tools(Array(20).fill(300)),
      totalContext: 200_000,
      displayedBoundary: 17.5,
      score: "17.5",
    },
    {
      items: tools(Array(20).fill(900)),
      totalContext: 200_000,
      displayedBoundary: 25,
      score: "32.5",
    },
    {
      items: tools(Array(20).fill(300)),
      freeContext: 32_000,
      displayedBoundary: 50,
      score: "56.9",
    },
    {
      items: tools(Array(20).fill(900)),
      freeContext: 60_000,
      displayedBoundary: 75,
      score: "85",
    },
  ];

  for (const example of examples) {
    const indexes = example.items.map((_, index) => index);
    const input = deepFreeze({
      ...example,
      uncertainItemIndexes: [],
      eligibleItemIndexes: indexes,
    });
    const { noneRetained, allRetained } = analyzeBothEndpoints(input);
    for (const side of [noneRetained, allRetained]) {
      assert.equal(side.endpoint.score.display, example.score);
      assert.equal(side.unavoidable.status, "possible");
      assert.deepEqual(side.unavoidable.requiredIndexes, []);
      assert.deepEqual(side.unavoidable.excludedIndexes, []);
      assert.deepEqual(side.unavoidable.interchangeableIndexes, indexes);
    }
  }
});

test("retaining an unloaded skill keeps minimum count fixed while making an interchangeable tool mandatory", () => {
  const input = deepFreeze({
    items: [
      { kind: "skill", tokens: 2, loaded: false, inContext: false },
      { kind: "tool", tokens: 10, loaded: true },
      { kind: "tool", tokens: 8, loaded: true },
      { kind: "tool", tokens: 1, loaded: true },
    ],
    totalContext: 100,
    multiplier: 5,
    displayedBoundary: 30,
    uncertainItemIndexes: [0],
    eligibleItemIndexes: [1, 2, 3],
  });
  const snapshot = JSON.stringify(input);

  const { noneRetained, allRetained } = analyzeBothEndpoints(input);

  assert.equal(noneRetained.endpoint.score.display, "49");
  assert.equal(allRetained.endpoint.score.display, "54.5");
  assert.equal(noneRetained.unavoidable.count, 1);
  assert.equal(allRetained.unavoidable.count, 1);

  assert.deepEqual(
    noneRetained.unavoidable,
    bruteUnavoidable(
      noneRetained.projected,
      input.displayedBoundary,
      input.eligibleItemIndexes,
    ),
  );
  assert.deepEqual(
    allRetained.unavoidable,
    bruteUnavoidable(
      allRetained.projected,
      input.displayedBoundary,
      input.eligibleItemIndexes,
    ),
  );

  assert.deepEqual(
    {
      required: noneRetained.unavoidable.requiredIndexes,
      interchangeable: noneRetained.unavoidable.interchangeableIndexes,
      excluded: noneRetained.unavoidable.excludedIndexes,
    },
    { required: [], interchangeable: [1, 2], excluded: [3] },
  );
  assert.deepEqual(
    {
      required: allRetained.unavoidable.requiredIndexes,
      interchangeable: allRetained.unavoidable.interchangeableIndexes,
      excluded: allRetained.unavoidable.excludedIndexes,
    },
    { required: [1], interchangeable: [], excluded: [2, 3] },
  );
  assert.equal(JSON.stringify(input), snapshot);
});

test("matches exhaustive subset oracle on half-up rounding ties at the boundary", () => {
  const input = deepFreeze({
    items: [
      { kind: "skill", tokens: 1, loaded: false, inContext: false },
      { kind: "tool", tokens: 100, loaded: true },
      { kind: "tool", tokens: 100, loaded: true },
      { kind: "tool", tokens: 10, loaded: true },
      ...tools(Array(46).fill(0)),
    ],
    totalContext: 10_000,
    multiplier: 5,
    displayedBoundary: 25,
    uncertainItemIndexes: [0],
    eligibleItemIndexes: [1, 2, 3],
  });

  const { noneRetained, allRetained } = analyzeBothEndpoints(input);
  assert.equal(noneRetained.endpoint.score.display, "29.8");
  assert.equal(allRetained.endpoint.score.display, "30.3");
  assert.equal(noneRetained.unavoidable.count, 2);
  assert.equal(allRetained.unavoidable.count, 2);

  assert.deepEqual(
    noneRetained.unavoidable,
    bruteUnavoidable(
      noneRetained.projected,
      input.displayedBoundary,
      input.eligibleItemIndexes,
    ),
  );
  assert.deepEqual(
    allRetained.unavoidable,
    bruteUnavoidable(
      allRetained.projected,
      input.displayedBoundary,
      input.eligibleItemIndexes,
    ),
  );

  // At a half-up tie where 24.95 displays as 25, releasing one item becomes mandatory.
  const exactHalfUp = deepFreeze({
    items: [
      ...tools(Array(49).fill(0)),
      { kind: "skill", tokens: 0, loaded: false, inContext: false },
    ],
    totalContext: 100,
    multiplier: 5,
    displayedBoundary: 25,
    uncertainItemIndexes: [49],
    eligibleItemIndexes: [0, 1],
  });
  const tieResult = analyzeBothEndpoints(exactHalfUp);
  assert.equal(tieResult.noneRetained.endpoint.score.display, "24.5");
  assert.equal(tieResult.noneRetained.unavoidable.status, "target-met");
  assert.equal(tieResult.allRetained.endpoint.score.display, "25");
  assert.equal(tieResult.allRetained.unavoidable.status, "possible");
  assert.equal(tieResult.allRetained.unavoidable.count, 1);
  assert.deepEqual(
    tieResult.allRetained.unavoidable,
    bruteUnavoidable(
      tieResult.allRetained.projected,
      exactHalfUp.displayedBoundary,
      exactHalfUp.eligibleItemIndexes,
    ),
  );
});

test("preserves free plus measured occupancy and excludes resident and uncertain items", () => {
  const input = deepFreeze({
    items: [
      {
        kind: "skill",
        tokens: 100,
        loaded: false,
        inContext: false,
        resident: true,
      },
      {
        kind: "tool",
        tokens: 200,
        loaded: true,
        resident: true,
        residentTokens: 150,
      },
      { kind: "tool", tokens: 120, loaded: true },
      { kind: "tool", tokens: 100, loaded: true },
      { kind: "tool", tokens: 15, loaded: true },
    ],
    freeContext: 500,
    residentTokens: 50,
    residentCount: 1,
    multiplier: 5,
    displayedBoundary: 100,
    uncertainItemIndexes: [0],
    eligibleItemIndexes: [1, 2, 3, 4],
  });

  const { noneRetained, allRetained } = analyzeBothEndpoints(input);
  assert.equal(noneRetained.endpoint.score.contextCapacity, 800);
  assert.equal(allRetained.endpoint.score.contextCapacity, 800);

  assert.deepEqual(
    noneRetained.unavoidable,
    bruteUnavoidable(
      noneRetained.projected,
      input.displayedBoundary,
      input.eligibleItemIndexes,
    ),
  );
  assert.deepEqual(
    allRetained.unavoidable,
    bruteUnavoidable(
      allRetained.projected,
      input.displayedBoundary,
      input.eligibleItemIndexes,
    ),
  );
  for (const side of [noneRetained, allRetained]) {
    const suggested = [
      ...side.unavoidable.requiredIndexes,
      ...side.unavoidable.interchangeableIndexes,
      ...side.unavoidable.excludedIndexes,
    ];
    assert.equal(suggested.includes(0), false);
    assert.equal(suggested.includes(1), false);
  }
});

test("excludes an unseen code-mode tool definition from both scoring and mandatory release sets", () => {
  const input = deepFreeze({
    items: [
      { kind: "skill", tokens: 2, loaded: false, inContext: false },
      {
        kind: "tool",
        tokens: 900,
        loaded: true,
        definitionInContext: false,
      },
      { kind: "tool", tokens: 10, loaded: true },
      { kind: "tool", tokens: 8, loaded: true },
      { kind: "tool", tokens: 1, loaded: true },
    ],
    totalContext: 100,
    multiplier: 5,
    displayedBoundary: 30,
    uncertainItemIndexes: [0],
    eligibleItemIndexes: [1, 2, 3, 4],
  });

  const { noneRetained, allRetained } = analyzeBothEndpoints(input);
  assert.equal(noneRetained.unavoidable.count, 1);
  assert.equal(allRetained.unavoidable.count, 1);
  assert.deepEqual(
    noneRetained.unavoidable,
    bruteUnavoidable(
      noneRetained.projected,
      input.displayedBoundary,
      input.eligibleItemIndexes,
    ),
  );
  assert.deepEqual(
    allRetained.unavoidable,
    bruteUnavoidable(
      allRetained.projected,
      input.displayedBoundary,
      input.eligibleItemIndexes,
    ),
  );
  assert.deepEqual(allRetained.unavoidable.requiredIndexes, [2]);
  assert.deepEqual(allRetained.unavoidable.excludedIndexes, [3, 4]);
  for (const side of [noneRetained, allRetained]) {
    const suggested = [
      ...side.unavoidable.requiredIndexes,
      ...side.unavoidable.interchangeableIndexes,
      ...side.unavoidable.excludedIndexes,
    ];
    assert.equal(suggested.includes(0), false);
    assert.equal(suggested.includes(1), false);
  }
});

test("never allows an uncertain item to be eligible for release", () => {
  assert.throws(
    () =>
      calculateReleaseRetentionEnvelope({
        items: [
          { kind: "skill", tokens: 2, loaded: false, inContext: false },
          { kind: "tool", tokens: 10, loaded: true },
        ],
        totalContext: 100,
        displayedBoundary: 20,
        uncertainItemIndexes: [0],
        eligibleItemIndexes: [0, 1],
      }),
    /must be disjoint/,
  );
});
