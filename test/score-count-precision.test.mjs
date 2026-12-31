import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";

const loadedTools = (count, tokensEach) =>
  Array.from({ length: count }, () => ({
    kind: "tool",
    tokens: tokensEach,
    loaded: true,
  }));

test("rejects residentCount values that exceed MAX_SAFE_INTEGER", () => {
  for (const residentCount of [
    Number.MAX_SAFE_INTEGER + 1,
    Number.MAX_SAFE_INTEGER + 2,
    1e20,
  ]) {
    assert.throws(
      () =>
        calculateLoadScore({
          items: [],
          residentTokens: 0,
          residentCount,
          totalContext: 1000,
        }),
      RangeError,
    );
    assert.throws(
      () =>
        calculateLoadScore(
          {
            items: [],
            residentTokens: 0,
            residentCount,
            totalContext: 1000,
          },
          -1,
        ),
      RangeError,
    );
  }
});

test("rejects non-integer residentCount values consistently", () => {
  for (const residentCount of [0.5, -1, Infinity, NaN]) {
    assert.throws(
      () =>
        calculateLoadScore({
          items: [],
          residentTokens: 0,
          residentCount,
          totalContext: 1000,
        }),
      RangeError,
    );
  }
});

test("rejects combined counts above MAX_SAFE_INTEGER before precision is lost", () => {
  const countedRows = [
    { kind: "tool", tokens: 0, loaded: true },
    { kind: "skill", tokens: 0, loaded: true },
    { kind: "skill", tokens: 0, loaded: false, resident: true },
    { kind: "tool", tokens: 0, loaded: false, inContext: true },
  ];

  for (const row of countedRows) {
    assert.throws(
      () =>
        calculateLoadScore({
          items: [row],
          residentTokens: 0,
          residentCount: Number.MAX_SAFE_INTEGER,
          totalContext: 1000,
        }),
      RangeError,
    );
  }

  // Two counted items with MAX_SAFE_INTEGER and adjustment -1 exceed MAX_SAFE_INTEGER by 1.
  // Float addition saturates at 2^53 and would otherwise look safe after subtracting 1.
  assert.throws(
    () =>
      calculateLoadScore(
        {
          items: [
            { kind: "tool", tokens: 0, loaded: true },
            { kind: "skill", tokens: 0, loaded: true },
          ],
          residentTokens: 0,
          residentCount: Number.MAX_SAFE_INTEGER,
          totalContext: 1000,
        },
        -1,
      ),
    RangeError,
  );

  // Two counted items added to MAX_SAFE_INTEGER - 1 also exceed MAX_SAFE_INTEGER.
  assert.throws(
    () =>
      calculateLoadScore({
        items: [
          { kind: "tool", tokens: 0, loaded: true },
          { kind: "skill", tokens: 0, loaded: false, resident: true },
        ],
        residentTokens: 0,
        residentCount: Number.MAX_SAFE_INTEGER - 1,
        totalContext: 1000,
      }),
    RangeError,
  );

  // Unknown capacity must still reject unrepresentable combined counts.
  assert.throws(
    () =>
      calculateLoadScore({
        items: [{ kind: "tool", tokens: 0, loaded: true }],
        residentTokens: 0,
        residentCount: Number.MAX_SAFE_INTEGER,
      }),
    RangeError,
  );
});

test("rejects a count adjustment that would make the count negative", () => {
  assert.throws(
    () =>
      calculateLoadScore(
        {
          items: [],
          residentTokens: 0,
          residentCount: 0,
          totalContext: 1000,
        },
        -1,
      ),
    RangeError,
  );
});

