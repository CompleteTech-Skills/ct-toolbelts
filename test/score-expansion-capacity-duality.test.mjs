import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateFirstWarningCapacities } from "../packages/core/src/score-first-warning-capacity.ts";
import { calculateScoreItemExpansionBudget } from "../packages/core/src/score-item-expansion-budget.ts";

const THRESHOLDS = [
  { level: "warning", value: 25, tenths: 250n },
  { level: "slow-down", value: 50, tenths: 500n },
  { level: "strong-warning", value: 75, tenths: 750n },
];

const LEVEL_RANK = {
  good: 0,
  warning: 1,
  "slow-down": 2,
  "strong-warning": 3,
};

const loadedTools = (count, tokensEach) =>
  Array.from({ length: count }, () => ({
    kind: "tool",
    tokens: tokensEach,
    loaded: true,
  }));

function toExactFraction(value) {
  const [mantissa, exponentText] = value.toString().toLowerCase().split("e");
  const [whole, decimal = ""] = mantissa.split(".");
  const exponent = Number(exponentText ?? 0) - decimal.length;
  const digits = BigInt(whole + decimal);
  return exponent >= 0
    ? { num: digits * 10n ** BigInt(exponent), den: 1n }
    : { num: digits, den: 10n ** BigInt(-exponent) };
}

function addExact(a, b) {
  const den = a.den > b.den ? a.den : b.den;
  return {
    num: a.num * (den / a.den) + b.num * (den / b.den),
    den,
  };
}

function independentScore(count, tokensNum, capacityNum, multiplier) {
  const tokens = toExactFraction(tokensNum);
  const capacity = toExactFraction(capacityNum);
  const factor = toExactFraction(multiplier);
  // score = (count + multiplier * (tokens / capacity) * 100) / 2
  const den = 2n * factor.den * tokens.den * capacity.num;
  const num =
    BigInt(count) * factor.den * tokens.den * capacity.num +
    100n * factor.num * tokens.num * capacity.den;
  const tenths = (20n * num + den) / (2n * den);
  const whole = tenths / 10n;
  const frac = tenths % 10n;
  const level =
    tenths >= 750n
      ? "strong-warning"
      : tenths >= 500n
        ? "slow-down"
        : tenths >= 250n
          ? "warning"
          : "good";
  return {
    num,
    den,
    tenths,
    display: frac === 0n ? `${whole}` : `${whole}.${frac}`,
    level,
  };
}

function measuredResidentSum(input) {
  let total = toExactFraction(input.residentTokens ?? 0);
  for (const item of input.items) {
    const present =
      item.inContext !== false &&
      Boolean(item.loaded || item.resident || item.inContext) &&
      !(item.kind === "tool" && item.definitionInContext === false);
    if (item.resident && (present || item.residentTokens !== undefined)) {
      total = addExact(
        total,
        toExactFraction(item.residentTokens ?? item.tokens),
      );
    }
  }
  return total;
}

function countedTotals(input) {
  let count = input.residentCount ?? 0;
  let tokens = toExactFraction(input.residentTokens ?? 0);
  for (const item of input.items) {
    const present =
      item.inContext !== undefined || item.residentTokens !== undefined
        ? item.inContext !== false &&
          Boolean(item.loaded || item.resident || item.inContext) &&
          !(item.kind === "tool" && item.definitionInContext === false)
        : Boolean(item.loaded || item.resident) &&
          !(item.kind === "tool" && item.definitionInContext === false);
    if (present) {
      count += 1;
      tokens = addExact(tokens, toExactFraction(item.tokens));
    }
  }
  return { count, tokens };
}

function fractionToNumber(fraction) {
  const whole = fraction.num / fraction.den;
  const rem = fraction.num % fraction.den;
  if (rem === 0n) return Number(whole);
  const scale = fraction.den.toString().length - 1;
  return Number(`${whole}.${rem.toString().padStart(scale, "0")}`);
}

function expandHoldingResidentFixed(input, itemIndex, additionalTokens) {
  const items = input.items.map((item, idx) => {
    if (idx !== itemIndex) return { ...item };
    return {
      ...item,
      tokens: item.tokens + additionalTokens,
      ...(item.resident && item.residentTokens === undefined
        ? { residentTokens: item.tokens }
        : {}),
    };
  });
  return { ...input, items };
}

