import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";

const tools = (count, tokensEach) =>
  Array.from({ length: count }, () => ({
    kind: "tool",
    tokens: tokensEach,
    loaded: true,
  }));

test("scores context source switches with resident and retained items", () => {
  const examples = [
    [tools(20, 900), { totalContext: 1_000_000 }, 14.5, "14.5"],
    [tools(20, 300), { totalContext: 200_000 }, 17.5, "17.5"],
    [tools(20, 900), { totalContext: 200_000 }, 32.5, "32.5"],
    [tools(20, 300), { freeContext: 32_000 }, 56.875, "56.9"],
    [tools(20, 900), { freeContext: 60_000 }, 85, "85"],
  ];

  for (const [items, context, rawScore, display] of examples) {
    const result = calculateLoadScore({ items, ...context });
    assert.equal(result.rawScore, rawScore);
    assert.equal(result.display, display);
  }

  const items = [
    ...tools(20, 300),
    { kind: "skill", tokens: 200, loaded: true, resident: true },
    { kind: "tool", tokens: 100, loaded: false, inContext: true },
  ];

  const totalOnly = calculateLoadScore({ items, totalContext: 200_000 });
  assert.equal(totalOnly.itemCount, 22);
  assert.equal(totalOnly.tokensUsed, 6_300);
  assert.equal(totalOnly.contextCapacity, 200_000);
  assert.equal(totalOnly.rawScore, 18.875);
  assert.equal(totalOnly.display, "18.9");

  const both = calculateLoadScore({
    items,
    totalContext: 200_000,
    freeContext: 32_000,
  });
  assert.equal(both.itemCount, 22);
  assert.equal(both.tokensUsed, 6_300);
  assert.equal(both.contextCapacity, 32_200);
  assert.ok(
    Math.abs(both.rawScore - (22 + 5 * (6_300 / 32_200) * 100) / 2) < 1e-12,
  );

  const grownItems = [
    ...tools(20, 300),
    { kind: "skill", tokens: 400, loaded: true, resident: true },
    { kind: "tool", tokens: 100, loaded: false, inContext: true },
  ];
  const freeOnly = calculateLoadScore({
    items: grownItems,
    freeContext: 32_000,
  });
  assert.equal(freeOnly.itemCount, 22);
  assert.equal(freeOnly.tokensUsed, 6_500);
  assert.equal(freeOnly.contextCapacity, 32_400);
  assert.ok(
    Math.abs(freeOnly.rawScore - (22 + 5 * (6_500 / 32_400) * 100) / 2) < 1e-12,
  );

  const neither = calculateLoadScore({ items: grownItems });
  assert.equal(neither.itemCount, 22);
  assert.equal(neither.tokensUsed, 6_500);
  assert.equal(neither.contextCapacity, null);
  assert.equal(neither.display, "unknown");

  const returnedToTotal = calculateLoadScore({
    items: grownItems,
    totalContext: 200_000,
  });
  assert.equal(returnedToTotal.contextCapacity, 200_000);
  assert.ok(
    Math.abs(
      returnedToTotal.rawScore - (22 + 5 * (6_500 / 200_000) * 100) / 2,
    ) < 1e-12,
  );

  const boundaryItems = [
    {
      kind: "skill",
      tokens: 978,
      loaded: true,
      resident: true,
      residentTokens: 1_000,
    },
  ];
  const boundary = calculateLoadScore({
    items: boundaryItems,
    totalContext: 10_100,
    freeContext: 9_000,
  });
  assert.equal(boundary.contextCapacity, 10_000);
  assert.equal(boundary.rawScore, 24.95);
  assert.equal(boundary.display, "25");
  assert.equal(boundary.level, "warning");

  const wrongTotalMeasurement = calculateLoadScore({
    items: boundaryItems,
    totalContext: 10_100,
  });
  assert.equal(wrongTotalMeasurement.contextCapacity, 10_100);
  assert.equal(wrongTotalMeasurement.display, "24.7");
  assert.equal(wrongTotalMeasurement.level, "good");

  const zeroFreeWins = calculateLoadScore({
    items: grownItems,
    totalContext: 200_000,
    freeContext: 0,
  });
  assert.equal(zeroFreeWins.contextCapacity, 400);
});
