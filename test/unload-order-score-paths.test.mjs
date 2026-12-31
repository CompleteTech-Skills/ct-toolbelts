import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  applyUsageContext,
  startUsageContext,
  usageItemId,
} from "../packages/core/src/usage-context-bridge.ts";
import {
  handleUnload,
  loadedItemsView,
} from "../packages/picker/src/loaded-items.ts";
import {
  buildLoadedSnapshot,
  createUsageUnloadDeps,
} from "../packages/picker/src/usage-unload-snapshot.ts";

function elements(node, tag, found = []) {
  if (!node || typeof node !== "object") return found;
  if (Array.isArray(node)) {
    for (const child of node) elements(child, tag, found);
    return found;
  }
  if (node.tag === tag) found.push(node);
  if (Array.isArray(node.children)) {
    for (const child of node.children) elements(child, tag, found);
  }
  return found;
}

function text(node) {
  if (typeof node === "string") return node;
  if (Array.isArray(node)) return node.map(text).join("");
  if (!node || !Array.isArray(node.children)) return "";
  return node.children.map(text).join("");
}

function unloadForms(view) {
  return elements(view.body, "form").map((form) => {
    const values = Object.fromEntries(
      elements(form, "input").map((input) => [
        input.attrs.name,
        input.attrs.value,
      ]),
    );
    return {
      values: { action: [values.action], item: [values.item] },
      label: text(elements(form, "button")[0]),
    };
  });
}

const pair = [
  {
    kind: "skill",
    name: "large-guide",
    tokens: 1_000,
    text: "L".repeat(4_000),
  },
  {
    kind: "tool",
    serverId: "small-server",
    name: "small-read",
    tokens: 400,
    text: "S".repeat(1_600),
  },
];
const untouched = {
  kind: "tool",
  serverId: "steady-server",
  name: "steady-check",
  tokens: 200,
  text: "U".repeat(800),
};
const allItems = [...pair, untouched];
const ids = new Map(allItems.map((item) => [item.name, usageItemId(item)]));

function makeScenario() {
  let events = allItems.map((item) => ({
    kind: item.kind,
    ...(item.kind === "tool" ? { serverId: item.serverId } : {}),
    name: item.name,
    event: "loaded",
    text: item.text,
  }));
  let state = startUsageContext({
    report: { totalWindow: 10_000, freeSpace: null },
    userSetting: null,
  });
  const observe = () => {
    state = applyUsageContext(
      state,
      { events },
      {
        phase: "start",
        report: { totalWindow: 10_000, freeSpace: null },
        userSetting: null,
      },
    );
    return state;
  };
  observe();
  const deps = createUsageUnloadDeps({
    readState: observe,
    async unload(id) {
      const item = allItems.find((candidate) => ids.get(candidate.name) === id);
      assert.ok(item, `unexpected unload id ${id}`);
      events = [
        ...events,
        {
          kind: item.kind,
          ...(item.kind === "tool" ? { serverId: item.serverId } : {}),
          name: item.name,
          event: "unloaded",
          ...(item.name === "large-guide"
            ? {}
            : { text: "", textMode: "current" }),
        },
      ];
      return { ok: true };
    },
  });
  return { deps, observe };
}

function assertAgainstInventory(snapshot, loadedNames, retainedNames) {
  const loaded = loadedNames.map((name) =>
    allItems.find((item) => item.name === name),
  );
  const retained = retainedNames.map((name) =>
    allItems.find((item) => item.name === name),
  );
  const expectedInventory = [
    ...loaded.map((item) => ({
      kind: item.kind,
      tokens: item.tokens,
      loaded: true,
      inContext: true,
    })),
    ...retained.map((item) => ({
      kind: item.kind,
      tokens: item.tokens,
      loaded: false,
      inContext: true,
    })),
  ];
  const expectedScore = calculateLoadScore({
    items: expectedInventory,
    totalContext: 10_000,
  });
  const expectedRows = (names) =>
    names
      .map((name) => allItems.find((item) => item.name === name))
      .sort(
        (a, b) =>
          b.tokens - a.tokens ||
          (a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
      )
      .map((item) => [ids.get(item.name), item.tokens]);

  assert.deepEqual(
    snapshot.loaded.map((row) => [row.id, row.tokens]),
    expectedRows(loadedNames),
  );
  assert.deepEqual(
    snapshot.staying.map((row) => [row.id, row.tokens]),
    expectedRows(retainedNames),
  );
  assert.equal(snapshot.warning.score, expectedScore.display);
}

test("opposite unload orders refresh rows, forms, retained text, and independent scores", async () => {
  async function run(order) {
    const scenario = makeScenario();
    const snapshots = [];
    const views = [];
    const initialSnapshot = buildLoadedSnapshot(scenario.observe());
    assertAgainstInventory(
      initialSnapshot,
      ["large-guide", "small-read", "steady-check"],
      [],
    );
    let view = loadedItemsView(initialSnapshot);
    for (const name of order) {
      const form = unloadForms(view).find(
        (candidate) => candidate.values.item[0] === ids.get(name),
      );
      assert.ok(form, `missing actionable form for ${name}`);
      view = await handleUnload(form.values, scenario.deps);
      views.push(view);
      const snapshot = buildLoadedSnapshot(scenario.observe());
      snapshots.push(snapshot);
      const removed = new Set(order.slice(0, snapshots.length));
      const loadedNames = allItems
        .filter((item) => !removed.has(item.name))
        .map((item) => item.name);
      const retainedNames = removed.has("large-guide") ? ["large-guide"] : [];
      assertAgainstInventory(snapshot, loadedNames, retainedNames);
      assert.deepEqual(
        unloadForms(view).map((candidate) => candidate.values.item[0]),
        loadedNames
          .map((itemName) => ids.get(itemName))
          .sort((a, b) => {
            const itemA = allItems.find((item) => ids.get(item.name) === a);
            const itemB = allItems.find((item) => ids.get(item.name) === b);
            return (
              itemB.tokens - itemA.tokens ||
              (itemA.name < itemB.name ? -1 : itemA.name > itemB.name ? 1 : 0)
            );
          }),
      );
      assert.equal(
        unloadForms(view).some(
          (candidate) => candidate.values.item[0] === ids.get("steady-check"),
        ),
        !removed.has("steady-check"),
      );
      if (retainedNames.length > 0) {
        assert.match(view.announcement ?? "", /Still counting: large-guide\./);
        assert.match(text(view.body), /skill: large-guide — about 1000 tokens/);
      }
    }
    return { snapshots, views };
  }

  const largeFirst = await run(["large-guide", "small-read"]);
  const smallFirst = await run(["small-read", "large-guide"]);
  assert.notEqual(
    largeFirst.snapshots[0].warning.score,
    smallFirst.snapshots[0].warning.score,
  );
  assert.equal(
    largeFirst.snapshots[1].warning.score,
    smallFirst.snapshots[1].warning.score,
  );
  assert.deepEqual(
    unloadForms(largeFirst.views[0]).map((form) => form.values.item[0]),
    [ids.get("small-read"), ids.get("steady-check")],
  );
  assert.deepEqual(
    unloadForms(smallFirst.views[0]).map((form) => form.values.item[0]),
    [ids.get("large-guide"), ids.get("steady-check")],
  );
});
