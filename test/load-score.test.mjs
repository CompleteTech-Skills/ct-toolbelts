import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";

const loadedTools = (count, tokensEach) =>
  Array.from({ length: count }, () => ({
    kind: "tool",
    tokens: tokensEach,
    loaded: true,
  }));

const loadedSkills = (tokensEach) => [
  {
    kind: "skill",
    tokens: tokensEach,
    loaded: true,
  },
];

test("matches the five examples, including free space later in a session", () => {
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

test("prefers free space over the total window later in a session", () => {
  const items = loadedTools(20, 900);
  const totalContext = 200_000;
  const later = calculateLoadScore({
    items,
    totalContext,
    freeContext: 60_000,
  });
  assert.equal(later.contextCapacity, 60_000);
  assert.equal(later.rawScore, 85);
  assert.equal(later.display, "85");
  assert.equal(later.level, "strong-warning");

  const full = calculateLoadScore({ items, totalContext, freeContext: 0 });
  assert.equal(full.contextCapacity, 0);
  assert.equal(full.display, "unknown");
});

test("counts only Toolbelts loaded skills and tools whose definitions are in context", () => {
  const result = calculateLoadScore({
    items: [
      ...loadedTools(2, 100),
      { kind: "tool", tokens: 500, loaded: true, definitionInContext: false },
      { kind: "tool", tokens: 500, loaded: false, definitionInContext: true },
      { kind: "skill", tokens: 100, loaded: false },
      ...loadedSkills(200),
    ],
    totalContext: 10_000,
  });
  assert.equal(result.itemCount, 3);
  assert.equal(result.tokensUsed, 400);
});

test("counts resident and new items and their tokens once", () => {
  const result = calculateLoadScore({
    items: [
      ...loadedTools(10, 800).map((item) => ({ ...item, resident: true })),
      ...loadedTools(20, 300),
    ],
    freeContext: 32_000,
  });
  assert.equal(result.itemCount, 30);
  assert.equal(result.tokensUsed, 14_000);
  assert.equal(result.contextCapacity, 40_000);
  assert.equal(result.percentUsed, 35);
  assert.equal(result.display, "102.5");

  const resident = calculateLoadScore({
    items: loadedTools(20, 900).map((item) => ({ ...item, resident: true })),
    totalContext: 200_000,
    freeContext: 42_000,
  });
  assert.equal(resident.itemCount, 20);
  assert.equal(resident.tokensUsed, 18_000);
  assert.equal(resident.contextCapacity, 60_000);
  assert.equal(resident.display, "85");
});

test("after unload, only the skill text still in context counts", () => {
  const [skill] = loadedSkills(200);
  const [tool] = loadedTools(1, 500);
  const before = calculateLoadScore({
    items: [skill, tool],
    totalContext: 10_000,
  });
  assert.equal(before.itemCount, 2);
  assert.equal(before.tokensUsed, 700);

  // The caller still supplies the resident skill, but the tool is gone.
  const after = calculateLoadScore({
    items: [
      { ...skill, resident: true },
      { ...tool, loaded: false },
    ],
    freeContext: 9_800,
  });
  assert.equal(after.itemCount, 1);
  assert.equal(after.tokensUsed, 200);
  assert.equal(after.contextCapacity, 10_000);
});

test("an unloaded resident skill keeps its count and tokens", () => {
  const result = calculateLoadScore({
    items: [{ kind: "skill", tokens: 200, loaded: false, resident: true }],
    freeContext: 9_800,
  });
  assert.equal(result.itemCount, 1);
  assert.equal(result.tokensUsed, 200);
  assert.equal(result.contextCapacity, 10_000);
});

test("unlisted resident items match listed items for both capacity modes", () => {
  const listed = [
    { kind: "skill", tokens: 120.1, loaded: false, resident: true },
    { kind: "tool", tokens: 79.9, loaded: false, resident: true },
  ];
  const listedFree = calculateLoadScore({ items: listed, freeContext: 800 });
  const unlistedFree = calculateLoadScore({
    items: [],
    freeContext: 800,
    residentTokens: 200,
    residentCount: 2,
  });
  assert.deepEqual(unlistedFree, listedFree);

  const listedTotal = calculateLoadScore({
    items: listed,
    totalContext: 1_000,
  });
  const unlistedTotal = calculateLoadScore({
    items: [],
    totalContext: 1_000,
    residentTokens: 200,
    residentCount: 2,
  });
  assert.deepEqual(unlistedTotal, listedTotal);
});

test("unlisted resident inputs must be paired and valid", () => {
  for (const input of [
    { residentTokens: 1 },
    { residentCount: 1 },
    { residentTokens: -1, residentCount: 1 },
    { residentTokens: Infinity, residentCount: 1 },
    { residentTokens: 1, residentCount: -1 },
    { residentTokens: 1, residentCount: Infinity },
    { residentTokens: 1, residentCount: 0.5 },
  ]) {
    assert.throws(
      () => calculateLoadScore({ items: [], ...input }),
      RangeError,
    );
  }
});

test("positive resident tokens require at least one resident item", () => {
  assert.throws(
    () =>
      calculateLoadScore({
        items: [],
        freeContext: 10_000,
        residentTokens: 10_000,
        residentCount: 0,
      }),
    /residentTokens must be zero when residentCount is zero/,
  );

  const zeroTokenItems = calculateLoadScore({
    items: [],
    totalContext: 10_000,
    residentTokens: 0,
    residentCount: 2,
  });
  assert.equal(zeroTokenItems.itemCount, 2);
  assert.equal(zeroTokenItems.tokensUsed, 0);
});

test("ordinary tools count without a marker; code-mode tools count when present", () => {
  const result = calculateLoadScore({
    items: [
      ...loadedTools(20, 900),
      {
        kind: "tool",
        tokens: 100,
        loaded: true,
        definitionInContext: false,
        resident: true,
      },
      { kind: "tool", tokens: 100, loaded: true, definitionInContext: true },
    ],
    totalContext: 200_000,
  });
  assert.equal(result.itemCount, 21);
  assert.equal(result.tokensUsed, 18_100);
  const ordinary = calculateLoadScore({
    items: loadedTools(20, 900),
    totalContext: 200_000,
  });
  assert.equal(ordinary.display, "32.5");
  assert.equal(ordinary.level, "warning");
  const deferred = calculateLoadScore({
    items: [
      {
        kind: "tool",
        tokens: 100,
        loaded: true,
        resident: true,
        definitionInContext: false,
      },
    ],
    freeContext: 1000,
  });
  assert.equal(deferred.contextCapacity, 1000);
  assert.equal(deferred.itemCount, 0);
});

test("supports a configurable multiplier", () => {
  const result = calculateLoadScore({
    items: loadedTools(20, 900),
    totalContext: 200_000,
    multiplier: 2,
  });
  assert.equal(result.rawScore, 19);
  assert.equal(result.display, "19");
});

test("handles zero items and a zero token load", () => {
  const result = calculateLoadScore({ items: [], totalContext: 100_000 });
  assert.equal(result.rawScore, 0);
  assert.equal(result.display, "0");
  assert.equal(result.level, "good");
});

test("returns an unknown score when context capacity is unavailable", () => {
  const result = calculateLoadScore({ items: loadedTools(1, 100) });
  assert.equal(result.rawScore, null);
  assert.equal(result.display, "unknown");
  assert.equal(result.level, null);
});

test("rounds half up once to tenths and drops trailing zeroes", () => {
  const tie = calculateLoadScore({
    items: loadedTools(1, 100),
    totalContext: 100,
    multiplier: 0.005,
  });
  assert.equal(tie.rawScore, 0.75);
  assert.equal(tie.display, "0.8");

  const trailingZero = calculateLoadScore({
    items: loadedTools(2, 0),
    totalContext: 1_000_000,
  });
  assert.equal(trailingZero.rawScore, 1);
  assert.equal(trailingZero.display, "1");
});

test("classifies by the displayed score at 25, 50 and 75", () => {
  const at = (score) =>
    calculateLoadScore({
      items: loadedTools(1, 12_400),
      totalContext: 100_000,
      multiplier: (score * 2 - 1) / 12.4,
    });

  assert.equal(at(24.96).display, "25");
  assert.equal(at(24.96).level, "warning");
  assert.equal(at(25).level, "warning");
  assert.equal(at(50).level, "slow-down");
  assert.equal(at(75).level, "strong-warning");
});

test("rounds decimal ties and values strictly below a threshold exactly", () => {
  const tie = calculateLoadScore({
    items: loadedTools(20, 2502),
    totalContext: 200_000,
  });
  assert.equal(tie.display, "72.6");
  const below = calculateLoadScore({
    items: loadedTools(1, 100),
    totalContext: 1000,
    multiplier: 4.889999999999999,
  });
  assert.equal(below.display, "24.9");
  assert.equal(below.level, "good");
});

test("uses exact decimal inputs including fractional tokens and exponent notation", () => {
  const result = calculateLoadScore({
    items: [
      { kind: "skill", tokens: 0.1, loaded: true },
      { kind: "skill", tokens: 0.2, loaded: true },
    ],
    totalContext: 1e1,
    multiplier: 1e-1,
  });
  assert.equal(result.display, "1.2");
});

test("uses a pre-change resident snapshot without double-counting items", () => {
  const score = calculateLoadScore({
    items: [
      {
        kind: "tool",
        tokens: 1.4,
        loaded: true,
        resident: true,
        residentTokens: 0.7,
      },
    ],
    freeContext: 4.9,
  });
  assert.equal(score.display, "63");
  assert.equal(score.itemCount, 1);
  assert.equal(score.tokensUsed, 1.4);
  assert.throws(
    () =>
      calculateLoadScore({
        items: [
          {
            kind: "tool",
            tokens: 1,
            loaded: true,
            resident: true,
            residentTokens: NaN,
          },
        ],
        freeContext: 1,
      }),
    RangeError,
  );
});