function capacityKey(input) {
  return input.freeContext !== undefined ? "freeContext" : "totalContext";
}

function capacityEntry(capacities, thresholdValue) {
  const entry = capacities.find((c) => c.threshold === thresholdValue);
  assert.ok(entry, `missing capacity entry for threshold ${thresholdValue}`);
  return entry;
}

function withWindow(input, key, value) {
  return {
    ...input,
    totalContext: key === "totalContext" ? value : undefined,
    freeContext: key === "freeContext" ? value : undefined,
  };
}

function verifyIndependentLoadScore(input, actual) {
  const { count, tokens } = countedTotals(input);
  const multiplier = input.multiplier ?? 5;
  const key = capacityKey(input);
  const resident = measuredResidentSum(input);
  const hasCapacity =
    input.freeContext !== undefined || input.totalContext !== undefined;
  const capacityFraction = !hasCapacity
    ? null
    : key === "freeContext"
      ? addExact(toExactFraction(input.freeContext), resident)
      : toExactFraction(input.totalContext);

  assert.equal(actual.itemCount, count);
  if (capacityFraction === null || capacityFraction.num === 0n) {
    assert.equal(actual.display, "unknown");
    assert.equal(actual.level, null);
    return null;
  }

  const expected = independentScore(
    count,
    fractionToNumber(tokens),
    fractionToNumber(capacityFraction),
    multiplier,
  );
  assert.equal(actual.display, expected.display);
  assert.equal(actual.level, expected.level);
  return expected;
}

