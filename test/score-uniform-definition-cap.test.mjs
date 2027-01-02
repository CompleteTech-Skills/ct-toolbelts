import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateUniformDefinitionCap } from "../packages/core/src/score-uniform-definition-cap.ts";

const examples = [
  {
    items: Array.from({ length: 20 }, () => ({
      kind: "tool",
      tokens: 900,
      loaded: true,
    })),
    totalContext: 1_000_000,
  },
  {
    items: Array.from({ length: 20 }, () => ({
      kind: "tool",
      tokens: 300,
      loaded: true,
    })),
    totalContext: 200_000,
  },
  {
    items: Array.from({ length: 20 }, () => ({
      kind: "tool",
      tokens: 900,
      loaded: true,
    })),
    totalContext: 200_000,
  },
  {
    items: Array.from({ length: 20 }, () => ({
      kind: "tool",
      tokens: 300,
      loaded: true,
    })),
    totalContext: 32_000,
  },
  {
    items: Array.from({ length: 20 }, () => ({
      kind: "tool",
      tokens: 900,
      loaded: true,
    })),
    freeContext: 60_000,
  },
];

test("finds caps for the five documented score examples", () => {
  const expectedDisplays = ["14.5", "17.5", "32.5", "56.9", "85"];
  for (const [index, input] of examples.entries()) {
    assert.equal(calculateLoadScore(input).display, expectedDisplays[index]);
    const result = calculateUniformDefinitionCap(input, 25);
    const expected = exhaustiveCap(input, 25);
    if (expected === Infinity) {
      assert.equal(result.status, "already-below");
    } else {
      assert.equal(result.status, "limited");
      assert.equal(result.cap, expected);
      assert.equal(Number(result.scoreAtCap.display) < 25, true);
      assert.equal(Number(result.scoreAtNextToken.display) >= 25, true);
    }
  }
});

test("uses the displayed half-up score and treats a boundary tie as failing", () => {
  const input = {
    items: [{ kind: "tool", tokens: 50, loaded: true }],
    totalContext: 100,
    multiplier: 1,
  };
  const result = calculateUniformDefinitionCap(input, 25);
  assert.equal(result.status, "limited");
  assert.equal(result.scoreAtNextToken.display, "25");
  assert.equal(Number(result.scoreAtCap.display) < 25, true);
});

test("distinguishes unknown capacity, an already-below score, and a zero-cap failure", () => {
  assert.deepEqual(
    calculateUniformDefinitionCap(
      { items: [{ kind: "tool", tokens: 50, loaded: true }] },
      25,
    ),
    { status: "unknown-capacity" },
  );

  const below = {
    items: [{ kind: "tool", tokens: 1, loaded: true }],
    totalContext: 100,
  };
  assert.deepEqual(calculateUniformDefinitionCap(below, 25), {
    status: "already-below",
    currentScore: calculateLoadScore(below),
  });

  const impossible = {
    items: [{ kind: "skill", tokens: 100, loaded: true }],
    totalContext: 100,
  };
  assert.deepEqual(calculateUniformDefinitionCap(impossible, 25), {
    status: "impossible-at-zero",
    currentScore: calculateLoadScore(impossible),
    scoreAtZero: calculateLoadScore(impossible),
  });
});

test("retains shorter definitions and skills, holds resident capacity fixed, and honors custom multipliers", () => {
  const input = {
    items: [
      { kind: "tool", tokens: 20, loaded: true },
      { kind: "tool", tokens: 80, loaded: true },
      { kind: "skill", tokens: 30, loaded: true },
      {
        kind: "tool",
        tokens: 900,
        loaded: false,
        resident: true,
        residentTokens: 100,
      },
      { kind: "tool", tokens: 700, loaded: true, definitionInContext: false },
      { kind: "skill", tokens: 500, loaded: false },
    ],
    freeContext: 900,
    multiplier: 2.5,
  };
  const result = calculateUniformDefinitionCap(input, 30);
  assert.equal(result.status, "limited");
  assert.equal(result.cap, exhaustiveCap(input, 30));
  assert.equal(result.scoreAtCap.contextCapacity, 1_000);
  assert.equal(result.scoreAtCap.itemCount, 4);
  assert.equal(input.items[0].tokens, 20);
  assert.equal(input.items[2].tokens, 30);
});

test("preserves the measured tokens of a resident tool without explicit residentTokens", () => {
  const input = {
    items: [{ kind: "tool", tokens: 900, loaded: true, resident: true }],
    freeContext: 900,
  };
  const result = calculateUniformDefinitionCap(input, 25);
  assert.equal(result.status, "limited");
  assert.equal(result.scoreAtCap.contextCapacity, 1_800);
  assert.equal(result.cap, 176);
});

test("matches exhaustive whole-token search over small mixed cases", () => {
  for (let tools = 1; tools <= 4; tools += 1) {
    for (let skills = 0; skills <= 2; skills += 1) {
      for (let capacity = 8; capacity <= 40; capacity += 4) {
        for (const multiplier of [0.5, 1, 3, 5]) {
          const items = [
            ...Array.from({ length: tools }, (_, index) => ({
              kind: "tool",
              tokens: ((index * 7 + tools * 3) % 13) + 1,
              loaded: true,
            })),
            ...Array.from({ length: skills }, (_, index) => ({
              kind: "skill",
              tokens: index + 2,
              loaded: true,
            })),
          ];
          const input = { items, totalContext: capacity, multiplier };
          for (const boundary of [5, 10, 25, 50, 75, 100]) {
            const result = calculateUniformDefinitionCap(input, boundary);
            const expected = exhaustiveCap(input, boundary);
            if (expected === null) {
              assert.equal(result.status, "impossible-at-zero");
            } else if (expected === Infinity) {
              assert.equal(result.status, "already-below");
            } else {
              assert.equal(result.status, "limited");
              assert.equal(result.cap, expected);
              assert.equal(
                Number(scoreAtCap(input, expected).display) < boundary,
                true,
              );
              assert.equal(
                Number(scoreAtCap(input, expected + 1).display) >= boundary,
                true,
              );
            }
          }
        }
      }
    }
  }
});

test("rejects invalid warning boundaries", () => {
  const input = { items: [], totalContext: 100 };
  for (const boundary of [0, -1, Infinity, NaN]) {
    assert.throws(
      () => calculateUniformDefinitionCap(input, boundary),
      RangeError,
    );
  }
});

function exhaustiveCap(input, boundary) {
  const scoreAtZero = scoreAtCap(input, 0);
  if (Number(scoreAtZero.display) >= boundary) return null;
  const current = calculateLoadScore(input);
  if (Number(current.display) < boundary) return Infinity;
  const maxTokens = Math.ceil(
    Math.max(
      0,
      ...input.items
        .filter((item) => item.kind === "tool")
        .map((item) => item.tokens),
    ),
  );
  let best = 0;
  for (let cap = 1; cap <= maxTokens; cap += 1) {
    if (Number(scoreAtCap(input, cap).display) < boundary) best = cap;
  }
  return best;
}

function scoreAtCap(input, cap) {
  return calculateLoadScore({
    ...input,
    items: input.items.map((item) =>
      item.kind === "tool"
        ? { ...item, tokens: Math.min(item.tokens, cap) }
        : item,
    ),
  });
}
