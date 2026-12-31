import assert from "node:assert/strict";
import test from "node:test";
import {
  applyUsageContext,
  startUsageContext,
  usageItemId,
} from "../packages/core/src/usage-context-bridge.ts";
import {
  handleUnload,
  loadedItemsView,
  REFRESH_LOADED_ITEMS_ACTION,
} from "../packages/picker/src/loaded-items.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  findRetained,
  retainedSection,
} from "../packages/picker/src/retained-items.ts";
import {
  buildLoadedSnapshot,
  createUsageUnloadDeps,
} from "../packages/picker/src/usage-unload-snapshot.ts";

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

test("reported usage with estimated window labels loaded items as reported and preserves score note", () => {
  let state = startUsageContext({
    report: { totalWindow: 10_000, freeSpace: null },
    userSetting: null,
  });
  state = applyUsageContext(
    state,
    {
      basis: "reported",
      items: [
        {
          kind: "tool",
          serverId: "docs",
          name: "search",
          tokens: 180,
          loaded: true,
          resident: true,
        },
        {
          kind: "skill",
          name: "planner",
          tokens: 640,
          loaded: true,
          resident: true,
        },
      ],
    },
    {
      phase: "mid-session",
      report: { totalWindow: 10_000, freeSpace: null },
      userSetting: null,
    },
  );

  assert.equal(state.usageBasis, "reported");
  assert.equal(state.contextEstimate, true);

  const snapshot = buildLoadedSnapshot(state);
  assert.deepEqual(
    snapshot.loaded.map((row) => [row.name, row.tokens, row.estimated]),
    [
      ["planner", 640, false],
      ["docs/search", 180, false],
    ],
  );
  assert.match(
    snapshot.warning.note ?? "",
    /free space is estimated from the reported window/i,
  );

  const view = loadedItemsView(snapshot);
  const loadedSection = findSectionByHeading(view, "Loaded items");
  assert.ok(loadedSection);
  const items = collectElements(loadedSection, "li").map(textContent);
  assert.equal(items.length, 2);
  assert.match(items[0], /skill: planner — 640 tokens \(reported\)/);
  assert.match(items[1], /tool: docs\/search — 180 tokens \(reported\)/);
  assert.deepEqual(collectElements(loadedSection, "button").map(textContent), [
    "Unload planner",
    "Unload docs/search",
  ]);
  const html = renderNodes(view.body);
  assert.match(html, /free space is estimated from the reported window/i);
});

test("estimated usage with known capacity labels loaded items as estimate and preserves score note", () => {
  let state = startUsageContext({
    report: { totalWindow: 10_000, freeSpace: 8_000 },
    userSetting: null,
  });
  state = applyUsageContext(
    state,
    {
      basis: "estimated",
      items: [
        {
          kind: "skill",
          name: "notes",
          tokens: 250,
          loaded: true,
          resident: true,
        },
        {
          kind: "tool",
          serverId: "files",
          name: "read",
          tokens: 900,
          loaded: true,
          resident: true,
        },
      ],
    },
    {
      phase: "mid-session",
      report: { totalWindow: null, freeSpace: 7_500 },
      userSetting: null,
    },
  );

  assert.equal(state.usageBasis, "estimated");
  assert.equal(state.contextEstimate, false);

  const snapshot = buildLoadedSnapshot(state);
  assert.deepEqual(
    snapshot.loaded.map((row) => [row.name, row.tokens, row.estimated]),
    [
      ["files/read", 900, true],
      ["notes", 250, true],
    ],
  );
  assert.match(snapshot.warning.note ?? "", /item sizes are estimated/i);
  assert.doesNotMatch(snapshot.warning.note ?? "", /free space is estimated/i);

  const view = loadedItemsView(snapshot);
  const loadedSection = findSectionByHeading(view, "Loaded items");
  assert.ok(loadedSection);
  const items = collectElements(loadedSection, "li").map(textContent);
  assert.match(items[0], /tool: files\/read — about 900 tokens \(estimate\)/);
  assert.match(items[1], /skill: notes — about 250 tokens \(estimate\)/);
  assert.deepEqual(collectElements(loadedSection, "button").map(textContent), [
    "Unload files/read",
    "Unload notes",
  ]);
  const html = renderNodes(view.body);
  assert.match(html, /item sizes are estimated/i);
});

