import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateWholeGroupDeferrals } from "../packages/core/src/score-whole-group-deferrals.ts";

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

function exhaustiveMinimum(input, boundary, groups) {
  const baseline = calculateLoadScore(input);
  if (baseline.display === "unknown") {
    return { status: "unknown", count: null, projectedScore: "unknown" };
  }
  if (Number(baseline.display) < boundary) {
    return { status: "target-met", count: 0, projectedScore: baseline.display };
  }
  let best = null;
  let allDisplay = baseline.display;
  const eligibleGroups = groups.filter(
    (g) =>
      g.itemIndexes.length > 0 &&
      g.itemIndexes.every((index) => {
        const item = input.items[index];
        return (
          item.loaded &&
          !item.resident &&
          item.inContext === undefined &&
          item.residentTokens === undefined &&
          !(item.kind === "tool" && item.definitionInContext === false)
        );
      }),
  );
  if (eligibleGroups.length > 0) {
    allDisplay = replay(
      input,
      eligibleGroups,
      eligibleGroups.map((g) => g.id),
    ).display;
  }
  for (let mask = 1; mask < 1 << eligibleGroups.length; mask += 1) {
    const selected = eligibleGroups.filter((_, index) => mask & (1 << index));
    if (best && selected.length >= best.count) continue;
    const score = replay(
      input,
      eligibleGroups,
      selected.map(({ id }) => id),
    );
    if (Number(score.display) < boundary) {
      best = {
        status: "possible",
        count: selected.length,
        projectedScore: score.display,
      };
    }
  }
  return (
    best ?? { status: "impossible", count: null, projectedScore: allDisplay }
  );
}

test("replays the five decisions.md examples including 56.9 and mid-session 85, plus zero and unknown capacity", () => {
  const startExamples = [
    { tokens: 900, capacity: 1_000_000, display: "14.5" },
    { tokens: 300, capacity: 200_000, display: "17.5" },
    { tokens: 900, capacity: 200_000, display: "32.5" },
    { tokens: 300, capacity: 32_000, display: "56.9" },
  ];
  for (const ex of startExamples) {
    const input = {
      items: Array.from({ length: 20 }, () => tool(ex.tokens)),
      totalContext: ex.capacity,
    };
    assert.equal(calculateLoadScore(input).display, ex.display);
    assert.deepEqual(calculateWholeGroupDeferrals(input, 0, []), {
      status: "impossible",
      count: null,
      groupIds: [],
      projectedScore: ex.display,
    });
    const exactBoundary = Number(ex.display);
    assert.deepEqual(calculateWholeGroupDeferrals(input, exactBoundary, []), {
      status: "impossible",
      count: null,
      groupIds: [],
      projectedScore: ex.display,
    });
    assert.deepEqual(
      calculateWholeGroupDeferrals(input, exactBoundary + 0.1, []),
      {
        status: "target-met",
        count: 0,
        groupIds: [],
        projectedScore: ex.display,
      },
    );
  }

  // Mid-session 85: 20 tools of 900 tokens, 60K free before this load
  const midSession = {
    items: Array.from({ length: 20 }, () => tool(900)),
    freeContext: 60_000,
  };
  assert.equal(calculateLoadScore(midSession).display, "85");
  assert.deepEqual(calculateWholeGroupDeferrals(midSession, 85, []), {
    status: "impossible",
    count: null,
    groupIds: [],
    projectedScore: "85",
  });
  const midGroups = Array.from({ length: 5 }, (_, i) => ({
    id: `g${i}`,
    itemIndexes: [i * 4, i * 4 + 1, i * 4 + 2, i * 4 + 3],
  }));
  const midCut = calculateWholeGroupDeferrals(midSession, 75, midGroups);
  assert.equal(midCut.status, "possible");
  assert.equal(midCut.count, 1);
  assert.deepEqual(midCut.groupIds, ["g0"]);
  assert.equal(
    midCut.projectedScore,
    replay(midSession, midGroups, midCut.groupIds).display,
  );
  assert.ok(Number(midCut.projectedScore) < 75);

  // Zero capacity and unknown capacity
  assert.deepEqual(
    calculateWholeGroupDeferrals({ items: [tool(100)], totalContext: 0 }, 50, [
      { id: "a", itemIndexes: [0] },
    ]),
    { status: "unknown", count: null, groupIds: [], projectedScore: "unknown" },
  );
  assert.deepEqual(
    calculateWholeGroupDeferrals({ items: [tool(100)], freeContext: 0 }, 50, [
      { id: "a", itemIndexes: [0] },
    ]),
    { status: "unknown", count: null, groupIds: [], projectedScore: "unknown" },
  );
  assert.deepEqual(
    calculateWholeGroupDeferrals({ items: [tool(100)] }, 50, [
      { id: "a", itemIndexes: [0] },
    ]),
    { status: "unknown", count: null, groupIds: [], projectedScore: "unknown" },
  );
});

