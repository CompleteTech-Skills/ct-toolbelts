import assert from "node:assert/strict";
import test from "node:test";
import {
  calculateLoadScore,
  exactLoadScoreRaw,
} from "../packages/core/src/load-score.ts";
import { calculateScoreGroupOrderBounds } from "../packages/core/src/score-group-order-bounds.ts";

const tool = (tokens, extra = {}) => ({
  kind: "tool",
  tokens,
  loaded: true,
  ...extra,
});

const skill = (tokens, extra = {}) => ({
  kind: "skill",
  tokens,
  loaded: true,
  ...extra,
});

function enumerateOrders(ids) {
  if (ids.length <= 1) return [ids.slice()];
  const orders = [];
  for (let index = 0; index < ids.length; index += 1) {
    const head = ids[index];
    const rest = [...ids.slice(0, index), ...ids.slice(index + 1)];
    for (const tail of enumerateOrders(rest)) {
      orders.push([head, ...tail]);
    }
  }
  return orders;
}

function firstDisplayedCrossing(initial, groupsById, order, threshold) {
  for (let prefix = 0; prefix <= order.length; prefix += 1) {
    const added = order
      .slice(0, prefix)
      .flatMap((id) => groupsById.get(id).items);
    const score = calculateLoadScore({
      ...initial,
      items: [...initial.items, ...added],
    });
    if (Number(score.display) >= threshold) {
      return { prefixLength: prefix, score };
    }
  }
  return null;
}

function assertBoundsAgainstAllOrders(initial, groups) {
  const groupsById = new Map(groups.map((group) => [group.id, group]));
  const ids = groups.map((group) => group.id);
  const allOrders = enumerateOrders(ids);
  const bounds = calculateScoreGroupOrderBounds(initial, groups);

  assert.deepEqual(
    bounds.map((bound) => bound.threshold),
    [25, 50, 75],
  );

  for (const bound of bounds) {
    const crossings = allOrders
      .map((order) => ({
        order,
        crossing: firstDisplayedCrossing(
          initial,
          groupsById,
          order,
          bound.threshold,
        ),
      }))
      .filter((entry) => entry.crossing !== null);

    if (crossings.length === 0) {
      assert.equal(bound.status, "impossible");
      assert.equal(bound.earliest, null);
      assert.equal(bound.latest, null);
      continue;
    }

    const expectedEarliest = Math.min(
      ...crossings.map((entry) => entry.crossing.prefixLength),
    );
    const expectedLatest = Math.max(
      ...crossings.map((entry) => entry.crossing.prefixLength),
    );

    assert.equal(bound.status, "possible");
    assert.equal(bound.earliest.prefixLength, expectedEarliest);
    assert.equal(bound.latest.prefixLength, expectedLatest);

    if (expectedEarliest === 0) {
      assert.deepEqual(bound.earliest.order, []);
      assert.deepEqual(bound.latest.order, []);
      const base = calculateLoadScore(initial);
      assert.ok(Number(base.display) >= bound.threshold);
      continue;
    }

    const sortedIds = [...ids].sort();
    assert.deepEqual([...bound.earliest.order].sort(), sortedIds);
    assert.deepEqual([...bound.latest.order].sort(), sortedIds);

    const earliestReplay = firstDisplayedCrossing(
      initial,
      groupsById,
      bound.earliest.order,
      bound.threshold,
    );
    const latestReplay = firstDisplayedCrossing(
      initial,
      groupsById,
      bound.latest.order,
      bound.threshold,
    );
    assert.equal(earliestReplay.prefixLength, expectedEarliest);
    assert.equal(latestReplay.prefixLength, expectedLatest);
    assert.ok(Number(earliestReplay.score.display) >= bound.threshold);
    assert.ok(Number(latestReplay.score.display) >= bound.threshold);
  }

  return bounds;
}

// At totalContext = 10_000 and multiplier = 5:
// score = (20 * count + tokens) / 40.
// Each group below contributes 20 * count + tokens = 500 (score +12.5).
function buildEqualCostGroups() {
  return [
    {
      id: "alpha-single",
      items: [tool(480)],
    },
    {
      id: "beta-zero-token",
      items: [tool(460), skill(0)],
    },
    {
      id: "gamma-hidden-def",
      items: [
        tool(120),
        tool(100),
        tool(90),
        tool(90),
        skill(0),
        tool(900, { definitionInContext: false }),
      ],
    },
    {
      id: "delta-many-small",
      items: [
        ...Array.from({ length: 10 }, () => tool(30)),
        tool(500, { loaded: false, inContext: false }),
        skill(400, { loaded: false, inContext: false }),
      ],
    },
  ];
}

