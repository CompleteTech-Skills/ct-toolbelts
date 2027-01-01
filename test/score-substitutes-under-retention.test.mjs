import assert from "node:assert/strict";
import test from "node:test";
import {
  calculateLoadScore,
  exactLoadScoreRaw,
} from "../packages/core/src/load-score.ts";
import { calculateReleaseRetentionEnvelope } from "../packages/core/src/score-release-retention-envelope.ts";
import { calculateRemovalSubstitutes } from "../packages/core/src/score-removal-substitutes.ts";
import { calculateUnavoidableRemovals } from "../packages/core/src/score-unavoidable-removals.ts";

const loadedTools = (tokens) =>
  tokens.map((value) => ({ kind: "tool", tokens: value, loaded: true }));

function toDecimalParts(text) {
  const normalized = text.trim().toLowerCase();
  const [mantissa, expText = "0"] = normalized.split("e");
  const [whole, fraction = ""] = mantissa.split(".");
  return {
    digits: BigInt(whole + fraction),
    scale: fraction.length - Number(expText),
  };
}

function isDisplayBelowBoundary(display, boundary) {
  const left = toDecimalParts(display);
  const right = toDecimalParts(boundary.toString());
  const scale = Math.max(left.scale, right.scale);
  const leftValue = left.digits * 10n ** BigInt(scale - left.scale);
  const rightValue = right.digits * 10n ** BigInt(scale - right.scale);
  return leftValue < rightValue;
}

