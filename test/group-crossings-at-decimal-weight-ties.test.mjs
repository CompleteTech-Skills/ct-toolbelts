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

function permutations(values) {
  if (values.length <= 1) return [values.slice()];
  const orders = [];
  for (let index = 0; index < values.length; index += 1) {
    const head = values[index];
    const rest = [...values.slice(0, index), ...values.slice(index + 1)];
    for (const tail of permutations(rest)) {
      orders.push([head, ...tail]);
    }
  }
  return orders;
}

function firstPrefixCrossing(initial, groupsById, order, threshold) {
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

function assertBoundsMatchAllOrders(initial, groups, label) {
  const initialScore = calculateLoadScore(initial);
  const groupsById = new Map(groups.map((group) => [group.id, group]));
  const ids = groups.map((group) => group.id);
  const sortedIds = [...ids].sort();
  const allOrders = permutations(ids);
  const bounds = calculateScoreGroupOrderBounds(initial, groups);

  assert.deepEqual(
    bounds.map((bound) => bound.threshold),
    [25, 50, 75],
    `${label}: thresholds`,
  );

  if (
    initialScore.contextCapacity === null ||
    initialScore.contextCapacity === 0
  ) {
    for (const bound of bounds) {
      assert.equal(
        bound.status,
        "unknown",
        `${label}: threshold ${bound.threshold} status`,
      );
      assert.equal(
        bound.earliest,
        null,
        `${label}: threshold ${bound.threshold} earliest`,
      );
      assert.equal(
        bound.latest,
        null,
        `${label}: threshold ${bound.threshold} latest`,
      );
    }
    return bounds;
  }

  for (const bound of bounds) {
    const crossings = allOrders
      .map((order) => ({
        order,
        crossing: firstPrefixCrossing(
          initial,
          groupsById,
          order,
          bound.threshold,
        ),
      }))
      .filter((entry) => entry.crossing !== null);

    if (crossings.length === 0) {
      assert.equal(
        bound.status,
        "impossible",
        `${label}: threshold ${bound.threshold} status`,
      );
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

    assert.equal(
      bound.status,
      "possible",
      `${label}: threshold ${bound.threshold} status`,
    );
    assert.equal(
      bound.earliest.prefixLength,
      expectedEarliest,
      `${label}: threshold ${bound.threshold} earliest prefix`,
    );
    assert.equal(
      bound.latest.prefixLength,
      expectedLatest,
      `${label}: threshold ${bound.threshold} latest prefix`,
    );

    if (expectedEarliest === 0) {
      assert.deepEqual(bound.earliest.order, []);
      assert.deepEqual(bound.latest.order, []);
      assert.ok(Number(initialScore.display) >= bound.threshold);
      continue;
    }

    assert.deepEqual([...bound.earliest.order].sort(), sortedIds);
    assert.deepEqual([...bound.latest.order].sort(), sortedIds);

    const earliestReplay = firstPrefixCrossing(
      initial,
      groupsById,
      bound.earliest.order,
      bound.threshold,
    );
    const latestReplay = firstPrefixCrossing(
      initial,
      groupsById,
      bound.latest.order,
      bound.threshold,
    );
    assert.equal(
      earliestReplay.prefixLength,
      expectedEarliest,
      `${label}: threshold ${bound.threshold} earliest witness replay`,
    );
    assert.equal(
      latestReplay.prefixLength,
      expectedLatest,
      `${label}: threshold ${bound.threshold} latest witness replay`,
    );
    assert.ok(Number(earliestReplay.score.display) >= bound.threshold);
    assert.ok(Number(latestReplay.score.display) >= bound.threshold);
  }

  return bounds;
}

function summary(bounds) {
  return bounds.map(({ threshold, status, earliest, latest }) => ({
    threshold,
    status,
    earliest: earliest?.prefixLength ?? null,
    latest: latest?.prefixLength ?? null,
  }));
}

// At totalContext = 10_000 and multiplier = 2.5:
// rawScore = (40 * count + tokens) / 80.
// Each group below contributes 40 * count + tokens = 1000 (rawScore +12.5).
function buildFractionalTieGroups() {
  return [
    {
      id: "single-heavy",
      items: [tool(960)],
    },
    {
      id: "pair-mixed",
      items: [tool(500), skill(420)],
    },
    {
      id: "quad-balanced",
      items: [tool(300), skill(240), tool(200), skill(100)],
    },
    {
      id: "five-with-ignored",
      items: [
        tool(200),
        skill(200),
        tool(180),
        skill(120),
        tool(100),
        tool(999, { definitionInContext: false }),
        skill(500, { loaded: false, inContext: false }),
      ],
    },
  ];
}

// At totalContext = 10_000 and multiplier = 2.5:
// Each group below contributes 40 * count + tokens = 500 (rawScore +6.25).
function buildHalfUpTieGroups(singleTokens = 460) {
  return [
    {
      id: "one-tool",
      items: [tool(singleTokens)],
    },
    {
      id: "two-mixed",
      items: [tool(240), skill(180)],
    },
    {
      id: "three-with-hidden",
      items: [
        tool(150),
        skill(130),
        tool(100),
        tool(750, { definitionInContext: false }),
      ],
    },
    {
      id: "four-small",
      items: [tool(100), skill(90), tool(80), skill(70)],
    },
  ];
}

test("five documented examples match direct scoring including later measurement and 56.9 rounding", () => {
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

  const batchSizes = [2, 4, 6, 8];
  for (const example of documented) {
    const groups = batchSizes.map((size, index) => ({
      id: `batch-${index + 1}`,
      items: Array.from({ length: size }, () => tool(example.tokens)),
    }));
    const fullScore = calculateLoadScore({
      ...example.initial,
      items: groups.flatMap((group) => group.items),
    });
    assert.equal(fullScore.rawScore, example.raw, example.name);
    assert.equal(fullScore.display, example.display, example.name);
    assert.equal(fullScore.level, example.level, example.name);

    assertBoundsMatchAllOrders(example.initial, groups, example.name);
  }
});

test("later measurement keeps resident capacity fixed while scoring unequal group sizes", () => {
  const initial = {
    items: [skill(1_000, { resident: true })],
    freeContext: 59_000,
  };
  const groups = [
    { id: "small", items: [tool(900), tool(900)] },
    { id: "medium", items: Array.from({ length: 4 }, () => tool(900)) },
    { id: "large", items: Array.from({ length: 6 }, () => tool(900)) },
    { id: "extra", items: Array.from({ length: 7 }, () => tool(900)) },
  ];
  const full = calculateLoadScore({
    ...initial,
    items: [...initial.items, ...groups.flatMap((group) => group.items)],
  });
  assert.equal(full.contextCapacity, 60_000);
  assert.equal(full.itemCount, 20);
  assert.equal(full.tokensUsed, 18_100);
  assertBoundsMatchAllOrders(
    initial,
    groups,
    "later measurement with resident",
  );
});

test("fractional multipliers produce exact decimal ties across different counts and token totals", () => {
  const initial25 = { items: [], totalContext: 10_000, multiplier: 2.5 };
  const groups25 = buildFractionalTieGroups();

  for (const group of groups25) {
    const solo = calculateLoadScore({ ...initial25, items: group.items });
    assert.equal(solo.rawScore, 12.5, group.id);
    assert.equal(solo.display, "12.5", group.id);
    const exact = exactLoadScoreRaw({ ...initial25, items: group.items });
    assert.equal(exact.numerator * 2n, exact.denominator * 25n, group.id);
  }

  const bounds25 = assertBoundsMatchAllOrders(
    initial25,
    groups25,
    "multiplier 2.5 exact ties",
  );
  assert.deepEqual(summary(bounds25), [
    { threshold: 25, status: "possible", earliest: 2, latest: 2 },
    { threshold: 50, status: "possible", earliest: 4, latest: 4 },
    { threshold: 75, status: "impossible", earliest: null, latest: null },
  ]);

  // At totalContext = 1_000 and multiplier = 1.5:
  // rawScore = (20 * count + 3 * tokens) / 40.
  // Each group below contributes 20 * count + 3 * tokens = 500 (rawScore +12.5).
  const initial15 = { items: [], totalContext: 1_000, multiplier: 1.5 };
  const groups15 = [
    { id: "c1", items: [tool(160)] },
    { id: "c4", items: [tool(50), skill(40), tool(30), skill(20)] },
    {
      id: "c7",
      items: [
        tool(20),
        skill(20),
        tool(20),
        skill(20),
        tool(20),
        skill(10),
        tool(10),
      ],
    },
    {
      id: "c10",
      items: Array.from({ length: 10 }, (_, index) =>
        index % 2 === 0 ? tool(10) : skill(10),
      ),
    },
  ];

  for (const group of groups15) {
    const solo = calculateLoadScore({ ...initial15, items: group.items });
    assert.equal(solo.display, "12.5", group.id);
    assert.ok(Math.abs(solo.rawScore - 12.5) < 1e-12, group.id);
    const exact = exactLoadScoreRaw({ ...initial15, items: group.items });
    assert.equal(exact.numerator * 2n, exact.denominator * 25n, group.id);
  }

  const bounds15 = assertBoundsMatchAllOrders(
    initial15,
    groups15,
    "multiplier 1.5 exact ties",
  );
  assert.deepEqual(summary(bounds15), [
    { threshold: 25, status: "possible", earliest: 2, latest: 2 },
    { threshold: 50, status: "possible", earliest: 4, latest: 4 },
    { threshold: 75, status: "impossible", earliest: null, latest: null },
  ]);
});

test("perturbing one tied group on either side of a half-up boundary splits earliest and latest", () => {
  // Baseline = 1 skill of 956 tokens => (40 + 956) / 80 = 12.45 (display "12.5").
  // Two tied groups (+500 each) reach 1996 / 80 = 24.95 -> half-up "25".
  const exactInitial = {
    items: [skill(956)],
    totalContext: 10_000,
    multiplier: 2.5,
  };
  const tiedGroups = buildHalfUpTieGroups(460);

  const exactPair = calculateLoadScore({
    ...exactInitial,
    items: [
      ...exactInitial.items,
      ...tiedGroups[0].items,
      ...tiedGroups[1].items,
    ],
  });
  assert.equal(exactPair.display, "25");
  assert.equal(exactPair.level, "warning");
  const exactPairFraction = exactLoadScoreRaw({
    ...exactInitial,
    items: [
      ...exactInitial.items,
      ...tiedGroups[0].items,
      ...tiedGroups[1].items,
    ],
  });
  assert.equal(
    exactPairFraction.numerator * 100n,
    exactPairFraction.denominator * 2495n,
  );

  const tiedBounds = assertBoundsMatchAllOrders(
    exactInitial,
    tiedGroups,
    "exact half-up tie",
  );
  assert.deepEqual(summary(tiedBounds), [
    { threshold: 25, status: "possible", earliest: 2, latest: 2 },
    { threshold: 50, status: "impossible", earliest: null, latest: null },
    { threshold: 75, status: "impossible", earliest: null, latest: null },
  ]);

  // Perturb one group just below the half-up boundary: 460 -> 459.9999.
  // Pairs containing one-tool drop to 1995.9999 / 80 = 24.94999875 -> "24.9".
  const belowGroups = buildHalfUpTieGroups(459.9999);
  const belowPair = calculateLoadScore({
    ...exactInitial,
    items: [
      ...exactInitial.items,
      ...belowGroups[0].items,
      ...belowGroups[1].items,
    ],
  });
  assert.equal(belowPair.display, "24.9");
  assert.equal(belowPair.level, "good");

  const belowBounds = assertBoundsMatchAllOrders(
    exactInitial,
    belowGroups,
    "perturbed just below half-up",
  );
  assert.deepEqual(summary(belowBounds), [
    { threshold: 25, status: "possible", earliest: 2, latest: 3 },
    { threshold: 50, status: "impossible", earliest: null, latest: null },
    { threshold: 75, status: "impossible", earliest: null, latest: null },
  ]);

  // With baseline just below the tie (955.9999), perturbing one group just above
  // (460.0001) lets pairs with that group hit 1996 / 80 = 24.95 -> "25" while
  // pairs without it remain at 1995.9999 / 80 -> "24.9".
  const justBelowInitial = {
    items: [skill(955.9999)],
    totalContext: 10_000,
    multiplier: 2.5,
  };
  const aboveGroups = buildHalfUpTieGroups(460.0001);
  const abovePair = calculateLoadScore({
    ...justBelowInitial,
    items: [
      ...justBelowInitial.items,
      ...aboveGroups[0].items,
      ...aboveGroups[1].items,
    ],
  });
  assert.equal(abovePair.display, "25");
  assert.equal(abovePair.level, "warning");
  const withoutAbovePair = calculateLoadScore({
    ...justBelowInitial,
    items: [
      ...justBelowInitial.items,
      ...aboveGroups[1].items,
      ...aboveGroups[2].items,
    ],
  });
  assert.equal(withoutAbovePair.display, "24.9");
  assert.equal(withoutAbovePair.level, "good");

  const aboveBounds = assertBoundsMatchAllOrders(
    justBelowInitial,
    aboveGroups,
    "perturbed just above half-up",
  );
  assert.deepEqual(summary(aboveBounds), [
    { threshold: 25, status: "possible", earliest: 2, latest: 3 },
    { threshold: 50, status: "impossible", earliest: null, latest: null },
    { threshold: 75, status: "impossible", earliest: null, latest: null },
  ]);
});

test("handles threshold already reached, unreachable threshold, and unknown capacity", () => {
  // Baseline = 1 skill of 1956 tokens => (40 + 1956) / 80 = 24.95 -> display "25".
  // Adding all four tied groups (+500 each) reaches 3996 / 80 = 49.95 -> "50".
  const reachedInitial = {
    items: [skill(1956)],
    totalContext: 10_000,
    multiplier: 2.5,
  };
  assert.equal(calculateLoadScore(reachedInitial).display, "25");
  const groups = buildHalfUpTieGroups(460);

  const reachedBounds = assertBoundsMatchAllOrders(
    reachedInitial,
    groups,
    "threshold 25 already reached",
  );
  assert.deepEqual(summary(reachedBounds), [
    { threshold: 25, status: "possible", earliest: 0, latest: 0 },
    { threshold: 50, status: "possible", earliest: 4, latest: 4 },
    { threshold: 75, status: "impossible", earliest: null, latest: null },
  ]);

  // Unknown capacity: omitted, zero totalContext, and zero freeContext without residents.
  assertBoundsMatchAllOrders(
    { items: [], multiplier: 2.5 },
    groups,
    "omitted capacity",
  );
  assertBoundsMatchAllOrders(
    { items: [], totalContext: 0, multiplier: 2.5 },
    groups,
    "zero totalContext",
  );
  assertBoundsMatchAllOrders(
    { items: [], freeContext: 0, multiplier: 2.5 },
    groups,
    "zero freeContext",
  );
});
