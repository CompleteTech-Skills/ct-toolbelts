import assert from "node:assert/strict";
import test from "node:test";
import { evaluateSmallerLoadMaximumItemCount } from "../packages/core/src/smaller-load-maximum-item-count.ts";
import { planUnattendedLoad } from "../packages/core/src/smaller-load.ts";

const item = (id, tokens, kind = "tool") => ({ id, name: id, tokens, kind });
const base = { totalContext: 100_000, alreadyLoaded: [] };

function exhaustiveCount(requested, context) {
  let best = 0;
  for (let mask = 1; mask < 2 ** requested.length; mask++) {
    const ids = requested
      .filter((_, index) => mask & (1 << index))
      .map(({ id }) => id);
    const plan = planUnattendedLoad(requested, context, ids);
    if (plan.status === "go-ahead") best = Math.max(best, ids.length);
  }
  return best;
}

function linearPrefix(requested, context, sortedIds) {
  const selected = [];
  let score = null;
  for (const id of sortedIds) {
    const plan = planUnattendedLoad(requested, context, [...selected, id]);
    if (plan.status === "waiting") {
      return {
        selected,
        score,
        rejectedAddition: {
          id,
          score: plan.score,
          limit: plan.limit,
          reason: `Adding ${id} [${id}] yields displayed score ${plan.score.display} (limit ${plan.limit}), so that addition still waits.`,
        },
      };
    }
    assert.equal(plan.status, "go-ahead");
    selected.push(id);
    score = plan.score;
  }
  return { selected, score, rejectedAddition: null };
}

test("matches all subsets and a linear prefix scan at every cut through tied sizes", () => {
  const requested = [
    item("b", 20),
    item("large", 50),
    item("a", 20, "skill"),
    item("Z", 20),
    item("tiny", 2.4),
    item("zero", 0),
  ];
  const sortedIds = ["zero", "tiny", "Z", "a", "b", "large"];
  // Each displayed prefix score, then a limit that allows the whole request.
  const limits = [6.5, 7.3, 10.3, 13.3, 16.3, 23.1, 23.2];
  for (const [count, strongWarning] of limits.entries()) {
    const context = {
      freeContext: 965,
      residentCount: 1,
      residentTokens: 25,
      alreadyLoaded: [
        {
          kind: "skill",
          tokens: 15,
          loaded: false,
          inContext: true,
          resident: true,
          residentTokens: 10,
        },
      ],
      settings: { warning: 1.1, slowDown: 3.2, strongWarning, multiplier: 2.5 },
    };
    const before = structuredClone({ requested, context });
    const reference = linearPrefix(requested, context, sortedIds);
    const maximum = exhaustiveCount(requested, context);
    const result = evaluateSmallerLoadMaximumItemCount(requested, context);
    assert.deepEqual({ requested, context }, before);
    assert.equal(result.status, "ok");
    assert.equal(result.count, maximum);
    assert.equal(result.count, count);
    assert.equal(result.limit, strongWarning);
    assert.equal(
      result.summary,
      count === 0
        ? "none-fit"
        : count === requested.length
          ? "all-fit"
          : "some-fit",
    );
    assert.deepEqual(result.sortedIds, sortedIds);
    assert.deepEqual(
      result.selectedIds,
      requested
        .map(({ id }) => id)
        .filter((id) => reference.selected.includes(id)),
    );
    assert.deepEqual(result.score, reference.score);
    assert.deepEqual(result.rejectedAddition, reference.rejectedAddition);
  }
});

test("the first addition rounding to 75 still waits and only its label is cleaned", () => {
  const next = { ...item("ne\u202ext", 14_380), name: "To\nol" };
  const requested = [
    item("later", 20_000),
    next,
    item("b", 8_000),
    item("a", 7_000),
  ];
  const waiting = planUnattendedLoad(requested, base);
  assert.equal(waiting.status, "waiting");
  const result = evaluateSmallerLoadMaximumItemCount(requested, base);
  assert.deepEqual(planUnattendedLoad(requested, base), waiting);
  assert.deepEqual(result.selectedIds, ["b", "a"]);
  const rejected = planUnattendedLoad(requested, base, ["a", "b", next.id]);
  assert.equal(rejected.status, "waiting");
  assert.equal(rejected.score.rawScore, 74.95);
  assert.equal(rejected.score.display, "75");
  const reason =
    "Adding Tool [next] yields displayed score 75 (limit 75), so that addition still waits.";
  assert.deepEqual(result.rejectedAddition, {
    id: next.id,
    score: rejected.score,
    limit: 75,
    reason,
  });
  assert.equal(
    result.message,
    `2 of 4 requested items fit together below the unattended limit. ${reason} The waiting request is unchanged. Do not confirm or load items for the user.`,
  );
});

test("unknown and zero capacity keep the smallest choice's score without selecting it", () => {
  const requested = [item("big", 20_000), item("small", 2)];
  for (const capacity of [
    {},
    { totalContext: 0 },
    { totalContext: 500, freeContext: 0 },
  ]) {
    const context = { alreadyLoaded: [], ...capacity };
    const smallest = planUnattendedLoad(requested, context, ["small"]);
    const result = evaluateSmallerLoadMaximumItemCount(requested, context);
    assert.equal(result.status, "ok");
    assert.equal(result.summary, "unknown");
    assert.equal(result.count, null);
    assert.deepEqual(result.sortedIds, ["small", "big"]);
    assert.deepEqual(result.selectedIds, []);
    assert.deepEqual(result.score, smallest.score);
    assert.equal(result.rejectedAddition, null);
  }
});

test("validates the entire request even when the smallest item waits", () => {
  for (const requested of [
    [],
    [item("first", 30_000), item("dup", 40_000), item("dup", 50_000)],
  ]) {
    const before = structuredClone(requested);
    const refusal = planUnattendedLoad(requested, base);
    assert.equal(refusal.status, "refused");
    assert.deepEqual(
      evaluateSmallerLoadMaximumItemCount(requested, base),
      refusal,
    );
    assert.deepEqual(requested, before);
  }

  const invalid = [item("first", 30_000), item("last", Infinity)];
  assert.throws(
    () => evaluateSmallerLoadMaximumItemCount(invalid, base),
    /item tokens must be a finite non-negative number/,
  );
});

test("a late boundary on a long request needs logarithmically many score evaluations", () => {
  const size = 4096;
  const id = (index) => String(index).padStart(4, "0");
  const requested = Array.from({ length: size }, (_, i) =>
    item(id(size - i), 1),
  );
  const maxEvaluations = 1 + Math.ceil(Math.log2(size));
  let evaluations = 0;
  const result = evaluateSmallerLoadMaximumItemCount(requested, {
    // The planner reads alreadyLoaded once per score. Each item adds one point.
    get alreadyLoaded() {
      evaluations++;
      assert.ok(
        evaluations <= maxEvaluations,
        `more than ${maxEvaluations} scores`,
      );
      return [];
    },
    totalContext: 500,
    settings: { warning: 25, slowDown: 50, strongWarning: 3501, multiplier: 5 },
  });
  assert.ok(evaluations > 0);
  assert.equal(result.count, 3500);
  assert.equal(result.score.display, "3500");
  assert.deepEqual(
    result.selectedIds,
    requested.slice(-3500).map(({ id }) => id),
  );
  assert.equal(result.rejectedAddition.id, "3501");
  assert.equal(result.rejectedAddition.score.display, "3501");
});
