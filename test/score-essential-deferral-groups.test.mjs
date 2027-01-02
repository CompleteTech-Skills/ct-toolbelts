import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateEssentialDeferralGroups } from "../packages/core/src/score-essential-deferral-groups.ts";
import { calculateWholeGroupDeferrals } from "../packages/core/src/score-whole-group-deferrals.ts";

const tool = (tokens, extra = {}) => ({
  kind: "tool",
  tokens,
  loaded: true,
  ...extra,
});

function isRemovable(input, index) {
  const item = input.items[index];
  return (
    item.loaded &&
    !item.resident &&
    item.inContext === undefined &&
    item.residentTokens === undefined &&
    !(item.kind === "tool" && item.definitionInContext === false)
  );
}

function replay(input, groups, ids) {
  const removed = new Set(
    groups
      .filter(({ id }) => ids.includes(id))
      .flatMap(({ itemIndexes }) => itemIndexes),
  );
  return calculateLoadScore({
    ...input,
    items: input.items.map((item, index) =>
      removed.has(index) ? { ...item, loaded: false } : item,
    ),
  });
}

function bruteEssential(input, boundary, groups) {
  const baseline = calculateLoadScore(input);
  if (baseline.display === "unknown") {
    return {
      status: "unknown",
      count: null,
      requiredGroupIds: [],
      interchangeableGroupIds: [],
      excludedGroupIds: [],
    };
  }
  if (Number(baseline.display) < boundary) {
    return {
      status: "target-met",
      count: 0,
      requiredGroupIds: [],
      interchangeableGroupIds: [],
      excludedGroupIds: [],
    };
  }

  const eligible = groups.filter(
    (group) =>
      group.itemIndexes.length > 0 &&
      group.itemIndexes.every((index) => isRemovable(input, index)),
  );

  let bestCount = null;
  const optimalSets = [];
  for (let mask = 1; mask < 1 << eligible.length; mask += 1) {
    const selected = eligible.filter((_, bit) => mask & (1 << bit));
    if (bestCount !== null && selected.length > bestCount) continue;
    const score = replay(
      input,
      eligible,
      selected.map(({ id }) => id),
    );
    if (Number(score.display) < boundary) {
      if (bestCount === null || selected.length < bestCount) {
        bestCount = selected.length;
        optimalSets.length = 0;
      }
      optimalSets.push(new Set(selected.map(({ id }) => id)));
    }
  }

  if (bestCount === null) {
    return {
      status: "impossible",
      count: null,
      requiredGroupIds: [],
      interchangeableGroupIds: [],
      excludedGroupIds: [],
    };
  }

  const requiredGroupIds = [];
  const interchangeableGroupIds = [];
  const excludedGroupIds = [];
  for (const group of eligible) {
    const appearances = optimalSets.filter((set) => set.has(group.id)).length;
    if (appearances === optimalSets.length) {
      requiredGroupIds.push(group.id);
    } else if (appearances === 0) {
      excludedGroupIds.push(group.id);
    } else {
      interchangeableGroupIds.push(group.id);
    }
  }

  return {
    status: "possible",
    count: bestCount,
    requiredGroupIds,
    interchangeableGroupIds,
    excludedGroupIds,
  };
}

