import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";

const EXAMPLES = [
  {
    name: "20 tools of 900 tokens at the start of a 1M context",
    tokens: 900,
    context: { totalContext: 1_000_000 },
    expectedRaw: 14.5,
    expectedDisplay: "14.5",
  },
  {
    name: "20 tools of 300 tokens at the start of a 200K context",
    tokens: 300,
    context: { totalContext: 200_000 },
    expectedRaw: 17.5,
    expectedDisplay: "17.5",
  },
  {
    name: "20 tools of 900 tokens at the start of a 200K context",
    tokens: 900,
    context: { totalContext: 200_000 },
    expectedRaw: 32.5,
    expectedDisplay: "32.5",
  },
  {
    name: "20 tools of 300 tokens at the start of a 32K context",
    tokens: 300,
    context: { totalContext: 32_000 },
    expectedRaw: 56.875,
    expectedDisplay: "56.9",
  },
  {
    name: "20 tools of 900 tokens with 60K free in session",
    tokens: 900,
    context: { freeContext: 60_000, totalContext: 200_000 },
    expectedRaw: 85,
    expectedDisplay: "85",
  },
];

function loadedTools(count, tokens) {
  return Array.from({ length: count }, () => ({
    kind: "tool",
    tokens,
    loaded: true,
  }));
}

function assertExample(input, example) {
  const score = calculateLoadScore(input);
  assert.equal(score.rawScore, example.expectedRaw);
  assert.equal(score.display, example.expectedDisplay);
  assert.equal(score.itemCount, 20);
  assert.equal(score.tokensUsed, example.tokens * 20);
}

test("five decision examples stay fixed through equal-size context substitutions", async (t) => {
  for (const example of EXAMPLES) {
    await t.test(example.name, () => {
      const tools = loadedTools(20, example.tokens);
      const input = { items: tools, ...example.context };
      assertExample(input, example);

      // A skill that remains in context after unload still contributes equally.
      for (let index = 0; index < tools.length; index += 1) {
        tools[index] = {
          kind: "skill",
          tokens: example.tokens,
          loaded: false,
          inContext: true,
        };
        assertExample(input, example);
      }

      // Replace each retained skill with an unseen definition, then add its
      // newly visible, equal-size replacement. The paired result stays fixed.
      const paired = tools.map((skill) => ({ ...skill }));
      for (let index = 0; index < 20; index += 1) {
        paired[index] = {
          kind: "tool",
          tokens: example.tokens,
          loaded: true,
          definitionInContext: false,
        };
        const duringGap = calculateLoadScore({ ...input, items: paired });
        assert.equal(duringGap.itemCount, 19);
        assert.equal(duringGap.tokensUsed, example.tokens * 19);
        paired.push({ kind: "tool", tokens: example.tokens, loaded: true });
        assertExample({ ...input, items: paired }, example);
      }

      const absentReplacement = paired.filter((_, index) => index !== 20);
      const absentScore = calculateLoadScore({
        ...input,
        items: absentReplacement,
      });
      assert.equal(absentScore.itemCount, 19);
      assert.equal(absentScore.tokensUsed, example.tokens * 19);

      const smaller = [...paired];
      smaller[39] = {
        kind: "tool",
        tokens: example.tokens - 1,
        loaded: true,
      };
      const smallerScore = calculateLoadScore({ ...input, items: smaller });
      assert.equal(smallerScore.itemCount, 20);
      assert.equal(smallerScore.tokensUsed, example.tokens * 20 - 1);
      assert.ok(smallerScore.rawScore < example.expectedRaw);
    });
  }
});

test("custom multiplier uses half-up display rounding", () => {
  const score = calculateLoadScore({
    items: [{ kind: "tool", tokens: 1, loaded: true }],
    totalContext: 100,
    multiplier: 1.1,
  });
  assert.equal(score.rawScore, 1.05);
  assert.equal(score.display, "1.1");
});

test("unknown capacity and an empty inventory are handled", () => {
  assert.deepEqual(calculateLoadScore({ items: loadedTools(1, 300) }), {
    itemCount: 1,
    tokensUsed: 300,
    contextCapacity: null,
    percentUsed: null,
    rawScore: null,
    display: "unknown",
    level: null,
  });
  assert.equal(
    calculateLoadScore({ items: [], totalContext: 10_000 }).itemCount,
    0,
  );
  assert.equal(
    calculateLoadScore({ items: [], totalContext: 10_000 }).rawScore,
    0,
  );
  assert.equal(calculateLoadScore({ items: [] }).display, "unknown");
});
