import test from "node:test";
import assert from "node:assert/strict";
import {
  calculateLoadScore,
  exactLoadScoreRaw,
} from "../packages/core/src/load-score.ts";

function sameFraction(actual, expectedNum, expectedDen) {
  assert.ok(actual !== null, "expected an exact fraction, got null");
  assert.ok(actual.denominator > 0n, "denominator must be positive");
  assert.equal(
    actual.numerator * expectedDen,
    expectedNum * actual.denominator,
    `expected ${expectedNum}/${expectedDen}, got ${actual.numerator}/${actual.denominator}`,
  );
}

function expectedFromExact(raw) {
  if (raw === null) {
    return { tenths: null, display: "unknown", level: null };
  }
  assert.ok(raw.denominator > 0n, "denominator must be positive");
  assert.ok(raw.numerator >= 0n, "numerator must be non-negative");
  const tenths =
    (20n * raw.numerator + raw.denominator) / (2n * raw.denominator);
  const fractional = tenths % 10n;
  const display = `${tenths / 10n}${fractional ? `.${fractional}` : ""}`;
  const level =
    tenths >= 750n
      ? "strong-warning"
      : tenths >= 500n
        ? "slow-down"
        : tenths >= 250n
          ? "warning"
          : "good";
  return { tenths, display, level };
}

function fractionToNumberForCheck(raw) {
  if (raw.numerator === 0n) return 0;
  let exp =
    raw.numerator.toString(2).length - raw.denominator.toString(2).length;
  const less =
    exp >= 0
      ? raw.numerator < raw.denominator << BigInt(exp)
      : raw.numerator << BigInt(-exp) < raw.denominator;
  if (less) exp -= 1;
  const shift = exp - 52;
  const dividend = shift >= 0 ? raw.numerator : raw.numerator << BigInt(-shift);
  const divisor =
    shift >= 0 ? raw.denominator << BigInt(shift) : raw.denominator;
  let mantissa = dividend / divisor;
  const twiceRemainder = (dividend % divisor) << 1n;
  if (
    twiceRemainder > divisor ||
    (twiceRemainder === divisor && (mantissa & 1n) === 1n)
  ) {
    mantissa += 1n;
  }
  return Number(mantissa) * 2 ** shift;
}

function assertAgreement(input, label) {
  const exact = exactLoadScoreRaw(input);
  const score = calculateLoadScore(input);
  const expected = expectedFromExact(exact);

  if (exact === null) {
    assert.equal(score.rawScore, null, `${label}: rawScore should be null`);
    assert.equal(
      score.percentUsed,
      null,
      `${label}: percentUsed should be null`,
    );
    assert.equal(score.display, "unknown", `${label}: display`);
    assert.equal(score.level, null, `${label}: level`);
    return { exact, score, expected };
  }

  assert.equal(score.display, expected.display, `${label}: display`);
  assert.equal(score.level, expected.level, `${label}: level`);
  assert.equal(typeof score.rawScore, "number", `${label}: rawScore type`);
  assert.ok(Number.isFinite(score.rawScore), `${label}: rawScore finite`);
  return { exact, score, expected };
}

const loadedTools = (count, tokensEach) =>
  Array.from({ length: count }, () => ({
    kind: "tool",
    tokens: tokensEach,
    loaded: true,
  }));

test("independently hand-checks the five examples in decisions.md", () => {
  // Hand calculations: score = (count + 5 * (100 * tokens / capacity)) / 2
  // 1. (20 + 5 * (100 * 18000 / 1000000)) / 2 = (20 + 9) / 2 = 29/2 = 14.5
  // 2. (20 + 5 * (100 * 6000 / 200000)) / 2 = (20 + 15) / 2 = 35/2 = 17.5
  // 3. (20 + 5 * (100 * 18000 / 200000)) / 2 = (20 + 45) / 2 = 65/2 = 32.5
  // 4. (20 + 5 * (100 * 6000 / 32000)) / 2 = (20 + 93.75) / 2 = 455/8 = 56.875
  // 5. (20 + 5 * (100 * 18000 / 60000)) / 2 = (20 + 150) / 2 = 85/1 = 85
  const examples = [
    {
      name: "20x900 in 1M total",
      input: { items: loadedTools(20, 900), totalContext: 1_000_000 },
      num: 29n,
      den: 2n,
      rawNumber: 14.5,
      tenths: 145n,
      display: "14.5",
      level: "good",
    },
    {
      name: "20x300 in 200K total",
      input: { items: loadedTools(20, 300), totalContext: 200_000 },
      num: 35n,
      den: 2n,
      rawNumber: 17.5,
      tenths: 175n,
      display: "17.5",
      level: "good",
    },
    {
      name: "20x900 in 200K total",
      input: { items: loadedTools(20, 900), totalContext: 200_000 },
      num: 65n,
      den: 2n,
      rawNumber: 32.5,
      tenths: 325n,
      display: "32.5",
      level: "warning",
    },
    {
      name: "20x300 in 32K free",
      input: { items: loadedTools(20, 300), freeContext: 32_000 },
      num: 455n,
      den: 8n,
      rawNumber: 56.875,
      tenths: 569n,
      display: "56.9",
      level: "slow-down",
    },
    {
      name: "20x900 in 60K free",
      input: { items: loadedTools(20, 900), freeContext: 60_000 },
      num: 85n,
      den: 1n,
      rawNumber: 85,
      tenths: 850n,
      display: "85",
      level: "strong-warning",
    },
  ];

  for (const example of examples) {
    const { exact, score, expected } = assertAgreement(
      example.input,
      example.name,
    );
    sameFraction(exact, example.num, example.den);
    assert.equal(score.rawScore, example.rawNumber, `${example.name}: raw`);
    assert.equal(expected.tenths, example.tenths, `${example.name}: tenths`);
    assert.equal(score.display, example.display, `${example.name}: display`);
    assert.equal(score.level, example.level, `${example.name}: level`);
  }
});

