import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateWholeGroupDeferrals } from "../packages/core/src/score-whole-group-deferrals.ts";
import { calculateGroupSplitCost } from "../packages/core/src/score-group-split-cost.ts";

const tool = (tokens, extra = {}) => ({
  kind: "tool",
  tokens,
  loaded: true,
  ...extra,
});

function replay(input, removedIndexes) {
  const removed = new Set(removedIndexes);
  return calculateLoadScore({
    ...input,
    items: input.items.map((item, index) =>
      removed.has(index) ? { ...item, loaded: false } : item,
    ),
  });
}

test("compares noncontiguous groups against their eligible members as singletons", () => {
  const input = {
    items: [tool(10), tool(8), tool(4), tool(10)],
    totalContext: 100,
    multiplier: 5,
  };
  const groups = [
    { id: "outer", itemIndexes: [0, 3] },
    { id: "inner", itemIndexes: [1, 2] },
  ];
  const expectedWhole = calculateWholeGroupDeferrals(input, 50, groups);
  const result = calculateGroupSplitCost(input, 50, groups);

  assert.equal(result.baselineScore, calculateLoadScore(input).display);
  assert.equal(result.displayedBoundary, 50);
  assert.equal(result.difference.basis, "group-count-minimizing-choices");

  assert.equal(result.whole.status, expectedWhole.status);
  assert.deepEqual(result.whole.groupIds, expectedWhole.groupIds);
  assert.equal(result.whole.projectedScore, expectedWhole.projectedScore);
  assert.deepEqual(result.whole.itemIndexes, [0, 3]);
  assert.equal(result.whole.itemCount, 2);
  assert.equal(result.whole.tokensDeferred, 20);
  assert.equal(
    result.whole.projectedScore,
    replay(input, result.whole.itemIndexes).display,
  );

  assert.equal(result.singletons.status, "possible");
  assert.equal(result.singletons.itemCount, 2);
  assert.equal(result.singletons.tokensDeferred, 20);
  assert.equal(
    result.singletons.projectedScore,
    replay(input, result.singletons.itemIndexes).display,
  );

  assert.equal(result.difference.extraItems, 0);
  assert.equal(result.difference.extraTokens, 0);
  assert.equal(result.groups[0].selectedWhole, true);
  assert.deepEqual(result.groups[0].selectedSingletonItemIndexes, [0, 3]);
  assert.equal(result.groups[1].selectedWhole, false);
  assert.deepEqual(result.groups[1].selectedSingletonItemIndexes, []);
});

test("measures extra items and tokens when a noncontiguous group forces extra items to move together", () => {
  const input = {
    items: [tool(2), tool(2), tool(20), tool(2)],
    totalContext: 100,
    multiplier: 5,
  };
  const groups = [
    { id: "bundle", itemIndexes: [0, 2, 3] },
    { id: "solo", itemIndexes: [1] },
  ];
  const result = calculateGroupSplitCost(input, 20, groups);

  assert.equal(result.whole.status, "possible");
  assert.deepEqual(result.whole.groupIds, ["bundle"]);
  assert.equal(result.whole.itemCount, 3);
  assert.equal(result.whole.tokensDeferred, 24);
  assert.equal(
    result.whole.projectedScore,
    replay(input, result.whole.itemIndexes).display,
  );

  assert.equal(result.singletons.status, "possible");
  assert.equal(result.singletons.itemCount, 1);
  assert.deepEqual(result.singletons.itemIndexes, [2]);
  assert.equal(result.singletons.tokensDeferred, 20);
  assert.equal(
    result.singletons.projectedScore,
    replay(input, result.singletons.itemIndexes).display,
  );

  assert.equal(result.difference.extraItems, 2);
  assert.equal(result.difference.extraTokens, 4);
  assert.equal(result.groups[0].status, "eligible");
  assert.equal(result.groups[1].status, "eligible");
});

test("reports equal contributions with different token totals using helper tie-breaking", () => {
  // capacity = 500, multiplier = 1:
  // item count weight = 500, token weight = 100.
  // "a-pair": 2 items of 0 tokens => 2*500 + 0 = 1000
  // "z-single": 1 item of 5 tokens => 1*500 + 500 = 1000
  const input = {
    items: [tool(5), tool(0), tool(0)],
    totalContext: 500,
    multiplier: 1,
  };
  const groups = [
    { id: "z-single", itemIndexes: [0] },
    { id: "a-pair", itemIndexes: [1, 2] },
  ];
  const result = calculateGroupSplitCost(input, 1.1, groups);

  assert.equal(result.whole.status, "possible");
  assert.deepEqual(result.whole.groupIds, ["a-pair"]);
  assert.equal(result.whole.itemCount, 2);
  assert.equal(result.whole.tokensDeferred, 0);

  assert.equal(result.singletons.status, "possible");
  assert.deepEqual(result.singletons.itemIndexes, [0]);
  assert.equal(result.singletons.itemCount, 1);
  assert.equal(result.singletons.tokensDeferred, 5);

  // Difference can be negative for tokens because the helper minimizes group count, not tokens.
  assert.equal(result.difference.extraItems, 1);
  assert.equal(result.difference.extraTokens, -5);
  assert.equal(result.difference.basis, "group-count-minimizing-choices");
});