test("uses exact half-up displayed tenths strictly against boundary", () => {
  // 1 tool of 9784 / 100000: raw = (1 + 5 * 9.784) / 2 = 24.96 -> displays as 25
  const input = { items: [tool(9_784)], totalContext: 100_000 };
  assert.equal(calculateLoadScore(input).display, "25");
  const groups = [{ id: "g", itemIndexes: [0] }];
  assert.deepEqual(calculateWholeGroupDeferrals(input, 25, groups), {
    status: "possible",
    count: 1,
    groupIds: ["g"],
    projectedScore: "0",
  });
  assert.deepEqual(calculateWholeGroupDeferrals(input, 24.99, groups), {
    status: "possible",
    count: 1,
    groupIds: ["g"],
    projectedScore: "0",
  });
  assert.deepEqual(calculateWholeGroupDeferrals(input, 25.01, groups), {
    status: "target-met",
    count: 0,
    groupIds: [],
    projectedScore: "25",
  });
});

test("keeps retained text and measured residents fixed and excludes hidden definitions", () => {
  const input = {
    items: [
      tool(200),
      skill(150, { loaded: false, inContext: true }),
      tool(500, { resident: true }),
      tool(300, { resident: true, residentTokens: 250 }),
      tool(9_000, { definitionInContext: false }),
      tool(100),
    ],
    freeContext: 1_000,
  };
  const groups = [
    { id: "removable-a", itemIndexes: [0] },
    { id: "retained", itemIndexes: [1] },
    { id: "resident-a", itemIndexes: [2] },
    { id: "resident-b", itemIndexes: [3] },
    { id: "hidden", itemIndexes: [4] },
    { id: "removable-b", itemIndexes: [5] },
    { id: "mixed", itemIndexes: [] },
  ];
  const baseline = calculateLoadScore(input);
  assert.equal(baseline.contextCapacity, 1_750);
  const result = calculateWholeGroupDeferrals(input, 1, groups);
  assert.equal(result.status, "impossible");
  assert.deepEqual(result.groupIds, []);
  const afterAllRemovable = replay(input, groups, [
    "removable-a",
    "removable-b",
  ]);
  assert.equal(result.projectedScore, afterAllRemovable.display);
  assert.equal(afterAllRemovable.contextCapacity, 1_750);
});

test("uses exact measured capacity with freeContext and residentTokens", () => {
  // freeContext + residentTokens with decimals that differ from naive float addition
  const input = {
    items: [tool(0.1, { resident: true }), tool(0.2), tool(0.2)],
    freeContext: 0.2,
  };
  const groups = [
    { id: "b", itemIndexes: [1] },
    { id: "a", itemIndexes: [2] },
  ];
  const baseline = calculateLoadScore(input);
  assert.equal(baseline.display, "418.2");
  const oneCut = calculateWholeGroupDeferrals(input, 251.1, groups);
  assert.equal(oneCut.status, "possible");
  assert.equal(oneCut.count, 1);
  assert.deepEqual(oneCut.groupIds, ["a"]);
  assert.equal(oneCut.projectedScore, replay(input, groups, ["a"]).display);
  const twoCuts = calculateWholeGroupDeferrals(input, 251, groups);
  assert.equal(twoCuts.status, "possible");
  assert.equal(twoCuts.count, 2);
  assert.deepEqual(twoCuts.groupIds, ["a", "b"]);
  assert.equal(
    twoCuts.projectedScore,
    replay(input, groups, ["a", "b"]).display,
  );
});

