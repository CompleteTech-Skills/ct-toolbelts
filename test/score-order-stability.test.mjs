import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";

function seededShuffle(items, seed) {
  const copy = items.slice();
  let state = seed >>> 0;
  const next = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state;
  };
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = next() % (i + 1);
    const tmp = copy[i];
    copy[i] = copy[j];
    copy[j] = tmp;
  }
  return copy;
}

function permutationsFor(items) {
  const byAsc = items.slice().sort((a, b) => a.tokens - b.tokens);
  const byDesc = items.slice().sort((a, b) => b.tokens - a.tokens);
  return [
    items.slice(),
    items.slice().reverse(),
    byAsc,
    byDesc,
    [...items.slice(3), ...items.slice(0, 3)],
    [...items.slice(6), ...items.slice(0, 6)],
    seededShuffle(items, 1),
    seededShuffle(items, 7),
    seededShuffle(items, 42),
    seededShuffle(items, 1337),
    seededShuffle(items, 99999),
  ];
}

test("reordering a mixed fractional load with expanded skills keeps every public field identical", () => {
  const items = [
    // Large resident tool and expanded skill with a smaller prior measurement.
    { kind: "tool", tokens: 12_500.3, loaded: true, resident: true },
    {
      kind: "skill",
      tokens: 8_400.7,
      loaded: true,
      resident: true,
      residentTokens: 1_200.1,
    },
    // Another expanded skill with a fractional prior measurement.
    {
      kind: "skill",
      tokens: 2_350.2,
      loaded: true,
      resident: true,
      residentTokens: 450.2,
    },
    // Small fractional estimates that trigger IEEE-754 order sensitivity.
    { kind: "skill", tokens: 0.1, loaded: true },
    { kind: "skill", tokens: 0.2, loaded: true },
    { kind: "tool", tokens: 0.3, loaded: true, resident: true },
    { kind: "tool", tokens: 0.1, loaded: true, resident: true },
    { kind: "tool", tokens: 0.2, loaded: true, resident: true },
    // Retained unloaded skill and code-mode tools.
    { kind: "skill", tokens: 19.7, loaded: false, inContext: true },
    { kind: "tool", tokens: 42.85, loaded: true, definitionInContext: true },
    { kind: "tool", tokens: 900.4, loaded: true, definitionInContext: false },
    {
      kind: "tool",
      tokens: 500.5,
      loaded: true,
      resident: true,
      residentTokens: 125.3,
      definitionInContext: false,
    },
    { kind: "skill", tokens: 0, loaded: true },
    { kind: "tool", tokens: 15.6, loaded: false },
  ];

  // Confirm the naive floating-point token sum actually differs across orders.
  const counted = items.filter(
    (item) =>
      item.inContext !== false &&
      (item.loaded || item.resident || item.inContext) &&
      !(item.kind === "tool" && item.definitionInContext === false),
  );
  const ascSum = counted
    .slice()
    .sort((a, b) => a.tokens - b.tokens)
    .reduce((sum, item) => sum + item.tokens, 0);
  const descSum = counted
    .slice()
    .sort((a, b) => b.tokens - a.tokens)
    .reduce((sum, item) => sum + item.tokens, 0);
  assert.notEqual(
    ascSum,
    descSum,
    "fixture should expose floating-point addition order sensitivity",
  );

  const freeContext = 45_000.3;
  const totalContext = 100_000.6;
  const baselineFree = calculateLoadScore({ items, freeContext });
  const baselineTotal = calculateLoadScore({ items, totalContext });
  const baselineUnlisted = calculateLoadScore({
    items,
    freeContext,
    residentTokens: 320.2,
    residentCount: 2,
  });

  const orderings = permutationsFor(items);
  for (let i = 0; i < orderings.length; i += 1) {
    assert.deepEqual(
      calculateLoadScore({ items: orderings[i], freeContext }),
      baselineFree,
      `freeContext permutation ${i}`,
    );
    assert.deepEqual(
      calculateLoadScore({ items: orderings[i], totalContext }),
      baselineTotal,
      `totalContext permutation ${i}`,
    );
    assert.deepEqual(
      calculateLoadScore({
        items: orderings[i],
        freeContext,
        residentTokens: 320.2,
        residentCount: 2,
      }),
      baselineUnlisted,
      `unlisted resident permutation ${i}`,
    );
  }
});

test("exact decimal totals match for mixed magnitudes and prior resident measurements", () => {
  const items = [
    { kind: "skill", tokens: 0.1, loaded: true, resident: true },
    { kind: "skill", tokens: 0.2, loaded: true, resident: true },
    {
      kind: "skill",
      tokens: 10_000.4,
      loaded: true,
      resident: true,
      residentTokens: 0.3,
    },
  ];
  const freeContext = 10_000.4;

  const forward = calculateLoadScore({ items, freeContext });
  const backward = calculateLoadScore({
    items: items.slice().reverse(),
    freeContext,
  });

  assert.deepEqual(forward, backward);
  assert.equal(forward.itemCount, 3);
  assert.equal(forward.tokensUsed, 10_000.7);
  assert.equal(forward.contextCapacity, 10_001);
});

test("five documented examples, half-up display, thresholds, and unknown capacity remain intact", () => {
  const tools = (count, tokens) =>
    Array.from({ length: count }, () => ({
      kind: "tool",
      tokens,
      loaded: true,
    }));

  const examples = [
    [tools(20, 900), { totalContext: 1_000_000 }, 14.5, "14.5", "good"],
    [tools(20, 300), { totalContext: 200_000 }, 17.5, "17.5", "good"],
    [tools(20, 900), { totalContext: 200_000 }, 32.5, "32.5", "warning"],
    [tools(20, 300), { freeContext: 32_000 }, 56.875, "56.9", "slow-down"],
    [tools(20, 900), { freeContext: 60_000 }, 85, "85", "strong-warning"],
  ];

  for (const [items, context, raw, display, level] of examples) {
    const result = calculateLoadScore({ items, ...context });
    assert.equal(result.rawScore, raw);
    assert.equal(result.display, display);
    assert.equal(result.level, level);
  }

  // Half-up tie at 0.75 displays as 0.8.
  const tie = calculateLoadScore({
    items: tools(1, 100),
    totalContext: 100,
    multiplier: 0.005,
  });
  assert.equal(tie.rawScore, 0.75);
  assert.equal(tie.display, "0.8");

  // Unknown capacity when neither context size is provided or capacity is 0.
  const missing = calculateLoadScore({ items: tools(1, 100) });
  assert.equal(missing.contextCapacity, null);
  assert.equal(missing.percentUsed, null);
  assert.equal(missing.rawScore, null);
  assert.equal(missing.display, "unknown");
  assert.equal(missing.level, null);

  const zero = calculateLoadScore({ items: tools(1, 100), freeContext: 0 });
  assert.equal(zero.contextCapacity, 0);
  assert.equal(zero.percentUsed, null);
  assert.equal(zero.rawScore, null);
  assert.equal(zero.display, "unknown");
  assert.equal(zero.level, null);
});
