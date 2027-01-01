import test from "node:test";
import assert from "node:assert/strict";
import {
  calculateLoadScore,
  calculateResidentTokenTotal,
  exactLoadScoreRaw,
} from "../packages/core/src/load-score.ts";

const loadedTools = (count, tokensEach) =>
  Array.from({ length: count }, () => ({
    kind: "tool",
    tokens: tokensEach,
    loaded: true,
  }));

function assertExactEqual(actual, expectedNum, expectedDen) {
  assert.ok(actual !== null, "expected an exact fraction, got null");
  assert.equal(
    actual.numerator * expectedDen,
    expectedNum * actual.denominator,
  );
}

function makeTrackedItems(items) {
  const counts = {
    iteratorCalls: 0,
    itemVisits: 0,
    tokenReads: 0,
    residentTokenReads: 0,
  };
  const tracked = items.map((item) => {
    const raw = { ...item };
    return new Proxy(raw, {
      get(target, prop, receiver) {
        if (prop === "tokens") counts.tokenReads += 1;
        if (prop === "residentTokens") counts.residentTokenReads += 1;
        return Reflect.get(target, prop, receiver);
      },
    });
  });
  const list = {
    length: tracked.length,
    [Symbol.iterator]() {
      counts.iteratorCalls += 1;
      let index = 0;
      return {
        next() {
          if (index >= tracked.length) {
            return { value: undefined, done: true };
          }
          counts.itemVisits += 1;
          return { value: tracked[index++], done: false };
        },
      };
    },
  };
  return { list, counts };
}

test("matches all five documented examples across raw score, exact fraction, display, and level", () => {
  const cases = [
    {
      items: loadedTools(20, 900),
      context: { totalContext: 1_000_000 },
      rawScore: 14.5,
      exact: [29n, 2n],
      display: "14.5",
      level: "good",
      capacity: 1_000_000,
    },
    {
      items: loadedTools(20, 300),
      context: { totalContext: 200_000 },
      rawScore: 17.5,
      exact: [35n, 2n],
      display: "17.5",
      level: "good",
      capacity: 200_000,
    },
    {
      items: loadedTools(20, 900),
      context: { totalContext: 200_000 },
      rawScore: 32.5,
      exact: [65n, 2n],
      display: "32.5",
      level: "warning",
      capacity: 200_000,
    },
    {
      items: loadedTools(20, 300),
      context: { freeContext: 32_000 },
      rawScore: 56.875,
      exact: [455n, 8n],
      display: "56.9",
      level: "slow-down",
      capacity: 32_000,
    },
    {
      items: loadedTools(20, 900),
      context: { freeContext: 60_000 },
      rawScore: 85,
      exact: [85n, 1n],
      display: "85",
      level: "strong-warning",
      capacity: 60_000,
    },
  ];

  for (const entry of cases) {
    const input = { items: entry.items, ...entry.context };
    const result = calculateLoadScore(input);
    const exact = exactLoadScoreRaw(input);

    assert.equal(result.contextCapacity, entry.capacity);
    assert.equal(result.rawScore, entry.rawScore);
    assert.equal(result.display, entry.display);
    assert.equal(result.level, entry.level);
    assert.equal(calculateResidentTokenTotal(input), 0);
    assertExactEqual(exact, entry.exact[0], entry.exact[1]);
  }
});

test("rounds half-up ties exactly and chooses level from the displayed score", () => {
  const tieCases = [
    // (1 + 0.005 * 100) / 2 = 0.75 -> "0.8" (good)
    {
      input: {
        items: loadedTools(1, 100),
        totalContext: 100,
        multiplier: 0.005,
      },
      exact: [3n, 4n],
      display: "0.8",
      level: "good",
    },
    // (1 + 4.89 * 10) / 2 = 24.95 -> "25" (warning)
    {
      input: {
        items: loadedTools(1, 100),
        totalContext: 1_000,
        multiplier: 4.89,
      },
      exact: [499n, 20n],
      display: "25",
      level: "warning",
    },
    // (1 + 4.889 * 10) / 2 = 24.945 -> "24.9" (good)
    {
      input: {
        items: loadedTools(1, 100),
        totalContext: 1_000,
        multiplier: 4.889,
      },
      exact: [4989n, 200n],
      display: "24.9",
      level: "good",
    },
    // (1 + 9.89 * 10) / 2 = 49.95 -> "50" (slow-down)
    {
      input: {
        items: loadedTools(1, 100),
        totalContext: 1_000,
        multiplier: 9.89,
      },
      exact: [999n, 20n],
      display: "50",
      level: "slow-down",
    },
    // (1 + 14.89 * 10) / 2 = 74.95 -> "75" (strong-warning)
    {
      input: {
        items: loadedTools(1, 100),
        totalContext: 1_000,
        multiplier: 14.89,
      },
      exact: [1499n, 20n],
      display: "75",
      level: "strong-warning",
    },
    // Exact decimal addition (0.1 + 0.2) / 10 * 100 * 0.1 = 0.3; (2 + 0.3) / 2 = 1.15 -> "1.2"
    {
      input: {
        items: [
          { kind: "skill", tokens: 0.1, loaded: true },
          { kind: "skill", tokens: 0.2, loaded: true },
        ],
        totalContext: 1e1,
        multiplier: 1e-1,
      },
      exact: [23n, 20n],
      display: "1.2",
      level: "good",
    },
  ];

  for (const { input, exact, display, level } of tieCases) {
    assertExactEqual(exactLoadScoreRaw(input), exact[0], exact[1]);
    const score = calculateLoadScore(input);
    assert.equal(score.display, display);
    assert.equal(score.level, level);
  }
});

