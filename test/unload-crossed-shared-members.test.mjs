import assert from "node:assert/strict";
import test from "node:test";
import { itemKey, planUnload } from "../packages/server/src/unload-plan.ts";

const usedSkill = { kind: "skill", name: "used-skill", shown: "Used skill" };
const visibleTool = {
  kind: "tool",
  server: "docs",
  name: "search",
  shown: "Docs search",
};
const unusedSkill = {
  kind: "skill",
  name: "unused-skill",
  shown: "Unused skill",
};

const owners = {
  "belt-a": [usedSkill, unusedSkill],
  "belt-b": [usedSkill, visibleTool],
  "belt-c": [unusedSkill, visibleTool],
  individual: [usedSkill],
};

const context = {
  [itemKey(usedSkill)]: { kind: "skill", name: "used-skill", tokens: 31 },
  [itemKey(visibleTool)]: { kind: "tool", name: "docs/search", tokens: 19 },
};

const display = (item) =>
  item.kind === "tool" ? `${item.server}/${item.name}` : item.name;
const contextEntry = (item) => context[itemKey(item)];
const sorted = (values) => [...values].sort();
const orders = [
  ["belt-a", "belt-b", "belt-c"],
  ["belt-a", "belt-c", "belt-b"],
  ["belt-b", "belt-a", "belt-c"],
  ["belt-b", "belt-c", "belt-a"],
  ["belt-c", "belt-a", "belt-b"],
  ["belt-c", "belt-b", "belt-a"],
];

test("crossed shared members unload correctly in every belt order", async (t) => {
  for (const order of orders) {
    await t.test(order.join(" then "), () => {
      let loads = structuredClone(owners);
      const reported = new Set();

      for (const belt of order) {
        const before = structuredClone(loads);
        const plan = planUnload({ loads, inContext: context }, belt);
        const expectedLoads = Object.fromEntries(
          Object.entries(before).filter(([name]) => name !== belt),
        );
        const remainingItems = Object.values(expectedLoads).flat();
        const remainingKeys = new Set(remainingItems.map(itemKey));
        const leavingItems = before[belt];
        const lastOwnerItems = leavingItems.filter(
          (item) => !remainingKeys.has(itemKey(item)),
        );
        const sharedItems = leavingItems.filter((item) =>
          remainingKeys.has(itemKey(item)),
        );
        const newlyRetained = lastOwnerItems
          .filter((item) => context[itemKey(item)])
          .map(contextEntry);
        const earlier = Object.entries(context)
          .filter(([key]) => reported.has(key))
          .map(([, entry]) => entry);

        assert.deepEqual(plan.loads, expectedLoads);
        assert.deepEqual(
          sorted(plan.removed.map(itemKey)),
          sorted(lastOwnerItems.map(itemKey)),
        );
        assert.deepEqual(plan.sharedKept, sorted(sharedItems.map(display)));
        assert.deepEqual(
          plan.stillLoaded,
          sorted([...new Set(remainingItems.map(display))]),
        );
        assert.deepEqual(plan.staysInContext, newlyRetained);
        assert.deepEqual(plan.earlierInContext, earlier);

        for (const entry of newlyRetained) {
          const item = [usedSkill, visibleTool].find(
            (candidate) => contextEntry(candidate) === entry,
          );
          assert.ok(item);
          assert.equal(reported.has(itemKey(item)), false);
          reported.add(itemKey(item));
          assert.equal(
            plan.message.split(`${entry.name} (${entry.tokens} tokens)`)
              .length - 1,
            1,
          );
        }
        assert.equal(
          /Start a new session to clear it\./.test(plan.message),
          reported.size > 0,
        );
        loads = plan.loads;
      }

      assert.deepEqual(loads, { individual: [usedSkill] });
      assert.deepEqual(sorted([...reported]), [itemKey(visibleTool)]);

      const lastNamed = planUnload({ loads, inContext: context }, "individual");
      assert.deepEqual(lastNamed.loads, {});
      assert.deepEqual(lastNamed.removed, [usedSkill]);
      assert.deepEqual(lastNamed.staysInContext, [contextEntry(usedSkill)]);
      assert.deepEqual(lastNamed.earlierInContext, [contextEntry(visibleTool)]);
      assert.equal(
        lastNamed.message.split("used-skill (31 tokens)").length - 1,
        1,
      );
      assert.match(lastNamed.message, /Start a new session to clear it\./);

      const final = planUnload({ loads: lastNamed.loads, inContext: context });
      assert.deepEqual(final.loads, {});
      assert.deepEqual(final.removed, []);
      assert.deepEqual(final.staysInContext, []);
      assert.deepEqual(final.earlierInContext, [
        contextEntry(usedSkill),
        contextEntry(visibleTool),
      ]);
      assert.match(final.message, /Earlier items still in the conversation:/);
      assert.match(final.message, /Start a new session to clear it\./);
      assert.doesNotMatch(final.message, /Still loaded:/);
      assert.deepEqual(sorted(Object.keys(context)), [
        itemKey(usedSkill),
        itemKey(visibleTool),
      ]);
    });
  }
});