test("handles all five documented scores and agrees with whole-group deferrals", () => {
  const examples = [
    {
      items: Array.from({ length: 20 }, () => tool(900)),
      totalContext: 1_000_000,
      display: "14.5",
      boundary: 14.5,
    },
    {
      items: Array.from({ length: 20 }, () => tool(300)),
      totalContext: 200_000,
      display: "17.5",
      boundary: 17.5,
    },
    {
      items: Array.from({ length: 20 }, () => tool(900)),
      totalContext: 200_000,
      display: "32.5",
      boundary: 25,
    },
    {
      items: Array.from({ length: 20 }, () => tool(300)),
      freeContext: 32_000,
      display: "56.9",
      boundary: 50,
    },
    {
      items: Array.from({ length: 20 }, () => tool(900)),
      freeContext: 60_000,
      display: "85",
      boundary: 75,
    },
  ];

  for (const example of examples) {
    const { display, boundary, ...input } = example;
    const baseline = calculateLoadScore(input);
    assert.equal(baseline.display, display);

    // 4 equal groups of 5 items each.
    const groups = [0, 1, 2, 3].map((g) => ({
      id: `g${g}`,
      itemIndexes: [0, 1, 2, 3, 4].map((offset) => g * 5 + offset),
    }));

    const actual = calculateEssentialDeferralGroups(input, boundary, groups);
    const whole = calculateWholeGroupDeferrals(input, boundary, groups);

    assert.equal(actual.status, whole.status);
    assert.equal(actual.count, whole.count);
    assert.equal(actual.projectedScore, whole.projectedScore);
    assert.equal(
      calculateLoadScore(input).contextCapacity,
      baseline.contextCapacity,
    );
    // All four groups have identical exact contributions.
    if (actual.count === groups.length) {
      assert.deepEqual(
        actual.requiredGroupIds,
        groups.map(({ id }) => id),
      );
      assert.deepEqual(actual.interchangeableGroupIds, []);
      assert.deepEqual(actual.excludedGroupIds, []);
    } else {
      assert.deepEqual(actual.requiredGroupIds, []);
      assert.deepEqual(actual.excludedGroupIds, []);
      assert.deepEqual(
        actual.interchangeableGroupIds,
        groups.map(({ id }) => id),
      );
    }
  }
});

