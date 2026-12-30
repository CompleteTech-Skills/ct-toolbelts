import test from "node:test";
import assert from "node:assert/strict";
import {
  handleUnload,
  loadedItemsView,
  sortBySize,
} from "../packages/picker/src/loaded-items.ts";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";

const makeWarning = (overrides = {}) => ({
  score: "55",
  level: "slow-down",
  label: "Slow down",
  symbol: ">",
  message: "Hey bro, slow down. This may not perform as well as you think.",
  note: "Estimate: the agent did not report its context size.",
  confirm: "none",
  ...overrides,
});

const makeSnapshot = (overrides = {}) => ({
  loaded: [],
  staying: [],
  warning: makeWarning(),
  ...overrides,
});

test("sortBySize orders by tokens descending, then name, then id by code unit", () => {
  const input = [
    { id: "b", kind: "tool", name: "alpha", tokens: 200 },
    { id: "a", kind: "skill", name: "alpha", tokens: 200 },
    { id: "c", kind: "tool", name: "Beta", tokens: 200 },
    { id: "d", kind: "skill", name: "small", tokens: 50 },
    { id: "e", kind: "tool", name: "huge", tokens: 900 },
    { id: "f", kind: "skill", name: "zero", tokens: 0 },
  ];
  const before = input.map((row) => ({ ...row }));
  const sorted = sortBySize(input);

  assert.notEqual(sorted, input);
  assert.deepEqual(input, before);
  assert.deepEqual(
    sorted.map((row) => row.id),
    ["e", "c", "a", "b", "d", "f"],
  );
});

test("sortBySize rejects negative and non-finite tokens with RangeError", () => {
  for (const tokens of [-1, -0.01, Number.NaN, Infinity, -Infinity]) {
    assert.throws(
      () => sortBySize([{ id: "x", kind: "tool", name: "bad", tokens }]),
      RangeError,
    );
  }
});

test("loadedItemsView shows score warning fields first and lists loaded items with unload forms", () => {
  const view = loadedItemsView(
    makeSnapshot({
      loaded: [
        { id: "t-small", kind: "tool", name: "Small Tool", tokens: 120 },
        { id: "s-big", kind: "skill", name: "Big Skill", tokens: 850 },
      ],
    }),
  );
  const html = renderNodes(view.body);

  const scorePos = html.indexOf("55");
  const labelPos = html.indexOf("Slow down");
  const symbolPos = html.indexOf("&gt;");
  const messagePos = html.indexOf(
    "Hey bro, slow down. This may not perform as well as you think.",
  );
  const notePos = html.indexOf(
    "Estimate: the agent did not report its context size.",
  );
  const listPos = html.indexOf("Big Skill");

  for (const pos of [scorePos, labelPos, symbolPos, messagePos, notePos]) {
    assert.ok(pos >= 0, "expected warning field in rendered HTML");
    assert.ok(pos < listPos, "warning fields should appear before loaded list");
  }

  assert.ok(html.indexOf("Big Skill") < html.indexOf("Small Tool"));
  assert.match(html, /skill.*Big Skill.*about 850 tokens \(estimate\)/);
  assert.match(html, /tool.*Small Tool.*about 120 tokens \(estimate\)/);
  assert.match(
    html,
    /<form method="post" action="\/action"><input type="hidden" name="action" value="unload"><input type="hidden" name="item" value="s-big"><button type="submit" id="unload-item-[0-9a-f]{64}">Unload Big Skill<\/button><\/form>/,
  );
  assert.match(
    html,
    /<form method="post" action="\/action"><input type="hidden" name="action" value="unload"><input type="hidden" name="item" value="t-small"><button type="submit" id="unload-item-[0-9a-f]{64}">Unload Small Tool<\/button><\/form>/,
  );
  assert.equal(view.announcement, null);
});

test("loadedItemsView shows staying items in a separate list without buttons and notes a new session clears them", () => {
  const view = loadedItemsView(
    makeSnapshot({
      loaded: [{ id: "live-1", kind: "tool", name: "Live Tool", tokens: 300 }],
      staying: [
        { id: "old-1", kind: "skill", name: "Old Skill", tokens: 500 },
        { id: "old-2", kind: "tool", name: "Old Tool", tokens: 200 },
      ],
    }),
  );
  const html = renderNodes(view.body);

  const headingIdx = html.indexOf("Unloaded, but still counting");
  assert.ok(headingIdx >= 0);
  const stayingSection = html.slice(headingIdx);
  assert.match(stayingSection, /Old Skill/);
  assert.match(stayingSection, /Old Tool/);
  assert.match(stayingSection, /about 500 tokens \(estimate\)/);
  assert.match(stayingSection, /about 200 tokens \(estimate\)/);
  assert.match(stayingSection, /new session/i);
  assert.doesNotMatch(stayingSection, /<button\b/i);
  assert.doesNotMatch(stayingSection, /<form\b/i);
});

