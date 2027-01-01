import assert from "node:assert/strict";
import test from "node:test";
import {
  calculateLoadScore,
  exactLoadScoreRaw,
} from "../packages/core/src/load-score.ts";

const WARNING_PROMOTIONS = [
  {
    name: "good to warning at 25 (half-tenth 24.95)",
    targetTenths: 250n,
    belowDisplay: "24.9",
    belowLevel: "good",
    promotedDisplay: "25",
    promotedLevel: "warning",
  },
  {
    name: "warning to slow-down at 50 (half-tenth 49.95)",
    targetTenths: 500n,
    belowDisplay: "49.9",
    belowLevel: "warning",
    promotedDisplay: "50",
    promotedLevel: "slow-down",
  },
  {
    name: "slow-down to strong-warning at 75 (half-tenth 74.95)",
    targetTenths: 750n,
    belowDisplay: "74.9",
    belowLevel: "slow-down",
    promotedDisplay: "75",
    promotedLevel: "strong-warning",
  },
];

const MULTIPLIERS = [
  { label: "default (5)", value: undefined, num: 5n, den: 1n },
  { label: "changed (2)", value: 2, num: 2n, den: 1n },
  { label: "changed (2.5)", value: 2.5, num: 5n, den: 2n },
  { label: "changed (3)", value: 3, num: 3n, den: 1n },
  { label: "changed (8)", value: 8, num: 8n, den: 1n },
];

const DOCUMENTED_CONTROLS = [
  {
    name: "20 tools of 900 tokens in 1M total context",
    tokensEach: 900,
    capacity: 1_000_000,
    useFreeContext: false,
    rawScore: 14.5,
    display: "14.5",
    level: "good",
  },
  {
    name: "20 tools of 300 tokens in 200K total context",
    tokensEach: 300,
    capacity: 200_000,
    useFreeContext: false,
    rawScore: 17.5,
    display: "17.5",
    level: "good",
  },
  {
    name: "20 tools of 900 tokens in 200K total context",
    tokensEach: 900,
    capacity: 200_000,
    useFreeContext: false,
    rawScore: 32.5,
    display: "32.5",
    level: "warning",
  },
  {
    name: "20 tools of 300 tokens in 32K total context",
    tokensEach: 300,
    capacity: 32_000,
    useFreeContext: false,
    rawScore: 56.875,
    display: "56.9",
    level: "slow-down",
  },
  {
    name: "20 tools of 900 tokens with 60K free later in a session",
    tokensEach: 900,
    capacity: 60_000,
    useFreeContext: true,
    rawScore: 85,
    display: "85",
    level: "strong-warning",
  },
];

/**
 * Independent BigInt score oracle for integer counts, tokens and capacities.
 *
 *   rawScore = (count + (multiplierNum / multiplierDen) * 100 * tokens / capacity) / 2
 *   tenths   = floor((20 * rawNumerator + rawDenominator) / (2 * rawDenominator))
 */
function exactIntegerScore({
  count,
  tokens,
  capacity,
  multiplierNum = 5n,
  multiplierDen = 1n,
}) {
  assert.ok(Number.isSafeInteger(count) && count >= 0, "count must be integer");
  assert.ok(
    Number.isSafeInteger(tokens) && tokens >= 0,
    "tokens must be integer",
  );
  assert.ok(
    Number.isSafeInteger(capacity) && capacity > 0,
    "capacity must be positive integer",
  );

  const countBig = BigInt(count);
  const tokensBig = BigInt(tokens);
  const capacityBig = BigInt(capacity);
  const rawNumerator =
    countBig * multiplierDen * capacityBig + 100n * multiplierNum * tokensBig;
  const rawDenominator = 2n * multiplierDen * capacityBig;
  const tenths = (20n * rawNumerator + rawDenominator) / (2n * rawDenominator);
  const whole = tenths / 10n;
  const frac = tenths % 10n;
  const display = frac === 0n ? `${whole}` : `${whole}.${frac}`;
  const level =
    tenths >= 750n
      ? "strong-warning"
      : tenths >= 500n
        ? "slow-down"
        : tenths >= 250n
          ? "warning"
          : "good";

  return {
    itemCount: count,
    tokensUsed: tokens,
    contextCapacity: capacity,
    percentUsed: (tokens / capacity) * 100,
    rawNumerator,
    rawDenominator,
    tenths,
    display,
    level,
  };
}

