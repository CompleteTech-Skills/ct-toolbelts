import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";

const tools = (count, tokensEach) =>
  Array.from({ length: count }, (_, index) => ({
    id: `tool-${index}`,
    kind: "tool",
    tokens: tokensEach,
    loaded: true,
  }));

const expectedRaw = (count, tokens, capacity) =>
  (count + 5 * (tokens / capacity) * 100) / 2;
const assertNear = (actual, expected) =>
  assert.ok(
    Math.abs(actual - expected) < 1e-12,
    `${actual} differs from ${expected}`,
  );

test("keeps five documented workloads consistent through stale measurement intervals", () => {
  const examples = [
    { items: tools(20, 900), capacity: 1_000_000, raw: 14.5, display: "14.5" },
    { items: tools(20, 300), capacity: 200_000, raw: 17.5, display: "17.5" },
    { items: tools(20, 900), capacity: 200_000, raw: 32.5, display: "32.5" },
    { items: tools(20, 300), capacity: 32_000, raw: 56.875, display: "56.9" },
    {
      items: tools(20, 900),
      capacity: 60_000,
      raw: 85,
      display: "85",
      later: true,
    },
  ];

  for (const example of examples) {
    const initial = calculateLoadScore({
      items: example.items,
      ...(example.later
        ? { freeContext: example.capacity }
        : { totalContext: example.capacity }),
    });
    assert.equal(initial.rawScore, example.raw);
    assert.equal(initial.display, example.display);

    // The next free-space observation is delayed. Keep its baseline and
    // measured resident sizes while the actual loaded set changes repeatedly.
    const baselineTokens = example.items.reduce(
      (sum, item) => sum + item.tokens,
      0,
    );
    const lastFreeReading = example.capacity - baselineTokens;
    const retained = example.items.map((item) => ({
      ...item,
      resident: true,
      residentTokens: item.tokens,
      inContext: true,
    }));
    const lateTool = {
      kind: "tool",
      tokens: 700,
      loaded: true,
      definitionInContext: false,
      resident: false,
      inContext: false,
    };
    const retainedSkill = {
      kind: "skill",
      tokens: 240,
      loaded: true,
      resident: false,
      inContext: true,
    };
    const expansion = {
      kind: "tool",
      tokens: 360,
      loaded: true,
      resident: false,
      inContext: true,
    };

    // Two expansions and a tool whose definition has not arrived yet.
    let current = [...retained, retainedSkill, lateTool, expansion];
    let expectedCount = example.items.length + 2;
    let expectedTokens =
      baselineTokens + retainedSkill.tokens + expansion.tokens;
    let result = calculateLoadScore({
      items: current,
      freeContext: lastFreeReading,
    });
    assert.equal(result.contextCapacity, example.capacity);
    assert.equal(result.itemCount, expectedCount);
    assert.equal(result.tokensUsed, expectedTokens);
    assertNear(
      result.rawScore,
      expectedRaw(expectedCount, expectedTokens, example.capacity),
    );
    assert.equal(
      lastFreeReading +
        retained.reduce((sum, item) => sum + item.residentTokens, 0),
      example.capacity,
    );

    // Remove a measured resident, grow the retained skill, then unload a new
    // tool while its text remains. The resident's current contribution is zero.
    const released = {
      ...retained[0],
      tokens: 0,
      loaded: false,
      inContext: false,
      residentTokens: retained[0].tokens,
    };
    const retainedSkillGrown = { ...retainedSkill, tokens: 400 };
    const newlyLoadedTool = {
      kind: "tool",
      tokens: 180,
      loaded: true,
      resident: false,
      inContext: true,
    };
    const unloadedExpansion = { ...expansion, loaded: false, inContext: true };
    current = [
      released,
      ...retained.slice(1),
      retainedSkillGrown,
      lateTool,
      unloadedExpansion,
      newlyLoadedTool,
    ];
    expectedCount = example.items.length - 1 + 2 + 1;
    expectedTokens =
      baselineTokens -
      retained[0].tokens +
      retainedSkillGrown.tokens +
      expansion.tokens +
      newlyLoadedTool.tokens;
    result = calculateLoadScore({
      items: current,
      freeContext: lastFreeReading,
    });
    assert.equal(result.contextCapacity, example.capacity);
    assert.equal(result.itemCount, expectedCount);
    assert.equal(result.tokensUsed, expectedTokens);
    assertNear(
      result.rawScore,
      expectedRaw(expectedCount, expectedTokens, example.capacity),
    );
    assert.equal(
      lastFreeReading +
        retained.reduce((sum, item) => sum + item.residentTokens, 0),
      example.capacity,
    );
    assert.equal(released.tokens, 0);
    assert.equal(released.residentTokens, retained[0].tokens);
    assert.equal(lateTool.definitionInContext, false);
    assert.equal(retainedSkillGrown.inContext, true);
  }
});

test("uses displayed half-up boundaries for levels and reports unknown capacity", () => {
  const at = (score) =>
    calculateLoadScore({
      items: [
        {
          kind: "tool",
          tokens: 12_400,
          loaded: true,
        },
      ],
      totalContext: 100_000,
      multiplier: (score * 2 - 1) / 12.4,
    });

  assert.equal(at(24.96).display, "25");
  assert.equal(at(24.96).level, "warning");
  assert.equal(at(49.96).display, "50");
  assert.equal(at(49.96).level, "slow-down");
  assert.equal(at(74.96).display, "75");
  assert.equal(at(74.96).level, "strong-warning");

  const unknown = calculateLoadScore({ items: tools(20, 900) });
  assert.equal(unknown.rawScore, null);
  assert.equal(unknown.display, "unknown");
  assert.equal(unknown.level, null);
});
