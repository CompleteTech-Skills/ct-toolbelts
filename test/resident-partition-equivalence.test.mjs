import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";

const EXAMPLES = [
  {
    name: "20 tools of 900 tokens in 1M total context",
    tokensEach: 900,
    capacity: 1_000_000,
    rawScore: 14.5,
    display: "14.5",
    level: "good",
  },
  {
    name: "20 tools of 300 tokens in 200K total context",
    tokensEach: 300,
    capacity: 200_000,
    rawScore: 17.5,
    display: "17.5",
    level: "good",
  },
  {
    name: "20 tools of 900 tokens in 200K total context",
    tokensEach: 900,
    capacity: 200_000,
    rawScore: 32.5,
    display: "32.5",
    level: "warning",
  },
  {
    name: "20 tools of 300 tokens in 32K total context",
    tokensEach: 300,
    capacity: 32_000,
    rawScore: 56.875,
    display: "56.9",
    level: "slow-down",
  },
  {
    name: "20 tools of 900 tokens with 60K free before loading",
    tokensEach: 900,
    capacity: 60_000,
    rawScore: 85,
    display: "85",
    level: "strong-warning",
    freeContext: true,
  },
];

function tool(name, tokens, extra = {}) {
  return { kind: "tool", name, tokens, ...extra };
}

test("five score examples are equivalent across mixed resident representations", async (t) => {
  for (const example of EXAMPLES) {
    await t.test(example.name, () => {
      const listedResidentCount = 4;
      const omittedResidentCount = 6;
      const residentTokens = omittedResidentCount * example.tokensEach;
      const measuredResidentTokens =
        (listedResidentCount + omittedResidentCount) * example.tokensEach;
      const items = [
        ...Array.from({ length: listedResidentCount }, (_, index) =>
          tool(`listed_resident_${index + 1}`, example.tokensEach, {
            loaded: false,
            resident: true,
            residentTokens: example.tokensEach,
          }),
        ),
        ...Array.from({ length: 10 }, (_, index) =>
          tool(`new_tool_${index + 1}`, example.tokensEach, { loaded: true }),
        ),
      ];
      const input = {
        items,
        residentTokens,
        residentCount: omittedResidentCount,
        ...(example.freeContext
          ? { freeContext: example.capacity - measuredResidentTokens }
          : { totalContext: example.capacity }),
      };
      const result = calculateLoadScore(input);

      assert.equal(result.itemCount, 20);
      assert.equal(result.contextCapacity, example.capacity);
      assert.equal(result.tokensUsed, 20 * example.tokensEach);
      assert.equal(
        result.percentUsed,
        ((20 * example.tokensEach) / example.capacity) * 100,
      );
      assert.equal(result.rawScore, example.rawScore);
      assert.equal(result.display, example.display);
      assert.equal(result.level, example.level);
    });
  }
});

test("retained skill uses measured size for capacity and half-up display", () => {
  const result = calculateLoadScore({
    items: [
      {
        kind: "skill",
        tokens: 15,
        loaded: false,
        resident: true,
        residentTokens: 5,
      },
      tool("unseen_tool", 700, {
        loaded: true,
        definitionInContext: false,
      }),
    ],
    freeContext: 995,
    multiplier: 1,
  });

  assert.equal(result.itemCount, 1);
  assert.equal(result.contextCapacity, 1_000);
  assert.equal(result.tokensUsed, 15);
  assert.equal(result.percentUsed, 1.5);
  assert.equal(result.rawScore, 1.25);
  assert.equal(result.display, "1.3");
  assert.equal(result.level, "good");
});