/**
 * Solve in exact integers for the total token count whose raw score lands
 * identically on the half-tenth tie (2 * targetTenths - 1) / 20:
 *
 *   1000 * multiplierNum * tokens
 *     = multiplierDen * capacity * (2 * targetTenths - 1 - 10 * count)
 */
function solveHalfTenthTieTokens({
  count,
  capacity,
  targetTenths,
  multiplierNum,
  multiplierDen,
}) {
  const lhsDivisor = 1000n * multiplierNum;
  const rhs =
    multiplierDen *
    BigInt(capacity) *
    (2n * targetTenths - 1n - 10n * BigInt(count));
  assert.ok(rhs > 0n, "tie target must require positive tokens");
  assert.equal(
    rhs % lhsDivisor,
    0n,
    "capacity and multiplier must yield an exact integer tie token count",
  );
  const tieTokensBig = rhs / lhsDivisor;
  assert.ok(
    tieTokensBig <= BigInt(Number.MAX_SAFE_INTEGER),
    "tie tokens must fit in a safe integer",
  );
  const tieTokens = Number(tieTokensBig);

  // Confirm the integer tie and its immediate one-token neighbors independently.
  const atTie = exactIntegerScore({
    count,
    tokens: tieTokens,
    capacity,
    multiplierNum,
    multiplierDen,
  });
  assert.equal(
    20n * atTie.rawNumerator,
    (2n * targetTenths - 1n) * atTie.rawDenominator,
    "tie token load must land identically on the half-tenth",
  );
  assert.equal(atTie.tenths, targetTenths);

  const below = exactIntegerScore({
    count,
    tokens: tieTokens - 1,
    capacity,
    multiplierNum,
    multiplierDen,
  });
  assert.equal(
    below.tenths,
    targetTenths - 1n,
    "one token below the tie must stay one tenth lower",
  );

  const above = exactIntegerScore({
    count,
    tokens: tieTokens + 1,
    capacity,
    multiplierNum,
    multiplierDen,
  });
  assert.equal(
    above.tenths,
    targetTenths,
    "one token above the tie must stay on the promoted tenth",
  );

  return tieTokens;
}

function assertMatchesOracle(input, actual, expected, label) {
  assert.equal(
    actual.contextCapacity,
    expected.contextCapacity,
    `${label}: capacity`,
  );
  assert.equal(actual.itemCount, expected.itemCount, `${label}: count`);
  assert.equal(actual.tokensUsed, expected.tokensUsed, `${label}: tokensUsed`);
  assert.ok(
    Math.abs(actual.percentUsed - expected.percentUsed) < 1e-12,
    `${label}: percentUsed`,
  );
  assert.equal(actual.display, expected.display, `${label}: display`);
  assert.equal(actual.level, expected.level, `${label}: level`);

  const exactRaw = exactLoadScoreRaw(input);
  assert.ok(exactRaw !== null, `${label}: exact raw fraction exists`);
  assert.equal(
    exactRaw.numerator * expected.rawDenominator,
    expected.rawNumerator * exactRaw.denominator,
    `${label}: exact raw rational score`,
  );
}

function assertRepresentationAgreement(entries, label) {
  const [baselineName, baseline] = entries[0];
  for (const [name, score] of entries.slice(1)) {
    assert.equal(
      score.contextCapacity,
      baseline.contextCapacity,
      `${label}: ${name} vs ${baselineName} capacity`,
    );
    assert.equal(
      score.itemCount,
      baseline.itemCount,
      `${label}: ${name} vs ${baselineName} count`,
    );
    assert.equal(
      score.tokensUsed,
      baseline.tokensUsed,
      `${label}: ${name} vs ${baselineName} tokensUsed`,
    );
    assert.equal(
      score.display,
      baseline.display,
      `${label}: ${name} vs ${baselineName} display`,
    );
    assert.equal(
      score.level,
      baseline.level,
      `${label}: ${name} vs ${baselineName} level`,
    );
    assert.deepEqual(
      score,
      baseline,
      `${label}: ${name} matches ${baselineName}`,
    );
  }
}

