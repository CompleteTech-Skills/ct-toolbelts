import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";

/**
 * Independently compute expected tenths, display string, and level using
 * BigInt integer arithmetic for whole non-negative token and capacity inputs
 * and a multiplier represented as numerator / denominator.
 */
function expectedScoreFromIntegers({
  count,
  tokens,
  capacity,
  multiplierNum = 5n,
  multiplierDen = 1n,
}) {
  if (capacity === 0) {
    return {
      itemCount: count,
      tokensUsed: tokens,
      contextCapacity: 0,
      tenths: null,
      display: "unknown",
      level: null,
    };
  }
  const c = BigInt(count);
  const t = BigInt(tokens);
  const cap = BigInt(capacity);
  // score * 10 = (10 * count * mDen * cap + 1000 * mNum * tokens) / (2 * mDen * cap)
  const num = 10n * c * multiplierDen * cap + 1000n * multiplierNum * t;
  const den = 2n * multiplierDen * cap;
  // Half-up rounding: floor(num / den + 1/2) = floor((2 * num + den) / (2 * den))
  const tenths = (2n * num + den) / (2n * den);
  const whole = tenths / 10n;
  const frac = tenths % 10n;
  const display = frac === 0n ? `${whole}` : `${whole}.${frac}`;
  const level =
    tenths >= 750n
      ? "strong-warning"
      : tenths >= 500n
        ? "slow-down"
        : tenths >= 250n
          ? "warning"
          : "good";
  return {
    itemCount: count,
    tokensUsed: tokens,
    contextCapacity: capacity,
    tenths,
    display,
    level,
  };
}

function summarizeItems(items) {
  let count = 0;
  let tokens = 0;
  let residentTokens = 0;
  for (const item of items) {
    const hasExplicitPresence =
      item.inContext !== undefined || item.residentTokens !== undefined;
    const present = hasExplicitPresence
      ? item.inContext !== false &&
        Boolean(item.loaded || item.resident || item.inContext) &&
        !(item.kind === "tool" && item.definitionInContext === false)
      : Boolean(item.loaded || item.resident) &&
        !(item.kind === "tool" && item.definitionInContext === false);
    if (present) {
      count += 1;
      tokens += item.tokens;
    }
    if (
      item.resident &&
      (hasExplicitPresence
        ? present || item.residentTokens !== undefined
        : present)
    ) {
      residentTokens += item.residentTokens ?? item.tokens;
    }
  }
  return { count, tokens, residentTokens };
}

function makeTools(count, tokens, extra = {}) {
  return Array.from({ length: count }, () => ({
    kind: "tool",
    tokens,
    loaded: true,
    ...extra,
  }));
}

function makeSkills(count, tokens, extra = {}) {
  return Array.from({ length: count }, () => ({
    kind: "skill",
    tokens,
    loaded: true,
    ...extra,
  }));
}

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

test("documented five examples match independent integer arithmetic", () => {
  const controls = [
    {
      name: "20x900 at 1M start",
      items: makeTools(20, 900),
      context: { totalContext: 1_000_000 },
      capacity: 1_000_000,
      raw: 14.5,
      display: "14.5",
      level: "good",
    },
    {
      name: "20x300 at 200K start",
      items: makeTools(20, 300),
      context: { totalContext: 200_000 },
      capacity: 200_000,
      raw: 17.5,
      display: "17.5",
      level: "good",
    },
    {
      name: "20x900 at 200K start",
      items: makeTools(20, 900),
      context: { totalContext: 200_000 },
      capacity: 200_000,
      raw: 32.5,
      display: "32.5",
      level: "warning",
    },
    {
      name: "20x300 at 32K free",
      items: makeTools(20, 300),
      context: { freeContext: 32_000 },
      capacity: 32_000,
      raw: 56.875,
      display: "56.9",
      level: "slow-down",
    },
    {
      name: "20x900 at 60K free",
      items: makeTools(20, 900),
      context: { freeContext: 60_000 },
      capacity: 60_000,
      raw: 85,
      display: "85",
      level: "strong-warning",
    },
  ];

  for (const c of controls) {
    const { count, tokens } = summarizeItems(c.items);
    const expected = expectedScoreFromIntegers({
      count,
      tokens,
      capacity: c.capacity,
    });
    const actual = calculateLoadScore({ items: c.items, ...c.context });

    assert.equal(actual.itemCount, expected.itemCount, c.name);
    assert.equal(actual.tokensUsed, expected.tokensUsed, c.name);
    assert.equal(actual.contextCapacity, expected.contextCapacity, c.name);
    assert.equal(actual.rawScore, c.raw, c.name);
    assert.equal(actual.display, expected.display, c.name);
    assert.equal(actual.display, c.display, c.name);
    assert.equal(actual.level, expected.level, c.name);
    assert.equal(actual.level, c.level, c.name);
  }
});

