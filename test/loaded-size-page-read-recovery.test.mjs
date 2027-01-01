import assert from "node:assert/strict";
import test from "node:test";
import {
  handleLoadedItemsSizeNavigation,
  loadedItemsSizePage,
  LOADED_ITEMS_SIZE_PAGE_ACTION,
} from "../packages/picker/src/loaded-items-size-navigation.ts";
import { REFRESH_LOADED_ITEMS_ACTION } from "../packages/picker/src/loaded-items.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { describeScore } from "../packages/picker/src/score-warning.ts";

const row = (id, name, tokens) => ({ id, kind: "skill", name, tokens });
const leader = row("leader", "Zoom", 120);
const a = row("a", "Twin", 80);
const b = row("b", "Twin", 80);
const c = row("c", "Twin", 80);
const d = row("d", "Twin", 80);
const smaller = row("0", "Twin", 40);
const tail = row("tail", "Notes", 10);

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

const original = snapshot(
  [tail, d, smaller, c, b, a, leader],
  [row("old", "Archive", 50)],
  "51",
  "slow-down",
);

function forms(html) {
  return Array.from(
    html.matchAll(/<form\b[^>]*>(.*?)<\/form>/gs),
    ([, form]) => {
      const values = {};
      for (const [, name, value] of form.matchAll(
        /<input type="hidden" name="([^"]+)" value="([^"]*)">/g,
      )) {
        (values[name] ??= []).push(value);
      }
      const button = form.match(/<button type="submit"[^>]*>([^<]+)<\/button>/);
      assert.ok(button);
      return { label: button[1], values };
    },
  );
}

function retryForm(page, target) {
  const html = renderNodes(page.view.body);
  assert.equal(page.anchorId, null);
  assert.deepEqual([page.first, page.last, page.total], [0, 0, 0]);
  assert.match(page.view.announcement, /size and score data are unavailable/);
  assert.ok(html.includes(`<p role="status">${page.view.announcement}</p>`));
  assert.doesNotMatch(
    html,
    /read details|unload|Showing|<strong>|tokens|Archive|Slow down/i,
  );
  const retries = forms(html);
  assert.deepEqual(retries, [
    {
      label: "Refresh loaded items and score",
      values: { action: [REFRESH_LOADED_ITEMS_ACTION], anchor: [target.id] },
    },
  ]);
  return retries[0].values;
}

async function recover(label, start, target, current, extra = {}) {
  const calls = [];
  const deps = {
    pageSize: 2,
    newSession: { supported: true },
    async read() {
      calls.push("read");
      if (calls.length <= 2) throw new Error("read details");
      return current;
    },
    async unload(id) {
      calls.push(`unload ${id}`);
      current = snapshot(
        current.loaded.filter((item) => item.id !== id),
        current.staying,
        "18",
        "good",
      );
      return { ok: true };
    },
  };
  const initial = loadedItemsSizePage(original, {
    pageSize: deps.pageSize,
    newSession: deps.newSession,
    anchorId: start.id,
  });
  const navigation = forms(renderNodes(initial.view.body)).find(
    (form) => form.label === label,
  );
  assert.ok(navigation, label);
  assert.deepEqual(navigation.values, {
    action: [LOADED_ITEMS_SIZE_PAGE_ACTION],
    anchor: [target.id],
  });

  const failed = await handleLoadedItemsSizeNavigation(
    { ...navigation.values, ...extra },
    deps,
  );
  assert.deepEqual(calls, ["read"]);
  const again = await handleLoadedItemsSizeNavigation(
    retryForm(failed, target),
    deps,
  );
  assert.deepEqual(calls, ["read", "read"]);
  assert.match(again.view.announcement, /Refresh failed/);
  const page = await handleLoadedItemsSizeNavigation(
    { ...retryForm(again, target), ...extra },
    deps,
  );
  assert.deepEqual(calls, ["read", "read", "read"]);
  const html = renderNodes(page.view.body);
  assert.doesNotMatch(html, /failed|unavailable|Archive|Slow down/i);
  return { page, html, deps, calls };
}