test("equal-cost groups with different item counts, invisible definitions, and zero-token items tie across all orders", () => {
  const initial = { items: [], totalContext: 10_000, multiplier: 5 };
  const groups = buildEqualCostGroups();

  for (const group of groups) {
    const solo = calculateLoadScore({ ...initial, items: group.items });
    assert.equal(solo.rawScore, 12.5);
    assert.equal(solo.display, "12.5");
  }

  const bounds = assertBoundsAgainstAllOrders(initial, groups);
  assert.deepEqual(
    bounds.map(({ threshold, status, earliest, latest }) => ({
      threshold,
      status,
      earliest: earliest?.prefixLength ?? null,
      latest: latest?.prefixLength ?? null,
    })),
    [
      { threshold: 25, status: "possible", earliest: 2, latest: 2 },
      { threshold: 50, status: "possible", earliest: 4, latest: 4 },
      { threshold: 75, status: "impossible", earliest: null, latest: null },
    ],
  );
});

test("verifies half-up tie, initial crossing, and unreachable level with equal-cost groups", () => {
  // With totalContext = 10_000 and multiplier = 5, raw = (20 * count + tokens) / 40.
  // Baseline = 1 skill of 478 tokens => 498 / 40 = 12.45 (display 12.5, good).
  // Each group contributes 250 / 40 = 6.25.
  // After 2 groups: 998 / 40 = 24.95 => half-up rounds to "25" (warning).
  const halfUpInitial = { items: [skill(478)], totalContext: 10_000 };
  const halfUpGroups = [
    { id: "pair-one", items: [tool(230)] },
    { id: "pair-two", items: [tool(210), skill(0)] },
    {
      id: "pair-three",
      items: [
        tool(100),
        tool(50),
        tool(40),
        tool(750, { definitionInContext: false }),
      ],
    },
    { id: "pair-four", items: [tool(50), tool(40), tool(40), tool(40)] },
  ];

  const twoGroupScore = calculateLoadScore({
    ...halfUpInitial,
    items: [
      ...halfUpInitial.items,
      ...halfUpGroups[0].items,
      ...halfUpGroups[1].items,
    ],
  });
  assert.ok(Math.abs(twoGroupScore.rawScore - 24.95) < 1e-12);
  assert.equal(twoGroupScore.display, "25");
  assert.equal(twoGroupScore.level, "warning");
  const exact = exactLoadScoreRaw({
    ...halfUpInitial,
    items: [
      ...halfUpInitial.items,
      ...halfUpGroups[0].items,
      ...halfUpGroups[1].items,
    ],
  });
  assert.equal(exact.numerator * 100n, exact.denominator * 2495n);

  const halfUpBounds = assertBoundsAgainstAllOrders(
    halfUpInitial,
    halfUpGroups,
  );
  assert.deepEqual(
    halfUpBounds.map(({ threshold, status, earliest, latest }) => ({
      threshold,
      status,
      earliest: earliest?.prefixLength ?? null,
      latest: latest?.prefixLength ?? null,
    })),
    [
      { threshold: 25, status: "possible", earliest: 2, latest: 2 },
      { threshold: 50, status: "impossible", earliest: null, latest: null },
      { threshold: 75, status: "impossible", earliest: null, latest: null },
    ],
  );

  // Initial crossing: baseline = 1 tool of 978 tokens => 998 / 40 = 24.95 -> "25" already.
  // Adding all 4 groups reaches 1998 / 40 = 49.95 -> "50" (exact half-up tie), while 75 stays unreachable.
  const crossedInitial = { items: [tool(978)], totalContext: 10_000 };
  assert.equal(calculateLoadScore(crossedInitial).display, "25");
  const crossedBounds = assertBoundsAgainstAllOrders(
    crossedInitial,
    halfUpGroups,
  );
  assert.deepEqual(
    crossedBounds.map(({ threshold, status, earliest, latest }) => ({
      threshold,
      status,
      earliest: earliest?.prefixLength ?? null,
      latest: latest?.prefixLength ?? null,
    })),
    [
      { threshold: 25, status: "possible", earliest: 0, latest: 0 },
      { threshold: 50, status: "possible", earliest: 4, latest: 4 },
      { threshold: 75, status: "impossible", earliest: null, latest: null },
    ],
  );
});