/**
 * Build the three equivalent representations of the same measured session:
 *  1) separatelyListed: every resident listed individually in items
 *  2) aggregatedUnchanged: all unchanged residents in residentCount/residentTokens,
 *     with any expanding or released residents kept explicit in items
 *  3) mixedExplicitExpanding: unchanged residents split across items and the
 *     aggregate while expanding or released residents remain explicit in items
 */
function buildRepresentations({
  unchangedResidents,
  splitExplicitCount,
  explicitOnlyResidents,
  nonResidents,
  freeContext,
  multiplier,
}) {
  assert.ok(
    splitExplicitCount > 0 && splitExplicitCount < unchangedResidents.length,
    "mixed representation must split unchanged residents cleanly",
  );

  const sumTokens = (list) =>
    list.reduce((total, item) => total + item.tokens, 0);
  const explicitUnchanged = unchangedResidents.slice(0, splitExplicitCount);
  const aggregatedSlice = unchangedResidents.slice(splitExplicitCount);
  const multiplierField = multiplier === undefined ? {} : { multiplier };

  return [
    [
      "separately-listed",
      {
        items: [
          ...unchangedResidents,
          ...explicitOnlyResidents,
          ...nonResidents,
        ],
        freeContext,
        ...multiplierField,
      },
    ],
    [
      "aggregated-unchanged",
      {
        items: [...explicitOnlyResidents, ...nonResidents],
        freeContext,
        residentCount: unchangedResidents.length,
        residentTokens: sumTokens(unchangedResidents),
        ...multiplierField,
      },
    ],
    [
      "mixed-explicit-expanding",
      {
        items: [
          ...explicitUnchanged,
          ...explicitOnlyResidents,
          ...nonResidents,
        ],
        freeContext,
        residentCount: aggregatedSlice.length,
        residentTokens: sumTokens(aggregatedSlice),
        ...multiplierField,
      },
    ],
  ];
}

test("five documented results serve as controls across resident representations", async (t) => {
  for (const control of DOCUMENTED_CONTROLS) {
    await t.test(control.name, () => {
      const directItems = Array.from({ length: 20 }, () => ({
        kind: "tool",
        tokens: control.tokensEach,
        loaded: true,
      }));
      const directInput = {
        items: directItems,
        ...(control.useFreeContext
          ? { freeContext: control.capacity }
          : { totalContext: control.capacity }),
      };
      const direct = calculateLoadScore(directInput);
      const expected = exactIntegerScore({
        count: 20,
        tokens: 20 * control.tokensEach,
        capacity: control.capacity,
      });

      assert.equal(direct.rawScore, control.rawScore);
      assert.equal(direct.display, control.display);
      assert.equal(direct.level, control.level);
      assertMatchesOracle(directInput, direct, expected, control.name);

      // Re-express the same 20-item load mid-session with 10 unchanged measured
      // residents and 10 newly loaded tools so freeContext + residents = capacity.
      const unchangedResidents = Array.from({ length: 10 }, () => ({
        kind: "tool",
        tokens: control.tokensEach,
        loaded: true,
        resident: true,
        residentTokens: control.tokensEach,
      }));
      const newTools = Array.from({ length: 10 }, () => ({
        kind: "tool",
        tokens: control.tokensEach,
        loaded: true,
      }));
      const freeContext = control.capacity - 10 * control.tokensEach;
      const representations = buildRepresentations({
        unchangedResidents,
        splitExplicitCount: 4,
        explicitOnlyResidents: [],
        nonResidents: newTools,
        freeContext,
      });

      const scored = representations.map(([name, input]) => {
        const result = calculateLoadScore(input);
        assert.equal(
          result.rawScore,
          control.rawScore,
          `${control.name}: ${name}`,
        );
        assertMatchesOracle(
          input,
          result,
          expected,
          `${control.name}: ${name}`,
        );
        return [name, result];
      });
      assertRepresentationAgreement(
        [["direct", direct], ...scored],
        control.name,
      );
    });
  }

  await t.test(
    "32K example matches with freeContext as well as totalContext",
    () => {
      const input = {
        items: Array.from({ length: 20 }, () => ({
          kind: "tool",
          tokens: 300,
          loaded: true,
        })),
        freeContext: 32_000,
      };
      const result = calculateLoadScore(input);
      assert.equal(result.rawScore, 56.875);
      assert.equal(result.display, "56.9");
      assert.equal(result.level, "slow-down");
    },
  );

  await t.test(
    "zero items and unknown capacity baselines stay well-defined",
    () => {
      const empty = calculateLoadScore({ items: [], totalContext: 120_000 });
      assert.equal(empty.itemCount, 0);
      assert.equal(empty.tokensUsed, 0);
      assert.equal(empty.contextCapacity, 120_000);
      assert.equal(empty.rawScore, 0);
      assert.equal(empty.display, "0");
      assert.equal(empty.level, "good");

      const unknown = calculateLoadScore({
        items: [
          { kind: "skill", tokens: 500, loaded: false, resident: true },
          {
            kind: "tool",
            tokens: 1_200,
            loaded: true,
            definitionInContext: false,
          },
        ],
        residentCount: 2,
        residentTokens: 750,
      });
      assert.equal(unknown.itemCount, 3);
      assert.equal(unknown.tokensUsed, 1_250);
      assert.equal(unknown.contextCapacity, null);
      assert.equal(unknown.rawScore, null);
      assert.equal(unknown.display, "unknown");
      assert.equal(unknown.level, null);
    },
  );
});