test("matches exhaustive oracle across tiny sets with ties, unequal sizes and nondefault multipliers", async (t) => {
  const cases = [
    {
      name: "required, interchangeable and excluded groups with caller order preserved",
      input: {
        items: [
          tool(1),
          tool(6),
          tool(6),
          tool(10),
          tool(1),
          tool(2),
          tool(2),
          tool(10),
        ],
        totalContext: 100,
        multiplier: 5,
      },
      groups: [
        { id: "small", itemIndexes: [0] },
        { id: "mid-b", itemIndexes: [1, 2] },
        { id: "big", itemIndexes: [3, 7] },
        { id: "mid-a", itemIndexes: [4, 5, 6] },
      ],
      boundary: 20,
    },
    {
      name: "exact contribution tie between unequal group sizes",
      // capacity = 100, multiplier = 1 => contribution = count * 100 + 100 * tokens
      // pair [0, 0] => 200, single [1] => 200 (exact tie despite different sizes)
      input: {
        items: [tool(0), tool(0), tool(1), tool(0), tool(0)],
        totalContext: 100,
        multiplier: 1,
      },
      groups: [
        { id: "pair-a", itemIndexes: [0, 1] },
        { id: "single-one", itemIndexes: [2] },
        { id: "pair-b", itemIndexes: [3, 4] },
      ],
      boundary: 2,
    },
    {
      name: "small multiplier prioritizes item count over tokens",
      input: {
        items: [tool(50), tool(0), tool(0), tool(0), tool(0), tool(1)],
        totalContext: 100,
        multiplier: 0.01,
      },
      groups: [
        { id: "single-heavy", itemIndexes: [0] },
        { id: "pair-zero-a", itemIndexes: [1, 2] },
        { id: "pair-zero-b", itemIndexes: [3, 4] },
        { id: "single-light", itemIndexes: [5] },
      ],
      boundary: 2.3,
    },
    {
      name: "large multiplier prioritizes tokens over item count",
      input: {
        items: [tool(50), tool(0), tool(0), tool(0), tool(0), tool(1)],
        totalContext: 100,
        multiplier: 10,
      },
      groups: [
        { id: "single-heavy", itemIndexes: [0] },
        { id: "pair-zero-a", itemIndexes: [1, 2] },
        { id: "pair-zero-b", itemIndexes: [3, 4] },
        { id: "single-light", itemIndexes: [5] },
      ],
      boundary: 10,
    },
    {
      name: "zero multiplier depends purely on group item counts",
      input: {
        items: [tool(100), tool(1), tool(0), tool(50), tool(2), tool(3)],
        totalContext: 50,
        multiplier: 0,
      },
      groups: [
        { id: "triple", itemIndexes: [0, 1, 2] },
        { id: "pair-1", itemIndexes: [3, 4] },
        { id: "single", itemIndexes: [5] },
      ],
      boundary: 2,
    },
    {
      name: "fractional multiplier 2.5 with unequal group sizes",
      input: {
        items: [tool(9), tool(2), tool(6), tool(0), tool(4), tool(3)],
        totalContext: 50,
        multiplier: 2.5,
      },
      groups: [
        { id: "g-a", itemIndexes: [0, 1] },
        { id: "g-b", itemIndexes: [2] },
        { id: "g-c", itemIndexes: [3, 4] },
        { id: "g-d", itemIndexes: [5] },
      ],
      boundary: 40,
    },
    {
      name: "all eligible groups required when full deferral is needed",
      input: {
        items: [tool(4), tool(4), tool(4), tool(1)],
        totalContext: 30,
        multiplier: 0,
      },
      groups: [
        { id: "g1", itemIndexes: [0, 1] },
        { id: "g2", itemIndexes: [2] },
        { id: "g3", itemIndexes: [3] },
      ],
      boundary: 0.5,
    },
    {
      name: "mixed eligible and ineligible groups (retained, absent, resident, hidden, empty)",
      input: {
        items: [
          tool(20),
          { kind: "skill", tokens: 15, loaded: true, inContext: true },
          { kind: "tool", tokens: 1_000, loaded: true, inContext: false },
          tool(18, { resident: true }),
          tool(1_000, { definitionInContext: false }),
          { kind: "skill", tokens: 8, loaded: true },
          { kind: "tool", tokens: 8, loaded: true },
          { kind: "tool", tokens: 1, loaded: true },
          { kind: "tool", tokens: 12, loaded: false },
        ],
        freeContext: 100,
        multiplier: 5,
      },
      groups: [
        { id: "empty", itemIndexes: [] },
        { id: "ok-big", itemIndexes: [0] },
        { id: "retained", itemIndexes: [1] },
        { id: "absent", itemIndexes: [2] },
        { id: "resident", itemIndexes: [3] },
        { id: "hidden", itemIndexes: [4] },
        { id: "ok-mid-a", itemIndexes: [5] },
        { id: "ok-mid-b", itemIndexes: [6] },
        { id: "ok-small", itemIndexes: [7] },
        { id: "unloaded", itemIndexes: [8] },
      ],
      boundary: 80,
    },
  ];

  for (const example of cases) {
    await t.test(example.name, () => {
      const snapshot = structuredClone(example.input);
      const actual = calculateEssentialDeferralGroups(
        example.input,
        example.boundary,
        example.groups,
      );
      const expected = bruteEssential(
        example.input,
        example.boundary,
        example.groups,
      );
      assert.deepEqual(
        {
          status: actual.status,
          count: actual.count,
          requiredGroupIds: actual.requiredGroupIds,
          interchangeableGroupIds: actual.interchangeableGroupIds,
          excludedGroupIds: actual.excludedGroupIds,
        },
        expected,
      );

      const whole = calculateWholeGroupDeferrals(
        example.input,
        example.boundary,
        example.groups,
      );
      assert.equal(actual.status, whole.status);
      assert.equal(actual.count, whole.count);
      if (actual.status === "possible") {
        assert.equal(actual.projectedScore, whole.projectedScore);
      }
      assert.deepEqual(example.input, snapshot);
    });
  }
});