test("matches exhaustive subset enumeration across uneven groups, fractional multipliers, ties, and impossible targets", async (t) => {
  const cases = [
    {
      name: "uneven sizes with default multiplier",
      input: {
        items: [tool(12), tool(3), tool(3), tool(8), tool(1), tool(1), tool(1)],
        totalContext: 100,
      },
      groups: [
        { id: "single-big", itemIndexes: [0] },
        { id: "pair", itemIndexes: [1, 2] },
        { id: "single-mid", itemIndexes: [3] },
        { id: "triple", itemIndexes: [4, 5, 6] },
      ],
      boundaries: [0, 10, 25, 45, 70, 90],
    },
    {
      name: "fractional multiplier and exact weight ties",
      input: {
        items: [
          tool(50),
          tool(0),
          tool(0),
          tool(0),
          tool(0),
          tool(25),
          tool(25),
        ],
        totalContext: 100,
        multiplier: 0.01,
      },
      groups: [
        { id: "z-single", itemIndexes: [0] },
        { id: "c-pair", itemIndexes: [1, 2] },
        { id: "a-pair", itemIndexes: [3, 4] },
        { id: "b-pair", itemIndexes: [5, 6] },
      ],
      boundaries: [0.5, 2, 2.8, 3.2, 4],
    },
    {
      name: "mixed removable, retained, resident, and hidden groups with freeContext",
      input: {
        items: [
          tool(100),
          tool(40),
          tool(60),
          skill(25, { loaded: false, inContext: true }),
          tool(80, { resident: true }),
          tool(500, { definitionInContext: false }),
          tool(20),
        ],
        freeContext: 200,
        multiplier: 2.75,
      },
      groups: [
        { id: "g1", itemIndexes: [0] },
        { id: "g2", itemIndexes: [1, 2] },
        { id: "g3", itemIndexes: [3] },
        { id: "g4", itemIndexes: [4] },
        { id: "g5", itemIndexes: [5] },
        { id: "g6", itemIndexes: [6] },
      ],
      boundaries: [10, 40, 60, 80, 120, 200],
    },
    {
      name: "decimal fractional tokens and multiplier",
      input: {
        items: [tool(1.25), tool(0.5), tool(0.75), tool(2.5), tool(0.1)],
        totalContext: 12.5,
        multiplier: 1.35,
      },
      groups: [
        { id: "d1", itemIndexes: [0] },
        { id: "d2", itemIndexes: [1, 2] },
        { id: "d3", itemIndexes: [3] },
        { id: "d4", itemIndexes: [4] },
      ],
      boundaries: [0, 5, 15, 25, 35, 50],
    },
  ];

  for (const c of cases) {
    for (const boundary of c.boundaries) {
      await t.test(`${c.name}; boundary=${boundary}`, () => {
        const actual = calculateWholeGroupDeferrals(
          c.input,
          boundary,
          c.groups,
        );
        const expected = exhaustiveMinimum(c.input, boundary, c.groups);
        assert.equal(actual.status, expected.status);
        assert.equal(actual.count, expected.count);
        if (actual.status === "possible") {
          assert.equal(actual.groupIds.length, actual.count);
          assert.equal(
            replay(c.input, c.groups, actual.groupIds).display,
            actual.projectedScore,
          );
          assert.ok(Number(actual.projectedScore) < boundary);
        } else if (actual.status === "impossible") {
          assert.equal(actual.projectedScore, expected.projectedScore);
        }
      });
    }
  }
});

test("bounds work on many groups with deterministic property-access counters", () => {
  const groupCount = 400;
  let tokenReads = 0;
  let idReads = 0;
  let indexArrayReads = 0;

  const items = Array.from({ length: groupCount }, (_, i) => {
    const value = (i * 37) % 100;
    return {
      kind: "tool",
      loaded: true,
      get tokens() {
        tokenReads += 1;
        return value;
      },
    };
  });

  const groups = Array.from({ length: groupCount }, (_, i) => {
    const id = `group-${String(i).padStart(4, "0")}`;
    const itemIndexes = [i];
    return {
      get id() {
        idReads += 1;
        return id;
      },
      get itemIndexes() {
        indexArrayReads += 1;
        return itemIndexes;
      },
    };
  });

  const result = calculateWholeGroupDeferrals(
    { items, totalContext: 100_000 },
    10,
    groups,
  );
  assert.equal(result.status, "possible");
  assert.ok(
    result.count !== null && result.count > 0 && result.count <= groupCount,
  );
  assert.equal(result.groupIds.length, result.count);
  assert.ok(Number(result.projectedScore) < 10);

  // Each item's tokens is read exactly once (no recomputation inside sort or prefix loop).
  assert.equal(tokenReads, groupCount);
  // Each group's itemIndexes getter is read exactly once.
  assert.equal(indexArrayReads, groupCount);
  // Each group's id is read only O(1) times per group (validation + construction), not O(G log G).
  assert.ok(idReads <= groupCount * 3);
});

test("validates boundary and group definitions", () => {
  const input = { items: [tool(10), tool(20)], totalContext: 100 };
  assert.throws(() => calculateWholeGroupDeferrals(input, -1, []), RangeError);
  assert.throws(
    () => calculateWholeGroupDeferrals(input, Number.NaN, []),
    RangeError,
  );
  assert.throws(
    () =>
      calculateWholeGroupDeferrals(input, 1, [{ id: "", itemIndexes: [0] }]),
    RangeError,
  );
  assert.throws(
    () =>
      calculateWholeGroupDeferrals(input, 1, [
        { id: "dup", itemIndexes: [0] },
        { id: "dup", itemIndexes: [1] },
      ]),
    RangeError,
  );
  assert.throws(
    () =>
      calculateWholeGroupDeferrals(input, 1, [
        { id: "a", itemIndexes: [0] },
        { id: "b", itemIndexes: [0] },
      ]),
    RangeError,
  );
  assert.throws(
    () =>
      calculateWholeGroupDeferrals(input, 1, [{ id: "bad", itemIndexes: [2] }]),
    RangeError,
  );
  assert.throws(
    () =>
      calculateWholeGroupDeferrals(input, 1, [
        { id: "bad", itemIndexes: [0.5] },
      ]),
    RangeError,
  );
});
