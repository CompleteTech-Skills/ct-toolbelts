import assert from "node:assert/strict";
import test from "node:test";
import { evaluateSmallerLoadMaximumItemCount } from "../packages/core/src/smaller-load-maximum-item-count.ts";
import { planUnattendedLoad } from "../packages/core/src/smaller-load.ts";

const item = (id, tokens, kind = "tool") => ({
  id,
  name: `Item ${id}`,
  kind,
  tokens,
});

const context = { totalContext: 100_000, alreadyLoaded: [] };

test("finds the largest fitting smallest-first prefix and returns IDs in request order", () => {
  const requested = [
    item("large", 30_000),
    item("small", 1_000),
    item("middle", 8_000),
  ];

  const result = evaluateSmallerLoadMaximumItemCount(requested, context);

  assert.equal(result.status, "ok");
  assert.equal(result.summary, "some-fit");
  assert.deepEqual(result.selectedIds, ["small", "middle"]);
  assert.equal(result.count, 2);
  assert.deepEqual(result.sortedIds, ["small", "middle", "large"]);
  assert.equal(result.rejectedAddition.id, "large");
  assert.equal(result.rejectedAddition.score.display, "99");
  assert.equal(result.rejectedAddition.limit, 75);
  assert.match(result.rejectedAddition.reason, /score 99.*limit 75/);
  assert.match(result.message, /waiting request is unchanged/i);
  assert.match(result.message, /do not confirm/i);
});

test("handles equal sizes deterministically, zero-token items, and nothing fitting", () => {
  const requested = [
    item("tie-b", 0),
    item("too-large", 40_000),
    item("tie-a", 0),
  ];
  const result = evaluateSmallerLoadMaximumItemCount(requested, context);

  assert.equal(result.status, "ok");
  assert.equal(result.summary, "some-fit");
  assert.deepEqual(result.sortedIds, ["tie-a", "tie-b", "too-large"]);
  assert.deepEqual(result.selectedIds, ["tie-b", "tie-a"]);

  const none = evaluateSmallerLoadMaximumItemCount(
    [item("only", 29_780)],
    context,
  );
  assert.equal(none.status, "ok");
  assert.equal(none.summary, "none-fit");
  assert.equal(none.count, 0);
  assert.deepEqual(none.selectedIds, []);
  assert.equal(none.rejectedAddition.score.display, "75");
  assert.match(none.message, /nothing fits/i);
});

test("uses custom score settings and honors half-up displayed threshold crossings", () => {
  const custom = {
    totalContext: 100_000,
    alreadyLoaded: [],
    settings: {
      warning: 20,
      slowDown: 40,
      multiplier: 4,
      strongWarning: 60,
    },
  };
  const customResult = evaluateSmallerLoadMaximumItemCount(
    [item("small", 1_000), item("large", 30_000)],
    custom,
  );
  assert.equal(customResult.status, "ok");
  assert.equal(customResult.limit, 60);
  assert.deepEqual(customResult.selectedIds, ["small"]);
  assert.equal(customResult.rejectedAddition.limit, 60);

  const halfUp = evaluateSmallerLoadMaximumItemCount(
    [item("first", 29_780)],
    context,
  );
  const direct = planUnattendedLoad([item("first", 29_780)], context, [
    "first",
  ]);
  assert.equal(direct.status, "waiting");
  assert.equal(halfUp.summary, "none-fit");
  assert.equal(halfUp.rejectedAddition.score.rawScore, 74.95);
  assert.equal(halfUp.rejectedAddition.score.display, "75");
});

test("returns unknown when capacity is unknown and keeps already loaded items fixed", () => {
  const requested = [item("a", 100), item("b", 200)];
  const unknown = evaluateSmallerLoadMaximumItemCount(requested, {
    alreadyLoaded: [],
  });
  assert.equal(unknown.status, "ok");
  assert.equal(unknown.summary, "unknown");
  assert.deepEqual(unknown.selectedIds, []);
  assert.equal(unknown.count, null);

  const loadedFixed = evaluateSmallerLoadMaximumItemCount(requested, {
    totalContext: 100_000,
    alreadyLoaded: [{ kind: "skill", tokens: 29_600, loaded: true }],
  });
  assert.equal(loadedFixed.summary, "none-fit");
  assert.equal(loadedFixed.rejectedAddition.score.itemCount, 2);
  assert.deepEqual(loadedFixed.selectedIds, []);
});

test("matches exhaustive subset search for small additive fixture sets", async (t) => {
  const fixtures = [
    [0, 0, 0, 0],
    [0, 1_000, 8_000, 20_000],
    [5_000, 5_000, 10_000, 15_000],
    [10_000, 12_000, 14_000, 16_000],
  ];

  for (const [fixtureIndex, sizes] of fixtures.entries()) {
    await t.test(`fixture ${fixtureIndex + 1}`, () => {
      const requested = sizes.map((tokens, index) =>
        item(`id-${index}`, tokens),
      );
      let maxCount = 0;
      for (let mask = 0; mask < 1 << requested.length; mask += 1) {
        const ids = requested
          .filter((_entry, index) => (mask & (1 << index)) !== 0)
          .map((entry) => entry.id);
        if (ids.length === 0) continue;
        const plan = planUnattendedLoad(requested, context, ids);
        if (plan.status === "go-ahead")
          maxCount = Math.max(maxCount, ids.length);
      }

      const result = evaluateSmallerLoadMaximumItemCount(requested, context);
      assert.equal(result.count, maxCount);
      assert.deepEqual(
        result.selectedIds,
        requested
          .filter((entry) => result.selectedIds.includes(entry.id))
          .map((entry) => entry.id),
      );
    });
  }
});
