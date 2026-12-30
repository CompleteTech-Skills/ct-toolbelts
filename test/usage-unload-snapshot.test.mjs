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
import {
  buildLoadedSnapshot,
  createUsageUnloadDeps,
} from "../packages/picker/src/usage-unload-snapshot.ts";

const startMeasure = (totalWindow = 10_000) => ({
  phase: "start",
  report: { totalWindow, freeSpace: null },
  userSetting: null,
});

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

function findSectionByHeading(view, heading) {
  for (const node of view.body) {
    const h2 = collectElements(node, "h2").find(
      (el) => textContent(el) === heading,
    );
    if (h2 !== undefined) return node;
  }
  return undefined;
}

function createMutableSession(initialEvents, totalWindow = 10_000) {
  let state = startUsageContext({
    report: { totalWindow, freeSpace: null },
    userSetting: null,
  });
  let events = [...initialEvents];
  let reads = 0;

  const sync = () => {
    state = applyUsageContext(state, { events }, startMeasure(totalWindow));
    return state;
  };
  sync();

  return {
    get reads() {
      return reads;
    },
    get state() {
      return state;
    },
    pushEvents(...more) {
      events = [...events, ...more];
    },
    readState() {
      reads += 1;
      return sync();
    },
  };
}

test("sorts loaded items largest first and keeps same-named tools distinct", async () => {
  const session = createMutableSession([
    {
      kind: "tool",
      serverId: "server-b",
      name: "search",
      event: "loaded",
      text: "b".repeat(400),
    },
    {
      kind: "skill",
      name: "notes",
      event: "loaded",
      text: "n".repeat(1_200),
    },
    {
      kind: "tool",
      serverId: "server-a",
      name: "search",
      event: "loaded",
      text: "a".repeat(800),
    },
  ]);

  const snapshot = buildLoadedSnapshot(session.state);
  assert.deepEqual(
    snapshot.loaded.map((row) => [row.id, row.name, row.tokens]),
    [
      [usageItemId({ kind: "skill", name: "notes" }), "notes", 300],
      [
        usageItemId({ kind: "tool", serverId: "server-a", name: "search" }),
        "server-a/search",
        200,
      ],
      [
        usageItemId({ kind: "tool", serverId: "server-b", name: "search" }),
        "server-b/search",
        100,
      ],
    ],
  );
  assert.deepEqual(snapshot.staying, []);

  const view = loadedItemsView(snapshot);
  const loadedSection = findSectionByHeading(view, "Loaded items");
  assert.ok(loadedSection);
  const buttons = collectElements(loadedSection, "button").map(textContent);
  assert.deepEqual(buttons, [
    "Unload notes",
    "Unload server-a/search",
    "Unload server-b/search",
  ]);
});

test("removed tool definition reduces score and does not touch same-named tool on another server", async () => {
  const serverAId = usageItemId({
    kind: "tool",
    serverId: "server-a",
    name: "search",
  });
  const serverBId = usageItemId({
    kind: "tool",
    serverId: "server-b",
    name: "search",
  });
  const session = createMutableSession(
    [
      {
        kind: "tool",
        serverId: "server-a",
        name: "search",
        event: "loaded",
        text: "a".repeat(4_000),
      },
      {
        kind: "tool",
        serverId: "server-b",
        name: "search",
        event: "loaded",
        text: "b".repeat(800),
      },
    ],
    10_000,
  );

  const before = buildLoadedSnapshot(session.state);
  const beforeScore = Number(before.warning.score);
  const unloadedIds = [];

  const deps = createUsageUnloadDeps({
    readState: () => session.readState(),
    async unload(id) {
      unloadedIds.push(id);
      if (id === serverAId) {
        session.pushEvents({
          kind: "tool",
          serverId: "server-a",
          name: "search",
          event: "unloaded",
          text: "",
          textMode: "current",
        });
        return { ok: true };
      }
      return { ok: false, message: "Unexpected id." };
    },
  });

  const view = await handleUnload({ item: [serverAId] }, deps);

  assert.deepEqual(unloadedIds, [serverAId]);
  assert.equal(session.reads, 2);

  const after = buildLoadedSnapshot(session.state);
  const afterScore = Number(after.warning.score);
  assert.ok(
    afterScore < beforeScore,
    `expected score ${afterScore} to be below ${beforeScore}`,
  );
  assert.deepEqual(
    after.loaded.map((row) => row.id),
    [serverBId],
  );
  assert.deepEqual(after.staying, []);
  assert.equal(
    findSectionByHeading(view, "Unloaded, but still counting"),
    undefined,
  );
  assert.match(view.announcement ?? "", /server-a\/search unloaded\./);
  assert.match(view.announcement ?? "", new RegExp(after.warning.score));
});