test("anchors arithmetic with the five documented examples including 56.9 and the later 60K case", () => {
  const documented = [
    {
      name: "20 tools of 900 tokens, 1M at start",
      initial: { items: [], totalContext: 1_000_000 },
      tokens: 900,
      raw: 14.5,
      display: "14.5",
      level: "good",
    },
    {
      name: "20 tools of 300 tokens, 200K at start",
      initial: { items: [], totalContext: 200_000 },
      tokens: 300,
      raw: 17.5,
      display: "17.5",
      level: "good",
    },
    {
      name: "20 tools of 900 tokens, 200K at start",
      initial: { items: [], totalContext: 200_000 },
      tokens: 900,
      raw: 32.5,
      display: "32.5",
      level: "warning",
    },
    {
      name: "20 tools of 300 tokens, 32K at start",
      initial: { items: [], totalContext: 32_000 },
      tokens: 300,
      raw: 56.875,
      display: "56.9",
      level: "slow-down",
    },
    {
      name: "20 tools of 900 tokens, 60K free later in a session",
      initial: { items: [], freeContext: 60_000 },
      tokens: 900,
      raw: 85,
      display: "85",
      level: "strong-warning",
    },
  ];

  for (const example of documented) {
    const groups = Array.from({ length: 4 }, (_, index) => ({
      id: `batch-${index + 1}`,
      items: Array.from({ length: 5 }, () => tool(example.tokens)),
    }));
    const fullScore = calculateLoadScore({
      ...example.initial,
      items: groups.flatMap((group) => group.items),
    });
    assert.equal(fullScore.rawScore, example.raw, example.name);
    assert.equal(fullScore.display, example.display, example.name);
    assert.equal(fullScore.level, example.level, example.name);

    assertBoundsAgainstAllOrders(example.initial, groups);
  }
});

test("changing the multiplier splits former ties and shifts earliest and latest orders", () => {
  const groups = buildEqualCostGroups();

  // At multiplier = 10: alpha (+24.5) > beta (+24) > gamma (+22.5) > delta (+20).
  // Baseline = 1 tool of 20 tokens => (10 + 20) / 20 = 1.5.
  const higherMultiplier = {
    items: [tool(20)],
    totalContext: 10_000,
    multiplier: 10,
  };
  const higherScores = groups.map(
    (group) =>
      calculateLoadScore({ ...higherMultiplier, items: group.items }).rawScore,
  );
  assert.deepEqual(higherScores, [24.5, 24, 22.5, 20]);

  const higherBounds = assertBoundsAgainstAllOrders(higherMultiplier, groups);
  assert.deepEqual(
    higherBounds.map(({ threshold, status, earliest, latest }) => ({
      threshold,
      status,
      earliest: earliest?.prefixLength ?? null,
      latest: latest?.prefixLength ?? null,
    })),
    [
      { threshold: 25, status: "possible", earliest: 1, latest: 2 },
      { threshold: 50, status: "possible", earliest: 2, latest: 3 },
      { threshold: 75, status: "possible", earliest: 4, latest: 4 },
    ],
  );
  assert.deepEqual(higherBounds[0].earliest.order, [
    "alpha-single",
    "beta-zero-token",
    "gamma-hidden-def",
    "delta-many-small",
  ]);
  assert.deepEqual(higherBounds[0].latest.order, [
    "delta-many-small",
    "gamma-hidden-def",
    "beta-zero-token",
    "alpha-single",
  ]);

  // At multiplier = 2 the ordering reverses: delta (+8) > gamma (+6.5) > beta (+5.6) > alpha (+5.3).
  // Baseline = 1 tool of 20 tokens => (50 + 20) / 100 = 0.7.
  const lowerMultiplier = {
    items: [tool(20)],
    totalContext: 10_000,
    multiplier: 2,
  };
  const lowerScores = groups.map(
    (group) =>
      calculateLoadScore({ ...lowerMultiplier, items: group.items }).rawScore,
  );
  assert.deepEqual(lowerScores, [5.3, 5.6, 6.5, 8]);

  const lowerBounds = assertBoundsAgainstAllOrders(lowerMultiplier, groups);
  assert.deepEqual(
    lowerBounds.map(({ threshold, status, earliest, latest }) => ({
      threshold,
      status,
      earliest: earliest?.prefixLength ?? null,
      latest: latest?.prefixLength ?? null,
    })),
    [
      { threshold: 25, status: "possible", earliest: 4, latest: 4 },
      { threshold: 50, status: "impossible", earliest: null, latest: null },
      { threshold: 75, status: "impossible", earliest: null, latest: null },
    ],
  );
  assert.deepEqual(lowerBounds[0].earliest.order, [
    "delta-many-small",
    "gamma-hidden-def",
    "beta-zero-token",
    "alpha-single",
  ]);
  assert.deepEqual(lowerBounds[0].latest.order, [
    "alpha-single",
    "beta-zero-token",
    "gamma-hidden-def",
    "delta-many-small",
  ]);
});