test("measured capacity and half-up rounding lattice agrees across representations and multipliers", async (t) => {
  // Choose capacity = 120_000 with measured residents = 2_300 so freeContext = 117_700
  // is not divisible by 5_000; only adding the exact measured resident total restores
  // the integer half-tenth lattice.
  const capacity = 120_000;
  const unchangedResidents = [
    {
      kind: "tool",
      tokens: 300,
      loaded: true,
      resident: true,
      residentTokens: 300,
    },
    {
      kind: "tool",
      tokens: 450,
      loaded: true,
      resident: true,
      residentTokens: 450,
    },
    {
      kind: "tool",
      tokens: 650,
      loaded: true,
      resident: true,
      residentTokens: 650,
    },
  ];
  // Unloaded retained skill that expanded after measurement, plus an expanding resident tool.
  const retainedExpandingSkill = {
    kind: "skill",
    tokens: 850,
    loaded: false,
    inContext: true,
    resident: true,
    residentTokens: 500,
  };
  const expandingResidentTool = {
    kind: "tool",
    tokens: 750,
    loaded: true,
    resident: true,
    residentTokens: 400,
  };
  const explicitOnlyResidents = [retainedExpandingSkill, expandingResidentTool];
  const measuredResidentTokens = 300 + 450 + 650 + 500 + 400;
  const freeContext = capacity - measuredResidentTokens;
  const fixedCurrentTokens = 300 + 450 + 650 + 850 + 750;
  const countedItemsBeforeLookup = 6; // 3 unchanged + 1 retained skill + 1 expanding tool + 1 probe tool

  for (const mult of MULTIPLIERS) {
    await t.test(`multiplier ${mult.label}`, () => {
      for (const promotion of WARNING_PROMOTIONS) {
        const tieTotalTokens = solveHalfTenthTieTokens({
          count: countedItemsBeforeLookup,
          capacity,
          targetTenths: promotion.targetTenths,
          multiplierNum: mult.num,
          multiplierDen: mult.den,
        });

        for (const delta of [-1, 0, 1]) {
          const totalTokens = tieTotalTokens + delta;
          const probeTokens = totalTokens - fixedCurrentTokens;
          assert.ok(
            Number.isSafeInteger(probeTokens) && probeTokens > 0,
            `probeTokens must be a positive integer (${mult.label}, ${promotion.name})`,
          );

          const nonResidents = [
            // Unseen code-mode tool: excluded from count, tokens and measured capacity.
            {
              kind: "tool",
              tokens: 1_200,
              loaded: true,
              definitionInContext: false,
            },
            {
              kind: "tool",
              tokens: probeTokens,
              loaded: true,
            },
          ];

          const expected = exactIntegerScore({
            count: countedItemsBeforeLookup,
            tokens: totalTokens,
            capacity,
            multiplierNum: mult.num,
            multiplierDen: mult.den,
          });
          assert.equal(
            expected.display,
            delta < 0 ? promotion.belowDisplay : promotion.promotedDisplay,
          );
          assert.equal(
            expected.level,
            delta < 0 ? promotion.belowLevel : promotion.promotedLevel,
          );

          const representations = buildRepresentations({
            unchangedResidents,
            splitExplicitCount: 1,
            explicitOnlyResidents,
            nonResidents,
            freeContext,
            multiplier: mult.value,
          });

          const scored = representations.map(([repName, input]) => {
            const actual = calculateLoadScore(input);
            const label = `${mult.label} / ${promotion.name} / delta=${delta} / ${repName}`;
            assertMatchesOracle(input, actual, expected, label);

            const exactRaw = exactLoadScoreRaw(input);
            const tieCmp =
              20n * exactRaw.numerator -
              (2n * promotion.targetTenths - 1n) * exactRaw.denominator;
            if (delta < 0)
              assert.ok(tieCmp < 0n, `${label}: strictly below half-tenth`);
            if (delta === 0)
              assert.equal(tieCmp, 0n, `${label}: exact half-tenth`);
            if (delta > 0)
              assert.ok(tieCmp > 0n, `${label}: strictly above half-tenth`);

            return [repName, actual];
          });

          assertRepresentationAgreement(
            scored,
            `${mult.label} / ${promotion.name} / delta=${delta}`,
          );
        }
      }
    });
  }
});

