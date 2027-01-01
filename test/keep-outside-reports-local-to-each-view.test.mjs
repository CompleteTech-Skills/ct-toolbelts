import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { loadedItemsView } from "../packages/picker/src/loaded-items.ts";
import { handleUnloadWithOtherView } from "../packages/picker/src/other-usage-summary.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const warning = {
  score: "8",
  level: "good",
  label: "Good",
  symbol: "+",
  message: null,
  note: null,
  confirm: "none",
};
const guide = { id: "remove", kind: "skill", name: "guide", tokens: 80 };
const search = { id: "keep", kind: "tool", name: "search", tokens: 20 };
const before = {
  loaded: [guide],
  staying: [],
  warning: { ...warning, score: "12" },
};
const after = { loaded: [search], staying: [guide], warning };
const action = { action: ["unload"], item: [guide.id] };

function report(kind, name, tokens) {
  return {
    supported: true,
    items: [
      { kind: "tool", name: "search", tokens: 200 },
      { kind: "skill", name: "guide", tokens: 800 },
      { kind, name, tokens },
    ],
  };
}

const maps = report("tool", "maps", 31);
const notes = report("skill", "notes", 42);
const unsupported = { supported: false, reason: "Inventory unavailable" };

async function overlap(...snapshots) {
  const pending = Promise.withResolvers();
  const calls = [];
  const deps = {
    async read() {
      calls.push("read");
      const result = snapshots.shift();
      if (result instanceof Error) throw result;
      return result;
    },
    unload(id) {
      calls.push(`unload ${id}`);
      return pending.promise;
    },
  };

  const requests = [
    handleUnloadWithOtherView(action, deps, maps),
    handleUnloadWithOtherView(action, deps, notes),
    handleUnloadWithOtherView(action, deps, unsupported),
    handleUnloadWithOtherView(action, deps),
  ];
  await setImmediate();
  assert.deepEqual(calls, ["read", "unload remove"]);
  pending.resolve({ ok: true });
  const views = await Promise.all(requests);
  assert.deepEqual(calls, ["read", "unload remove", "read"]);
  return { views, deps, calls };
}

function outsideHtml(view) {
  const base = loadedItemsView(
    after,
    "guide unloaded. 8 Good Still counting: guide.",
  );
  assert.equal(view.announcement, base.announcement);
  assert.deepEqual(view.body.slice(0, base.body.length), base.body);
  const extra = view.body.slice(base.body.length);
  if (extra.length === 0) return "";
  assert.equal(extra.length, 1);
  const html = renderNodes(extra);
  assert.match(html, /Not loaded by Tool Belts/);
  assert.doesNotMatch(
    html,
    /tool search|skill guide|<form\b|<button\b|<input\b/,
  );
  return html;
}

test("one pending unload filters each caller's own outside report against the refreshed rows", async () => {
  const { views } = await overlap(before, after);
  const [first, second, unavailable, omitted] = views.map(outsideHtml);
  assert.match(first, /1 item: about 31 tokens/);
  assert.match(first, /tool maps: about 31 tokens/);
  assert.doesNotMatch(first, /notes|Inventory unavailable/);
  assert.match(second, /1 item: about 42 tokens/);
  assert.match(second, /skill notes: about 42 tokens/);
  assert.doesNotMatch(second, /maps|Inventory unavailable/);
  assert.match(
    unavailable,
    /This agent does not report them: Inventory unavailable/,
  );
  assert.doesNotMatch(unavailable, /maps|notes|<li>/);
  assert.equal(omitted, "");
});

test("a failed refresh hides all inventory and a later retry reads again for the same item", async () => {
  const { views, deps, calls } = await overlap(
    before,
    new Error("refresh failed"),
    before,
    after,
  );
  for (const view of views) {
    const html = renderNodes(view.body);
    assert.match(html, /updated size and score data are unavailable/);
    assert.match(html, /Refresh loaded items and score/);
    assert.doesNotMatch(
      html,
      /Not loaded by Tool Belts|maps|notes|Inventory unavailable|Unload guide|Good/,
    );
  }

  const [omitted, retry] = await Promise.all([
    handleUnloadWithOtherView(action, deps),
    handleUnloadWithOtherView(action, deps, report("tool", "calendar", 53)),
  ]);
  assert.deepEqual(calls, [
    "read",
    "unload remove",
    "read",
    "read",
    "unload remove",
    "read",
  ]);
  assert.equal(outsideHtml(omitted), "");
  assert.match(outsideHtml(retry), /tool calendar: about 53 tokens/);
});

test("the paired refresh alone supplies the outside section, even when it omits the report", async () => {
  const initial = { snapshot: before, otherReport: report("tool", "old", 64) };
  for (const [refreshed, expected] of [
    [
      { snapshot: after, otherReport: report("skill", "paired", 75) },
      /skill paired: about 75 tokens/,
    ],
    [
      {
        snapshot: after,
        otherReport: { supported: false, reason: "Reporting off" },
      },
      /Reporting off/,
    ],
    [
      { snapshot: after, otherReport: { supported: true, items: [] } },
      /None reported/,
    ],
    [{ snapshot: after }, /^$/],
  ]) {
    const { views } = await overlap(initial, refreshed);
    for (const view of views) {
      const html = outsideHtml(view);
      assert.doesNotMatch(html, /old|maps|notes|Inventory unavailable/);
      assert.match(html, expected);
    }
  }
});