test("deterministic grid of mixed resident and incoming items matches integer math", () => {
  const residentSkillsOptions = [0, 1, 2];
  const residentToolsOptions = [0, 2, 4];
  const incomingSkillsOptions = [0, 1, 3];
  const incomingToolsOptions = [0, 1, 2];
  const freeContextOptions = [200, 500, 1000];

  let checked = 0;
  for (const rSkills of residentSkillsOptions) {
    for (const rTools of residentToolsOptions) {
      for (const iSkills of incomingSkillsOptions) {
        for (const iTools of incomingToolsOptions) {
          const items = [
            ...makeSkills(rSkills, 17, { resident: true }),
            ...makeTools(rTools, 23, { resident: true }),
            ...makeSkills(iSkills, 19, { resident: false }),
            ...makeTools(iTools, 29, { resident: false }),
          ];
          const summary = summarizeItems(items);
          for (const freeContext of freeContextOptions) {
            const capacity = freeContext + summary.residentTokens;
            const expected = expectedScoreFromIntegers({
              count: summary.count,
              tokens: summary.tokens,
              capacity,
            });
            const actual = calculateLoadScore({ items, freeContext });
            const label = `rS=${rSkills} rT=${rTools} iS=${iSkills} iT=${iTools} free=${freeContext}`;

            assert.equal(actual.itemCount, expected.itemCount, label);
            assert.equal(actual.tokensUsed, expected.tokensUsed, label);
            assert.equal(
              actual.contextCapacity,
              expected.contextCapacity,
              label,
            );
            assert.equal(actual.display, expected.display, label);
            assert.equal(actual.level, expected.level, label);
            checked += 1;
          }
        }
      }
    }
  }

  assert.equal(checked, 3 * 3 * 3 * 3 * 3);
});

test("varying free vs occupied split while holding total fixed keeps score identical", () => {
  const fixedTotal = 1000;
  const pool = [
    { kind: "skill", tokens: 30 },
    { kind: "tool", tokens: 45 },
    { kind: "skill", tokens: 25 },
    { kind: "tool", tokens: 60 },
    { kind: "tool", tokens: 40 },
    { kind: "skill", tokens: 50 },
  ];
  const totalItemTokens = pool.reduce((sum, item) => sum + item.tokens, 0);
  const totalBaseline = calculateLoadScore({
    items: pool.map((item) => ({ ...item, loaded: true })),
    totalContext: fixedTotal,
  });
  const expected = expectedScoreFromIntegers({
    count: pool.length,
    tokens: totalItemTokens,
    capacity: fixedTotal,
  });

  assert.equal(totalBaseline.display, expected.display);
  assert.equal(totalBaseline.level, expected.level);

  for (
    let residentCount = 0;
    residentCount <= pool.length;
    residentCount += 1
  ) {
    const items = pool.map((item, idx) => ({
      ...item,
      loaded: true,
      resident: idx < residentCount,
    }));
    const occupied = items
      .filter((item) => item.resident)
      .reduce((sum, item) => sum + item.tokens, 0);
    const freeContext = fixedTotal - occupied;

    const listed = calculateLoadScore({ items, freeContext });
    assert.deepEqual(listed, totalBaseline, `listed split=${residentCount}`);

    // Same split expressed via unlisted residentTokens + residentCount.
    const incoming = items.filter((item) => !item.resident);
    const unlisted = calculateLoadScore({
      items: incoming,
      freeContext,
      residentTokens: occupied,
      residentCount,
    });
    assert.deepEqual(
      unlisted,
      totalBaseline,
      `unlisted split=${residentCount}`,
    );
  }
});