test("keeps totalContext and freeContext plus measured resident space distinct", () => {
  const items = [
    { kind: "skill", tokens: 1_000, loaded: true, resident: true },
    { kind: "tool", tokens: 2_000, loaded: true, resident: false },
  ];
  const initial = calculateLoadScore({ items, totalContext: 100_000 });
  const later = calculateLoadScore({
    items,
    totalContext: 100_000,
    freeContext: 49_000,
  });

  assert.equal(initial.contextCapacity, 100_000);
  assert.equal(later.contextCapacity, 50_000);
  assert.equal(calculateResidentTokenTotal({ items }), 1_000);
  assert.equal(initial.tokensUsed, 3_000);
  assert.equal(later.tokensUsed, 3_000);
  assertExactEqual(
    exactLoadScoreRaw({ items, totalContext: 100_000 }),
    17n,
    2n,
  );
  assertExactEqual(
    exactLoadScoreRaw({ items, totalContext: 100_000, freeContext: 49_000 }),
    16n,
    1n,
  );
});

test("handles retained text, invisible code-mode definitions, and changing resident sizes", () => {
  const items = [
    // Unloaded skill whose text is still retained in context
    { kind: "skill", tokens: 400, loaded: false, inContext: true },
    // Unloaded tool fully removed
    { kind: "tool", tokens: 900, loaded: false },
    // Explicitly absent even though marked loaded/resident
    {
      kind: "tool",
      tokens: 700,
      loaded: true,
      resident: true,
      inContext: false,
    },
    // Invisible code-mode tool without resident snapshot: excluded from both totals
    {
      kind: "tool",
      tokens: 800,
      loaded: true,
      resident: true,
      definitionInContext: false,
    },
    // Invisible code-mode tool with explicit residentTokens snapshot: only capacity includes it
    {
      kind: "tool",
      tokens: 600,
      loaded: true,
      resident: true,
      definitionInContext: false,
      residentTokens: 250,
    },
    // Resident tool whose current size changed after freeContext was measured
    {
      kind: "tool",
      tokens: 1_500,
      loaded: true,
      resident: true,
      residentTokens: 750,
    },
    // Unloaded resident skill with its measured size unchanged
    { kind: "skill", tokens: 300, loaded: false, resident: true },
  ];

  const input = { items, freeContext: 8_700 };
  // Present: retained skill (400) + resized tool (1500) + resident skill (300) = 3 items, 2200 tokens
  // Resident: absent explicit (700? no, residentTokens undefined & present false -> 0)
  //           + invisible w/ snapshot (250) + resized tool (750) + resident skill (300) = 1300 tokens
  const resident = calculateResidentTokenTotal(input);
  assert.equal(resident, 1_300);

  const score = calculateLoadScore(input);
  assert.equal(score.itemCount, 3);
  assert.equal(score.tokensUsed, 2_200);
  assert.equal(score.contextCapacity, 10_000);
  assert.equal(score.percentUsed, 22);
  // (3 + 5 * 22) / 2 = 56.5
  assert.equal(score.rawScore, 56.5);
  assert.equal(score.display, "56.5");
  assert.equal(score.level, "slow-down");
  assertExactEqual(exactLoadScoreRaw(input), 113n, 2n);
});

test("handles zero space, unknown capacity, and optional item count adjustment", () => {
  const zeroFree = calculateLoadScore({
    items: loadedTools(2, 500),
    totalContext: 100_000,
    freeContext: 0,
  });
  assert.equal(zeroFree.contextCapacity, 0);
  assert.equal(zeroFree.percentUsed, null);
  assert.equal(zeroFree.rawScore, null);
  assert.equal(zeroFree.display, "unknown");
  assert.equal(zeroFree.level, null);
  assert.equal(
    exactLoadScoreRaw({
      items: loadedTools(2, 500),
      totalContext: 100_000,
      freeContext: 0,
    }),
    null,
  );

  const zeroTotal = calculateLoadScore({
    items: loadedTools(1, 100),
    totalContext: 0,
  });
  assert.equal(zeroTotal.contextCapacity, 0);
  assert.equal(zeroTotal.display, "unknown");
  assert.equal(zeroTotal.level, null);
  assert.equal(
    exactLoadScoreRaw({ items: loadedTools(1, 100), totalContext: 0 }),
    null,
  );

  const unknown = calculateLoadScore({ items: loadedTools(1, 100) });
  assert.equal(unknown.contextCapacity, null);
  assert.equal(unknown.percentUsed, null);
  assert.equal(unknown.rawScore, null);
  assert.equal(unknown.display, "unknown");
  assert.equal(unknown.level, null);
  assert.equal(exactLoadScoreRaw({ items: loadedTools(1, 100) }), null);

  const adjusted = calculateLoadScore(
    { items: loadedTools(20, 900), totalContext: 200_000 },
    -1,
  );
  // (19 + 5 * 9) / 2 = 32
  assert.equal(adjusted.itemCount, 19);
  assert.equal(adjusted.tokensUsed, 18_000);
  assert.equal(adjusted.rawScore, 32);
  assert.equal(adjusted.display, "32");
  assert.equal(adjusted.level, "warning");

  assert.throws(
    () => calculateLoadScore({ items: [], totalContext: 10_000 }, -1),
    RangeError,
  );
});

