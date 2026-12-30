import test from "node:test";
import assert from "node:assert/strict";
import {
  applyUsageContext,
  startUsageContext,
  usageItemId,
} from "../packages/core/src/usage-context-bridge.ts";
import {
  handleUnload,
  loadedItemsView,
} from "../packages/picker/src/loaded-items.ts";
import { buildLoadedSnapshot } from "../packages/picker/src/usage-unload-snapshot.ts";

const totalWindow = 10_000;
const measure = {
  phase: "start",
  report: { totalWindow, freeSpace: null },
  userSetting: null,
};

function collectElements(node, tag, out = []) {
  if (!node || typeof node !== "object") return out;
  if (node.tag === tag) out.push(node);
  if (Array.isArray(node.children)) {
    for (const child of node.children) collectElements(child, tag, out);
  }
  return out;
}

function textContent(node) {
  if (typeof node === "string") return node;
  if (!node || typeof node !== "object" || !Array.isArray(node.children)) {
    return "";
  }
  return node.children.map(textContent).join("");
}

function loadedRows(view) {
  const section = view.body.find((node) =>
    collectElements(node, "h2").some(
      (heading) => textContent(heading) === "Loaded items",
    ),
  );
  assert.ok(section, "loaded items section is present");
  const list = collectElements(section, "ul")[0];
  assert.ok(list, "loaded items list is present");
  return list.children.filter((node) => node?.tag === "li");
}

function displayedRows(view) {
  return loadedRows(view).map((row) => {
    const spans = collectElements(row, "span");
    assert.equal(spans.length, 1);
    return textContent(spans[0]);
  });
}

function actionValues(view) {
  return loadedRows(view).map((row) => {
    const form = collectElements(row, "form")[0];
    assert.ok(form, "each loaded row has an action form");
    const values = {};
    for (const input of collectElements(form, "input")) {
      const name = input.attrs.name;
      if (typeof name === "string")
        (values[name] ??= []).push(input.attrs.value);
    }
    return values;
  });
}

function stateFor(events) {
  return applyUsageContext(
    startUsageContext({
      report: { totalWindow, freeSpace: null },
      userSetting: null,
    }),
    { events },
    measure,
  );
}

test("largest-first rows and unload identity follow a skill size expansion", async () => {
  const skillId = usageItemId({ kind: "skill", name: "guide" });
  const smallToolId = usageItemId({
    kind: "tool",
    serverId: "server-a",
    name: "lookup",
  });
  const otherToolId = usageItemId({
    kind: "tool",
    serverId: "server-b",
    name: "inspect",
  });
  const events = [
    { kind: "skill", name: "guide", event: "loaded", text: "s".repeat(400) },
    {
      kind: "tool",
      serverId: "server-a",
      name: "lookup",
      event: "loaded",
      text: "a".repeat(800),
    },
    {
      kind: "tool",
      serverId: "server-b",
      name: "inspect",
      event: "loaded",
      text: "b".repeat(1_200),
    },
  ];

  const initialSnapshot = buildLoadedSnapshot(stateFor(events));
  const initialView = loadedItemsView(initialSnapshot);
  assert.deepEqual(
    initialSnapshot.loaded.map((row) => [row.id, row.tokens]),
    [
      [otherToolId, 300],
      [smallToolId, 200],
      [skillId, 100],
    ],
  );
  assert.deepEqual(displayedRows(initialView), [
    "tool: server-b/inspect — about 300 tokens (estimate)",
    "tool: server-a/lookup — about 200 tokens (estimate)",
    "skill: guide — about 100 tokens (estimate)",
  ]);
  const initialActions = actionValues(initialView);
  assert.deepEqual(
    initialActions.map((values) => [values.action, values.item]),
    [
      [["unload"], [otherToolId]],
      [["unload"], [smallToolId]],
      [["unload"], [skillId]],
    ],
  );
  const capturedAction = initialActions[1];
  const initialScore = initialSnapshot.warning.score;

  const expandedEvents = [
    ...events,
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: "g".repeat(2_000),
      textMode: "current",
    },
  ];
  let currentEvents = expandedEvents;
  const expandedSnapshot = buildLoadedSnapshot(stateFor(currentEvents));
  const expandedView = loadedItemsView(expandedSnapshot);
  assert.deepEqual(
    expandedSnapshot.loaded.map((row) => [row.id, row.tokens]),
    [
      [skillId, 500],
      [otherToolId, 300],
      [smallToolId, 200],
    ],
  );
  assert.deepEqual(displayedRows(expandedView), [
    "skill: guide — about 500 tokens (estimate)",
    "tool: server-b/inspect — about 300 tokens (estimate)",
    "tool: server-a/lookup — about 200 tokens (estimate)",
  ]);
  assert.deepEqual(
    actionValues(expandedView).map((values) => [values.action, values.item]),
    [
      [["unload"], [skillId]],
      [["unload"], [otherToolId]],
      [["unload"], [smallToolId]],
    ],
  );
  assert.notEqual(expandedSnapshot.warning.score, initialScore);

  const unloadedIds = [];
  const viewAfterUnload = await handleUnload(capturedAction, {
    async read() {
      return buildLoadedSnapshot(stateFor(currentEvents));
    },
    async unload(id) {
      unloadedIds.push(id);
      currentEvents = [
        ...currentEvents,
        {
          kind: "tool",
          serverId: "server-a",
          name: "lookup",
          event: "unloaded",
          text: "",
          textMode: "current",
        },
      ];
      return { ok: true };
    },
  });

  assert.deepEqual(unloadedIds, [smallToolId]);
  assert.deepEqual(
    buildLoadedSnapshot(stateFor(currentEvents)).loaded.map((row) => [
      row.id,
      row.tokens,
    ]),
    [
      [skillId, 500],
      [otherToolId, 300],
    ],
  );
  assert.deepEqual(displayedRows(viewAfterUnload), [
    "skill: guide — about 500 tokens (estimate)",
    "tool: server-b/inspect — about 300 tokens (estimate)",
  ]);
  assert.equal(viewAfterUnload.announcement.includes("lookup unloaded."), true);
  assert.equal(viewAfterUnload.announcement.includes("21"), true);
  assert.equal(
    buildLoadedSnapshot(stateFor(currentEvents)).warning.score,
    "21",
  );
});