test("exact half-up ties and adjacent values at all three level changes with default and custom multipliers", () => {
  const multipliers = [
    { label: "default (5)", value: undefined, num: 5n, den: 1n },
    { label: "2", value: 2, num: 2n, den: 1n },
    { label: "3", value: 3, num: 3n, den: 1n },
    { label: "0.5", value: 0.5, num: 1n, den: 2n },
    { label: "2.5", value: 2.5, num: 5n, den: 2n },
    { label: "10", value: 10, num: 10n, den: 1n },
  ];

  // With count = 1 (base 0.5), capacity = 50_000 * mNum, and
  // tokens = (targetMilli - 500) * mDen:
  //   score = 0.5 + (mNum/mDen) * (tokens / capacity) * 100 / 2
  //         = 0.5 + (targetMilli - 500) / 1000
  //         = targetMilli / 1000 (exact in thousandths).
  const thresholds = [
    { baseMilli: 25_000, below: "good", atOrAbove: "warning" },
    { baseMilli: 50_000, below: "warning", atOrAbove: "slow-down" },
    { baseMilli: 75_000, below: "slow-down", atOrAbove: "strong-warning" },
  ];

  for (const m of multipliers) {
    const capacity = Number(50_000n * m.num);
    for (const th of thresholds) {
      const probes = [
        { milli: th.baseMilli - 51, expectedLevel: th.below },
        { milli: th.baseMilli - 50, expectedLevel: th.atOrAbove }, // exact half-up tie
        { milli: th.baseMilli - 49, expectedLevel: th.atOrAbove },
        { milli: th.baseMilli - 1, expectedLevel: th.atOrAbove },
        { milli: th.baseMilli, expectedLevel: th.atOrAbove },
        { milli: th.baseMilli + 49, expectedLevel: th.atOrAbove },
        { milli: th.baseMilli + 50, expectedLevel: th.atOrAbove }, // exact half-up tie
      ];

      for (const probe of probes) {
        const tokens = Number(BigInt(probe.milli - 500) * m.den);
        const input = {
          items: [{ kind: "tool", tokens, loaded: true }],
          totalContext: capacity,
          ...(m.value !== undefined ? { multiplier: m.value } : {}),
        };
        const expected = expectedScoreFromIntegers({
          count: 1,
          tokens,
          capacity,
          multiplierNum: m.num,
          multiplierDen: m.den,
        });
        const actual = calculateLoadScore(input);
        const label = `m=${m.label} milli=${probe.milli}`;

        assert.equal(actual.display, expected.display, label);
        assert.equal(actual.level, expected.level, label);
        assert.equal(actual.level, probe.expectedLevel, label);
      }
    }
  }

  // Zero multiplier depends solely on item count (count / 2).
  const zeroCases = [
    { count: 49, display: "24.5", level: "good" },
    { count: 50, display: "25", level: "warning" },
    { count: 99, display: "49.5", level: "warning" },
    { count: 100, display: "50", level: "slow-down" },
    { count: 149, display: "74.5", level: "slow-down" },
    { count: 150, display: "75", level: "strong-warning" },
  ];
  for (const z of zeroCases) {
    const items = makeTools(z.count, 100);
    const expected = expectedScoreFromIntegers({
      count: z.count,
      tokens: z.count * 100,
      capacity: 1000,
      multiplierNum: 0n,
      multiplierDen: 1n,
    });
    const actual = calculateLoadScore({
      items,
      totalContext: 1000,
      multiplier: 0,
    });
    assert.equal(actual.display, expected.display);
    assert.equal(actual.display, z.display);
    assert.equal(actual.level, expected.level);
    assert.equal(actual.level, z.level);
  }
});

