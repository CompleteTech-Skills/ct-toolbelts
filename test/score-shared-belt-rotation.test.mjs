import assert from "node:assert/strict";
import test from "node:test";
import { estimateItemSize } from "../packages/core/src/item-size.ts";
import { scoreSession } from "../packages/server/src/session-score-input.ts";
import { itemKey } from "../packages/server/src/unload-plan.ts";

const examples = [
  {
    name: "20 tools of 900 tokens in 1M context",
    tokens: 900,
    context: { totalContext: 1_000_000 },
    display: "14.5",
  },
  {
    name: "20 tools of 300 tokens in 200K context",
    tokens: 300,
    context: { totalContext: 200_000 },
    display: "17.5",
  },
  {
    name: "20 tools of 900 tokens in 200K context",
    tokens: 900,
    context: { totalContext: 200_000 },
    display: "32.5",
  },
  {
    name: "20 tools of 300 tokens in 32K context",
    tokens: 300,
    context: { totalContext: 32_000 },
    display: "56.9",
  },
  {
    name: "20 tools of 900 tokens with 60K free context",
    tokens: 900,
    context: { freeContext: 60_000 },
    display: "85",
  },
];

function makeTools(tokens) {
  const shown = "x".repeat(tokens * 4);
  assert.equal(estimateItemSize(shown), tokens);
  return Array.from({ length: 20 }, (_, index) => ({
    kind: "tool",
    server: "synthetic",
    name: `tool_${index + 1}`,
    shown,
  }));
}

function stateWithOwners(tools, owners) {
  const loads = Object.fromEntries(
    Object.entries(owners).map(([belt, indexes]) => [
      belt,
      indexes.map((index) => tools[index]),
    ]),
  );
  const inContext = Object.fromEntries(
    tools.map((tool) => [
      itemKey(tool),
      {
        kind: "tool",
        name: `${tool.server}/${tool.name}`,
        tokens: estimateItemSize(tool.shown),
      },
    ]),
  );
  return { loads, inContext };
}

const firstOwners = {
  beltA: [...Array(12).keys()],
  beltB: [...Array(12).keys()].map((i) => i + 8),
};
// Shared tools 8–11 move from belt A to belt C while the union remains the same.
const rotatedOwners = {
  beltA: [...Array(8).keys()],
  beltB: [...Array(8).keys()].map((i) => i + 12),
  beltC: [...Array(4).keys()].map((i) => i + 8),
};

test("scoreSession keeps the documented examples stable through shared belt owner rotation", async (t) => {
  for (const example of examples) {
    await t.test(example.name, () => {
      const tools = makeTools(example.tokens);
      const before = scoreSession(
        stateWithOwners(tools, firstOwners),
        example.context,
      );
      const after = scoreSession(
        stateWithOwners(tools, rotatedOwners),
        example.context,
      );

      for (const score of [before, after]) {
        assert.equal(score.itemCount, 20);
        assert.equal(score.tokensUsed, 20 * example.tokens);
        assert.equal(score.display, example.display);
      }
      assert.deepEqual(after, before);
    });
  }
});

test("last owner removal restores measured resident capacity once and respects hidden definitions", () => {
  const retained = {
    kind: "tool",
    server: "synthetic",
    name: "retained",
    shown: "r".repeat(400),
  };
  const cleared = {
    kind: "tool",
    server: "synthetic",
    name: "cleared",
    shown: "c".repeat(800),
  };
  const hidden = {
    kind: "tool",
    server: "synthetic",
    name: "hidden",
    shown: "h".repeat(1200),
  };
  const retainedKey = itemKey(retained);
  const clearedKey = itemKey(cleared);
  const hiddenKey = itemKey(hidden);
  const state = {
    loads: { beltC: [hidden] },
    inContext: {
      [retainedKey]: { kind: "tool", name: "synthetic/retained", tokens: 100 },
      [hiddenKey]: { kind: "tool", name: "synthetic/hidden", tokens: 300 },
    },
  };
  const score = scoreSession(state, {
    freeContext: 600,
    residentTokens: {
      [retainedKey]: 100,
      [clearedKey]: 200,
      [hiddenKey]: 300,
    },
    capacityOnlyResidents: [{ key: clearedKey, kind: "tool" }],
    definitionAbsentKeys: [hiddenKey],
  });

  assert.equal(score.itemCount, 1);
  assert.equal(score.tokensUsed, 100);
  assert.equal(score.contextCapacity, 1_200);
});

test("unknown capacity stays unknown and a removal crosses 25 by half-up display", () => {
  const removed = {
    kind: "tool",
    server: "synthetic",
    name: "removed",
    shown: "x".repeat(1956),
  };
  const retained = {
    kind: "tool",
    server: "synthetic",
    name: "retained",
    shown: "y".repeat(400),
  };
  const removedKey = itemKey(removed);
  const retainedKey = itemKey(retained);
  const beforeRemoval = scoreSession(
    {
      loads: { belt: [removed] },
      inContext: {
        [removedKey]: { kind: "tool", name: "synthetic/removed", tokens: 489 },
      },
    },
    { totalContext: 5_000 },
  );
  assert.equal(beforeRemoval.rawScore, 24.95);
  assert.equal(beforeRemoval.display, "25");
  assert.equal(beforeRemoval.level, "warning");

  const afterRemoval = scoreSession(
    {
      loads: {},
      inContext: {
        [retainedKey]: {
          kind: "tool",
          name: "synthetic/retained",
          tokens: 100,
        },
      },
    },
    { totalContext: 5_000 },
  );
  assert.equal(afterRemoval.itemCount, 1);
  assert.equal(afterRemoval.display, "5.5");
  assert.equal(afterRemoval.level, "good");

  const unknown = scoreSession(
    { loads: { belt: [retained] }, inContext: {} },
    {},
  );
  assert.equal(unknown.itemCount, 1);
  assert.equal(unknown.display, "unknown");
  assert.equal(unknown.level, null);
});
