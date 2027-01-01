import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateScoreMixedItemFit } from "../packages/core/src/score-mixed-item-fit.ts";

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

function countedItems(group) {
  return group.items.filter(
    (item) =>
      item.inContext !== false &&
      (item.loaded || item.inContext) &&
      !(item.kind === "tool" && item.definitionInContext === false),
  ).length;
}

function enumerate(initial, groups, threshold = 25) {
  let maxItems = -1;
  const optimumIds = [];
  for (let mask = 0; mask < 2 ** groups.length; mask += 1) {
    const selected = groups.filter((_, index) => (mask & (1 << index)) !== 0);
    const itemCount = selected.reduce(
      (sum, group) => sum + countedItems(group),
      0,
    );
    const replay = calculateLoadScore({
      ...initial,
      items: [
        ...initial.items,
        ...selected.flatMap((group) =>
          group.items.map((item) => ({ ...item, resident: false })),
        ),
      ],
    });
    if (Number(replay.display) < threshold) {
      if (itemCount > maxItems) {
        maxItems = itemCount;
        optimumIds.length = 0;
      }
      if (itemCount === maxItems) {
        optimumIds.push(selected.map(({ id }) => id).sort());
      }
    }
  }
  return { maxItems, optimumIds };
}

function assertMatchesOracle(initial, groups, threshold = 25) {
  const expected = enumerate(initial, groups, threshold);
  const actual = calculateScoreMixedItemFit(initial, groups, threshold);
  assert.equal(actual.status, "fit");
  assert.equal(actual.maxItems, expected.maxItems);
  assert.ok(
    expected.optimumIds.some(
      (ids) =>
        JSON.stringify(ids) ===
        JSON.stringify([...actual.selectedGroupIds].sort()),
    ),
    `selected groups ${actual.selectedGroupIds} are not an enumerated optimum`,
  );

  const byId = new Map(groups.map((group) => [group.id, group]));
  const replayed = calculateLoadScore({
    ...initial,
    items: [
      ...initial.items,
      ...actual.selectedGroupIds.flatMap((id) =>
        byId.get(id).items.map((item) => ({ ...item, resident: false })),
      ),
    ],
  });
  assert.equal(replayed.display, actual.display);
  assert.ok(Number(replayed.display) < threshold);
  return actual;
}

test("compacted unchanged residents preserve mixed fit and keep changed measurements explicit", () => {
  const unchanged = [
    tool(2_000, { resident: true }),
    skill(4_000, { resident: true }),
  ];
  const changed = [
    tool(900, { resident: true, residentTokens: 500 }),
    skill(700, {
      loaded: false,
      inContext: true,
      resident: true,
      residentTokens: 300,
    }),
  ];
  const explicit = {
    items: [...unchanged, ...changed],
    freeContext: 26_000,
    multiplier: 1,
  };
  const compacted = {
    items: changed,
    freeContext: 26_000,
    residentCount: 2,
    residentTokens: 6_000,
    multiplier: 1,
  };
  const groups = [
    { id: "small-tools", items: [tool(80), tool(100)] },
    { id: "mixed", items: [skill(120), tool(90)] },
    { id: "large", items: [skill(500), skill(500), tool(400)] },
    { id: "single", items: [tool(60)] },
  ];

  const explicitFit = assertMatchesOracle(explicit, groups);
  const compactedFit = assertMatchesOracle(compacted, groups);
  assert.equal(compactedFit.maxItems, explicitFit.maxItems);
  assert.equal(compactedFit.display, explicitFit.display);
  assert.equal(compactedFit.selectedGroupIds.length > 0, true);
  assert.equal(compacted.items.length, 2);

  const boundaryGroup = [{ id: "too-large", items: [tool(7_300)] }];
  for (const initial of [explicit, compacted]) {
    const score = calculateLoadScore({
      ...initial,
      items: [...initial.items, ...boundaryGroup[0].items],
    });
    assert.equal(score.display, "25.2");
    const fit = assertMatchesOracle(initial, boundaryGroup);
    assert.equal(fit.maxItems, 0);
    assert.deepEqual(fit.selectedGroupIds, []);
  }
});

test("handles 6,000 resident tokens with 26,000 free tokens", () => {
  const initial = {
    items: [],
    freeContext: 26_000,
    residentCount: 6,
    residentTokens: 6_000,
    multiplier: 1,
  };
  const groups = [
    { id: "a", items: [tool(2_500), skill(2_500)] },
    { id: "b", items: [tool(3_000)] },
    { id: "c", items: [skill(1_000), tool(1_000), skill(1_000)] },
  ];
  assertMatchesOracle(initial, groups);
});

test("handles zero free space, invisible tool definitions, and tied costs", () => {
  const initial = {
    items: [tool(200, { definitionInContext: false })],
    freeContext: 0,
    residentCount: 2,
    residentTokens: 100,
    multiplier: 0,
  };
  const groups = [
    { id: "hidden", items: [tool(1, { definitionInContext: false })] },
    { id: "tie-a", items: [skill(20), tool(30)] },
    { id: "tie-b", items: [tool(30), skill(20)] },
    { id: "one", items: [skill(1)] },
  ];
  const fit = assertMatchesOracle(initial, groups);
  assert.equal(fit.selectedGroupIds.includes("hidden"), false);
});

test("uses the displayed threshold when a compacted baseline is near rounding", () => {
  const initial = {
    items: [],
    totalContext: 1_000,
    residentCount: 1,
    residentTokens: 95.78,
    multiplier: 5,
  };
  const groups = [{ id: "rounds-to-boundary", items: [tool(0.06)] }];
  const score = calculateLoadScore({ ...initial, items: groups[0].items });
  assert.ok(Math.abs(score.rawScore - 24.96) < 1e-10);
  assert.equal(score.display, "25");
  const fit = assertMatchesOracle(initial, groups);
  assert.equal(fit.maxItems, 0);
  assert.deepEqual(fit.selectedGroupIds, []);
});