test("loadedItemsView says when no items are loaded", () => {
  const view = loadedItemsView(makeSnapshot({ loaded: [] }));
  const html = renderNodes(view.body);
  assert.match(html, /no loaded items/i);
  assert.doesNotMatch(html, /<button\b/i);
});

test("handleUnload unloads once, re-reads, and announces name, new score text, and staying names", async () => {
  let readCount = 0;
  const unloaded = [];
  const first = makeSnapshot({
    loaded: [
      { id: "big", kind: "skill", name: "Big Skill", tokens: 800 },
      { id: "small", kind: "tool", name: "Small Tool", tokens: 100 },
    ],
    warning: makeWarning({
      score: "60",
      level: "slow-down",
      label: "Slow down",
      symbol: ">",
    }),
  });
  const second = makeSnapshot({
    loaded: [{ id: "small", kind: "tool", name: "Small Tool", tokens: 100 }],
    staying: [{ id: "big", kind: "skill", name: "Big Skill", tokens: 800 }],
    warning: makeWarning({
      score: "20",
      level: "good",
      label: "Good",
      symbol: "+",
      message: null,
      note: null,
    }),
  });

  const view = await handleUnload(
    { item: ["big"] },
    {
      async read() {
        readCount += 1;
        return readCount === 1 ? first : second;
      },
      async unload(id) {
        unloaded.push(id);
        return { ok: true };
      },
    },
  );

  assert.equal(readCount, 2);
  assert.deepEqual(unloaded, ["big"]);
  assert.ok(view.announcement);
  assert.match(view.announcement, /Big Skill unloaded\./);
  assert.match(view.announcement, /20 Good/);
  assert.match(view.announcement, /Big Skill/);

  const html = renderNodes(view.body);
  assert.match(html, /20/);
  assert.match(html, /Good/);
  assert.match(html, /Small Tool/);
  assert.match(html, /Unloaded, but still counting/);
  assert.doesNotMatch(html, /Unload Big Skill/);
});

test("handleUnload refuses unknown, missing, empty, and repeated item values without calling unload", async () => {
  const snapshot = makeSnapshot({
    loaded: [{ id: "known", kind: "tool", name: "Known Tool", tokens: 100 }],
  });

  for (const values of [
    {},
    { item: [] },
    { item: [""] },
    { item: ["known", "known"] },
    { item: ["unknown"] },
  ]) {
    let called = false;
    const view = await handleUnload(values, {
      async read() {
        return snapshot;
      },
      async unload() {
        called = true;
        return { ok: true };
      },
    });
    assert.equal(called, false);
    assert.ok(view.announcement);
    assert.match(renderNodes(view.body), /Known Tool/);
  }
});

test("handleUnload re-reads and keeps the item on failure result with escaped message", async () => {
  let readCount = 0;
  const snapshot = makeSnapshot({
    loaded: [{ id: "k", kind: "tool", name: "Sticky Tool", tokens: 300 }],
  });

  const view = await handleUnload(
    { item: ["k"] },
    {
      async read() {
        readCount += 1;
        return snapshot;
      },
      async unload() {
        return { ok: false, message: "Still busy <script>x</script>" };
      },
    },
  );

  assert.equal(readCount, 2);
  assert.match(view.announcement, /Sticky Tool was not unloaded/);
  assert.match(view.announcement, /Still busy <script>x<\/script>/);
  const html = renderNodes(view.body);
  assert.match(html, /Unload Sticky Tool/);
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /&lt;script&gt;x&lt;\/script&gt;/);
});

test("handleUnload re-reads and uses fixed wording when unload throws", async () => {
  let readCount = 0;
  const snapshot = makeSnapshot({
    loaded: [{ id: "k", kind: "tool", name: "Sticky Tool", tokens: 300 }],
  });

  const view = await handleUnload(
    { item: ["k"] },
    {
      async read() {
        readCount += 1;
        return snapshot;
      },
      async unload() {
        throw new Error("secret internal stack details");
      },
    },
  );

  assert.equal(readCount, 2);
  assert.match(
    view.announcement,
    /Sticky Tool: the unload request failed, so its outcome could not be confirmed/,
  );
  assert.doesNotMatch(view.announcement, /secret internal stack details/);
  const html = renderNodes(view.body);
  assert.doesNotMatch(html, /secret internal stack details/);
  assert.match(html, /Unload Sticky Tool/);
});

test("hostile item names are escaped in both view and announcement", async () => {
  const hostile = `<img src=x onerror="alert(1)"> & 'boom'`;
  const snapshot = makeSnapshot({
    loaded: [{ id: "h", kind: "skill", name: hostile, tokens: 400 }],
    staying: [{ id: "h2", kind: "tool", name: hostile, tokens: 200 }],
  });

  const view = await handleUnload(
    { item: ["h"] },
    {
      async read() {
        return snapshot;
      },
      async unload() {
        return { ok: true };
      },
    },
  );

  const page = renderPage(view);
  assert.doesNotMatch(page, /<img\b/i);
  assert.doesNotMatch(page, /onerror="/i);
  assert.match(page, /&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;/);
  assert.match(page, /&amp; &#39;boom&#39;/);
});