test("retained skill moves out of actionable rows and keeps its cost in the warning", async () => {
  const skillId = usageItemId({ kind: "skill", name: "guide" });
  const toolId = usageItemId({
    kind: "tool",
    serverId: "docs",
    name: "read",
  });
  const session = createMutableSession(
    [
      {
        kind: "skill",
        name: "guide",
        event: "loaded",
        text: "g".repeat(2_000),
      },
      {
        kind: "tool",
        serverId: "docs",
        name: "read",
        event: "loaded",
        text: "d".repeat(800),
      },
    ],
    10_000,
  );

  const before = buildLoadedSnapshot(session.state);
  const deps = createUsageUnloadDeps({
    readState: () => session.readState(),
    async unload(id) {
      assert.equal(id, skillId);
      session.pushEvents({
        kind: "skill",
        name: "guide",
        event: "unloaded",
      });
      return { ok: true };
    },
  });

  const view = await handleUnload({ item: [skillId] }, deps);
  const after = buildLoadedSnapshot(session.state);

  assert.equal(after.warning.score, before.warning.score);
  assert.deepEqual(
    after.loaded.map((row) => row.id),
    [toolId],
  );
  assert.deepEqual(
    after.staying.map((row) => [row.id, row.name, row.tokens]),
    [[skillId, "guide", 500]],
  );

  const loadedSection = findSectionByHeading(view, "Loaded items");
  const stayingSection = findSectionByHeading(
    view,
    "Unloaded, but still counting",
  );
  assert.ok(loadedSection);
  assert.ok(stayingSection);
  assert.deepEqual(collectElements(loadedSection, "button").map(textContent), [
    "Unload docs/read",
  ]);
  assert.deepEqual(collectElements(stayingSection, "button"), []);
  assert.match(textContent(stayingSection), /guide/);
  assert.match(view.announcement ?? "", /Still counting: guide\./);
});

test("failed unload rereads observations and reports failure without removing the item", async () => {
  const skillId = usageItemId({ kind: "skill", name: "writer" });
  const session = createMutableSession(
    [
      {
        kind: "skill",
        name: "writer",
        event: "loaded",
        text: "w".repeat(1_000),
      },
    ],
    10_000,
  );

  const returnedFailure = await handleUnload(
    { item: [skillId] },
    createUsageUnloadDeps({
      readState: () => session.readState(),
      async unload() {
        return { ok: false, message: "Server declined." };
      },
    }),
  );
  assert.equal(session.reads, 2);
  assert.match(
    returnedFailure.announcement ?? "",
    /writer was not unloaded\. Server declined\./,
  );
  assert.deepEqual(
    collectElements(
      findSectionByHeading(returnedFailure, "Loaded items"),
      "button",
    ).map(textContent),
    ["Unload writer"],
  );

  const thrownFailure = await handleUnload(
    { item: [skillId] },
    createUsageUnloadDeps({
      readState: () => session.readState(),
      async unload() {
        throw new Error("boom");
      },
    }),
  );
  assert.equal(session.reads, 4);
  assert.match(
    thrownFailure.announcement ?? "",
    /writer: the unload request failed, so its outcome could not be confirmed/,
  );
  assert.deepEqual(
    collectElements(
      findSectionByHeading(thrownFailure, "Loaded items"),
      "button",
    ).map(textContent),
    ["Unload writer"],
  );
});

test("refuses invalid unload request without invoking callback", async () => {
  const session = createMutableSession([
    {
      kind: "skill",
      name: "notes",
      event: "loaded",
      text: "n".repeat(400),
    },
  ]);
  let unloadCalls = 0;

  const view = await handleUnload(
    { item: [usageItemId({ kind: "skill", name: "missing" })] },
    createUsageUnloadDeps({
      readState: () => session.readState(),
      async unload() {
        unloadCalls += 1;
        return { ok: true };
      },
    }),
  );

  assert.equal(unloadCalls, 0);
  assert.equal(session.reads, 1);
  assert.equal(view.announcement, "That item is not loaded.");
});

test("rejects mismatched stable identity in snapshot state", () => {
  const session = createMutableSession([
    {
      kind: "skill",
      name: "notes",
      event: "loaded",
      text: "n".repeat(400),
    },
  ]);
  const tampered = {
    ...session.state,
    items: [{ ...session.state.items[0], id: "skill:tampered" }],
  };

  assert.throws(
    () => buildLoadedSnapshot(tampered),
    /does not match stable identity/,
  );
});