function assertExpansionCapacityDuality(input, itemIndex, target) {
  const key = capacityKey(input);
  const actualWindow = input[key];
  const multiplier = input.multiplier ?? 5;
  const baseline = calculateLoadScore(input);
  const baselineCheck = verifyIndependentLoadScore(input, baseline);
  const budget = calculateScoreItemExpansionBudget(
    input,
    itemIndex,
    target.level,
  );
  assert.deepEqual(budget.currentScore, baseline);
  assert.equal(budget.targetLevel, target.level);

  const baselineCaps = calculateFirstWarningCapacities(input);
  const baselineCap = capacityEntry(baselineCaps, target.value);

  if (baseline.itemCount / 2 >= target.value) {
    assert.equal(budget.status, "already-reached");
    assert.equal(budget.additionalTokens, 0);
    assert.equal(baselineCap.status, "impossible");
    assert.equal(baselineCap.availableContext, null);
    return budget;
  }

  if (baseline.level === null || baseline.contextCapacity === null) {
    assert.equal(budget.status, "unknown-capacity");
    assert.equal(budget.additionalTokens, null);
    if (actualWindow === undefined) {
      assert.equal(baselineCap.status, "unknown");
      assert.equal(baselineCap.availableContext, null);
    } else {
      assert.equal(baselineCap.status, "possible");
      assert.ok(Number.isInteger(baselineCap.availableContext));
      assert.ok(baselineCap.availableContext >= 1);
      const atCap = calculateLoadScore(
        withWindow(input, key, baselineCap.availableContext),
      );
      const atCapCheck = verifyIndependentLoadScore(
        withWindow(input, key, baselineCap.availableContext),
        atCap,
      );
      assert.ok(atCapCheck !== null && atCapCheck.tenths < target.tenths);
    }
    return budget;
  }

  if (LEVEL_RANK[baseline.level] >= LEVEL_RANK[target.level]) {
    assert.equal(budget.status, "already-reached");
    assert.equal(budget.additionalTokens, 0);
    assert.equal(baselineCap.status, "possible");
    assert.ok(
      baselineCap.availableContext > actualWindow,
      `expected minimum capacity ${baselineCap.availableContext} > actual window ${actualWindow}`,
    );
    return budget;
  }

  if (multiplier === 0) {
    assert.equal(budget.status, "zero-multiplier");
    assert.equal(budget.additionalTokens, null);
    assert.equal(baselineCap.status, "possible");
    const expectedZeroMultCap =
      key === "freeContext" && measuredResidentSum(input).num > 0n ? 0 : 1;
    assert.equal(baselineCap.availableContext, expectedZeroMultCap);
    return budget;
  }

  assert.equal(budget.status, "limited");
  assert.ok(Number.isInteger(budget.additionalTokens));
  assert.ok(budget.additionalTokens >= 0);

  const k = budget.additionalTokens;
  const budgetInput = expandHoldingResidentFixed(input, itemIndex, k);
  const nextInput = expandHoldingResidentFixed(input, itemIndex, k + 1);

  const scoreAtBudget = calculateLoadScore(budgetInput);
  const scoreAtNext = calculateLoadScore(nextInput);
  assert.deepEqual(budget.scoreAtBudget, scoreAtBudget);
  assert.deepEqual(budget.scoreAtNextToken, scoreAtNext);

  const checkBudget = verifyIndependentLoadScore(budgetInput, scoreAtBudget);
  const checkNext = verifyIndependentLoadScore(nextInput, scoreAtNext);
  assert.ok(checkBudget !== null && checkNext !== null);
  assert.ok(baselineCheck !== null);

  // Resident measurement and item count stay fixed during expansion.
  assert.equal(scoreAtBudget.itemCount, baseline.itemCount);
  assert.equal(scoreAtNext.itemCount, baseline.itemCount);
  assert.equal(scoreAtBudget.contextCapacity, baseline.contextCapacity);
  assert.equal(scoreAtNext.contextCapacity, baseline.contextCapacity);

  // Displayed levels cross target threshold between k and k + 1.
  assert.ok(checkBudget.tenths < target.tenths);
  assert.ok(checkNext.tenths >= target.tenths);
  assert.ok(LEVEL_RANK[scoreAtBudget.level] < LEVEL_RANK[target.level]);
  assert.ok(LEVEL_RANK[scoreAtNext.level] >= LEVEL_RANK[target.level]);

  // Dual check via calculateFirstWarningCapacities:
  // At k, minimum capacity needed is <= actualWindow.
  // At k + 1, minimum capacity needed crosses strictly > actualWindow.
  const budgetCap = capacityEntry(
    calculateFirstWarningCapacities(budgetInput),
    target.value,
  );
  const nextCap = capacityEntry(
    calculateFirstWarningCapacities(nextInput),
    target.value,
  );

  assert.equal(budgetCap.status, "possible");
  assert.equal(nextCap.status, "possible");
  assert.ok(Number.isInteger(budgetCap.availableContext));
  assert.ok(Number.isInteger(nextCap.availableContext));

  assert.ok(
    budgetCap.availableContext <= actualWindow,
    `${target.level} at k=${k}: expected min capacity ${budgetCap.availableContext} <= window ${actualWindow}`,
  );
  assert.ok(
    nextCap.availableContext > actualWindow,
    `${target.level} at k+1=${k + 1}: expected min capacity ${nextCap.availableContext} > window ${actualWindow}`,
  );

  // Independently verify both capacity boundaries returned by calculateFirstWarningCapacities.
  const resident = measuredResidentSum(input);
  for (const [label, expanded, cap] of [
    ["budget", budgetInput, budgetCap.availableContext],
    ["next", nextInput, nextCap.availableContext],
  ]) {
    const atCap = calculateLoadScore(withWindow(expanded, key, cap));
    const atCapCheck = verifyIndependentLoadScore(
      withWindow(expanded, key, cap),
      atCap,
    );
    assert.ok(
      atCapCheck !== null && atCapCheck.tenths < target.tenths,
      `${label}: expected score at capacity ${cap} (${atCap.display}) < ${target.value}`,
    );
    if (cap > 0) {
      const belowCap = withWindow(expanded, key, cap - 1);
      const belowCapScore = calculateLoadScore(belowCap);
      const belowCheck = verifyIndependentLoadScore(belowCap, belowCapScore);
      if (key === "totalContext" && cap - 1 === 0 && belowCheck === null) {
        assert.equal(belowCapScore.display, "unknown");
      } else if (
        key === "freeContext" &&
        cap - 1 === 0 &&
        resident.num === 0n
      ) {
        assert.equal(belowCapScore.display, "unknown");
      } else {
        assert.ok(
          belowCheck !== null && belowCheck.tenths >= target.tenths,
          `${label}: expected score at capacity ${cap - 1} (${belowCapScore.display}) >= ${target.value}`,
        );
      }
    }
  }

  return budget;
}