test("distinguishes resident-blocked groups from non-resident blocked and expensive eligible groups", () => {
  const input = {
    items: [
      tool(40, { resident: true }),
      tool(15),
      { kind: "skill", tokens: 12, loaded: false, inContext: true },
      tool(10),
      tool(100),
      tool(5, { definitionInContext: false }),
    ],
    freeContext: 200,
    multiplier: 5,
  };
  const groups = [
    { id: "with-resident", itemIndexes: [0, 1] },
    { id: "with-retained", itemIndexes: [2, 3] },
    { id: "expensive-eligible", itemIndexes: [4] },
    { id: "hidden-definition", itemIndexes: [5] },
    { id: "empty-group", itemIndexes: [] },
  ];
  // Score with all 5 present items: resident(40) + tool(15) + retained(12) + tool(10) + tool(100) = 177 tokens
  // capacity = 200 + 40 = 240. Raw = (5 + 5 * 177/240 * 100) / 2 = (5 + 368.75) / 2 = 186.875 => "186.9".
  // Removing only [4] (100 tokens) leaves 77 tokens, 4 items => (4 + 5*77/240*100)/2 = 82.208 => "82.2".
  const result = calculateGroupSplitCost(input, 100, groups);

  const byId = new Map(result.groups.map((g) => [g.id, g]));

  assert.equal(byId.get("with-resident").status, "blocked-resident");
  assert.deepEqual(byId.get("with-resident").residentItemIndexes, [0]);
  assert.deepEqual(byId.get("with-resident").eligibleItemIndexes, [1]);
  assert.deepEqual(byId.get("with-resident").blockedItemIndexes, [0]);
  assert.equal(byId.get("with-resident").totalTokens, 55);
  assert.equal(byId.get("with-resident").selectedWhole, false);
  assert.deepEqual(byId.get("with-resident").selectedSingletonItemIndexes, []);

  assert.equal(byId.get("with-retained").status, "blocked-non-removable");
  assert.deepEqual(byId.get("with-retained").residentItemIndexes, []);
  assert.deepEqual(byId.get("with-retained").eligibleItemIndexes, [3]);
  assert.deepEqual(byId.get("with-retained").blockedItemIndexes, [2]);
  assert.equal(byId.get("with-retained").selectedWhole, false);
  assert.deepEqual(byId.get("with-retained").selectedSingletonItemIndexes, []);

  assert.equal(byId.get("expensive-eligible").status, "eligible");
  assert.deepEqual(byId.get("expensive-eligible").residentItemIndexes, []);
  assert.deepEqual(byId.get("expensive-eligible").blockedItemIndexes, []);
  assert.equal(byId.get("expensive-eligible").totalTokens, 100);
  assert.equal(byId.get("expensive-eligible").selectedWhole, true);
  assert.deepEqual(
    byId.get("expensive-eligible").selectedSingletonItemIndexes,
    [4],
  );

  assert.equal(byId.get("hidden-definition").status, "blocked-non-removable");
  assert.deepEqual(byId.get("hidden-definition").residentItemIndexes, []);
  assert.deepEqual(byId.get("hidden-definition").eligibleItemIndexes, []);

  assert.equal(byId.get("empty-group").status, "empty");

  assert.equal(result.whole.status, "possible");
  assert.deepEqual(result.whole.groupIds, ["expensive-eligible"]);
  assert.equal(result.singletons.status, "possible");
  assert.deepEqual(result.singletons.itemIndexes, [4]);
});

test("handles mixed eligibility where whole group is impossible but singletons can meet the boundary", () => {
  const input = {
    items: [tool(20, { resident: true }), tool(30)],
    freeContext: 100,
    multiplier: 5,
  };
  const groups = [{ id: "mixed", itemIndexes: [0, 1] }];
  const result = calculateGroupSplitCost(input, 60, groups);

  assert.equal(result.whole.status, "impossible");
  assert.equal(result.whole.choiceCount, null);
  assert.equal(result.whole.itemCount, null);
  assert.equal(result.whole.tokensDeferred, null);

  assert.equal(result.singletons.status, "possible");
  assert.equal(result.singletons.itemCount, 1);
  assert.deepEqual(result.singletons.itemIndexes, [1]);
  assert.equal(result.singletons.tokensDeferred, 30);
  assert.equal(
    result.singletons.projectedScore,
    replay(input, result.singletons.itemIndexes).display,
  );

  assert.equal(result.difference.extraItems, null);
  assert.equal(result.difference.extraTokens, null);
  assert.equal(result.groups[0].status, "blocked-resident");
});

