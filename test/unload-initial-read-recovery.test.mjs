import assert from "node:assert/strict";
import test from "node:test";
import {
  handleUnload,
  loadedItemsView,
  REFRESH_LOADED_ITEMS_ACTION,
} from "../packages/picker/src/loaded-items.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { describeScore } from "../packages/picker/src/score-warning.ts";

const alpha = { id: "a", name: "Alpha", kind: "skill", tokens: 900 };
const beta = { id: "b", name: "Beta", kind: "tool", tokens: 200 };
const smaller = { ...alpha, tokens: 100 };
const refresh = { action: [REFRESH_LOADED_ITEMS_ACTION] };

function snapshot(loaded, staying, display, level) {
  return {
    loaded,
    staying,
    warning: describeScore(
      { display, level },
      { estimate: false, personPresent: true },
    ),
  };
}

const original = snapshot([alpha, beta], [], "42", "warning");
const reordered = snapshot([smaller, beta], [], "18", "good");

function scriptedDeps(...snapshots) {
  const calls = [];
  return {
    calls,
    async read() {
      calls.push("read");
      const next = snapshots.shift();
      if (!next) throw new Error("private read details");
      return next;
    },
    async unload(id) {
      calls.push(`unload ${id}`);
      return { ok: true };
    },
  };
}

function unloadIds(view) {
  return [
    ...renderNodes(view.body).matchAll(/name="item" value="([^"]+)"/g),
  ].map((match) => match[1]);
}

function assertRecovery(view, outcome) {
  const html = renderNodes(view.body);
  assert.match(view.announcement, outcome);
  assert.match(view.announcement, /size and score data are unavailable/);
  assert.ok(html.includes(`<p role="status">${view.announcement}</p>`));
  assert.doesNotMatch(
    html,
    /private|Alpha|Beta|tokens|<strong>|\d|name="item"/,
  );
  assert.equal(html.match(/<form\b/g)?.length, 1);
  assert.ok(
    html.includes(`name="action" value="${REFRESH_LOADED_ITEMS_ACTION}"`),
  );
  assert.match(html, /Refresh loaded items and score/);
}

test("a failed initial read allows a fresh choice after the rows change order", async () => {
  const after = snapshot([beta], [], "12", "good");
  const deps = scriptedDeps(null, reordered, reordered, after);
  const originalIds = unloadIds(loadedItemsView(original));
  assert.deepEqual(originalIds, ["a", "b"]);
  const click = { action: ["unload"], item: [originalIds[0]] };
  const pending = handleUnload(click, deps);
  assert.strictEqual(handleUnload(click, deps), pending);
  const failed = await pending;
  assertRecovery(failed, /unload was not attempted/i);
  assert.doesNotMatch(failed.announcement, /could not be confirmed/);
  assert.deepEqual(deps.calls, ["read"]);

  const current = await handleUnload(refresh, deps);
  assert.deepEqual(deps.calls, ["read", "read"]);
  assert.match(current.announcement, /18 Good/);
  const html = renderNodes(current.body);
  assert.match(html, /Good<\/strong> 18/);
  assert.match(html, /Beta — about 200 tokens.*Alpha — about 100 tokens/);
  assert.doesNotMatch(html, /Warning|900 tokens/);
  const ids = unloadIds(current);
  assert.deepEqual(ids, ["b", "a"]);

  const result = await handleUnload(
    { action: ["unload"], item: [ids[1]] },
    deps,
  );
  assert.deepEqual(deps.calls, ["read", "read", "read", "unload a", "read"]);
  assert.match(result.announcement, /Alpha unloaded\. 12 Good/);
  assert.deepEqual(unloadIds(result), ["b"]);
});

test("repeated refresh failures never replay an item that becomes retained", async () => {
  const retained = snapshot([beta], [smaller], "21", "good");
  const after = snapshot([], [smaller], "8", "good");
  const deps = scriptedDeps(
    null,
    null,
    null,
    retained,
    retained,
    retained,
    after,
  );
  const stale = { item: ["a"] };
  assertRecovery(await handleUnload(stale, deps), /unload was not attempted/i);
  for (let attempt = 0; attempt < 2; attempt++) {
    assertRecovery(await handleUnload(refresh, deps), /Refresh failed/);
  }
  const current = await handleUnload({ ...refresh, ...stale }, deps);
  assert.deepEqual(deps.calls, ["read", "read", "read", "read"]);
  assert.match(current.announcement, /21 Good Still counting: Alpha\./);
  assert.match(
    renderNodes(current.body),
    /Unloaded, but still counting.*Alpha — about 100 tokens/,
  );
  assert.deepEqual(unloadIds(current), ["b"]);

  const refused = await handleUnload({ action: ["unload"], ...stale }, deps);
  assert.match(refused.announcement, /That item is not loaded/);
  assert.deepEqual(deps.calls, ["read", "read", "read", "read", "read"]);

  const result = await handleUnload(
    { action: ["unload"], item: unloadIds(current) },
    deps,
  );
  assert.deepEqual(deps.calls.slice(5), ["read", "unload b", "read"]);
  assert.match(result.announcement, /Beta unloaded\. 8 Good/);
  assert.match(result.announcement, /Still counting: Alpha\./);
});

test("conflicting actions also recover without unloading", async () => {
  const deps = scriptedDeps(null, original);
  const failed = await handleUnload(
    { action: ["unload", REFRESH_LOADED_ITEMS_ACTION], item: ["a"] },
    deps,
  );
  assertRecovery(failed, /unload was not attempted/i);
  assert.deepEqual(unloadIds(await handleUnload(refresh, deps)), ["a", "b"]);
  assert.deepEqual(deps.calls, ["read", "read"]);
});

test("a failed request followed by a failed read leaves the outcome uncertain", async () => {
  const deps = scriptedDeps(original, null);
  deps.unload = async (id) => {
    deps.calls.push(`unload ${id}`);
    throw new Error("private request details");
  };
  const view = await handleUnload({ action: ["unload"], item: ["a"] }, deps);
  assert.deepEqual(deps.calls, ["read", "unload a", "read"]);
  assert.match(
    view.announcement,
    /Alpha: the unload request failed, so its outcome could not be confirmed/,
  );
  assert.doesNotMatch(renderNodes(view.body), /not attempted|private/);
});