test("agrees across all five documented examples and all three thresholds", () => {
  const examples = [
    {
      name: "14.5 (20 tools of 900, 1M total)",
      input: { items: loadedTools(20, 900), totalContext: 1_000_000 },
      rawScore: 14.5,
      display: "14.5",
      level: "good",
      statuses: ["limited", "limited", "limited"],
    },
    {
      name: "17.5 (20 tools of 300, 200K total)",
      input: { items: loadedTools(20, 300), totalContext: 200_000 },
      rawScore: 17.5,
      display: "17.5",
      level: "good",
      statuses: ["limited", "limited", "limited"],
    },
    {
      name: "32.5 (20 tools of 900, 200K total)",
      input: { items: loadedTools(20, 900), totalContext: 200_000 },
      rawScore: 32.5,
      display: "32.5",
      level: "warning",
      statuses: ["already-reached", "limited", "limited"],
    },
    {
      name: "56.9 (20 tools of 300, 32K free)",
      input: { items: loadedTools(20, 300), freeContext: 32_000 },
      rawScore: 56.875,
      display: "56.9",
      level: "slow-down",
      statuses: ["already-reached", "already-reached", "limited"],
    },
    {
      name: "85 (20 tools of 900, 60K free)",
      input: { items: loadedTools(20, 900), freeContext: 60_000 },
      rawScore: 85,
      display: "85",
      level: "strong-warning",
      statuses: ["already-reached", "already-reached", "already-reached"],
    },
  ];

  for (const example of examples) {
    const score = calculateLoadScore(example.input);
    assert.equal(score.rawScore, example.rawScore, example.name);
    assert.equal(score.display, example.display, example.name);
    assert.equal(score.level, example.level, example.name);

    for (const [index, target] of THRESHOLDS.entries()) {
      const budget = assertExpansionCapacityDuality(example.input, 0, target);
      assert.equal(
        budget.status,
        example.statuses[index],
        `${example.name} @ ${target.level}`,
      );
    }
  }
});

test("holds exact half-up ties at all three thresholds", () => {
  // 20 tools of 900 at 1M total has exact ties at 24.95, 49.95, and 74.95.
  const input = { items: loadedTools(20, 900), totalContext: 1_000_000 };
  const expected = [
    { target: THRESHOLDS[0], below: "24.9", at: "25" },
    { target: THRESHOLDS[1], below: "49.9", at: "50" },
    { target: THRESHOLDS[2], below: "74.9", at: "75" },
  ];

  for (const { target, below, at } of expected) {
    const budget = assertExpansionCapacityDuality(input, 0, target);
    assert.equal(budget.status, "limited");
    assert.equal(budget.scoreAtBudget.display, below);
    assert.equal(budget.scoreAtNextToken.display, at);

    const nextInput = expandHoldingResidentFixed(
      input,
      0,
      budget.additionalTokens + 1,
    );
    const { count, tokens } = countedTotals(nextInput);
    const exact = independentScore(
      count,
      fractionToNumber(tokens),
      nextInput.totalContext,
      5,
    );
    // Exact half-up tie: 20 * num == (2 * thresholdTenths - 1) * den
    assert.equal(20n * exact.num, (2n * target.tenths - 1n) * exact.den);
  }
});

test("holds measured resident tokens fixed during expansion", () => {
  // Omitted residentTokens: capacity is 1000 free + 200 measured = 1200.
  const omittedResident = {
    items: [{ kind: "skill", tokens: 200, loaded: true, resident: true }],
    freeContext: 1_000,
  };
  for (const target of THRESHOLDS) {
    const budget = assertExpansionCapacityDuality(omittedResident, 0, target);
    assert.equal(
      budget.currentScore.contextCapacity,
      1_200,
      `omitted resident @ ${target.level}`,
    );
  }

  // Explicit residentTokens lower than current tokens.
  const lowerResident = {
    items: [
      {
        kind: "skill",
        tokens: 200,
        loaded: true,
        resident: true,
        residentTokens: 100,
      },
    ],
    freeContext: 1_100,
  };
  for (const target of THRESHOLDS) {
    const budget = assertExpansionCapacityDuality(lowerResident, 0, target);
    assert.equal(budget.currentScore.contextCapacity, 1_200);
  }

  // Explicit residentTokens higher than current tokens (post-shrink).
  const higherResident = {
    items: [
      {
        kind: "skill",
        tokens: 150,
        loaded: true,
        resident: true,
        residentTokens: 350,
      },
    ],
    freeContext: 850,
  };
  for (const target of THRESHOLDS) {
    const budget = assertExpansionCapacityDuality(higherResident, 0, target);
    assert.equal(budget.currentScore.contextCapacity, 1_200);
  }
});

