import test from "node:test";
import assert from "node:assert/strict";
import {
  compareSeparatedDisplayMatches,
  groupConsecutiveDisplayMatches,
} from "../packages/core/src/score-separated-display-matches.ts";

const tools = (count, tokens) =>
  Array.from({ length: count }, () => ({ kind: "tool", tokens, loaded: true }));

function decimalFraction(value) {
  const [mantissa, exponentText] = value.toString().toLowerCase().split("e");
  const [whole, decimal = ""] = mantissa.split(".");
  const exponent = Number(exponentText ?? 0) - decimal.length;
  const digits = BigInt(whole + decimal);
  return exponent >= 0
    ? { num: digits * 10n ** BigInt(exponent), den: 1n }
    : { num: digits, den: 10n ** BigInt(-exponent) };
}

function independentHalfUpDisplay(itemCount, tokens, capacity, multiplier) {
  const count = BigInt(itemCount);
  const tok = decimalFraction(tokens);
  const cap = decimalFraction(capacity);
  const mul = decimalFraction(multiplier);
  const scale = mul.den * tok.den * cap.num;
  const rawNum = count * scale + 100n * mul.num * tok.num * cap.den;
  const rawDen = 2n * scale;
  const tenths = (20n * rawNum + rawDen) / (2n * rawDen);
  const fractional = tenths % 10n;
  return `${tenths / 10n}${fractional ? `.${fractional}` : ""}`;
}

test("anchors multiplier five to all five decisions examples including 56.875 as 56.9", () => {
  const examples = [
    [{ items: tools(20, 900), totalContext: 1_000_000 }, 14.5, "14.5"],
    [{ items: tools(20, 300), totalContext: 200_000 }, 17.5, "17.5"],
    [{ items: tools(20, 900), totalContext: 200_000 }, 32.5, "32.5"],
    [{ items: tools(20, 300), totalContext: 32_000 }, 56.875, "56.9"],
    [{ items: tools(20, 900), freeContext: 60_000 }, 85, "85"],
  ];

  for (const [input, expectedRaw, expectedDisplay] of examples) {
    const result = compareSeparatedDisplayMatches(input, input, [5]);
    assert.equal(result.breakEven.comparisons[0].aScore.rawScore, expectedRaw);
    assert.equal(
      result.breakEven.comparisons[0].aScore.display,
      expectedDisplay,
    );
    assert.equal(result.hasSeparatedMatches, false);
    assert.deepEqual(result.separatingMultipliers, []);
    assert.deepEqual(result.unknownMultipliers, []);
    assert.deepEqual(result.runs, [
      {
        multipliers: [5],
        members: [
          {
            multiplier: 5,
            display: expectedDisplay,
            relation: "equal",
            rawEqual: true,
          },
        ],
        exactTieMultipliers: [5],
        firstMultiplier: 5,
        lastMultiplier: 5,
        allExactTies: true,
      },
    ]);
  }
});

