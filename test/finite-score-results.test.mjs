import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";

const loadedTools = (count, tokensEach) =>
  Array.from({ length: count }, () => ({
    kind: "tool",
    tokens: tokensEach,
    loaded: true,
  }));

test("retains the five example displays, raw scores, and half-up levels", () => {
  const cases = [
    [loadedTools(20, 900), { totalContext: 1_000_000 }, 14.5, "14.5", "good"],
    [loadedTools(20, 300), { totalContext: 200_000 }, 17.5, "17.5", "good"],
    [loadedTools(20, 900), { totalContext: 200_000 }, 32.5, "32.5", "warning"],
    [
      loadedTools(20, 300),
      { freeContext: 32_000 },
      56.875,
      "56.9",
      "slow-down",
    ],
    [loadedTools(20, 900), { freeContext: 60_000 }, 85, "85", "strong-warning"],
  ];

  for (const [items, context, rawScore, display, level] of cases) {
    const result = calculateLoadScore({ items, ...context });
    assert.equal(result.rawScore, rawScore);
    assert.equal(result.display, display);
    assert.equal(result.level, level);
  }
});

test("keeps half-up rounding and level thresholds aligned with exact tenths", () => {
  const atThreshold = (targetScore) =>
    calculateLoadScore({
      items: loadedTools(1, 12_400),
      totalContext: 100_000,
      multiplier: (targetScore * 2 - 1) / 12.4,
    });

  const roundedUp = atThreshold(24.96);
  assert.equal(roundedUp.display, "25");
  assert.equal(roundedUp.level, "warning");

  const justBelow = calculateLoadScore({
    items: loadedTools(1, 100),
    totalContext: 1_000,
    multiplier: 4.889999999999999,
  });
  assert.equal(justBelow.display, "24.9");
  assert.equal(justBelow.level, "good");

  assert.equal(atThreshold(50).level, "slow-down");
  assert.equal(atThreshold(75).level, "strong-warning");

  const tie = calculateLoadScore({
    items: loadedTools(1, 100),
    totalContext: 100,
    multiplier: 0.005,
  });
  assert.equal(tie.rawScore, 0.75);
  assert.equal(tie.display, "0.8");
  assert.equal(tie.level, "good");
});

test("handles large equal token and window values without overflow", () => {
  const max = Number.MAX_VALUE;
  const maxEqual = calculateLoadScore({
    items: [{ kind: "tool", tokens: max, loaded: true }],
    totalContext: max,
  });
  assert.equal(maxEqual.tokensUsed, max);
  assert.equal(maxEqual.contextCapacity, max);
  assert.equal(maxEqual.percentUsed, 100);
  assert.equal(maxEqual.rawScore, 250.5);
  assert.equal(maxEqual.display, "250.5");
  assert.equal(maxEqual.level, "strong-warning");

  const splitEqual = calculateLoadScore({
    items: [
      { kind: "tool", tokens: 0.5e308, loaded: true },
      { kind: "skill", tokens: 0.5e308, loaded: true },
    ],
    totalContext: 1e308,
  });
  assert.equal(splitEqual.tokensUsed, 1e308);
  assert.equal(splitEqual.contextCapacity, 1e308);
  assert.equal(splitEqual.percentUsed, 100);
  assert.equal(splitEqual.rawScore, 251);
  assert.equal(splitEqual.display, "251");
  assert.equal(splitEqual.level, "strong-warning");
});

test("avoids intermediate overflow when rawScore is representable", () => {
  const tinyCap = calculateLoadScore({
    items: [{ kind: "tool", tokens: 1, loaded: true }],
    totalContext: 1e-306,
    multiplier: 2,
  });
  assert.equal(tinyCap.percentUsed, 1e308);
  assert.equal(tinyCap.rawScore, 1e308);
  assert.equal(Number.isFinite(tinyCap.rawScore), true);
  assert.equal(tinyCap.display, `1${"0".repeat(308)}.5`);
  assert.equal(tinyCap.level, "strong-warning");

  const smallMultiplier = calculateLoadScore({
    items: [{ kind: "tool", tokens: 1, loaded: true }],
    totalContext: 1e-306,
    multiplier: 0.005,
  });
  assert.equal(smallMultiplier.percentUsed, 1e308);
  assert.equal(smallMultiplier.rawScore, 2.5e305);
  assert.equal(smallMultiplier.level, "strong-warning");

  const largeMultiplier = calculateLoadScore({
    items: [{ kind: "tool", tokens: 100, loaded: true }],
    totalContext: 100,
    multiplier: 2e306,
  });
  assert.equal(largeMultiplier.percentUsed, 100);
  assert.equal(largeMultiplier.rawScore, 1e308);
  assert.equal(Number.isFinite(largeMultiplier.rawScore), true);
  assert.equal(largeMultiplier.display, `1${"0".repeat(308)}.5`);
  assert.equal(largeMultiplier.level, "strong-warning");

  const zeroMultiplier = calculateLoadScore({
    items: [{ kind: "tool", tokens: 1, loaded: true }],
    totalContext: 1e-306,
    multiplier: 0,
  });
  assert.equal(zeroMultiplier.percentUsed, 1e308);
  assert.equal(zeroMultiplier.rawScore, 0.5);
  assert.equal(zeroMultiplier.display, "0.5");
  assert.equal(zeroMultiplier.level, "good");
});

