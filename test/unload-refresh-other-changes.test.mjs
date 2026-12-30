import test from "node:test";
import assert from "node:assert/strict";
import {
  applyUsageContext,
  startUsageContext,
  usageItemId,
} from "../packages/core/src/usage-context-bridge.ts";
import { handleUnload } from "../packages/picker/src/loaded-items.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  buildLoadedSnapshot,
  createUsageUnloadDeps,
} from "../packages/picker/src/usage-unload-snapshot.ts";

const measured = {
  phase: "start",
  report: { totalWindow: 10_000, freeSpace: null },
  userSetting: null,
};

const skill = (name, tokens, options = {}) => ({
  kind: "skill",
  name,
  tokens,
  loaded: options.loaded ?? true,
  inContext: options.inContext ?? true,
  resident: false,
});

const tool = (serverId, name, tokens) => ({
  kind: "tool",
  serverId,
  name,
  tokens,
  loaded: true,
  inContext: true,
  resident: false,
});

function stateWith(items) {
  const initial = startUsageContext({
    report: { totalWindow: 10_000, freeSpace: null },
    userSetting: null,
  });
  return applyUsageContext(initial, { basis: "reported", items }, measured);
}

function buttons(view) {
  const html = renderNodes(view.body);
  return [...html.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map((match) =>
    match[1].replaceAll(/<[^>]*>/g, ""),
  );
}

for (const scenario of [
  { name: "successful unload", result: { ok: true }, retainTarget: false },
  {
    name: "refusal",
    result: { ok: false, message: "Still busy." },
    retainTarget: false,
  },
  { name: "retained target", result: { ok: true }, retainTarget: true },
]) {
  test(`${scenario.name} renders a complete fresh snapshot after other changes`, async () => {
    const targetId = usageItemId({ kind: "skill", name: "selected" });
    const initialState = stateWith([
      skill("selected", 600),
      skill("middle", 1_000),
      skill("small", 200),
    ]);
    const laterItems = [
      ...(!scenario.retainTarget && !scenario.result.ok
        ? [skill("selected", 600)]
        : []),
      skill("middle", 2_000),
      skill("small", 200),
      tool("new-server", "new-tool", 3_200),
      ...(scenario.retainTarget
        ? [skill("selected", 600, { loaded: false, inContext: true })]
        : []),
    ];
    const laterState = stateWith(laterItems);
    let currentState = initialState;
    let resolveUnload;
    const pendingUnload = new Promise((resolve) => {
      resolveUnload = resolve;
    });
    const unloadCalls = [];
    const deps = createUsageUnloadDeps({
      readState: () => currentState,
      unload(id) {
        unloadCalls.push(id);
        return pendingUnload;
      },
    });

    const pendingView = handleUnload({ item: [targetId] }, deps);
    await Promise.resolve();
    currentState = laterState;
    resolveUnload(scenario.result);
    const view = await pendingView;
    const expected = buildLoadedSnapshot(laterState);
    const html = renderNodes(view.body);

    assert.deepEqual(unloadCalls, [targetId]);
    assert.ok(html.includes(expected.warning.score));
    assert.ok(html.includes(expected.warning.label));
    if (expected.warning.message !== null) {
      assert.ok(html.includes(expected.warning.message));
    }
    assert.ok(
      html.indexOf("new-server/new-tool") < html.indexOf("middle"),
      "later tool and expanded skill are ordered by their refreshed sizes",
    );
    assert.ok(html.indexOf("middle") < html.indexOf("small"));
    assert.deepEqual(
      buttons(view),
      expected.loaded.map((row) => `Unload ${row.name}`),
    );
    if (scenario.result.ok) {
      assert.match(view.announcement ?? "", new RegExp(expected.warning.score));
    }
    if (scenario.retainTarget) {
      assert.match(html, /Unloaded, but still counting/);
      assert.match(html, /selected/);
      assert.match(view.announcement ?? "", /Still counting: selected\./);
      assert.equal(expected.staying[0]?.id, targetId);
      assert.ok(!expected.loaded.some((row) => row.id === targetId));
    } else if (scenario.result.ok) {
      assert.ok(!buttons(view).includes("Unload selected"));
      assert.match(view.announcement ?? "", /selected unloaded\./);
    } else {
      assert.match(html, /Unload selected/);
      assert.match(
        view.announcement ?? "",
        /selected was not unloaded\. Still busy\./,
      );
    }
  });
}