test("groups separated match, mismatch, match samples in both input orders with independent half-up check", () => {
  const a = { items: tools(1, 100), totalContext: 10_000 };
  const b = { items: tools(1, 110), totalContext: 10_000 };
  const multipliers = [1.3, 1.1, 1.2];
  const sorted = [1.1, 1.2, 1.3];

  for (const m of sorted) {
    const aDisplay = independentHalfUpDisplay(1, 100, 10_000, m);
    const bDisplay = independentHalfUpDisplay(1, 110, 10_000, m);
    const expectedSame = m !== 1.2;
    assert.equal(aDisplay === bDisplay, expectedSame);
  }

  const ab = compareSeparatedDisplayMatches(a, b, multipliers);
  const ba = compareSeparatedDisplayMatches(b, a, multipliers);

  assert.equal(ab.breakEven.firstMatchingMultiplier, 1.1);
  assert.equal(ab.breakEven.lastMatchingMultiplier, 1.3);
  assert.equal(ab.hasSeparatedMatches, true);
  assert.deepEqual(ab.separatingMultipliers, [1.2]);
  assert.deepEqual(ab.unknownMultipliers, []);
  assert.deepEqual(ab.runs, [
    {
      multipliers: [1.1],
      members: [
        {
          multiplier: 1.1,
          display: "1.1",
          relation: "a-cheaper",
          rawEqual: false,
        },
      ],
      exactTieMultipliers: [],
      firstMultiplier: 1.1,
      lastMultiplier: 1.1,
      allExactTies: false,
    },
    {
      multipliers: [1.3],
      members: [
        {
          multiplier: 1.3,
          display: "1.2",
          relation: "a-cheaper",
          rawEqual: false,
        },
      ],
      exactTieMultipliers: [],
      firstMultiplier: 1.3,
      lastMultiplier: 1.3,
      allExactTies: false,
    },
  ]);

  assert.equal(ba.breakEven.firstMatchingMultiplier, 1.1);
  assert.equal(ba.breakEven.lastMatchingMultiplier, 1.3);
  assert.equal(ba.hasSeparatedMatches, true);
  assert.deepEqual(ba.separatingMultipliers, [1.2]);
  assert.deepEqual(ba.runs, [
    {
      multipliers: [1.1],
      members: [
        {
          multiplier: 1.1,
          display: "1.1",
          relation: "b-cheaper",
          rawEqual: false,
        },
      ],
      exactTieMultipliers: [],
      firstMultiplier: 1.1,
      lastMultiplier: 1.1,
      allExactTies: false,
    },
    {
      multipliers: [1.3],
      members: [
        {
          multiplier: 1.3,
          display: "1.2",
          relation: "b-cheaper",
          rawEqual: false,
        },
      ],
      exactTieMultipliers: [],
      firstMultiplier: 1.3,
      lastMultiplier: 1.3,
      allExactTies: false,
    },
  ]);
});

test("distinguishes exact ties from displayed-only matches within a consecutive run", () => {
  const a = { items: tools(1, 100), totalContext: 10_000 };
  const b = { items: tools(1, 110), totalContext: 10_000 };
  const result = compareSeparatedDisplayMatches(a, b, [0, 1.1, 1.2, 1.3]);

  assert.equal(result.hasSeparatedMatches, true);
  assert.deepEqual(result.separatingMultipliers, [1.2]);
  assert.equal(result.runs.length, 2);

  assert.deepEqual(result.runs[0].multipliers, [0, 1.1]);
  assert.deepEqual(result.runs[0].exactTieMultipliers, [0]);
  assert.equal(result.runs[0].firstMultiplier, 0);
  assert.equal(result.runs[0].lastMultiplier, 1.1);
  assert.equal(result.runs[0].allExactTies, false);
  assert.deepEqual(result.runs[0].members, [
    { multiplier: 0, display: "0.5", relation: "equal", rawEqual: true },
    { multiplier: 1.1, display: "1.1", relation: "a-cheaper", rawEqual: false },
  ]);

  assert.deepEqual(result.runs[1].multipliers, [1.3]);
  assert.deepEqual(result.runs[1].exactTieMultipliers, []);
  assert.equal(result.runs[1].allExactTies, false);
});

test("keeps a single consecutive matching run unseparated and handles empty samples", () => {
  const a = { items: tools(5, 1_000), totalContext: 100_000 };
  const b = { items: tools(10, 400), totalContext: 100_000 };
  const single = compareSeparatedDisplayMatches(a, b, [4.99, 5, 5.01]);

  assert.equal(single.hasSeparatedMatches, false);
  assert.deepEqual(single.separatingMultipliers, []);
  assert.equal(single.runs.length, 1);
  assert.deepEqual(single.runs[0].multipliers, [4.99, 5, 5.01]);
  assert.deepEqual(single.runs[0].exactTieMultipliers, [5]);
  assert.equal(single.runs[0].allExactTies, false);

  const empty = compareSeparatedDisplayMatches(a, b, []);
  assert.deepEqual(empty.runs, []);
  assert.equal(empty.hasSeparatedMatches, false);
  assert.deepEqual(empty.separatingMultipliers, []);
  assert.deepEqual(empty.unknownMultipliers, []);
  assert.equal(empty.breakEven.firstMatchingMultiplier, null);
  assert.equal(empty.breakEven.lastMatchingMultiplier, null);
});