test("handles retained items, hidden code-mode definitions, and unlisted residents", () => {
  const input = {
    items: [
      // Expandable counted skill
      { kind: "skill", tokens: 100, loaded: true },
      // Retained unloaded skill with explicit inContext: true
      {
        kind: "skill",
        tokens: 300,
        loaded: false,
        inContext: true,
        resident: true,
        residentTokens: 300,
      },
      // Retained unloaded skill without inContext flag
      {
        kind: "skill",
        tokens: 150,
        loaded: false,
        resident: true,
      },
      // Hidden code-mode tool definition (not counted)
      {
        kind: "tool",
        tokens: 5_000,
        loaded: true,
        definitionInContext: false,
        resident: true,
        residentTokens: 0,
      },
      // Unloaded tool removed from context (not counted)
      {
        kind: "tool",
        tokens: 2_000,
        loaded: false,
        inContext: false,
      },
    ],
    residentCount: 1,
    residentTokens: 50,
    freeContext: 9_500,
  };

  const baseline = calculateLoadScore(input);
  assert.equal(baseline.itemCount, 4);
  assert.equal(baseline.tokensUsed, 600);
  assert.equal(baseline.contextCapacity, 10_000);

  for (const target of THRESHOLDS) {
    assertExpansionCapacityDuality(input, 0, target);
  }

  // Also expand a retained unloaded skill directly.
  for (const target of THRESHOLDS) {
    assertExpansionCapacityDuality(input, 2, target);
  }
});

test("supports fractional multipliers and fractional tokens without mutation", () => {
  const cases = [
    {
      name: "multiplier 2.5 with fractional tokens",
      input: Object.freeze({
        items: Object.freeze([
          Object.freeze({ kind: "skill", tokens: 0.5, loaded: true }),
          Object.freeze({ kind: "tool", tokens: 1.5, loaded: true }),
        ]),
        totalContext: 100,
        multiplier: 2.5,
      }),
    },
    {
      name: "multiplier 0.75 in free-space mode",
      input: Object.freeze({
        items: Object.freeze([
          Object.freeze({
            kind: "skill",
            tokens: 12.5,
            loaded: true,
            resident: true,
            residentTokens: 10.25,
          }),
          Object.freeze({ kind: "tool", tokens: 3.75, loaded: true }),
        ]),
        freeContext: 100,
        multiplier: 0.75,
      }),
    },
    {
      name: "multiplier 1.25 with decimal exponent",
      input: Object.freeze({
        items: Object.freeze([
          Object.freeze({ kind: "skill", tokens: 0.1, loaded: true }),
          Object.freeze({ kind: "skill", tokens: 0.2, loaded: true }),
        ]),
        totalContext: 2e1,
        multiplier: 1.25,
      }),
    },
  ];

  for (const { name, input } of cases) {
    const before = structuredClone(input);
    for (const target of THRESHOLDS) {
      assertExpansionCapacityDuality(input, 0, target);
    }
    assert.deepEqual(input, before, `${name} must not mutate input`);
  }
});