test("retained text counts and absent definitions contribute nothing", () => {
  const items = [
    // Counted items:
    { kind: "skill", tokens: 30, loaded: false, inContext: true }, // retained unloaded skill
    { kind: "tool", tokens: 40, loaded: false, inContext: true }, // retained unloaded tool
    { kind: "skill", tokens: 20, loaded: false, resident: true }, // resident unloaded skill
    { kind: "tool", tokens: 50, loaded: true, definitionInContext: true }, // code-mode tool present
    // Not counted items:
    { kind: "tool", tokens: 90, loaded: true, definitionInContext: false }, // absent definition
    {
      kind: "tool",
      tokens: 80,
      loaded: false,
      inContext: true,
      definitionInContext: false,
    }, // absent definition overrides inContext
    {
      kind: "tool",
      tokens: 70,
      loaded: true,
      resident: true,
      definitionInContext: false,
    }, // absent resident definition adds neither score nor capacity
    { kind: "skill", tokens: 60, loaded: true, inContext: false }, // explicitly cleared
    { kind: "tool", tokens: 55, loaded: false, definitionInContext: true }, // never loaded
    { kind: "skill", tokens: 45, loaded: false }, // never loaded
  ];

  const summary = summarizeItems(items);
  assert.equal(summary.count, 4);
  assert.equal(summary.tokens, 140);
  assert.equal(summary.residentTokens, 20);

  const freeContext = 980;
  const actualFree = calculateLoadScore({ items, freeContext });
  const expectedFree = expectedScoreFromIntegers({
    count: summary.count,
    tokens: summary.tokens,
    capacity: freeContext + summary.residentTokens,
  });

  assert.equal(actualFree.itemCount, 4);
  assert.equal(actualFree.tokensUsed, 140);
  assert.equal(actualFree.contextCapacity, 1000);
  assert.equal(actualFree.display, expectedFree.display);
  assert.equal(actualFree.level, expectedFree.level);

  // Absent definition with explicit residentTokens adds to capacity only.
  const withPreMeasure = [
    ...items,
    {
      kind: "tool",
      tokens: 100,
      loaded: true,
      resident: true,
      residentTokens: 25,
      definitionInContext: false,
    },
  ];
  const actualPre = calculateLoadScore({ items: withPreMeasure, freeContext });
  const expectedPre = expectedScoreFromIntegers({
    count: 4,
    tokens: 140,
    capacity: freeContext + 20 + 25,
  });
  assert.equal(actualPre.itemCount, 4);
  assert.equal(actualPre.tokensUsed, 140);
  assert.equal(actualPre.contextCapacity, 1025);
  assert.equal(actualPre.display, expectedPre.display);
  assert.equal(actualPre.level, expectedPre.level);
});

test("changing item order leaves the result unchanged", () => {
  const items = [
    { kind: "skill", tokens: 17, loaded: true, resident: true },
    { kind: "tool", tokens: 29, loaded: true, resident: true },
    { kind: "skill", tokens: 11, loaded: false, inContext: true },
    { kind: "tool", tokens: 37, loaded: true, definitionInContext: true },
    { kind: "tool", tokens: 53, loaded: true, definitionInContext: false },
    { kind: "skill", tokens: 0, loaded: true },
    { kind: "tool", tokens: 19, loaded: false },
    { kind: "skill", tokens: 23, loaded: false, resident: true },
    {
      kind: "tool",
      tokens: 41,
      loaded: true,
      resident: true,
      residentTokens: 13,
    },
  ];

  const freeContext = 500;
  const totalContext = 600;
  const baselineFree = calculateLoadScore({ items, freeContext });
  const baselineTotal = calculateLoadScore({ items, totalContext });

  const orderings = [
    items.slice().reverse(),
    [...items.slice(3), ...items.slice(0, 3)],
    [...items.slice(5), ...items.slice(0, 5)],
    seededShuffle(items, 1),
    seededShuffle(items, 42),
    seededShuffle(items, 1337),
    seededShuffle(items, 99999),
  ];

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
  }
});