test("handles unknown capacity without placing unknown samples in matching runs", () => {
  const unknown = { items: tools(1, 100) };
  const known = { items: tools(1, 100), totalContext: 10_000 };
  const result = compareSeparatedDisplayMatches(unknown, known, [0, 5]);

  assert.deepEqual(result.runs, []);
  assert.equal(result.hasSeparatedMatches, false);
  assert.deepEqual(result.separatingMultipliers, []);
  assert.deepEqual(result.unknownMultipliers, [0, 5]);
  assert.equal(result.breakEven.firstMatchingMultiplier, null);
  assert.equal(result.breakEven.lastMatchingMultiplier, null);
});

test("respects retained text, hidden definitions, and free space plus measured residents", () => {
  const a = {
    freeContext: 500,
    items: [
      { kind: "skill", tokens: 100, loaded: false, inContext: true },
      { kind: "tool", tokens: 200, loaded: true, definitionInContext: false },
      {
        kind: "tool",
        tokens: 300,
        loaded: false,
        resident: true,
        residentTokens: 500,
      },
    ],
  };
  const b = {
    freeContext: 500,
    items: [
      { kind: "skill", tokens: 100, loaded: true },
      { kind: "tool", tokens: 200, loaded: false },
      {
        kind: "tool",
        tokens: 300,
        loaded: false,
        resident: true,
        residentTokens: 500,
      },
    ],
  };
  const result = compareSeparatedDisplayMatches(a, b, [0, 5]);
  const first = result.breakEven.comparisons[0];
  assert.equal(first.aScore.itemCount, 2);
  assert.equal(first.aScore.tokensUsed, 400);
  assert.equal(first.aScore.contextCapacity, 1_000);
  assert.equal(result.hasSeparatedMatches, false);
  assert.equal(result.runs.length, 1);
  assert.deepEqual(result.runs[0].multipliers, [0, 5]);
  assert.deepEqual(result.runs[0].exactTieMultipliers, [0, 5]);
  assert.equal(result.runs[0].allExactTies, true);
});

test("groupConsecutiveDisplayMatches rejects invalid or duplicate multipliers", () => {
  for (const multipliers of [[-1], [Number.NaN], [Infinity], [2, 2]]) {
    assert.throws(
      () =>
        compareSeparatedDisplayMatches(
          { items: tools(1, 10), totalContext: 100 },
          { items: tools(1, 10), totalContext: 100 },
          multipliers,
        ),
      RangeError,
    );
  }
  assert.throws(
    () =>
      groupConsecutiveDisplayMatches({
        comparisons: [
          {
            multiplier: 1,
            aScore: {
              itemCount: 1,
              tokensUsed: 1,
              contextCapacity: 10,
              percentUsed: 10,
              rawScore: 5.5,
              display: "5.5",
              level: "good",
            },
            bScore: {
              itemCount: 1,
              tokensUsed: 1,
              contextCapacity: 10,
              percentUsed: 10,
              rawScore: 5.5,
              display: "5.5",
              level: "good",
            },
            relation: "equal",
            sameDisplay: true,
            rawEqual: true,
          },
          {
            multiplier: 1,
            aScore: {
              itemCount: 1,
              tokensUsed: 1,
              contextCapacity: 10,
              percentUsed: 10,
              rawScore: 5.5,
              display: "5.5",
              level: "good",
            },
            bScore: {
              itemCount: 1,
              tokensUsed: 1,
              contextCapacity: 10,
              percentUsed: 10,
              rawScore: 5.5,
              display: "5.5",
              level: "good",
            },
            relation: "equal",
            sameDisplay: true,
            rawEqual: true,
          },
        ],
        firstMatchingMultiplier: 1,
        lastMatchingMultiplier: 1,
      }),
    RangeError,
  );
});