test("measures unlisted resident items and validates public contracts identically", () => {
  const listed = [
    { kind: "skill", tokens: 120.5, loaded: false, resident: true },
    { kind: "tool", tokens: 79.5, loaded: false, resident: true },
  ];
  const unlisted = {
    items: [],
    freeContext: 800,
    residentTokens: 200,
    residentCount: 2,
  };
  assert.deepEqual(
    calculateLoadScore(unlisted),
    calculateLoadScore({ items: listed, freeContext: 800 }),
  );
  const unlistedExact = exactLoadScoreRaw(unlisted);
  const listedExact = exactLoadScoreRaw({ items: listed, freeContext: 800 });
  assert.ok(unlistedExact !== null && listedExact !== null);
  assertExactEqual(
    unlistedExact,
    listedExact.numerator,
    listedExact.denominator,
  );
  assert.equal(
    calculateResidentTokenTotal(unlisted),
    calculateResidentTokenTotal({ items: listed, freeContext: 800 }),
  );

  for (const bad of [
    { residentTokens: 10 },
    { residentCount: 1 },
    { residentTokens: 10, residentCount: 0 },
    { residentTokens: -1, residentCount: 1 },
    { residentTokens: 1, residentCount: -1 },
    { residentTokens: 1, residentCount: 1.5 },
  ]) {
    assert.throws(() => calculateLoadScore({ items: [], ...bad }), RangeError);
    assert.throws(() => exactLoadScoreRaw({ items: [], ...bad }), RangeError);
    assert.throws(
      () => calculateResidentTokenTotal({ items: [], ...bad }),
      RangeError,
    );
  }
});

test("walks a long mixed item list only once for each public entry point", () => {
  const count = 2_000;
  const items = Array.from({ length: count }, (_, i) => {
    switch (i % 6) {
      case 0:
        return { kind: "tool", tokens: 120 + (i % 7), loaded: true };
      case 1:
        return {
          kind: "tool",
          tokens: 300,
          loaded: true,
          definitionInContext: false,
          resident: true,
        };
      case 2:
        return {
          kind: "skill",
          tokens: 80,
          loaded: false,
          inContext: true,
        };
      case 3:
        return {
          kind: "tool",
          tokens: 250,
          loaded: true,
          resident: true,
          residentTokens: 175,
        };
      case 4:
        return {
          kind: "skill",
          tokens: 90,
          loaded: false,
          resident: true,
        };
      default:
        return {
          kind: "tool",
          tokens: 50,
          loaded: false,
          inContext: false,
        };
    }
  });

  const scoreTracked = makeTrackedItems(items);
  const score = calculateLoadScore({
    items: scoreTracked.list,
    freeContext: 250_000,
  });
  assert.equal(scoreTracked.counts.iteratorCalls, 1);
  assert.equal(scoreTracked.counts.itemVisits, count);
  assert.equal(scoreTracked.counts.tokenReads, count);

  const exactTracked = makeTrackedItems(items);
  const exact = exactLoadScoreRaw({
    items: exactTracked.list,
    freeContext: 250_000,
  });
  assert.equal(exactTracked.counts.iteratorCalls, 1);
  assert.equal(exactTracked.counts.itemVisits, count);
  assert.equal(exactTracked.counts.tokenReads, count);

  const residentTracked = makeTrackedItems(items);
  const resident = calculateResidentTokenTotal({
    items: residentTracked.list,
    freeContext: 250_000,
  });
  assert.equal(residentTracked.counts.iteratorCalls, 1);
  assert.equal(residentTracked.counts.itemVisits, count);
  assert.equal(residentTracked.counts.tokenReads, count);

  // Verify the single-pass results agree with the expected totals.
  assert.equal(score.contextCapacity, 250_000 + resident);
  assert.ok(exact !== null);
  const tenths =
    (20n * exact.numerator + exact.denominator) / (2n * exact.denominator);
  const fractional = tenths % 10n;
  assert.equal(
    score.display,
    `${tenths / 10n}${fractional ? `.${fractional}` : ""}`,
  );
});