test("agrees across all combinations of context presence, resident measurements, and definition visibility", () => {
  const kinds = ["skill", "tool"];
  const loadedValues = [false, true];
  const inContextValues = [undefined, false, true];
  const definitionValues = [undefined, false, true];
  const residentValues = [undefined, false, true];
  const residentTokenValues = [undefined, 0, 1.5];
  const tokenValues = [0, 2.5];

  const contexts = [
    { name: "unknown", extra: {} },
    { name: "total", extra: { totalContext: 10 } },
    { name: "zero-free", extra: { freeContext: 0 } },
    {
      name: "free-decimal-multiplier",
      extra: { freeContext: 5, multiplier: 0.25 },
    },
    {
      name: "listed-and-omitted-residents",
      extra: {
        freeContext: 5,
        residentCount: 1,
        residentTokens: 1.25,
        multiplier: 3.7,
      },
    },
  ];

  let checked = 0;
  for (const kind of kinds) {
    for (const loaded of loadedValues) {
      for (const inContext of inContextValues) {
        for (const definitionInContext of definitionValues) {
          for (const resident of residentValues) {
            for (const residentTokens of residentTokenValues) {
              for (const tokens of tokenValues) {
                const item = { kind, tokens, loaded };
                if (inContext !== undefined) item.inContext = inContext;
                if (definitionInContext !== undefined) {
                  item.definitionInContext = definitionInContext;
                }
                if (resident !== undefined) item.resident = resident;
                if (residentTokens !== undefined) {
                  item.residentTokens = residentTokens;
                }

                for (const context of contexts) {
                  const input = { items: [item], ...context.extra };
                  assertAgreement(
                    input,
                    `${context.name} ${JSON.stringify(item)}`,
                  );
                  checked += 1;
                }
              }
            }
          }
        }
      }
    }
  }

  assert.equal(checked, 2 * 2 * 3 * 3 * 3 * 3 * 2 * contexts.length);
});

test("agrees on simultaneous listed and omitted residents, zero free space, unknown capacity, and decimal multiplier", () => {
  const mixed = {
    items: [
      {
        kind: "tool",
        tokens: 1.5,
        loaded: true,
        resident: true,
        residentTokens: 0.75,
      },
      { kind: "skill", tokens: 0.25, loaded: false, inContext: true },
      {
        kind: "tool",
        tokens: 10,
        loaded: true,
        definitionInContext: false,
      },
    ],
    freeContext: 0,
    residentCount: 2,
    residentTokens: 1.25,
    multiplier: 0.4,
  };
  // Present items: tool (1.5) + skill (0.25) + 2 omitted residents (1.25) => count = 4, tokens = 3.
  // Capacity: freeContext (0) + residentTokens (0.75 + 1.25) = 2.
  // Score: (4 + 0.4 * 100 * 3 / 2) / 2 = (4 + 60) / 2 = 32.
  const mixedResult = assertAgreement(mixed, "zero-free positive occupancy");
  sameFraction(mixedResult.exact, 32n, 1n);
  assert.equal(mixedResult.score.itemCount, 4);
  assert.equal(mixedResult.score.tokensUsed, 3);
  assert.equal(mixedResult.score.contextCapacity, 2);
  assert.equal(mixedResult.score.display, "32");
  assert.equal(mixedResult.score.level, "warning");

  const unknownCapacity = {
    items: [{ kind: "skill", tokens: 12.5, loaded: true, resident: true }],
    residentCount: 1,
    residentTokens: 2.5,
    multiplier: 1.2,
  };
  const unknownResult = assertAgreement(unknownCapacity, "unknown capacity");
  assert.equal(unknownResult.exact, null);
  assert.equal(unknownResult.score.contextCapacity, null);
  assert.equal(unknownResult.score.display, "unknown");
  assert.equal(unknownResult.score.level, null);

  const zeroFreeZeroOccupancy = {
    items: [
      {
        kind: "tool",
        tokens: 10,
        loaded: true,
        definitionInContext: false,
      },
    ],
    freeContext: 0,
    multiplier: 0.5,
  };
  const zeroCapResult = assertAgreement(
    zeroFreeZeroOccupancy,
    "zero free with zero occupancy",
  );
  assert.equal(zeroCapResult.exact, null);
  assert.equal(zeroCapResult.score.contextCapacity, 0);
  assert.equal(zeroCapResult.score.display, "unknown");
});