test("reports unknown context without crashing or inventing costs", () => {
  const input = {
    items: [tool(10), tool(20, { resident: true })],
  };
  const groups = [
    { id: "g1", itemIndexes: [0] },
    { id: "g2", itemIndexes: [1] },
  ];
  const result = calculateGroupSplitCost(input, 25, groups);

  assert.equal(result.baselineScore, "unknown");
  assert.equal(result.whole.status, "unknown");
  assert.equal(result.whole.projectedScore, "unknown");
  assert.equal(result.whole.itemCount, null);
  assert.equal(result.whole.tokensDeferred, null);
  assert.equal(result.singletons.status, "unknown");
  assert.equal(result.singletons.projectedScore, "unknown");
  assert.equal(result.singletons.itemCount, null);
  assert.equal(result.singletons.tokensDeferred, null);
  assert.equal(result.difference.extraItems, null);
  assert.equal(result.difference.extraTokens, null);
  assert.equal(result.groups[0].status, "eligible");
  assert.equal(result.groups[1].status, "blocked-resident");
});

test("follows half-up displayed rounding at boundary crossings", () => {
  // With totalContext = 100_000, multiplier = 5:
  // tool(9784) alone has rawScore = (1 + 5*9.784)/2 = 24.96 => displays "25" (not < 25).
  // tool(9780) alone has rawScore = (1 + 5*9.78)/2 = 24.95 => displays "25" (not < 25).
  // tool(9779) alone has rawScore = (1 + 5*9.779)/2 = 24.9475 => displays "24.9" (< 25).
  const input = {
    items: [tool(9779), tool(4), tool(1)],
    totalContext: 100_000,
    multiplier: 5,
  };
  const groups = [
    { id: "base", itemIndexes: [0] },
    { id: "nudge", itemIndexes: [1, 2] },
  ];

  // Removing just item 2 (1 token) drops 9784 -> 9783, rawScore = (2 + 5*9.783)/2 = 25.4575 -> "25.5"
  // Removing group "base" leaves [4, 1], rawScore = (2 + 5*0.005)/2 = 1.0125 -> "1"
  const atBoundary = calculateGroupSplitCost(input, 25, groups);
  assert.equal(atBoundary.whole.status, "possible");
  assert.deepEqual(atBoundary.whole.groupIds, ["base"]);
  assert.equal(
    atBoundary.whole.projectedScore,
    replay(input, atBoundary.whole.itemIndexes).display,
  );
  assert.ok(Number(atBoundary.whole.projectedScore) < 25);

  const exactSingle = {
    items: [tool(9780), tool(4)],
    totalContext: 100_000,
    multiplier: 5,
  };
  const exactGroups = [
    { id: "tiny", itemIndexes: [1] },
    { id: "anchor", itemIndexes: [0] },
  ];
  // Removing tiny leaves [9780], rawScore = (1 + 5*9.78)/2 = 24.95 => displayed "25", NOT < 25.
  // So singletons must defer anchor (or both) to cross below 25.
  assert.equal(replay(exactSingle, [1]).display, "25");
  const crossed = calculateGroupSplitCost(exactSingle, 25, exactGroups);
  assert.equal(crossed.whole.status, "possible");
  assert.deepEqual(crossed.whole.groupIds, ["anchor"]);
  assert.equal(crossed.singletons.status, "possible");
  assert.deepEqual(crossed.singletons.itemIndexes, [0]);
  assert.ok(Number(crossed.whole.projectedScore) < 25);
  assert.ok(Number(crossed.singletons.projectedScore) < 25);
});

test("handles target-met without mutating input or groups", () => {
  const input = {
    items: [tool(10), tool(20)],
    totalContext: 1000,
    multiplier: 5,
  };
  const groups = [{ id: "all", itemIndexes: [0, 1] }];
  const snapshot = structuredClone({ input, groups });

  const result = calculateGroupSplitCost(input, 50, groups);
  assert.equal(result.whole.status, "target-met");
  assert.equal(result.whole.choiceCount, 0);
  assert.equal(result.whole.itemCount, 0);
  assert.equal(result.whole.tokensDeferred, 0);
  assert.equal(result.singletons.status, "target-met");
  assert.equal(result.singletons.choiceCount, 0);
  assert.equal(result.singletons.itemCount, 0);
  assert.equal(result.singletons.tokensDeferred, 0);
  assert.equal(result.difference.extraItems, 0);
  assert.equal(result.difference.extraTokens, 0);
  assert.deepEqual({ input, groups }, snapshot);
});

test("rejects invalid boundaries and overlapping groups via calculateWholeGroupDeferrals", () => {
  const input = { items: [tool(10), tool(20)], totalContext: 100 };
  assert.throws(() => calculateGroupSplitCost(input, -1, []), RangeError);
  assert.throws(
    () =>
      calculateGroupSplitCost(input, 10, [
        { id: "a", itemIndexes: [0] },
        { id: "b", itemIndexes: [0] },
      ]),
    RangeError,
  );
});