test("allows MAX_SAFE_INTEGER with excluded rows, unseen tool definitions, retained skills, unknown capacity, and zero multiplier", () => {
  const excludedRows = [
    { kind: "skill", tokens: 100, loaded: false },
    { kind: "tool", tokens: 100, loaded: false, definitionInContext: true },
    { kind: "tool", tokens: 100, loaded: true, definitionInContext: false },
    {
      kind: "tool",
      tokens: 100,
      loaded: true,
      resident: true,
      definitionInContext: false,
    },
    { kind: "skill", tokens: 100, loaded: true, inContext: false },
  ];

  // Unknown capacity with excluded rows only.
  const unknown = calculateLoadScore({
    items: excludedRows,
    residentTokens: 0,
    residentCount: Number.MAX_SAFE_INTEGER,
  });
  assert.equal(unknown.itemCount, Number.MAX_SAFE_INTEGER);
  assert.equal(unknown.tokensUsed, 0);
  assert.equal(unknown.contextCapacity, null);
  assert.equal(unknown.percentUsed, null);
  assert.equal(unknown.rawScore, null);
  assert.equal(unknown.display, "unknown");
  assert.equal(unknown.level, null);

  // Known capacity with zero multiplier.
  const zeroMultiplier = calculateLoadScore({
    items: excludedRows,
    residentTokens: 50,
    residentCount: Number.MAX_SAFE_INTEGER,
    totalContext: 1000,
    multiplier: 0,
  });
  assert.equal(zeroMultiplier.itemCount, Number.MAX_SAFE_INTEGER);
  assert.equal(zeroMultiplier.tokensUsed, 50);
  assert.equal(zeroMultiplier.contextCapacity, 1000);
  assert.equal(zeroMultiplier.rawScore, 4503599627370495.5);
  assert.equal(zeroMultiplier.display, "4503599627370495.5");
  assert.equal(zeroMultiplier.level, "strong-warning");

  // MAX_SAFE_INTEGER - 1 plus one retained skill and excluded rows reaches MAX_SAFE_INTEGER.
  const retained = calculateLoadScore({
    items: [
      ...excludedRows,
      { kind: "skill", tokens: 25, loaded: false, resident: true },
    ],
    residentTokens: 75,
    residentCount: Number.MAX_SAFE_INTEGER - 1,
    freeContext: 900,
    multiplier: 0,
  });
  assert.equal(retained.itemCount, Number.MAX_SAFE_INTEGER);
  assert.equal(retained.tokensUsed, 100);
  assert.equal(retained.contextCapacity, 1000);
  assert.equal(retained.display, "4503599627370495.5");
  assert.equal(retained.level, "strong-warning");

  // MAX_SAFE_INTEGER plus one counted row with itemCountAdjustment -1 stays exact.
  const adjusted = calculateLoadScore(
    {
      items: [
        ...excludedRows,
        { kind: "skill", tokens: 25, loaded: false, resident: true },
      ],
      residentTokens: 75,
      residentCount: Number.MAX_SAFE_INTEGER,
      freeContext: 900,
      multiplier: 0,
    },
    -1,
  );
  assert.equal(adjusted.itemCount, Number.MAX_SAFE_INTEGER);
  assert.equal(adjusted.tokensUsed, 100);
  assert.equal(adjusted.contextCapacity, 1000);
  assert.equal(adjusted.display, "4503599627370495.5");
  assert.equal(adjusted.level, "strong-warning");
});

test("valid combined counts keep the same half-up display and level selection", () => {
  // Half-up tie at 1.25 -> "1.3" ("good")
  const tie = calculateLoadScore({
    items: [{ kind: "tool", tokens: 50, loaded: true }],
    residentTokens: 50,
    residentCount: 1,
    totalContext: 100,
    multiplier: 0.005,
  });
  assert.equal(tie.itemCount, 2);
  assert.equal(tie.rawScore, 1.25);
  assert.equal(tie.display, "1.3");
  assert.equal(tie.level, "good");

  // Boundary checks across all four levels using combined residentCount + rows.
  const at = (score) =>
    calculateLoadScore({
      items: [{ kind: "skill", tokens: 6_200, loaded: false, resident: true }],
      residentTokens: 6_200,
      residentCount: 1,
      totalContext: 100_000,
      multiplier: (score * 2 - 2) / 12.4,
    });

  const belowWarning = at(24.94);
  assert.equal(belowWarning.itemCount, 2);
  assert.equal(belowWarning.display, "24.9");
  assert.equal(belowWarning.level, "good");

  const roundedWarning = at(24.96);
  assert.equal(roundedWarning.display, "25");
  assert.equal(roundedWarning.level, "warning");

  const slowDown = at(50);
  assert.equal(slowDown.display, "50");
  assert.equal(slowDown.level, "slow-down");

  const strongWarning = at(75);
  assert.equal(strongWarning.display, "75");
  assert.equal(strongWarning.level, "strong-warning");
});

test("keeps the five documented examples unchanged", () => {
  const cases = [
    [loadedTools(20, 900), { totalContext: 1_000_000 }, 14.5, "14.5"],
    [loadedTools(20, 300), { totalContext: 200_000 }, 17.5, "17.5"],
    [loadedTools(20, 900), { totalContext: 200_000 }, 32.5, "32.5"],
    [loadedTools(20, 300), { freeContext: 32_000 }, 56.875, "56.9"],
    [loadedTools(20, 900), { freeContext: 60_000 }, 85, "85"],
  ];

  for (const [items, context, raw, display] of cases) {
    const result = calculateLoadScore({ items, ...context });
    assert.equal(result.rawScore, raw);
    assert.equal(result.display, display);
  }
});
