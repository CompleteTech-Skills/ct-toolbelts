import test from "node:test";
import assert from "node:assert/strict";
import {
  applyUsageContext,
  startUsageContext,
  usageItemId,
} from "../packages/core/src/usage-context-bridge.ts";
import { handleUnload } from "../packages/picker/src/loaded-items.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { createUsageUnloadDeps } from "../packages/picker/src/usage-unload-snapshot.ts";

const measured = {
  phase: "start",
  report: { totalWindow: 10_000, freeSpace: null },
  userSetting: null,
};

function item(name, tokens, options = {}) {
  return {
    kind: "skill",
    name,
    tokens,
    loaded: options.loaded ?? true,
    inContext: options.inContext ?? true,
    resident: false,
  };
}

function stateWith(basis, items) {
  const initial = startUsageContext({
    report: { totalWindow: 10_000, freeSpace: null },
    userSetting: null,
  });
  return applyUsageContext(initial, { basis, items }, measured);
}

function viewHtml(view) {
  return renderNodes(view.body);
}

function unloadIds(view) {
  return [...viewHtml(view).matchAll(/name="item" value="([^"]+)"/g)].map(
    (match) => match[1].replaceAll("&quot;", '"'),
  );
}

async function refreshDuringUnload(initialState, refreshedState, targetId) {
  let currentState = initialState;
  let resolveUnload;
  const delayedUnload = new Promise((resolve) => {
    resolveUnload = resolve;
  });
  const requestedIds = [];
  const deps = createUsageUnloadDeps({
    readState: () => currentState,
    unload(id) {
      requestedIds.push(id);
      return delayedUnload;
    },
  });

  const pendingView = handleUnload({ item: [targetId] }, deps);
  await Promise.resolve();
  currentState = refreshedState;
  resolveUnload({ ok: true });
  return { view: await pendingView, requestedIds };
}

test("reported size correction reorders survivors and the next displayed action targets its row", async () => {
  const selectedId = usageItemId({ kind: "skill", name: "selected" });
  const correctedId = usageItemId({ kind: "skill", name: "corrected" });
  const initialState = stateWith("estimated", [
    item("corrected", 900),
    item("selected", 500),
    item("small", 200),
  ]);
  const refreshedState = stateWith("reported", [
    item("corrected", 1_400),
    item("small", 300),
  ]);
  const { view, requestedIds } = await refreshDuringUnload(
    initialState,
    refreshedState,
    selectedId,
  );
  const html = viewHtml(view);

  assert.deepEqual(requestedIds, [selectedId]);
  assert.ok(html.indexOf("corrected") < html.indexOf("small"));
  assert.match(html, /corrected — about 1400 tokens \(estimate\)/);
  assert.match(html, /small — about 300 tokens \(estimate\)/);
  assert.doesNotMatch(html, /item sizes are estimated/);
  assert.match(view.announcement ?? "", /selected unloaded\./);
  assert.deepEqual(unloadIds(view), [
    correctedId,
    usageItemId({ kind: "skill", name: "small" }),
  ]);

  const displayedNextAction = unloadIds(view)[0];
  let nextRequestedId;
  await handleUnload(
    { item: [displayedNextAction] },
    createUsageUnloadDeps({
      readState: () => refreshedState,
      async unload(id) {
        nextRequestedId = id;
        return { ok: true };
      },
    }),
  );
  assert.equal(nextRequestedId, correctedId);
});

test("corrected item can move into retained rows with no unload action", async () => {
  const selectedId = usageItemId({ kind: "skill", name: "selected" });
  const correctedId = usageItemId({ kind: "skill", name: "corrected" });
  const initialState = stateWith("estimated", [
    item("selected", 700),
    item("corrected", 250),
    item("small", 100),
  ]);
  const refreshedState = stateWith("reported", [
    item("selected", 700),
    item("small", 100),
    item("corrected", 1_600, { loaded: false, inContext: true }),
  ]);
  const { view, requestedIds } = await refreshDuringUnload(
    initialState,
    refreshedState,
    selectedId,
  );
  const html = viewHtml(view);

  assert.deepEqual(requestedIds, [selectedId]);
  assert.match(html, /Unloaded, but still counting/);
  assert.match(html, /corrected — about 1600 tokens \(estimate\)/);
  assert.doesNotMatch(html, /Unload corrected/);
  assert.match(view.announcement ?? "", /Still counting: corrected\./);
  assert.deepEqual(unloadIds(view), [
    usageItemId({ kind: "skill", name: "selected" }),
    usageItemId({ kind: "skill", name: "small" }),
  ]);
});