test("exhaustively matches contiguous partitions across multiple boundaries", async (t) => {
  const samples = [
    { tokens: [4, 1, 8, 2], capacity: 30, multiplier: 5 },
    { tokens: [0, 5, 3, 7, 1], capacity: 40, multiplier: 1.5 },
  ];
  for (const sample of samples) {
    const items = sample.tokens.map((tokens) => tool(tokens));
    for (let cuts = 0; cuts < 1 << (items.length - 1); cuts += 1) {
      const groups = [];
      let start = 0;
      for (let index = 0; index < items.length - 1; index += 1) {
        if (cuts & (1 << index)) {
          groups.push({
            id: `g${groups.length}`,
            itemIndexes: items
              .slice(start, index + 1)
              .map((_, offset) => start + offset),
          });
          start = index + 1;
        }
      }
      groups.push({
        id: `g${groups.length}`,
        itemIndexes: items.slice(start).map((_, offset) => start + offset),
      });
      const input = {
        items,
        totalContext: sample.capacity,
        multiplier: sample.multiplier,
      };
      for (const boundary of [1, 10, 20, 40, 80]) {
        await t.test(
          `${sample.tokens.join(",")}; cuts ${cuts}; boundary ${boundary}`,
          () => {
            const actual = calculateEssentialDeferralGroups(
              input,
              boundary,
              groups,
            );
            const expected = bruteEssential(input, boundary, groups);
            assert.deepEqual(
              {
                status: actual.status,
                count: actual.count,
                requiredGroupIds: actual.requiredGroupIds,
                interchangeableGroupIds: actual.interchangeableGroupIds,
                excludedGroupIds: actual.excludedGroupIds,
              },
              expected,
            );
          },
        );
      }
    }
  }
});

test("uses displayed half-up boundaries strictly and preserves original capacity", () => {
  const input = { items: [tool(9_784)], totalContext: 100_000 };
  assert.equal(calculateLoadScore(input).display, "25");
  const groups = [{ id: "one", itemIndexes: [0] }];

  assert.deepEqual(calculateEssentialDeferralGroups(input, 25, groups), {
    status: "possible",
    count: 1,
    projectedScore: "0",
    requiredGroupIds: ["one"],
    interchangeableGroupIds: [],
    excludedGroupIds: [],
  });
  assert.deepEqual(calculateEssentialDeferralGroups(input, 25.1, groups), {
    status: "target-met",
    count: 0,
    projectedScore: "25",
    requiredGroupIds: [],
    interchangeableGroupIds: [],
    excludedGroupIds: [],
  });

  // Preserve original capacity with freeContext + resident item.
  const residentInput = {
    items: [tool(50, { resident: true }), tool(20)],
    freeContext: 100,
  };
  const baseline = calculateLoadScore(residentInput);
  assert.equal(baseline.contextCapacity, 150);
  const res = calculateEssentialDeferralGroups(residentInput, 117, [
    { id: "r", itemIndexes: [0] },
    { id: "e", itemIndexes: [1] },
  ]);
  assert.equal(res.status, "possible");
  assert.equal(res.count, 1);
  assert.deepEqual(res.requiredGroupIds, ["e"]);
  assert.deepEqual(res.interchangeableGroupIds, []);
  assert.deepEqual(res.excludedGroupIds, []);
  assert.equal(
    calculateLoadScore({
      ...residentInput,
      items: [
        residentInput.items[0],
        { ...residentInput.items[1], loaded: false },
      ],
    }).contextCapacity,
    150,
  );
});