for (const [label, start, target] of [
  ["Next page", leader, b],
  ["Previous page", b, leader],
]) {
  test(`${label} keeps the requested item through two failed reads and a change in size`, async () => {
    // The target drops past the 80-token namesakes and ties with the last Twin.
    const resized = { ...target, tokens: 40 };
    const loaded = original.loaded.filter(
      (item) => item !== target && item !== tail,
    );
    const fresh = snapshot([resized, ...loaded], [tail], "32", "warning");
    const { page, html, deps, calls } = await recover(
      label,
      start,
      target,
      fresh,
      { item: [a.id] },
    );

    assert.equal(page.anchorId, target.id);
    assert.deepEqual([page.first, page.last, page.total], [5, 6, 6]);
    assert.match(html, /Showing 5–6 of 6 loaded items/);
    assert.equal(html.match(/about 40 tokens/g)?.length, 2);
    assert.match(html, /Warning<\/strong> 32/);
    assert.match(html, /Still in the conversation.*skill: Notes.*10 tokens/s);
    assert.match(html, /Start a new session/);
    assert.equal(
      page.view.announcement,
      "Loaded items and score refreshed. 32 Warning Results may suffer with this much loaded. Still in the conversation: skill Notes. These unloaded items still use context and count in the load score.",
    );
    const buttons = forms(html);
    assert.ok(buttons.some((form) => form.label === "Previous page"));
    assert.ok(!buttons.some((form) => form.label === "Next page"));
    const unloads = buttons.filter(
      (form) => form.values.action[0] === "unload",
    );
    assert.deepEqual(
      unloads.map((form) => form.values.item),
      [[smaller.id], [target.id]],
    );
    assert.equal(unloads[1].label, `Unload ${target.name}`);
    assert.deepEqual(unloads[1].values.anchor, [target.id]);

    const result = await handleLoadedItemsSizeNavigation(
      unloads[1].values,
      deps,
    );
    assert.deepEqual(calls.slice(3), [
      "read",
      "read",
      `unload ${target.id}`,
      "read",
      "read",
    ]);
    assert.equal(result.anchorId, smaller.id);
    assert.match(result.view.announcement, /unloaded\. 18 Good.*skill Notes/);
    const after = renderNodes(result.view.body);
    assert.match(after, /Showing 5–5 of 5 loaded items/);
    assert.match(after, /Good<\/strong> 18/);
    assert.deepEqual(
      forms(after).flatMap((form) => form.values.item ?? []),
      [smaller.id],
    );
  });
}

test("a removed anchor falls back to the largest remaining item", async () => {
  const fresh = snapshot([smaller, c, a], [b], "12", "good");
  const { page, html } = await recover("Next page", leader, b, fresh);
  assert.equal(page.anchorId, a.id);
  assert.deepEqual([page.first, page.last, page.total], [1, 2, 3]);
  assert.match(html, /Showing 1–2 of 3 loaded items/);
  assert.deepEqual(
    forms(html).flatMap((form) => form.values.item ?? []),
    [a.id, c.id],
  );
  assert.match(page.view.announcement, /12 Good.*skill Twin/);
});

test("an empty recovery clears navigation and still reports retained items", async () => {
  const fresh = snapshot([], [tail], "3", "good");
  const { page, html } = await recover("Previous page", smaller, b, fresh);
  assert.equal(page.anchorId, null);
  assert.deepEqual([page.first, page.last, page.total], [0, 0, 0]);
  assert.match(html, /Showing 0–0 of 0 loaded items/);
  assert.match(html, /No loaded items\./);
  assert.match(html, /Good<\/strong> 3/);
  assert.deepEqual(
    forms(html).map((form) => form.label),
    ["Start a new session"],
  );
  assert.match(page.view.announcement, /3 Good.*skill Notes/);
});