test("later definition lookup keeps measured capacity fixed while promoting across each half-tenth", async (t) => {
  const capacity = 120_000;
  const unchangedResidents = [
    {
      kind: "tool",
      tokens: 300,
      loaded: true,
      resident: true,
      residentTokens: 300,
    },
    {
      kind: "tool",
      tokens: 450,
      loaded: true,
      resident: true,
      residentTokens: 450,
    },
    {
      kind: "tool",
      tokens: 650,
      loaded: true,
      resident: true,
      residentTokens: 650,
    },
  ];
  const retainedExpandingSkill = {
    kind: "skill",
    tokens: 850,
    loaded: false,
    inContext: true,
    resident: true,
    residentTokens: 500,
  };
  const expandingResidentTool = {
    kind: "tool",
    tokens: 750,
    loaded: true,
    resident: true,
    residentTokens: 400,
  };
  const explicitOnlyResidents = [retainedExpandingSkill, expandingResidentTool];
  const measuredResidentTokens = 300 + 450 + 650 + 500 + 400;
  const freeContext = capacity - measuredResidentTokens;
  const fixedCurrentTokens = 300 + 450 + 650 + 850 + 750;
  const lookupTieTokens = 1_500;
  const countBeforeLookup = 6;
  const countAfterLookup = 7;

  for (const mult of MULTIPLIERS) {
    await t.test(`multiplier ${mult.label}`, () => {
      for (const promotion of WARNING_PROMOTIONS) {
        const tieTotalAfterLookup = solveHalfTenthTieTokens({
          count: countAfterLookup,
          capacity,
          targetTenths: promotion.targetTenths,
          multiplierNum: mult.num,
          multiplierDen: mult.den,
        });
        const baseNewToolTokens =
          tieTotalAfterLookup - fixedCurrentTokens - lookupTieTokens;
        assert.ok(
          Number.isSafeInteger(baseNewToolTokens) && baseNewToolTokens > 0,
          `baseNewToolTokens must be positive (${mult.label}, ${promotion.name})`,
        );

        const expectedBefore = exactIntegerScore({
          count: countBeforeLookup,
          tokens: fixedCurrentTokens + baseNewToolTokens,
          capacity,
          multiplierNum: mult.num,
          multiplierDen: mult.den,
        });
        assert.equal(
          expectedBefore.level,
          promotion.belowLevel,
          `${mult.label} / ${promotion.name}: starts in the warning level below`,
        );

        // Before the lookup, varying the unseen tool's token count changes nothing.
        let beforeBaseline = null;
        for (const delta of [-1, 0, 1]) {
          const unseenTokens = lookupTieTokens + delta;
          const beforeReps = buildRepresentations({
            unchangedResidents,
            splitExplicitCount: 2,
            explicitOnlyResidents,
            nonResidents: [
              { kind: "tool", tokens: baseNewToolTokens, loaded: true },
              {
                kind: "tool",
                tokens: unseenTokens,
                loaded: true,
                definitionInContext: false,
              },
            ],
            freeContext,
            multiplier: mult.value,
          });
          const beforeScored = beforeReps.map(([repName, input]) => {
            const actual = calculateLoadScore(input);
            assertMatchesOracle(
              input,
              actual,
              expectedBefore,
              `before lookup / ${mult.label} / ${promotion.name} / delta=${delta} / ${repName}`,
            );
            return [repName, actual];
          });
          assertRepresentationAgreement(
            beforeScored,
            `before lookup / ${mult.label} / ${promotion.name} / delta=${delta}`,
          );
          if (beforeBaseline === null) {
            beforeBaseline = beforeScored[0][1];
          } else {
            assert.deepEqual(
              beforeScored[0][1],
              beforeBaseline,
              "unseen tool size must not alter the pre-lookup score",
            );
          }
        }

        // After the definition lookup, capacity stays at 120_000 while count rises by 1
        // and the looked-up definition's tokens choose the exact half-tenth promotion.
        for (const delta of [-1, 0, 1]) {
          const lookedUpTokens = lookupTieTokens + delta;
          const totalAfterLookup =
            fixedCurrentTokens + baseNewToolTokens + lookedUpTokens;
          const expectedAfter = exactIntegerScore({
            count: countAfterLookup,
            tokens: totalAfterLookup,
            capacity,
            multiplierNum: mult.num,
            multiplierDen: mult.den,
          });
          assert.equal(
            expectedAfter.display,
            delta < 0 ? promotion.belowDisplay : promotion.promotedDisplay,
          );
          assert.equal(
            expectedAfter.level,
            delta < 0 ? promotion.belowLevel : promotion.promotedLevel,
          );

          const afterReps = buildRepresentations({
            unchangedResidents,
            splitExplicitCount: 2,
            explicitOnlyResidents,
            nonResidents: [
              { kind: "tool", tokens: baseNewToolTokens, loaded: true },
              {
                kind: "tool",
                tokens: lookedUpTokens,
                loaded: true,
                definitionInContext: true,
              },
            ],
            freeContext,
            multiplier: mult.value,
          });
          const afterScored = afterReps.map(([repName, input]) => {
            const actual = calculateLoadScore(input);
            const label = `after lookup / ${mult.label} / ${promotion.name} / delta=${delta} / ${repName}`;
            assertMatchesOracle(input, actual, expectedAfter, label);
            assert.equal(
              actual.contextCapacity,
              beforeBaseline.contextCapacity,
              `${label}: lookup does not alter measured capacity`,
            );
            assert.equal(
              actual.itemCount,
              beforeBaseline.itemCount + 1,
              `${label}: lookup increments counted items by one`,
            );
            return [repName, actual];
          });
          assertRepresentationAgreement(
            afterScored,
            `after lookup / ${mult.label} / ${promotion.name} / delta=${delta}`,
          );
        }
      }
    });
  }
});

