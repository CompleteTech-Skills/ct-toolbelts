import assert from "node:assert/strict";
import test from "node:test";
import { startContext } from "../packages/core/src/available-context.ts";
import { projectContextFreeReportRange } from "../packages/core/src/context-free-report-quantization.ts";

const snapshot = (items = []) => items;
const projection = (state, change, lowerFreeSpace, upperFreeSpace, residents) =>
  projectContextFreeReportRange({
    state,
    change,
    lowerFreeSpace,
    upperFreeSpace,
    residentSnapshot: residents,
  });

test("projects identical whole-token estimates through the same snapshot", () => {
  const resident = { id: "retained", kind: "skill", tokens: 100 };
  const state = startContext({
    report: { totalWindow: null, freeSpace: null },
    userSetting: null,
  });
  const result = projection(
    state,
    { type: "load", items: [{ id: "new", kind: "tool", tokens: 100 }] },
    900,
    900,
    snapshot([resident]),
  );

  assert.deepEqual(result.lower.score, result.upper.score);
  assert.equal(result.lower.availableCapacity, result.upper.availableCapacity);
  assert.equal(result.lower.label, "lower estimate");
  assert.equal(result.upper.label, "upper estimate");
  assert.equal(result.lower.availableCapacity, 1_000);
  assert.equal(result.levelStable, true);
});

test("retained items contribute to both endpoint capacities exactly once", () => {
  const resident = { id: "retained", kind: "skill", tokens: 250 };
  const state = startContext({
    report: { totalWindow: null, freeSpace: null },
    userSetting: null,
  });
  const result = projection(
    state,
    {
      type: "load",
      items: [
        { id: "retained", kind: "skill", tokens: 250 },
        { id: "new", kind: "skill", tokens: 250 },
      ],
    },
    750,
    1_250,
    snapshot([resident]),
  );

  assert.equal(result.lower.availableCapacity, 1_000);
  assert.equal(result.upper.availableCapacity, 1_500);
  assert.equal(result.lower.score.itemCount, 2);
  assert.equal(result.lower.score.tokensUsed, 500);
});

test("hidden tool definitions are excluded while expanding skills use current size", () => {
  const residents = [
    { id: "guide", kind: "skill", tokens: 100 },
    { id: "hidden", kind: "tool", tokens: 500, definitionInContext: false },
  ];
  const state = startContext({
    report: { totalWindow: null, freeSpace: null },
    userSetting: null,
  });
  const result = projection(
    state,
    {
      type: "load",
      items: [
        { id: "guide", kind: "skill", tokens: 300 },
        { id: "hidden", kind: "tool", tokens: 500, definitionInContext: false },
      ],
    },
    900,
    1_100,
    snapshot(residents),
  );

  assert.equal(result.lower.availableCapacity, 1_000);
  assert.equal(result.upper.availableCapacity, 1_200);
  assert.equal(result.lower.score.itemCount, 1);
  assert.equal(result.lower.score.tokensUsed, 300);
  assert.equal(result.lower.score.contextCapacity, 1_000);
});

test("reports unknown scores and unknown stability when capacity is zero", () => {
  const state = startContext({
    report: { totalWindow: null, freeSpace: null },
    userSetting: null,
  });
  const result = projection(
    state,
    { type: "load", items: [{ id: "new", kind: "tool", tokens: 1 }] },
    0,
    0,
    snapshot(),
  );

  assert.equal(result.lower.score.display, "unknown");
  assert.equal(result.lower.score.level, null);
  assert.equal(result.upper.score.level, null);
  assert.equal(result.levelStable, null);
});

test("detects a range straddling every rounded warning threshold", async (t) => {
  const ranges = [
    { name: "25", low: 1_000, high: 1_100, from: "good", to: "warning" },
    { name: "50", low: 500, high: 600, from: "warning", to: "slow-down" },
    {
      name: "75",
      low: 330,
      high: 340,
      from: "slow-down",
      to: "strong-warning",
    },
  ];
  for (const range of ranges) {
    await t.test(range.name, () => {
      const state = startContext({
        report: { totalWindow: null, freeSpace: null },
        userSetting: null,
      });
      const result = projection(
        state,
        { type: "load", items: [{ id: "new", kind: "tool", tokens: 100 }] },
        range.low,
        range.high,
        snapshot(),
      );

      assert.equal(result.lower.score.level, range.to);
      assert.equal(result.upper.score.level, range.from);
      assert.equal(result.levelStable, false);
    });
  }
});

test("requires ordered, non-negative whole-token estimates", () => {
  const state = startContext({
    report: { totalWindow: null, freeSpace: null },
    userSetting: null,
  });
  const change = { type: "load", items: [] };
  assert.throws(() => projection(state, change, 2, 1, snapshot()), RangeError);
  assert.throws(
    () => projection(state, change, 1.5, 2, snapshot()),
    RangeError,
  );
});