function projectRetentionEndpoint(envelopeInput, retained) {
  const uncertain = new Set(envelopeInput.uncertainItemIndexes);
  return {
    ...envelopeInput,
    items: envelopeInput.items.map((item, index) =>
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

function filterEligibleIndependent(input, eligibleItemIndexes) {
  const seen = new Set();
  return eligibleItemIndexes.filter((index) => {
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

function scoreWithout(input, removedIndexes) {
  const removed = new Set(removedIndexes);
  return calculateLoadScore({
    ...input,
    items: input.items.map((item, index) =>
      removed.has(index) ? { ...item, loaded: false } : item,
    ),
  });
}

function rawFractionWithout(input, removedIndexes) {
  const removed = new Set(removedIndexes);
  return exactLoadScoreRaw({
    ...input,
    items: input.items.map((item, index) =>
      removed.has(index) ? { ...item, loaded: false } : item,
    ),
  });
}

function assertExactFraction(actual, expectedNumerator, expectedDenominator) {
  assert.notEqual(actual, null);
  assert.equal(
    actual.numerator * expectedDenominator,
    expectedNumerator * actual.denominator,
  );
}

function enumerateEndpointOracle(
  endpointInput,
  displayedBoundary,
  eligibleItemIndexes,
) {
  const baseline = calculateLoadScore(endpointInput);
  if (baseline.display === "unknown") {
    return {
      baseline,
      status: "unknown",
      count: null,
      bestProjectedScore: "unknown",
      requiredIndexes: [],
      interchangeableIndexes: [],
      excludedIndexes: [],
      winningPlans: [],
      validSingleSwaps: () => [],
    };
  }
  if (isDisplayBelowBoundary(baseline.display, displayedBoundary)) {
    return {
      baseline,
      status: "target-met",
      count: 0,
      bestProjectedScore: baseline.display,
      requiredIndexes: [],
      interchangeableIndexes: [],
      excludedIndexes: [],
      winningPlans: [],
      validSingleSwaps: () => [],
    };
  }

  const eligible = filterEligibleIndependent(
    endpointInput,
    eligibleItemIndexes,
  );
  assert.ok(
    eligible.length <= 12,
    "independent subset enumeration expects a small eligible set",
  );

  let bestCount = null;
  const winningPlans = [];
  const subsetCount = 1 << eligible.length;

  for (let mask = 1; mask < subsetCount; mask += 1) {
    const plan = eligible.filter((_, bit) => (mask & (1 << bit)) !== 0);
    if (bestCount !== null && plan.length > bestCount) continue;
    const score = scoreWithout(endpointInput, plan);
    if (isDisplayBelowBoundary(score.display, displayedBoundary)) {
      if (bestCount === null || plan.length < bestCount) {
        bestCount = plan.length;
        winningPlans.length = 0;
      }
      winningPlans.push(plan);
    }
  }

  if (bestCount === null) {
    return {
      baseline,
      status: "impossible",
      count: null,
      bestProjectedScore: scoreWithout(endpointInput, eligible).display,
      requiredIndexes: [],
      interchangeableIndexes: [],
      excludedIndexes: [],
      winningPlans: [],
      validSingleSwaps: () => [],
    };
  }

  const winningSets = winningPlans.map((plan) => new Set(plan));
  const requiredIndexes = [];
  const interchangeableIndexes = [];
  const excludedIndexes = [];
  for (const index of eligible) {
    const hits = winningSets.filter((set) => set.has(index)).length;
    if (hits === winningSets.length) {
      requiredIndexes.push(index);
    } else if (hits === 0) {
      excludedIndexes.push(index);
    } else {
      interchangeableIndexes.push(index);
    }
  }

  const largestPrefix = eligible
    .slice()
    .sort(
      (a, b) =>
        endpointInput.items[b].tokens - endpointInput.items[a].tokens || a - b,
    )
    .slice(0, bestCount);
  const bestProjectedScore = scoreWithout(endpointInput, largestPrefix).display;

  const validSingleSwaps = (plan) => {
    const planSet = new Set(plan);
    const kept = eligible.filter((index) => !planSet.has(index));
    return plan.map((removedIndex) => ({
      removedIndex,
      replacementIndexes: kept.filter((candidateIndex) => {
        const swapped = plan.map((index) =>
          index === removedIndex ? candidateIndex : index,
        );
        return isDisplayBelowBoundary(
          scoreWithout(endpointInput, swapped).display,
          displayedBoundary,
        );
      }),
    }));
  };

  return {
    baseline,
    status: "possible",
    count: bestCount,
    bestProjectedScore,
    requiredIndexes,
    interchangeableIndexes,
    excludedIndexes,
    winningPlans,
    validSingleSwaps,
  };
}

function assertRetentionReportsMatchOracle(envelopeInput) {
  const snapshot = structuredClone(envelopeInput);
  const envelope = calculateReleaseRetentionEnvelope(envelopeInput);
  const results = {};

  for (const [name, retained] of [
    ["noneRetained", false],
    ["allRetained", true],
  ]) {
    const endpointInput = projectRetentionEndpoint(envelopeInput, retained);
    const endpoint = envelope[name];
    const oracle = enumerateEndpointOracle(
      endpointInput,
      envelopeInput.displayedBoundary,
      envelopeInput.eligibleItemIndexes,
    );

    assert.deepEqual(endpoint.score, oracle.baseline);
    assert.deepEqual(endpoint.minimumRelease, {
      status: oracle.status,
      count: oracle.count,
      projectedScore: oracle.bestProjectedScore,
    });

    const unavoidable = calculateUnavoidableRemovals(
      endpointInput,
      envelopeInput.displayedBoundary,
      envelopeInput.eligibleItemIndexes,
    );
    assert.deepEqual(unavoidable, {
      status: oracle.status,
      count: oracle.count,
      projectedScore: oracle.bestProjectedScore,
      requiredIndexes: oracle.requiredIndexes,
      interchangeableIndexes: oracle.interchangeableIndexes,
      excludedIndexes: oracle.excludedIndexes,
    });

    const substituteReports = [];
    if (oracle.status !== "possible") {
      const substitutes = calculateRemovalSubstitutes(
        endpointInput,
        envelopeInput.displayedBoundary,
        envelopeInput.eligibleItemIndexes,
        [],
      );
      assert.deepEqual(substitutes, {
        status: oracle.status,
        minimumCount: oracle.count,
        projectedScore: oracle.bestProjectedScore,
        substitutes: [],
      });
      substituteReports.push({ plan: [], report: substitutes });
    } else {
      const requiredSet = new Set(unavoidable.requiredIndexes);
      const interchangeableSet = new Set(unavoidable.interchangeableIndexes);
      const excludedSet = new Set(unavoidable.excludedIndexes);

      for (const plan of oracle.winningPlans) {
        const expectedScore = scoreWithout(endpointInput, plan).display;
        const expectedSwaps = oracle.validSingleSwaps(plan);
        const report = calculateRemovalSubstitutes(
          endpointInput,
          envelopeInput.displayedBoundary,
          envelopeInput.eligibleItemIndexes,
          plan,
        );
        assert.deepEqual(report, {
          status: "possible",
          minimumCount: oracle.count,
          projectedScore: expectedScore,
          substitutes: expectedSwaps,
        });

        for (const index of plan) {
          assert.equal(excludedSet.has(index), false);
        }
        for (const requiredIndex of requiredSet) {
          assert.equal(plan.includes(requiredIndex), true);
        }
        for (const entry of report.substitutes) {
          if (requiredSet.has(entry.removedIndex)) {
            assert.deepEqual(entry.replacementIndexes, []);
          }
          for (const candidateIndex of entry.replacementIndexes) {
            assert.equal(excludedSet.has(candidateIndex), false);
            assert.equal(interchangeableSet.has(candidateIndex), true);
          }
        }
        substituteReports.push({ plan, report });
      }

      // Reversing a winning plan must preserve the caller's removed order.
      if (oracle.winningPlans[0].length > 1) {
        const reversed = oracle.winningPlans[0].slice().reverse();
        const reversedReport = calculateRemovalSubstitutes(
          endpointInput,
          envelopeInput.displayedBoundary,
          envelopeInput.eligibleItemIndexes,
          reversed,
        );
        assert.deepEqual(
          reversedReport.substitutes,
          oracle.validSingleSwaps(reversed),
        );
      }
    }

    results[name] = {
      endpointInput,
      endpoint,
      oracle,
      unavoidable,
      substituteReports,
    };
  }

  assert.deepEqual(envelopeInput, snapshot);
  return { envelope, ...results };
}

test("anchors all five documented baseline examples including 56.9 and the later 60K case", async (t) => {
  const examples = [
    {
      name: "20 tools of 900 tokens on 1M context (14.5)",
      items: loadedTools(Array(20).fill(900)),
      capacity: { totalContext: 1_000_000 },
      uncertainSkillTokens: 900,
      displayedBoundary: 14.5,
      expectedRaw: 14.5,
      expectedDisplay: "14.5",
      expectedLevel: "good",
      expectedCapacity: 1_000_000,
      expectedCounts: { noneRetained: 1, allRetained: 2 },
    },
    {
      name: "20 tools of 300 tokens on 200K context (17.5)",
      items: loadedTools(Array(20).fill(300)),
      capacity: { totalContext: 200_000 },
      uncertainSkillTokens: 300,
      displayedBoundary: 17.5,
      expectedRaw: 17.5,
      expectedDisplay: "17.5",
      expectedLevel: "good",
      expectedCapacity: 200_000,
      expectedCounts: { noneRetained: 1, allRetained: 2 },
    },
    {
      name: "20 tools of 900 tokens on 200K context (32.5)",
      items: loadedTools(Array(20).fill(900)),
      capacity: { totalContext: 200_000 },
      uncertainSkillTokens: 900,
      displayedBoundary: 25,
      expectedRaw: 32.5,
      expectedDisplay: "32.5",
      expectedLevel: "warning",
      expectedCapacity: 200_000,
      expectedCounts: { noneRetained: 5, allRetained: null },
    },
    {
      name: "20 tools of 300 tokens on 32K context (56.875 -> 56.9)",
      items: loadedTools(Array(20).fill(300)),
      capacity: { freeContext: 32_000 },
      uncertainSkillTokens: 600,
      displayedBoundary: 50,
      expectedRaw: 56.875,
      expectedDisplay: "56.9",
      expectedLevel: "slow-down",
      expectedCapacity: 32_000,
      expectedCounts: { noneRetained: 3, allRetained: 5 },
    },
    {
      name: "20 tools of 900 tokens with 60K free later in a session (85)",
      items: loadedTools(Array(20).fill(900)),
      capacity: { totalContext: 200_000, freeContext: 60_000 },
      uncertainSkillTokens: 900,
      displayedBoundary: 75,
      expectedRaw: 85,
      expectedDisplay: "85",
      expectedLevel: "strong-warning",
      expectedCapacity: 60_000,
      expectedCounts: { noneRetained: 3, allRetained: 4 },
    },
  ];

  for (const example of examples) {
    await t.test(example.name, () => {
      const input = {
        items: [
          ...example.items,
          {
            kind: "skill",
            tokens: example.uncertainSkillTokens,
            loaded: false,
          },
        ],
        ...example.capacity,
        displayedBoundary: example.displayedBoundary,
        uncertainItemIndexes: [20],
        eligibleItemIndexes: [0, 1, 2, 3, 4],
      };

      const checked = assertRetentionReportsMatchOracle(input);

      // Anchor noneRetained directly on the exact documented baseline.
      assert.equal(
        checked.noneRetained.endpoint.score.rawScore,
        example.expectedRaw,
      );
      assert.equal(
        checked.noneRetained.endpoint.score.display,
        example.expectedDisplay,
      );
      assert.equal(
        checked.noneRetained.endpoint.score.level,
        example.expectedLevel,
      );
      assert.equal(
        checked.noneRetained.endpoint.score.contextCapacity,
        example.expectedCapacity,
      );
      assert.equal(
        checked.allRetained.endpoint.score.contextCapacity,
        example.expectedCapacity,
      );

      assert.equal(
        checked.noneRetained.unavoidable.count,
        example.expectedCounts.noneRetained,
      );
      assert.equal(
        checked.allRetained.unavoidable.count,
        example.expectedCounts.allRetained,
      );
    });
  }
});

test("half-up tie where retaining one skill makes a formerly interchangeable choice mandatory", () => {
  // With totalContext = 10_000 and multiplier = 5, each item adds 0.5 and each
  // token adds 0.025 to the raw score. Removing {1, 2} leaves 4 items and 918
  // tokens when skill 5 (16 tokens) is retained: raw score = 24.95 -> "25".
  const input = {
    items: [
      { kind: "tool", tokens: 400, loaded: true },
      { kind: "tool", tokens: 380, loaded: true },
      { kind: "tool", tokens: 380, loaded: true },
      { kind: "tool", tokens: 300, loaded: true },
      { kind: "skill", tokens: 202, loaded: true },
      { kind: "skill", tokens: 16, loaded: false },
    ],
    totalContext: 10_000,
    multiplier: 5,
    displayedBoundary: 25,
    uncertainItemIndexes: [5],
    eligibleItemIndexes: [0, 1, 2, 3],
  };

  const checked = assertRetentionReportsMatchOracle(input);

  // When skill 5 is not retained, {0, 1}, {0, 2}, and {1, 2} all drop below 25.
  assert.equal(checked.noneRetained.unavoidable.status, "possible");
  assert.equal(checked.noneRetained.unavoidable.count, 2);
  assert.deepEqual(checked.noneRetained.unavoidable.requiredIndexes, []);
  assert.deepEqual(
    checked.noneRetained.unavoidable.interchangeableIndexes,
    [0, 1, 2],
  );
  assert.deepEqual(checked.noneRetained.unavoidable.excludedIndexes, [3]);

  const nonePlan12 = scoreWithout(checked.noneRetained.endpointInput, [1, 2]);
  assertExactFraction(
    rawFractionWithout(checked.noneRetained.endpointInput, [1, 2]),
    481n,
    20n,
  );
  assert.equal(nonePlan12.display, "24.1");
  assert.equal(nonePlan12.level, "good");

  const nonePlan01Substitutes = calculateRemovalSubstitutes(
    checked.noneRetained.endpointInput,
    25,
    [0, 1, 2, 3],
    [0, 1],
  );
  assert.deepEqual(nonePlan01Substitutes.substitutes, [
    { removedIndex: 0, replacementIndexes: [2] },
    { removedIndex: 1, replacementIndexes: [2] },
  ]);

  // Retaining skill 5 moves {1, 2} to an exact 24.95 (499/20) half-up tie that displays "25".
  const allPlan12 = scoreWithout(checked.allRetained.endpointInput, [1, 2]);
  assertExactFraction(
    rawFractionWithout(checked.allRetained.endpointInput, [1, 2]),
    499n,
    20n,
  );
  assert.equal(allPlan12.display, "25");
  assert.equal(allPlan12.level, "warning");

  const allPlan01 = scoreWithout(checked.allRetained.endpointInput, [0, 1]);
  assertExactFraction(
    rawFractionWithout(checked.allRetained.endpointInput, [0, 1]),
    489n,
    20n,
  );
  assert.equal(allPlan01.display, "24.5");
  assert.equal(allPlan01.level, "good");

  assert.equal(checked.allRetained.unavoidable.status, "possible");
  assert.equal(checked.allRetained.unavoidable.count, 2);
  assert.deepEqual(checked.allRetained.unavoidable.requiredIndexes, [0]);
  assert.deepEqual(
    checked.allRetained.unavoidable.interchangeableIndexes,
    [1, 2],
  );
  assert.deepEqual(checked.allRetained.unavoidable.excludedIndexes, [3]);

  const allPlan01Substitutes = calculateRemovalSubstitutes(
    checked.allRetained.endpointInput,
    25,
    [0, 1, 2, 3],
    [0, 1],
  );
  assert.deepEqual(allPlan01Substitutes.substitutes, [
    { removedIndex: 0, replacementIndexes: [] },
    { removedIndex: 1, replacementIndexes: [2] },
  ]);

  // The formerly winning plan [1, 2] is now refused at the allRetained endpoint.
  assert.throws(
    () =>
      calculateRemovalSubstitutes(
        checked.allRetained.endpointInput,
        25,
        [0, 1, 2, 3],
        [1, 2],
      ),
    RangeError,
  );

  // One token less on the retained skill lands at 24.925 -> "24.9", keeping 0 interchangeable.
  const justBelowTie = {
    ...input,
    items: input.items.map((item, index) =>
      index === 5 ? { ...item, tokens: 15 } : item,
    ),
  };
  const belowChecked = assertRetentionReportsMatchOracle(justBelowTie);
  const belowPlan12 = scoreWithout(
    belowChecked.allRetained.endpointInput,
    [1, 2],
  );
  assertExactFraction(
    rawFractionWithout(belowChecked.allRetained.endpointInput, [1, 2]),
    997n,
    40n,
  );
  assert.equal(belowPlan12.display, "24.9");
  assert.deepEqual(belowChecked.allRetained.unavoidable.requiredIndexes, []);
  assert.deepEqual(
    belowChecked.allRetained.unavoidable.interchangeableIndexes,
    [0, 1, 2],
  );
});

test("connects tied candidates, plan-constrained swaps, and caller order across retention endpoints", async (t) => {
  await t.test(
    "plan-constrained interchangeable items tighten under retention",
    () => {
      const input = {
        items: [
          ...loadedTools([10, 8, 6, 4]),
          { kind: "skill", tokens: 1, loaded: false },
        ],
        totalContext: 100,
        multiplier: 5,
        displayedBoundary: 37,
        uncertainItemIndexes: [4],
        eligibleItemIndexes: [0, 1, 2, 3],
      };

      const checked = assertRetentionReportsMatchOracle(input);

      // At noneRetained, every item is interchangeable globally, yet plan [0, 3]
      // cannot replace 0 with either 1 or 2, while plan [1, 2] can replace either with 0.
      assert.deepEqual(checked.noneRetained.unavoidable.requiredIndexes, []);
      assert.deepEqual(
        checked.noneRetained.unavoidable.interchangeableIndexes,
        [0, 1, 2, 3],
      );
      assert.deepEqual(checked.noneRetained.unavoidable.excludedIndexes, []);

      assert.deepEqual(
        calculateRemovalSubstitutes(
          checked.noneRetained.endpointInput,
          37,
          [0, 1, 2, 3],
          [0, 3],
        ).substitutes,
        [
          { removedIndex: 0, replacementIndexes: [] },
          { removedIndex: 3, replacementIndexes: [1, 2] },
        ],
      );
      assert.deepEqual(
        calculateRemovalSubstitutes(
          checked.noneRetained.endpointInput,
          37,
          [0, 1, 2, 3],
          [1, 2],
        ).substitutes,
        [
          { removedIndex: 1, replacementIndexes: [0] },
          { removedIndex: 2, replacementIndexes: [0] },
        ],
      );

      // At allRetained, retaining skill 4 makes 0 mandatory and 3 excluded.
      assert.deepEqual(checked.allRetained.unavoidable.requiredIndexes, [0]);
      assert.deepEqual(
        checked.allRetained.unavoidable.interchangeableIndexes,
        [1, 2],
      );
      assert.deepEqual(checked.allRetained.unavoidable.excludedIndexes, [3]);
      assert.throws(
        () =>
          calculateRemovalSubstitutes(
            checked.allRetained.endpointInput,
            37,
            [0, 1, 2, 3],
            [0, 3],
          ),
        RangeError,
      );
    },
  );

  await t.test(
    "preserves caller ordering across tied groups and ignores duplicate or out-of-range eligible indexes",
    () => {
      const input = {
        items: [
          { kind: "tool", tokens: 3, loaded: true },
          { kind: "tool", tokens: 9, loaded: true },
          { kind: "tool", tokens: 9, loaded: true },
          { kind: "skill", tokens: 12, loaded: true },
          { kind: "tool", tokens: 3, loaded: true },
          { kind: "skill", tokens: 6, loaded: false },
        ],
        totalContext: 100,
        multiplier: 5,
        displayedBoundary: 45,
        uncertainItemIndexes: [5],
        eligibleItemIndexes: [4, 2, 0, 3, 1, 2, -1, 99, 1.5],
      };

      const checked = assertRetentionReportsMatchOracle(input);

      // At noneRetained, 3 (12 tokens) is mandatory and either tied 9-token item
      // (2 or 1, in caller order) completes a winning pair; tied 3-token items 4 and 0 are excluded.
      assert.equal(checked.noneRetained.unavoidable.count, 2);
      assert.deepEqual(checked.noneRetained.unavoidable.requiredIndexes, [3]);
      assert.deepEqual(
        checked.noneRetained.unavoidable.interchangeableIndexes,
        [2, 1],
      );
      assert.deepEqual(
        checked.noneRetained.unavoidable.excludedIndexes,
        [4, 0],
      );
      assert.deepEqual(
        calculateRemovalSubstitutes(
          checked.noneRetained.endpointInput,
          45,
          input.eligibleItemIndexes,
          [3, 2],
        ).substitutes,
        [
          { removedIndex: 3, replacementIndexes: [] },
          { removedIndex: 2, replacementIndexes: [1] },
        ],
      );

      // At allRetained, retaining skill 5 (6 tokens) requires removing 3 items:
      // 3, 2, and 1 are all mandatory while tied smaller items 4 and 0 are excluded.
      assert.equal(checked.allRetained.unavoidable.count, 3);
      assert.deepEqual(
        checked.allRetained.unavoidable.requiredIndexes,
        [2, 3, 1],
      );
      assert.deepEqual(
        checked.allRetained.unavoidable.interchangeableIndexes,
        [],
      );
      assert.deepEqual(checked.allRetained.unavoidable.excludedIndexes, [4, 0]);
    },
  );
});

test("keeps unseen code-mode tool definitions out of scoring, eligibility, and substitutes", () => {
  const input = {
    items: [
      { kind: "tool", tokens: 14, loaded: true, definitionInContext: true },
      { kind: "tool", tokens: 10, loaded: true },
      { kind: "tool", tokens: 10, loaded: true },
      { kind: "tool", tokens: 5_000, loaded: true, definitionInContext: false },
      { kind: "skill", tokens: 4, loaded: true },
      {
        kind: "tool",
        tokens: 8_000,
        loaded: false,
        resident: true,
        definitionInContext: false,
      },
      { kind: "skill", tokens: 8, loaded: false },
    ],
    freeContext: 100,
    multiplier: 5,
    displayedBoundary: 45,
    uncertainItemIndexes: [5, 6],
    eligibleItemIndexes: [0, 1, 2, 3, 4],
  };

  const checked = assertRetentionReportsMatchOracle(input);

  // Neither unseen tool (3 or 5) adds tokens, item count, or resident capacity.
  assert.equal(checked.noneRetained.endpoint.score.contextCapacity, 100);
  assert.equal(checked.allRetained.endpoint.score.contextCapacity, 100);
  assert.equal(checked.noneRetained.endpoint.score.itemCount, 4);
  assert.equal(checked.noneRetained.endpoint.score.tokensUsed, 38);
  assert.equal(checked.allRetained.endpoint.score.itemCount, 5);
  assert.equal(checked.allRetained.endpoint.score.tokensUsed, 46);

  // Item 3 (unseen tool definition) never appears in any partition or substitute list.
  for (const name of ["noneRetained", "allRetained"]) {
    const report = checked[name].unavoidable;
    assert.equal(report.requiredIndexes.includes(3), false);
    assert.equal(report.interchangeableIndexes.includes(3), false);
    assert.equal(report.excludedIndexes.includes(3), false);
    assert.throws(
      () =>
        calculateRemovalSubstitutes(
          checked[name].endpointInput,
          45,
          input.eligibleItemIndexes,
          [3, 0],
        ),
      RangeError,
    );
  }
});

test("changed multipliers alter mandatory removals and valid swaps under retention", async (t) => {
  const base = {
    items: [
      { kind: "tool", tokens: 12, loaded: true },
      { kind: "tool", tokens: 9, loaded: true },
      { kind: "tool", tokens: 9, loaded: true },
      { kind: "skill", tokens: 2, loaded: true },
      { kind: "skill", tokens: 5, loaded: false },
    ],
    totalContext: 100,
    displayedBoundary: 30,
    uncertainItemIndexes: [4],
    eligibleItemIndexes: [0, 1, 2, 3],
  };

  await t.test("reduced fractional multiplier 2.5 vs default 5 vs 12", () => {
    const reduced = assertRetentionReportsMatchOracle({
      ...base,
      multiplier: 2.5,
    });
    const standard = assertRetentionReportsMatchOracle({
      ...base,
      multiplier: 5,
    });
    const heightened = assertRetentionReportsMatchOracle({
      ...base,
      multiplier: 12,
    });

    // At multiplier 2.5, noneRetained needs only item 0, while allRetained
    // requires any 2 of {0, 1, 2}.
    assert.equal(reduced.noneRetained.unavoidable.count, 1);
    assert.deepEqual(reduced.noneRetained.unavoidable.requiredIndexes, [0]);
    assert.equal(reduced.allRetained.unavoidable.count, 2);
    assert.deepEqual(reduced.allRetained.unavoidable.requiredIndexes, []);
    assert.deepEqual(
      reduced.allRetained.unavoidable.interchangeableIndexes,
      [0, 1, 2],
    );

    // At multiplier 5, noneRetained requires 2 (0 mandatory, 1/2 interchangeable)
    // and allRetained requires all 3 of {0, 1, 2}.
    assert.equal(standard.noneRetained.unavoidable.count, 2);
    assert.deepEqual(standard.noneRetained.unavoidable.requiredIndexes, [0]);
    assert.deepEqual(
      standard.noneRetained.unavoidable.interchangeableIndexes,
      [1, 2],
    );
    assert.equal(standard.allRetained.unavoidable.count, 3);
    assert.deepEqual(
      standard.allRetained.unavoidable.requiredIndexes,
      [0, 1, 2],
    );

    // At multiplier 12, retaining skill 4 pushes the target from possible to impossible.
    assert.equal(heightened.noneRetained.unavoidable.status, "possible");
    assert.equal(heightened.noneRetained.unavoidable.count, 3);
    assert.equal(heightened.allRetained.unavoidable.status, "impossible");
  });

  await t.test(
    "zero multiplier makes token differences irrelevant across both endpoints",
    () => {
      const zeroInput = {
        items: [
          { kind: "tool", tokens: 500, loaded: true },
          { kind: "skill", tokens: 1, loaded: true },
          { kind: "tool", tokens: 0, loaded: true },
          { kind: "skill", tokens: 900, loaded: false },
        ],
        totalContext: 1_000,
        multiplier: 0,
        displayedBoundary: 1,
        uncertainItemIndexes: [3],
        eligibleItemIndexes: [0, 1, 2],
      };

      const checked = assertRetentionReportsMatchOracle(zeroInput);

      // At noneRetained: 3 items -> 1.5; removing any 2 leaves 1 item -> 0.5 < 1.
      assert.equal(checked.noneRetained.unavoidable.count, 2);
      assert.deepEqual(checked.noneRetained.unavoidable.requiredIndexes, []);
      assert.deepEqual(
        checked.noneRetained.unavoidable.interchangeableIndexes,
        [0, 1, 2],
      );

      // At allRetained: 4 items -> 2; removing all 3 eligible leaves 1 item -> 0.5 < 1.
      assert.equal(checked.allRetained.unavoidable.count, 3);
      assert.deepEqual(
        checked.allRetained.unavoidable.requiredIndexes,
        [0, 1, 2],
      );
      assert.deepEqual(
        checked.allRetained.unavoidable.interchangeableIndexes,
        [],
      );
    },
  );
});

test("preserves measured resident capacity, zero-item/unknown states, and refuses invalid calls without mutation", async (t) => {
  await t.test(
    "uncertain resident skill keeps measured capacity across both endpoints",
    () => {
      const input = {
        items: [
          { kind: "skill", tokens: 100, loaded: false, resident: true },
          { kind: "tool", tokens: 40, loaded: true },
          { kind: "tool", tokens: 30, loaded: true },
          { kind: "tool", tokens: 30, loaded: true },
        ],
        freeContext: 100,
        multiplier: 5,
        displayedBoundary: 170,
        uncertainItemIndexes: [0],
        eligibleItemIndexes: [1, 2, 3],
      };

      const checked = assertRetentionReportsMatchOracle(input);

      // Measured capacity stays freeContext (100) + resident skill (100) = 200 on both endpoints.
      assert.equal(checked.noneRetained.endpoint.score.contextCapacity, 200);
      assert.equal(checked.allRetained.endpoint.score.contextCapacity, 200);
      assert.equal(checked.noneRetained.unavoidable.status, "target-met");
      assert.equal(checked.allRetained.unavoidable.status, "possible");
      assert.equal(checked.allRetained.unavoidable.count, 2);
      assert.deepEqual(checked.allRetained.unavoidable.requiredIndexes, [1]);
      assert.deepEqual(
        checked.allRetained.unavoidable.interchangeableIndexes,
        [2, 3],
      );
    },
  );

  await t.test("handles zero items and unknown context capacity", () => {
    const emptyMet = assertRetentionReportsMatchOracle({
      items: [],
      totalContext: 100_000,
      displayedBoundary: 1,
      uncertainItemIndexes: [],
      eligibleItemIndexes: [],
    });
    assert.equal(emptyMet.noneRetained.endpoint.score.display, "0");
    assert.equal(emptyMet.noneRetained.unavoidable.status, "target-met");
    assert.equal(emptyMet.allRetained.unavoidable.status, "target-met");

    const emptyImpossible = assertRetentionReportsMatchOracle({
      items: [],
      totalContext: 100_000,
      displayedBoundary: 0,
      uncertainItemIndexes: [],
      eligibleItemIndexes: [],
    });
    assert.equal(emptyImpossible.noneRetained.unavoidable.status, "impossible");
    assert.equal(emptyImpossible.allRetained.unavoidable.status, "impossible");

    const unknownMissing = assertRetentionReportsMatchOracle({
      items: [
        { kind: "tool", tokens: 20, loaded: true },
        { kind: "skill", tokens: 10, loaded: false },
      ],
      displayedBoundary: 10,
      uncertainItemIndexes: [1],
      eligibleItemIndexes: [0],
    });
    assert.equal(unknownMissing.noneRetained.endpoint.score.display, "unknown");
    assert.equal(unknownMissing.allRetained.endpoint.score.display, "unknown");
    assert.equal(unknownMissing.noneRetained.unavoidable.status, "unknown");
    assert.equal(unknownMissing.allRetained.unavoidable.status, "unknown");

    const unknownZeroFree = assertRetentionReportsMatchOracle({
      items: [
        { kind: "tool", tokens: 20, loaded: true },
        { kind: "skill", tokens: 10, loaded: false },
      ],
      freeContext: 0,
      displayedBoundary: 10,
      uncertainItemIndexes: [1],
      eligibleItemIndexes: [0],
    });
    assert.equal(unknownZeroFree.noneRetained.unavoidable.status, "unknown");
    assert.equal(unknownZeroFree.allRetained.unavoidable.status, "unknown");
  });

  await t.test(
    "refuses overlapping indexes, invalid boundaries, and invalid plans without side effects",
    () => {
      const input = {
        items: [
          { kind: "tool", tokens: 20, loaded: true },
          { kind: "skill", tokens: 10, loaded: false },
          { kind: "tool", tokens: 15, loaded: true, resident: true },
        ],
        freeContext: 100,
        multiplier: 5,
        displayedBoundary: 30,
        uncertainItemIndexes: [1],
        eligibleItemIndexes: [0, 2],
      };
      const snapshot = structuredClone(input);

      assert.throws(
        () =>
          calculateReleaseRetentionEnvelope({
            ...input,
            eligibleItemIndexes: [0, 1],
          }),
        RangeError,
      );

      for (const badBoundary of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
        assert.throws(
          () =>
            calculateReleaseRetentionEnvelope({
              ...input,
              displayedBoundary: badBoundary,
            }),
          RangeError,
        );
        assert.throws(
          () =>
            calculateUnavoidableRemovals(
              projectRetentionEndpoint(input, true),
              badBoundary,
              input.eligibleItemIndexes,
            ),
          RangeError,
        );
        assert.throws(
          () =>
            calculateRemovalSubstitutes(
              projectRetentionEndpoint(input, true),
              badBoundary,
              input.eligibleItemIndexes,
              [],
            ),
          RangeError,
        );
      }

      // Resident item 2 and uncertain item 1 cannot be proposed as removed items.
      const allRetainedInput = projectRetentionEndpoint(input, true);
      assert.throws(
        () =>
          calculateRemovalSubstitutes(
            allRetainedInput,
            30,
            input.eligibleItemIndexes,
            [2],
          ),
        RangeError,
      );
      assert.throws(
        () =>
          calculateRemovalSubstitutes(
            allRetainedInput,
            30,
            input.eligibleItemIndexes,
            [1],
          ),
        RangeError,
      );

      // Non-empty removal set is refused when target is already met.
      const noneRetainedInput = projectRetentionEndpoint(input, false);
      assert.throws(
        () =>
          calculateRemovalSubstitutes(
            noneRetainedInput,
            100,
            input.eligibleItemIndexes,
            [0],
          ),
        RangeError,
      );

      assert.deepEqual(input, snapshot);
    },
  );
});