test("unload moves item into retained text with label from latest observation and preserves new-session controls", async () => {
  const skillId = usageItemId({ kind: "skill", name: "guide" });
  let state = startUsageContext({
    report: { totalWindow: 10_000, freeSpace: null },
    userSetting: null,
  });
  state = applyUsageContext(
    state,
    {
      basis: "reported",
      items: [
        {
          kind: "skill",
          name: "guide",
          tokens: 600,
          loaded: true,
          resident: true,
        },
        {
          kind: "tool",
          serverId: "docs",
          name: "read",
          tokens: 200,
          loaded: true,
          resident: true,
        },
      ],
    },
    {
      phase: "mid-session",
      report: { totalWindow: 10_000, freeSpace: null },
      userSetting: null,
    },
  );

  const depsWithoutNewSession = createUsageUnloadDeps({
    readState: () => state,
    async unload(id) {
      assert.equal(id, skillId);
      state = applyUsageContext(
        state,
        {
          basis: "reported",
          items: [
            {
              kind: "skill",
              name: "guide",
              tokens: 600,
              loaded: false,
              inContext: true,
              resident: true,
            },
            {
              kind: "tool",
              serverId: "docs",
              name: "read",
              tokens: 200,
              loaded: true,
              resident: true,
            },
          ],
        },
        {
          phase: "mid-session",
          report: { totalWindow: 10_000, freeSpace: null },
          userSetting: null,
        },
      );
      return { ok: true };
    },
  });

  const view = await handleUnload({ item: [skillId] }, depsWithoutNewSession);
  const loadedSection = findSectionByHeading(view, "Loaded items");
  const stayingSection = findSectionByHeading(
    view,
    "Unloaded, but still counting",
  );
  assert.ok(loadedSection);
  assert.ok(stayingSection);
  assert.match(
    textContent(loadedSection),
    /tool: docs\/read — 200 tokens \(reported\)/,
  );
  assert.deepEqual(collectElements(loadedSection, "button").map(textContent), [
    "Unload docs/read",
  ]);
  assert.match(
    textContent(stayingSection),
    /skill: guide — 600 tokens \(reported\)/,
  );
  assert.deepEqual(collectElements(stayingSection, "button"), []);
  assert.deepEqual(collectElements(stayingSection, "form"), []);

  // Now refresh with a newer estimated observation and verify labels flip and new-session controls stay.
  state = applyUsageContext(
    state,
    {
      basis: "estimated",
      items: [
        {
          kind: "skill",
          name: "guide",
          tokens: 650,
          loaded: false,
          inContext: true,
          resident: true,
        },
        {
          kind: "tool",
          serverId: "docs",
          name: "read",
          tokens: 300,
          loaded: true,
          resident: true,
        },
      ],
    },
    {
      phase: "mid-session",
      report: { totalWindow: null, freeSpace: 8_000 },
      userSetting: null,
    },
  );

  const depsWithNewSession = {
    ...createUsageUnloadDeps({
      readState: () => state,
      async unload() {
        return { ok: false, message: "Not needed." };
      },
    }),
    newSession: { supported: true },
  };
  const refreshed = await handleUnload(
    { action: [REFRESH_LOADED_ITEMS_ACTION] },
    depsWithNewSession,
  );
  const refreshedLoaded = findSectionByHeading(refreshed, "Loaded items");
  const refreshedRetained = findSectionByHeading(
    refreshed,
    "Still in the conversation",
  );
  assert.ok(refreshedLoaded);
  assert.ok(refreshedRetained);
  assert.match(
    textContent(refreshedLoaded),
    /tool: docs\/read — about 300 tokens \(estimate\)/,
  );
  assert.deepEqual(
    collectElements(refreshedLoaded, "button").map(textContent),
    ["Unload docs/read"],
  );
  assert.match(textContent(refreshedRetained), /about 650 tokens \(estimate\)/);
  assert.deepEqual(
    collectElements(refreshedRetained, "button").map(textContent),
    ["Start a new session"],
  );
  assert.match(renderNodes(refreshed.body), /item sizes are estimated/i);

  // Unsupported new-session control preserves reason and omits buttons.
  const unsupportedView = loadedItemsView(
    buildLoadedSnapshot(state),
    undefined,
    { supported: false, reason: "This agent cannot start sessions." },
  );
  const unsupportedRetained = findSectionByHeading(
    unsupportedView,
    "Still in the conversation",
  );
  assert.ok(unsupportedRetained);
  assert.match(
    textContent(unsupportedRetained),
    /This agent cannot start sessions\./,
  );
  assert.deepEqual(collectElements(unsupportedRetained, "button"), []);
});

test("legacy rows with no provenance keep existing estimate wording", () => {
  const legacyLoaded = [
    { id: "s1", kind: "skill", name: "legacy-skill", tokens: 400 },
  ];
  const legacyStaying = [
    { id: "t1", kind: "tool", name: "legacy-tool", tokens: 150 },
  ];

  const view = loadedItemsView({
    loaded: legacyLoaded,
    staying: legacyStaying,
    warning: {
      score: "30",
      level: "good",
      label: "Good",
      symbol: "+",
      message: null,
      note: null,
      confirm: "none",
    },
  });
  const html = renderNodes(view.body);
  assert.match(html, /skill: legacy-skill — about 400 tokens \(estimate\)/);
  assert.match(html, /tool: legacy-tool — about 150 tokens \(estimate\)/);

  const retainedHtml = renderNodes([
    retainedSection(legacyStaying, { supported: true }),
  ]);
  assert.match(retainedHtml, /about 150 tokens \(estimate\)/);

  const retained = findRetained([
    {
      id: "r1",
      kind: "skill",
      name: "legacy-retained",
      tokens: 90,
      loaded: false,
      inContext: true,
    },
    {
      id: "r2",
      kind: "tool",
      name: "reported-retained",
      tokens: 120,
      loaded: false,
      inContext: true,
      estimated: false,
    },
  ]);
  assert.equal("estimated" in retained[1], false);
  assert.equal(retained[0].estimated, false);

  let state = startUsageContext({
    report: { totalWindow: 10_000, freeSpace: null },
    userSetting: null,
  });
  state = applyUsageContext(
    state,
    {
      basis: "reported",
      items: [
        {
          kind: "skill",
          name: "legacy-bridge",
          tokens: 100,
          loaded: true,
          resident: true,
        },
      ],
    },
    {
      phase: "mid-session",
      report: { totalWindow: 10_000, freeSpace: null },
      userSetting: null,
    },
  );
  const { estimated: _drop, ...legacyItem } = state.items[0];
  const snapshot = buildLoadedSnapshot({ ...state, items: [legacyItem] });
  assert.equal("estimated" in snapshot.loaded[0], false);
  assert.match(
    renderNodes(loadedItemsView(snapshot).body),
    /skill: legacy-bridge — about 100 tokens \(estimate\)/,
  );
});