test("unchanged retained skill and released residents preserve half-tenth parity across full and mixed aggregation", async (t) => {
  await t.test(
    "unchanged retained skill folds cleanly into fully aggregated residents at every warning boundary",
    () => {
      const capacity = 120_000;
      const unchangedResidents = [
        {
          kind: "tool",
          tokens: 300,
          loaded: true,
          resident: true,
          residentTokens: 300,
        },
        {
          kind: "tool",
          tokens: 450,
          loaded: true,
          resident: true,
          residentTokens: 450,
        },
        {
          kind: "tool",
          tokens: 650,
          loaded: true,
          resident: true,
          residentTokens: 650,
        },
        {
          kind: "skill",
          tokens: 500,
          loaded: false,
          inContext: true,
          resident: true,
          residentTokens: 500,
        },
      ];
      const measuredResidentTokens = 1_900;
      const freeContext = capacity - measuredResidentTokens;
      const itemCount = 5; // 3 resident tools + 1 retained skill + 1 newly loaded tool

      for (const mult of [
        { label: "default (5)", value: undefined, num: 5n, den: 1n },
        { label: "changed (4)", value: 4, num: 4n, den: 1n },
      ]) {
        for (const promotion of WARNING_PROMOTIONS) {
          const tieTotal = solveHalfTenthTieTokens({
            count: itemCount,
            capacity,
            targetTenths: promotion.targetTenths,
            multiplierNum: mult.num,
            multiplierDen: mult.den,
          });
          for (const delta of [-1, 0, 1]) {
            const totalTokens = tieTotal + delta;
            const probeTokens = totalTokens - measuredResidentTokens;
            const nonResidents = [
              {
                kind: "tool",
                tokens: 900,
                loaded: true,
                definitionInContext: false,
              },
              { kind: "tool", tokens: probeTokens, loaded: true },
            ];
            const expected = exactIntegerScore({
              count: itemCount,
              tokens: totalTokens,
              capacity,
              multiplierNum: mult.num,
              multiplierDen: mult.den,
            });
            const reps = buildRepresentations({
              unchangedResidents,
              splitExplicitCount: 2,
              explicitOnlyResidents: [],
              nonResidents,
              freeContext,
              multiplier: mult.value,
            });
            const scored = reps.map(([repName, input]) => {
              const actual = calculateLoadScore(input);
              assertMatchesOracle(
                input,
                actual,
                expected,
                `pure unchanged / ${mult.label} / ${promotion.name} / delta=${delta} / ${repName}`,
              );
              return [repName, actual];
            });
            assertRepresentationAgreement(
              scored,
              `pure unchanged / ${mult.label} / ${promotion.name} / delta=${delta}`,
            );
          }
        }
      }
    },
  );

  await t.test(
    "unloaded non-retained resident drops from count and tokens while keeping measured capacity",
    () => {
      const capacity = 120_000;
      const unchangedResidents = [
        {
          kind: "tool",
          tokens: 300,
          loaded: true,
          resident: true,
          residentTokens: 300,
        },
        {
          kind: "tool",
          tokens: 600,
          loaded: true,
          resident: true,
          residentTokens: 600,
        },
      ];
      const retainedSkill = {
        kind: "skill",
        tokens: 800,
        loaded: false,
        inContext: true,
        resident: true,
        residentTokens: 500,
      };
      const releasedResidentTool = {
        kind: "tool",
        tokens: 350,
        loaded: false,
        inContext: false,
        resident: true,
        residentTokens: 350,
      };
      const explicitOnlyResidents = [retainedSkill, releasedResidentTool];
      const measuredResidentTokens = 300 + 600 + 500 + 350;
      const freeContext = capacity - measuredResidentTokens;
      const fixedCurrentTokens = 300 + 600 + 800; // releasedResidentTool contributes 0
      const itemCount = 4; // 2 unchanged + 1 retained skill + 1 newly loaded tool

      for (const promotion of WARNING_PROMOTIONS) {
        const tieTotal = solveHalfTenthTieTokens({
          count: itemCount,
          capacity,
          targetTenths: promotion.targetTenths,
          multiplierNum: 5n,
          multiplierDen: 1n,
        });
        for (const delta of [-1, 0, 1]) {
          const totalTokens = tieTotal + delta;
          const probeTokens = totalTokens - fixedCurrentTokens;
          const nonResidents = [
            { kind: "tool", tokens: 400, loaded: false },
            {
              kind: "tool",
              tokens: 1_100,
              loaded: true,
              definitionInContext: false,
            },
            { kind: "tool", tokens: probeTokens, loaded: true },
          ];
          const expected = exactIntegerScore({
            count: itemCount,
            tokens: totalTokens,
            capacity,
            multiplierNum: 5n,
            multiplierDen: 1n,
          });
          const reps = buildRepresentations({
            unchangedResidents,
            splitExplicitCount: 1,
            explicitOnlyResidents,
            nonResidents,
            freeContext,
            multiplier: 5,
          });
          const scored = reps.map(([repName, input]) => {
            const actual = calculateLoadScore(input);
            assertMatchesOracle(
              input,
              actual,
              expected,
              `released resident / ${promotion.name} / delta=${delta} / ${repName}`,
            );
            return [repName, actual];
          });
          assertRepresentationAgreement(
            scored,
            `released resident / ${promotion.name} / delta=${delta}`,
          );
        }
      }
    },
  );
});
