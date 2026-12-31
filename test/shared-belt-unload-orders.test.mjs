import assert from "node:assert/strict";
import test from "node:test";
import { itemKey, planUnload } from "../packages/server/src/unload-plan.ts";

const skill = (name) => ({ kind: "skill", name, shown: `skill ${name}` });
const tool = (server, name) => ({
  kind: "tool",
  server,
  name,
  shown: `tool ${server}/${name}`,
});
const contextEntry = (item, tokens) => ({
  kind: item.kind,
  name: item.kind === "tool" ? `${item.server}/${item.name}` : item.name,
  tokens,
});

const originalLoads = {
  alpha: [
    skill("shared-skill"),
    tool("alpha", "search"),
    tool("docs", "lookup"),
  ],
  beta: [skill("shared-skill"), tool("beta", "search"), tool("docs", "lookup")],
  gamma: [skill("shared-skill"), tool("gamma", "search")],
};
const originalInContext = Object.fromEntries(
  [
    [skill("shared-skill"), 31],
    [tool("alpha", "search"), 11],
    [tool("docs", "lookup"), 17],
    [tool("beta", "search"), 13],
    [tool("gamma", "search"), 19],
  ].map(([item, tokens]) => [itemKey(item), contextEntry(item, tokens)]),
);

const permutations = [
  ["alpha", "beta", "gamma"],
  ["alpha", "gamma", "beta"],
  ["beta", "alpha", "gamma"],
  ["beta", "gamma", "alpha"],
  ["gamma", "alpha", "beta"],
  ["gamma", "beta", "alpha"],
];

const sorted = (values) => [...new Set(values)].sort();
const display = (item) =>
  item.kind === "tool" ? `${item.server}/${item.name}` : item.name;

function independentStep(loads, context, beltName) {
  const removedBeltItems = loads[beltName];
  const remainingLoads = Object.fromEntries(
    Object.entries(loads).filter(([name]) => name !== beltName),
  );
  const remainingMemberships = new Set(
    Object.values(remainingLoads)
      .flat()
      .map((item) => itemKey(item)),
  );
  const candidateItems = [
    ...new Map(removedBeltItems.map((item) => [itemKey(item), item])).values(),
  ];
  const removed = candidateItems.filter(
    (item) => !remainingMemberships.has(itemKey(item)),
  );
  const sharedKept = candidateItems
    .filter((item) => remainingMemberships.has(itemKey(item)))
    .map(display);

  return {
    loads: remainingLoads,
    removed,
    sharedKept: sorted(sharedKept),
    stillLoaded: sorted(Object.values(remainingLoads).flat().map(display)),
    staysInContext: removed
      .filter((item) => Object.hasOwn(context, itemKey(item)))
      .map((item) => context[itemKey(item)]),
  };
}

function allAtOnceOracle(loads, context) {
  const remainingItems = [];
  const seen = new Set();
  for (const items of Object.values(loads)) {
    for (const item of items) {
      if (seen.has(itemKey(item))) continue;
      seen.add(itemKey(item));
      remainingItems.push(item);
    }
  }
  return {
    loads: {},
    removed: remainingItems,
    staysInContext: remainingItems
      .filter((item) => Object.hasOwn(context, itemKey(item)))
      .map((item) => context[itemKey(item)]),
  };
}

test("three shared belts unload correctly in every named removal order", async (t) => {
  for (const order of permutations) {
    await t.test(order.join(" then "), () => {
      const state = {
        loads: structuredClone(originalLoads),
        inContext: structuredClone(originalInContext),
      };
      const initialSnapshot = structuredClone(state);
      let expectedLoads = structuredClone(originalLoads);
      const allActuallyRemoved = new Map();
      const retainedInContext = new Map();

      for (const beltName of order) {
        const expected = independentStep(
          expectedLoads,
          originalInContext,
          beltName,
        );
        const actual = planUnload(state, beltName);

        assert.deepEqual(actual.loads, expected.loads);
        assert.deepEqual(actual.removed, expected.removed);
        assert.deepEqual(actual.sharedKept, expected.sharedKept);
        assert.deepEqual(actual.stillLoaded, expected.stillLoaded);
        assert.deepEqual(actual.staysInContext, expected.staysInContext);

        for (const item of actual.removed) {
          allActuallyRemoved.set(itemKey(item), item);
        }
        for (const entry of actual.staysInContext) {
          retainedInContext.set(`${entry.kind}:${entry.name}`, entry);
        }
        expectedLoads = expected.loads;
        state.loads = actual.loads;
      }

      const allAtOnce = planUnload(initialSnapshot);
      const allAtOnceExpected = allAtOnceOracle(
        initialSnapshot.loads,
        originalInContext,
      );
      assert.deepEqual(allAtOnce.loads, allAtOnceExpected.loads);
      assert.deepEqual(allAtOnce.removed, allAtOnceExpected.removed);
      assert.deepEqual(
        allAtOnce.staysInContext,
        allAtOnceExpected.staysInContext,
      );
      assert.deepEqual(state.loads, {});
      assert.deepEqual(Object.keys(state.loads), []);
      assert.deepEqual(
        [...allActuallyRemoved.keys()].sort(),
        allAtOnce.removed.map(itemKey).sort(),
      );
      assert.deepEqual(
        [...retainedInContext.values()].sort((a, b) =>
          a.name.localeCompare(b.name),
        ),
        [...allAtOnce.staysInContext].sort((a, b) =>
          a.name.localeCompare(b.name),
        ),
      );
      assert.deepEqual(initialSnapshot, {
        loads: originalLoads,
        inContext: originalInContext,
      });
    });
  }
});