test("reports unknown capacity, impossible targets and rejects invalid inputs", () => {
  assert.deepEqual(
    calculateEssentialDeferralGroups({ items: [tool(10)] }, 1, [
      { id: "x", itemIndexes: [0] },
    ]),
    {
      status: "unknown",
      count: null,
      projectedScore: "unknown",
      requiredGroupIds: [],
      interchangeableGroupIds: [],
      excludedGroupIds: [],
    },
  );

  assert.deepEqual(
    calculateEssentialDeferralGroups(
      { items: [tool(10)], totalContext: 0 },
      1,
      [{ id: "x", itemIndexes: [0] }],
    ),
    {
      status: "unknown",
      count: null,
      projectedScore: "unknown",
      requiredGroupIds: [],
      interchangeableGroupIds: [],
      excludedGroupIds: [],
    },
  );

  const retainedOnly = {
    items: [
      { kind: "skill", tokens: 10, loaded: false, inContext: true },
      tool(1_000, { definitionInContext: false }),
    ],
    freeContext: 60,
  };
  assert.deepEqual(
    calculateEssentialDeferralGroups(retainedOnly, 1, [
      { id: "a", itemIndexes: [0] },
      { id: "b", itemIndexes: [1] },
    ]),
    {
      status: "impossible",
      count: null,
      projectedScore: "42.2",
      requiredGroupIds: [],
      interchangeableGroupIds: [],
      excludedGroupIds: [],
    },
  );

  const base = { items: [tool(10), tool(20)], totalContext: 100 };
  assert.throws(
    () =>
      calculateEssentialDeferralGroups(base, -1, [
        { id: "a", itemIndexes: [0] },
      ]),
    RangeError,
  );
  assert.throws(
    () =>
      calculateEssentialDeferralGroups(base, Number.NaN, [
        { id: "a", itemIndexes: [0] },
      ]),
    RangeError,
  );
  assert.throws(
    () =>
      calculateEssentialDeferralGroups(base, 5, [{ id: "", itemIndexes: [0] }]),
    RangeError,
  );
  assert.throws(
    () =>
      calculateEssentialDeferralGroups(base, 5, [
        { id: "dup", itemIndexes: [0] },
        { id: "dup", itemIndexes: [1] },
      ]),
    RangeError,
  );
  assert.throws(
    () =>
      calculateEssentialDeferralGroups(base, 5, [
        { id: "a", itemIndexes: [0] },
        { id: "b", itemIndexes: [0] },
      ]),
    RangeError,
  );
  assert.throws(
    () =>
      calculateEssentialDeferralGroups(base, 5, [
        { id: "a", itemIndexes: [0, 0] },
      ]),
    RangeError,
  );
  assert.throws(
    () =>
      calculateEssentialDeferralGroups(base, 5, [
        { id: "a", itemIndexes: [2] },
      ]),
    RangeError,
  );
  assert.throws(
    () =>
      calculateEssentialDeferralGroups(base, 5, [
        { id: "a", itemIndexes: [0.5] },
      ]),
    RangeError,
  );
});

test("handles large group sets without enumerating subsets", () => {
  const tokens = [10_000, ...Array(20).fill(500), ...Array(40).fill(10)];
  const input = {
    items: tokens.map((t) => tool(t)),
    totalContext: 100_000,
    multiplier: 5,
  };
  const groups = tokens.map((_, index) => ({
    id: `g${String(index).padStart(2, "0")}`,
    itemIndexes: [index],
  }));

  // Removing g00 alone yields 56.0: at boundary 56, any second group finishes the drop.
  const atBoundary = calculateEssentialDeferralGroups(input, 56, groups);
  assert.equal(atBoundary.status, "possible");
  assert.equal(atBoundary.count, 2);
  assert.deepEqual(atBoundary.requiredGroupIds, ["g00"]);
  assert.deepEqual(
    atBoundary.interchangeableGroupIds,
    groups.slice(1).map(({ id }) => id),
  );
  assert.deepEqual(atBoundary.excludedGroupIds, []);

  // At boundary 55, g00 is required, the 500-token groups are interchangeable, and 10-token groups are excluded.
  const belowBoundary = calculateEssentialDeferralGroups(input, 55, groups);
  assert.equal(belowBoundary.status, "possible");
  assert.equal(belowBoundary.count, 2);
  assert.deepEqual(belowBoundary.requiredGroupIds, ["g00"]);
  assert.deepEqual(
    belowBoundary.interchangeableGroupIds,
    groups.slice(1, 21).map(({ id }) => id),
  );
  assert.deepEqual(
    belowBoundary.excludedGroupIds,
    groups.slice(21).map(({ id }) => id),
  );

  const aboveBoundary = calculateEssentialDeferralGroups(input, 56.1, groups);
  assert.equal(aboveBoundary.status, "possible");
  assert.equal(aboveBoundary.count, 1);
  assert.deepEqual(aboveBoundary.requiredGroupIds, ["g00"]);
  assert.deepEqual(aboveBoundary.interchangeableGroupIds, []);
  assert.deepEqual(
    aboveBoundary.excludedGroupIds,
    groups.slice(1).map(({ id }) => id),
  );
});