test("checks half-up ties on both sides of 25, 50, and 75 including where Number loses the distinction", () => {
  // With multiplier = 5, count = 2, capacity = 5000:
  // score = (2 + 500 * tokens / capacity) / 2.
  // For exact half-up ties 24.95, 49.95, 74.95:
  //   tokens = 479, 979, 1479 and freeContext = 5000 - tokens.
  // Adding 1e-16 to capacity pushes the exact score strictly below the tie;
  // adding 1e-16 to tokens pushes it strictly above the tie.
  // In IEEE 754 Number, both perturbations round to the exact tie value.
  const boundaries = [
    {
      label: "25",
      tokens: 479,
      tieNumber: 24.95,
      belowDisplay: "24.9",
      belowLevel: "good",
      atDisplay: "25",
      atLevel: "warning",
    },
    {
      label: "50",
      tokens: 979,
      tieNumber: 49.95,
      belowDisplay: "49.9",
      belowLevel: "warning",
      atDisplay: "50",
      atLevel: "slow-down",
    },
    {
      label: "75",
      tokens: 1479,
      tieNumber: 74.95,
      belowDisplay: "74.9",
      belowLevel: "slow-down",
      atDisplay: "75",
      atLevel: "strong-warning",
    },
  ];

  const epsilon = 1e-16;
  for (const boundary of boundaries) {
    const freeContext = 5000 - boundary.tokens;
    const tieNum = BigInt(boundary.tokens + 20);
    const tieDen = 20n;

    const belowInput = {
      items: [
        { kind: "tool", tokens: boundary.tokens, loaded: true, resident: true },
        {
          kind: "tool",
          tokens: 0,
          loaded: true,
          resident: true,
          residentTokens: epsilon,
        },
      ],
      freeContext,
    };
    const atInput = {
      items: [
        { kind: "tool", tokens: boundary.tokens, loaded: true, resident: true },
        { kind: "tool", tokens: 0, loaded: true },
      ],
      freeContext,
    };
    const aboveInput = {
      items: [
        { kind: "tool", tokens: boundary.tokens, loaded: true, resident: true },
        { kind: "tool", tokens: epsilon, loaded: true },
      ],
      freeContext,
    };

    const below = assertAgreement(belowInput, `below ${boundary.label}`);
    assert.ok(
      below.exact.numerator * tieDen < tieNum * below.exact.denominator,
      `below ${boundary.label}: exact fraction must be strictly below tie`,
    );
    assert.equal(
      fractionToNumberForCheck(below.exact),
      boundary.tieNumber,
      `below ${boundary.label}: Number loses distinction from tie`,
    );
    assert.equal(below.score.rawScore, boundary.tieNumber);
    assert.equal(below.score.display, boundary.belowDisplay);
    assert.equal(below.score.level, boundary.belowLevel);

    const at = assertAgreement(atInput, `at ${boundary.label}`);
    sameFraction(at.exact, tieNum, tieDen);
    assert.equal(at.score.rawScore, boundary.tieNumber);
    assert.equal(at.score.display, boundary.atDisplay);
    assert.equal(at.score.level, boundary.atLevel);

    const above = assertAgreement(aboveInput, `above ${boundary.label}`);
    assert.ok(
      above.exact.numerator * tieDen > tieNum * above.exact.denominator,
      `above ${boundary.label}: exact fraction must be strictly above tie`,
    );
    assert.equal(
      fractionToNumberForCheck(above.exact),
      boundary.tieNumber,
      `above ${boundary.label}: Number loses distinction from tie`,
    );
    assert.equal(above.score.rawScore, boundary.tieNumber);
    assert.equal(above.score.display, boundary.atDisplay);
    assert.equal(above.score.level, boundary.atLevel);
  }
});

test("both APIs reject invalid inputs with RangeError", () => {
  const invalidInputs = [
    { items: [], residentTokens: 1 },
    { items: [], residentCount: 1 },
    { items: [], residentTokens: 1, residentCount: 0 },
    { items: [], residentTokens: 1, residentCount: 0.5 },
    { items: [], residentTokens: -1, residentCount: 1 },
    { items: [], totalContext: -1 },
    { items: [], freeContext: Infinity },
    { items: [], multiplier: NaN },
    { items: [{ kind: "tool", tokens: -1, loaded: true }], totalContext: 10 },
    {
      items: [
        {
          kind: "tool",
          tokens: 1,
          loaded: true,
          resident: true,
          residentTokens: Infinity,
        },
      ],
      freeContext: 10,
    },
  ];

  for (const input of invalidInputs) {
    assert.throws(() => exactLoadScoreRaw(input), RangeError);
    assert.throws(() => calculateLoadScore(input), RangeError);
  }
});
