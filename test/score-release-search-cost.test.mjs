import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { calculateMinimumReleaseCount } from "../packages/core/src/score-minimum-release-count.ts";

function eligibleOrder(input, indexes) {
  const seen = new Set();
  return indexes
    .filter((index) => {
      if (
        !Number.isInteger(index) ||
        index < 0 ||
        index >= input.items.length ||
        seen.has(index)
      ) {
        return false;
      }
      seen.add(index);
      const item = input.items[index];
      return (
        item.loaded &&
        !item.resident &&
        item.inContext === undefined &&
        item.residentTokens === undefined &&
        !(item.kind === "tool" && item.definitionInContext === false)
      );
    })
    .sort((a, b) => input.items[b].tokens - input.items[a].tokens || a - b);
}

function prefixOracle(input, boundary, indexes) {
  const baseline = calculateLoadScore(input);
  if (baseline.display === "unknown") {
    return { status: "unknown", count: null, projectedScore: "unknown" };
  }
  if (Number(baseline.display) < boundary) {
    return { status: "target-met", count: 0, projectedScore: baseline.display };
  }
  const order = eligibleOrder(input, indexes);
  let projectedScore = baseline.display;
  for (let count = 1; count <= order.length; count += 1) {
    const removed = new Set(order.slice(0, count));
    projectedScore = calculateLoadScore({
      ...input,
      items: input.items.map((item, index) =>
        removed.has(index) ? { ...item, loaded: false } : item,
      ),
    }).display;
    if (Number(projectedScore) < boundary) {
      return { status: "possible", count, projectedScore };
    }
  }
  return { status: "impossible", count: null, projectedScore };
}

test("binary prefix search matches an exhaustive prefix oracle", async (t) => {
  let state = 0x51f15e;
  const next = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state;
  };
  for (let caseIndex = 0; caseIndex < 48; caseIndex += 1) {
    const count = 1 + (next() % 8);
    const items = Array.from({ length: count }, (_, index) => {
      const kind = next() % 2 ? "tool" : "skill";
      return {
        kind,
        tokens: next() % 13,
        loaded: next() % 4 !== 0,
        ...(next() % 7 === 0 ? { inContext: true } : {}),
        ...(next() % 9 === 0
          ? { resident: true, residentTokens: next() % 8 }
          : {}),
        ...(kind === "tool" && next() % 6 === 0
          ? { definitionInContext: false }
          : {}),
      };
    });
    const input = {
      items,
      ...(caseIndex % 3 === 0
        ? {
            freeContext: 5 + (next() % 80),
            residentTokens: 2,
            residentCount: 1,
          }
        : { totalContext: 5 + (next() % 80) }),
      multiplier: caseIndex % 4 === 0 ? 0 : (next() % 7) / 2,
    };
    const indexes = items.map((_, index) => index).reverse();
    const baseline = calculateLoadScore(input);
    const boundaries =
      baseline.display === "unknown"
        ? [0, 3]
        : [
            0,
            Number(baseline.display),
            Number(baseline.display) + 0.1,
            5,
            25,
            60,
          ];
    for (const boundary of boundaries) {
      await t.test(`case ${caseIndex}, boundary ${boundary}`, () => {
        assert.deepEqual(
          calculateMinimumReleaseCount(input, boundary, indexes),
          prefixOracle(input, boundary, indexes),
        );
      });
    }
  }
});

test("late crossing scores logarithmically many prefixes", () => {
  const size = 4096;
  let mappedItems = 0;
  const items = new Proxy(
    Array.from({ length: size }, (_, index) => ({
      kind: "tool",
      tokens: size - index,
      loaded: true,
    })),
    {
      get(target, property, receiver) {
        if (property === "map") {
          return (callback, thisArg) =>
            target.map((item, index, array) => {
              mappedItems += 1;
              return callback.call(thisArg, item, index, array);
            });
        }
        return Reflect.get(target, property, receiver);
      },
    },
  );
  const input = { items, totalContext: 1_000_000, multiplier: 5 };
  const indexes = Array.from({ length: size }, (_, index) => index);
  const result = calculateMinimumReleaseCount(input, 50, indexes);
  assert.equal(result.status, "possible");
  assert.equal(Number(result.projectedScore) < 50, true);
  assert.ok(result.count > size / 2);
  assert.ok(mappedItems <= size * 14, `mapped ${mappedItems} items`);
});
