import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateScoreRoundingHeadroom } from "../packages/core/src/score-rounding-headroom.ts";

const examples = [
  {
    items: Array.from({ length: 20 }, () => ({
      kind: "tool",
      tokens: 900,
      loaded: true,
    })),
    totalContext: 1_000_000,
    display: "14.5",
  },
  {
    items: Array.from({ length: 20 }, () => ({
      kind: "tool",
      tokens: 300,
      loaded: true,
    })),
    totalContext: 200_000,
    display: "17.5",
  },
  {
    items: Array.from({ length: 20 }, () => ({
      kind: "tool",
      tokens: 900,
      loaded: true,
    })),
    totalContext: 200_000,
    display: "32.5",
  },
  {
    items: Array.from({ length: 20 }, () => ({
      kind: "tool",
      tokens: 300,
      loaded: true,
    })),
    totalContext: 32_000,
    display: "56.9",
  },
  {
    items: Array.from({ length: 20 }, () => ({
      kind: "tool",
      tokens: 900,
      loaded: true,
    })),
    freeContext: 60_000,
    display: "85",
  },
];

test("finds inclusive token intervals around each documented example", () => {
  for (const input of examples) {
    assert.equal(calculateLoadScore(input).display, input.display);
    const result = calculateScoreRoundingHeadroom(input, 0);
    assert.equal(result.status, "finite");
    assert.ok(result.minimumTokens <= input.items[0].tokens);
    assert.ok(result.maximumTokens >= input.items[0].tokens);
    for (const tokens of [result.minimumTokens, result.maximumTokens]) {
      assert.equal(
        calculateLoadScore(withTokens(input, 0, tokens)).display,
        input.display,
      );
    }
    assert.notEqual(
      calculateLoadScore(withTokens(input, 0, result.minimumTokens - 1))
        .display,
      input.display,
    );
    assert.notEqual(
      calculateLoadScore(withTokens(input, 0, result.maximumTokens + 1))
        .display,
      input.display,
    );
  }
});

function withTokens(input, index, tokens) {
  return {
    ...input,
    items: input.items.map((item, i) =>
      i === index ? { ...item, tokens } : item,
    ),
  };
}

test("uses half-up ties at each warning level and verifies adjacent whole tokens", () => {
  for (const warning of [25, 50, 75]) {
    const input = {
      items: [{ kind: "tool", tokens: 0, loaded: true }],
      totalContext: 100,
      multiplier: 0.1,
    };
    const tieTokens = 20 * warning - 11;
    const tied = withTokens(input, 0, tieTokens);
    const expected = String(warning);
    assert.equal(calculateLoadScore(tied).display, expected);
    const result = calculateScoreRoundingHeadroom(tied, 0);
    assert.equal(result.status, "finite");
    assert.equal(
      calculateLoadScore(withTokens(input, 0, result.minimumTokens)).display,
      expected,
    );
    assert.equal(
      calculateLoadScore(withTokens(input, 0, result.maximumTokens)).display,
      expected,
    );
    assert.notEqual(
      calculateLoadScore(withTokens(input, 0, result.minimumTokens - 1))
        .display,
      expected,
    );
    assert.notEqual(
      calculateLoadScore(withTokens(input, 0, result.maximumTokens + 1))
        .display,
      expected,
    );
  }
});

test("distinguishes unknown capacity and a constant score", () => {
  assert.deepEqual(
    calculateScoreRoundingHeadroom(
      { items: [{ kind: "skill", tokens: 10, loaded: true }] },
      0,
    ),
    { status: "unknown" },
  );
  const zeroMultiplier = {
    items: [{ kind: "skill", tokens: 10, loaded: true }],
    totalContext: 100,
    multiplier: 0,
  };
  assert.deepEqual(calculateScoreRoundingHeadroom(zeroMultiplier, 0), {
    status: "constant",
    display: "0.5",
  });
});

test("holds measured resident tokens fixed and respects retained and hidden items", () => {
  const input = {
    items: [
      {
        kind: "tool",
        tokens: 300,
        loaded: false,
        resident: true,
        residentTokens: 500,
      },
      { kind: "tool", tokens: 900, loaded: true, definitionInContext: false },
      {
        kind: "skill",
        tokens: 400,
        loaded: false,
        resident: true,
        residentTokens: 700,
      },
    ],
    freeContext: 8_800,
    multiplier: 5,
  };
  const result = calculateScoreRoundingHeadroom(input, 0);
  assert.equal(result.status, "finite");
  assert.equal(calculateLoadScore(input).contextCapacity, 10_000);
  assert.equal(
    calculateLoadScore(withTokens(input, 0, result.minimumTokens))
      .contextCapacity,
    10_000,
  );
  assert.equal(
    calculateLoadScore(withTokens(input, 0, result.maximumTokens))
      .contextCapacity,
    10_000,
  );

  const hidden = calculateScoreRoundingHeadroom(input, 1);
  assert.deepEqual(hidden, {
    status: "constant",
    display: calculateLoadScore(input).display,
  });
});

test("rejects an invalid current text item index", () => {
  assert.throws(
    () => calculateScoreRoundingHeadroom({ items: [], totalContext: 100 }, 0),
    RangeError,
  );
});

test("rejects a displayed value skipped by every whole token count", () => {
  assert.throws(
    () =>
      calculateScoreRoundingHeadroom(
        {
          items: [{ kind: "skill", tokens: 0.5, loaded: true }],
          totalContext: 1,
          multiplier: 100,
        },
        0,
      ),
    /no whole-token interval/,
  );
});