test("agrees on zero multiplier, unknown windows, and count-only impossibility", () => {
  // Zero multiplier below every threshold (totalContext starts at 1 because 0 is unknown;
  // freeContext with positive resident tokens starts at 0 because capacity stays positive).
  const zeroMultBelow = {
    items: loadedTools(10, 100),
    totalContext: 10_000,
    multiplier: 0,
  };
  for (const target of THRESHOLDS) {
    const budget = assertExpansionCapacityDuality(zeroMultBelow, 0, target);
    assert.equal(budget.status, "zero-multiplier");
  }
  const zeroMultWithResident = {
    items: [
      {
        kind: "skill",
        tokens: 100,
        loaded: false,
        resident: true,
        residentTokens: 250,
      },
      { kind: "tool", tokens: 300, loaded: true },
    ],
    freeContext: 1_000,
    multiplier: 0,
  };
  for (const target of THRESHOLDS) {
    const budget = assertExpansionCapacityDuality(
      zeroMultWithResident,
      1,
      target,
    );
    assert.equal(budget.status, "zero-multiplier");
  }

  // Zero multiplier with count-only thresholds: 50 items hits 25, 100 hits 50, 150 hits 75.
  for (const [count, expectedStatuses] of [
    [50, ["already-reached", "zero-multiplier", "zero-multiplier"]],
    [100, ["already-reached", "already-reached", "zero-multiplier"]],
    [150, ["already-reached", "already-reached", "already-reached"]],
  ]) {
    const input = {
      items: loadedTools(count, 10),
      totalContext: 10_000,
      multiplier: 0,
    };
    for (const [idx, target] of THRESHOLDS.entries()) {
      const budget = assertExpansionCapacityDuality(input, 0, target);
      assert.equal(
        budget.status,
        expectedStatuses[idx],
        `zero multiplier count=${count} @ ${target.level}`,
      );
    }
  }

  // Unknown window (no totalContext or freeContext).
  const omittedWindow = { items: loadedTools(1, 100) };
  for (const target of THRESHOLDS) {
    const budget = assertExpansionCapacityDuality(omittedWindow, 0, target);
    assert.equal(budget.status, "unknown-capacity");
  }

  // Unknown window with zero totalContext / zero freeContext (no resident tokens).
  for (const zeroCap of [
    { items: loadedTools(1, 100), totalContext: 0 },
    { items: loadedTools(1, 100), freeContext: 0 },
  ]) {
    for (const target of THRESHOLDS) {
      const budget = assertExpansionCapacityDuality(zeroCap, 0, target);
      assert.equal(budget.status, "unknown-capacity");
    }
  }

  // Zero freeContext WITH positive measured resident tokens is NOT unknown.
  const zeroFreeWithResident = {
    items: [
      {
        kind: "skill",
        tokens: 100,
        loaded: true,
        resident: true,
        residentTokens: 1_000,
      },
      { kind: "tool", tokens: 50, loaded: true },
    ],
    freeContext: 0,
  };
  const expectedZeroFreeStatuses = ["already-reached", "limited", "limited"];
  for (const [idx, target] of THRESHOLDS.entries()) {
    const budget = assertExpansionCapacityDuality(
      zeroFreeWithResident,
      1,
      target,
    );
    assert.equal(budget.status, expectedZeroFreeStatuses[idx]);
  }

  // Count-only impossibility across boundaries 49/50, 99/100, 149/150.
  for (const [count, expectedImpossible] of [
    [49, [false, false, false]],
    [50, [true, false, false]],
    [99, [true, false, false]],
    [100, [true, true, false]],
    [149, [true, true, false]],
    [150, [true, true, true]],
  ]) {
    const input = { items: loadedTools(count, 0), totalContext: 10_000 };
    const caps = calculateFirstWarningCapacities(input);
    for (const [idx, target] of THRESHOLDS.entries()) {
      const budget = assertExpansionCapacityDuality(input, 0, target);
      const cap = capacityEntry(caps, target.value);
      if (expectedImpossible[idx]) {
        assert.equal(budget.status, "already-reached");
        assert.equal(cap.status, "impossible");
        assert.equal(cap.availableContext, null);
      } else {
        assert.equal(budget.status, "limited");
        assert.equal(cap.status, "possible");
      }
    }
  }

  // When the window is omitted, calculateScoreItemExpansionBudget reports unknown-capacity
  // before checking count-only floors, whereas calculateFirstWarningCapacities reports
  // count-only impossibility immediately.
  const impossibleUnknown = { items: loadedTools(150, 0) };
  const impossibleCaps = calculateFirstWarningCapacities(impossibleUnknown);
  for (const target of THRESHOLDS) {
    const budget = calculateScoreItemExpansionBudget(
      impossibleUnknown,
      0,
      target.level,
    );
    const cap = capacityEntry(impossibleCaps, target.value);
    assert.equal(budget.status, "unknown-capacity");
    assert.equal(budget.additionalTokens, null);
    assert.equal(cap.status, "impossible");
    assert.equal(cap.availableContext, null);
  }
});

test("refuses uncounted target items without side effects", () => {
  const input = {
    items: [
      { kind: "skill", tokens: 100, loaded: false },
      { kind: "tool", tokens: 100, loaded: true, definitionInContext: false },
      { kind: "skill", tokens: 100, loaded: true, inContext: false },
    ],
    totalContext: 10_000,
  };
  const snapshot = structuredClone(input);

  for (const idx of [0, 1, 2]) {
    assert.throws(
      () => calculateScoreItemExpansionBudget(input, idx, "warning"),
      RangeError,
    );
  }
  assert.deepEqual(input, snapshot);
});