test("rejects unrepresentable percentUsed and rawScore explicitly", () => {
  assert.throws(
    () =>
      calculateLoadScore({
        items: [{ kind: "tool", tokens: 1, loaded: true }],
        totalContext: 1e-308,
        multiplier: 0.001,
      }),
    RangeError,
  );

  assert.throws(
    () =>
      calculateLoadScore({
        items: [{ kind: "tool", tokens: 1, loaded: true }],
        totalContext: 1e-306,
        multiplier: 10,
      }),
    RangeError,
  );

  assert.throws(
    () =>
      calculateLoadScore({
        items: [{ kind: "tool", tokens: Number.MAX_VALUE, loaded: true }],
        totalContext: Number.MIN_VALUE,
        multiplier: 1,
      }),
    RangeError,
  );
});

test("rejects overflowing token and resident sums explicitly", () => {
  assert.throws(
    () =>
      calculateLoadScore({
        items: [
          { kind: "tool", tokens: 1e308, loaded: true },
          { kind: "tool", tokens: 1e308, loaded: true },
        ],
        totalContext: Number.MAX_VALUE,
      }),
    RangeError,
  );

  assert.throws(
    () =>
      calculateLoadScore({
        items: [
          { kind: "tool", tokens: 1e308, loaded: true },
          { kind: "tool", tokens: 1e308, loaded: true },
        ],
      }),
    RangeError,
  );

  assert.throws(
    () =>
      calculateLoadScore({
        items: [
          { kind: "tool", tokens: 1e308, loaded: true, resident: true },
          { kind: "tool", tokens: 1e308, loaded: true, resident: true },
        ],
        freeContext: 0,
      }),
    RangeError,
  );

  assert.throws(
    () =>
      calculateLoadScore({
        items: [
          {
            kind: "tool",
            tokens: 0,
            loaded: true,
            resident: true,
            residentTokens: 1e308,
          },
        ],
        freeContext: 1e308,
      }),
    RangeError,
  );

  assert.throws(
    () =>
      calculateLoadScore({
        items: [],
        freeContext: 1e308,
        residentTokens: 1e308,
        residentCount: 1,
      }),
    RangeError,
  );
});

test("keeps free space plus measured residents consistent at extreme values", () => {
  const representable = calculateLoadScore({
    items: [
      {
        kind: "tool",
        tokens: 1e308,
        loaded: true,
        resident: true,
        residentTokens: 0.5e308,
      },
    ],
    freeContext: 1e308,
  });
  assert.equal(representable.tokensUsed, 1e308);
  assert.equal(representable.contextCapacity, 1.5e308);
  assert.equal(representable.display, "167.2");
  assert.equal(representable.level, "strong-warning");
  assert.equal(Number.isFinite(representable.percentUsed), true);
  assert.equal(Number.isFinite(representable.rawScore), true);

  const unlisted = calculateLoadScore({
    items: [{ kind: "skill", tokens: 0.5e308, loaded: true }],
    freeContext: 1e308,
    residentTokens: 0.5e308,
    residentCount: 1,
  });
  assert.equal(unlisted.itemCount, 2);
  assert.equal(unlisted.tokensUsed, 1e308);
  assert.equal(unlisted.contextCapacity, 1.5e308);
  assert.equal(unlisted.display, "167.7");
  assert.equal(unlisted.level, "strong-warning");
});

test("handles exact decimal sums and subnormal values without mutating input", () => {
  const items = [
    { kind: "skill", tokens: 0.1, loaded: true },
    { kind: "skill", tokens: 0.2, loaded: true },
  ];
  const snapshot = structuredClone(items);
  const decimal = calculateLoadScore({
    items,
    totalContext: 10,
    multiplier: 0.1,
  });
  assert.deepEqual(items, snapshot);
  assert.equal(decimal.tokensUsed, 0.3);
  assert.equal(decimal.percentUsed, 3);
  assert.equal(decimal.rawScore, 1.15);
  assert.equal(decimal.display, "1.2");

  const subnormal = calculateLoadScore({
    items: [{ kind: "tool", tokens: Number.MIN_VALUE, loaded: true }],
    totalContext: Number.MIN_VALUE,
    multiplier: 5,
  });
  assert.equal(subnormal.tokensUsed, Number.MIN_VALUE);
  assert.equal(subnormal.contextCapacity, Number.MIN_VALUE);
  assert.equal(subnormal.percentUsed, 100);
  assert.equal(subnormal.rawScore, 250.5);
  assert.equal(subnormal.display, "250.5");
});
