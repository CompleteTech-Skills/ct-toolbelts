import test from "node:test";
import assert from "node:assert/strict";
import {
  handleUnload,
  loadedItemsView,
} from "../packages/picker/src/loaded-items.ts";
import { findRetained } from "../packages/picker/src/retained-items.ts";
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

function countOccurrences(text, needle) {
  let count = 0;
  let index = 0;
  while (true) {
    const found = text.indexOf(needle, index);
    if (found === -1) return count;
    count += 1;
    index = found + needle.length;
  }
}

test("after unloading a skill whose text remains, supported newSession shows retainedSection once with confirmation and preserves score and unload result", async () => {
  let readCount = 0;
  const unloaded = [];
  const before = makeSnapshot({
    loaded: [
      { id: "skill:guide", kind: "skill", name: "guide", tokens: 500 },
      { id: "tool:docs/read", kind: "tool", name: "docs/read", tokens: 200 },
    ],
    warning: makeWarning({
      score: "60",
      level: "slow-down",
      label: "Slow down",
      symbol: ">",
    }),
  });
  const after = makeSnapshot({
    loaded: [
      { id: "tool:docs/read", kind: "tool", name: "docs/read", tokens: 200 },
    ],
    staying: [{ id: "skill:guide", kind: "skill", name: "guide", tokens: 500 }],
    warning: makeWarning({
      score: "60",
      level: "slow-down",
      label: "Slow down",
      symbol: ">",
    }),
  });

  const view = await handleUnload(
    { item: ["skill:guide"] },
    {
      newSession: { supported: true },
      async read() {
        readCount += 1;
        return readCount === 1 ? before : after;
      },
      async unload(id) {
        unloaded.push(id);
        return { ok: true };
      },
    },
  );

  assert.equal(readCount, 2);
  assert.deepEqual(unloaded, ["skill:guide"]);

  const html = renderNodes(view.body);
  assert.match(html, /60/);
  assert.match(html, /Slow down/);
  assert.match(html, /Unload docs\/read/);
  assert.doesNotMatch(html, /Unload guide/);

  // Legacy staying section must not be duplicated alongside retainedSection.
  assert.doesNotMatch(html, /Unloaded, but still counting/);
  assert.equal(countOccurrences(html, "Still in the conversation"), 1);
  assert.equal(countOccurrences(html, "guide"), 2); // status notice + retained row

  assert.match(html, /about 500 tokens \(estimate\)/);
  assert.match(html, /Unloaded, still in context/);
  assert.match(html, /Start a new session/);
  assert.match(html, /name="action" value="new-session"/);
  assert.match(html, /name="confirm" value="yes"/);
  assert.match(html, /The new session starts without this conversation\./);

  // Announcement preserves unload result, score warning, and retainedAnnouncement.
  assert.ok(view.announcement);
  assert.match(view.announcement, /guide unloaded\./);
  assert.match(view.announcement, /60 Slow down/);
  assert.match(
    view.announcement,
    /Still in the conversation: skill guide\. These unloaded items still use context and count in the load score\./,
  );
  assert.doesNotMatch(view.announcement, /Still counting:/);
});

test("unsupported newSession shows informative fallback with no new-session button or form", async () => {
  const after = makeSnapshot({
    loaded: [],
    staying: [{ id: "skill:guide", kind: "skill", name: "guide", tokens: 500 }],
    warning: makeWarning({
      score: "40",
      level: "warning",
      label: "Warning",
      symbol: "!",
      message: "Results may suffer with this much loaded.",
      note: null,
    }),
  });

  const view = loadedItemsView(after, "guide unloaded. 40 Warning", {
    supported: false,
    reason: "This agent adapter cannot start a new session.",
  });
  const html = renderNodes(view.body);

  assert.doesNotMatch(html, /Unloaded, but still counting/);
  assert.match(html, /Still in the conversation/);
  assert.match(html, /This agent adapter cannot start a new session\./);
  assert.match(html, /Start a new session in your agent\./);
  assert.doesNotMatch(html, /<button\b/i);
  assert.doesNotMatch(html, /<form\b/i);
  assert.doesNotMatch(html, /name="action" value="new-session"/);
  assert.doesNotMatch(html, /name="confirm" value="yes"/);

  assert.equal(
    view.announcement,
    "guide unloaded. 40 Warning Still in the conversation: skill guide. These unloaded items still use context and count in the load score.",
  );
});

test("empty session removes retained section, new-session offer, and retained announcement", () => {
  const empty = makeSnapshot({
    loaded: [],
    staying: [],
    warning: makeWarning({
      score: "0",
      level: "good",
      label: "Good",
      symbol: "+",
      message: null,
      note: null,
    }),
  });

  const supportedView = loadedItemsView(empty, undefined, { supported: true });
  const supportedHtml = renderNodes(supportedView.body);
  assert.match(supportedHtml, /No loaded items\./);
  assert.doesNotMatch(supportedHtml, /Still in the conversation/);
  assert.doesNotMatch(supportedHtml, /Start a new session/);
  assert.doesNotMatch(supportedHtml, /name="action" value="new-session"/);
  assert.doesNotMatch(supportedHtml, /<button\b/i);
  assert.equal(supportedView.announcement, null);

  const unsupportedView = loadedItemsView(empty, undefined, {
    supported: false,
    reason: "This agent adapter cannot start a new session.",
  });
  const unsupportedHtml = renderNodes(unsupportedView.body);
  assert.doesNotMatch(unsupportedHtml, /Still in the conversation/);
  assert.doesNotMatch(
    unsupportedHtml,
    /This agent adapter cannot start a new session\./,
  );
  assert.equal(unsupportedView.announcement, null);
});

test("loadedItemsView without notice announces retained items when newSession is supplied", () => {
  const view = loadedItemsView(
    makeSnapshot({
      staying: [{ id: "s-1", kind: "skill", name: "notes", tokens: 300 }],
    }),
    undefined,
    { supported: true },
  );

  assert.equal(
    view.announcement,
    "Still in the conversation: skill notes. These unloaded items still use context and count in the load score.",
  );
});

test("hostile item names and fallback reasons are escaped in rendered page", () => {
  const hostile = `<img src=x onerror="alert(1)"> & 'boom'`;
  const view = loadedItemsView(
    makeSnapshot({
      staying: [{ id: "s-1", kind: "skill", name: hostile, tokens: 100 }],
    }),
    undefined,
    { supported: false, reason: `Denied: ${hostile}` },
  );
  const page = renderPage(view);
  assert.doesNotMatch(page, /<img\b/i);
  assert.doesNotMatch(page, /onerror="/i);
  assert.match(page, /&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;/);
  assert.match(page, /&amp; &#39;boom&#39;/);
});

test("handleUnload refuses unknown item without calling unload and still renders retained offer", async () => {
  let unloadCalled = false;
  const snapshot = makeSnapshot({
    loaded: [{ id: "live", kind: "tool", name: "Live Tool", tokens: 100 }],
    staying: [{ id: "old", kind: "skill", name: "Old Skill", tokens: 200 }],
  });

  const view = await handleUnload(
    { item: ["missing"] },
    {
      newSession: { supported: true },
      async read() {
        return snapshot;
      },
      async unload() {
        unloadCalled = true;
        return { ok: true };
      },
    },
  );

  assert.equal(unloadCalled, false);
  const html = renderNodes(view.body);
  assert.match(html, /That item is not loaded\./);
  assert.match(html, /Still in the conversation/);
  assert.match(html, /Start a new session/);
  assert.match(view.announcement ?? "", /That item is not loaded\./);
  assert.match(
    view.announcement ?? "",
    /Still in the conversation: skill Old Skill/,
  );
});

test("retained items with duplicate ids are rejected when newSession is supplied", () => {
  const snapshot = makeSnapshot({
    staying: [
      { id: "dup", kind: "skill", name: "One", tokens: 100 },
      { id: "dup", kind: "tool", name: "Two", tokens: 50 },
    ],
  });

  assert.throws(
    () => loadedItemsView(snapshot, undefined, { supported: true }),
    RangeError,
  );
});

test("retained rows stay stable when new-session support changes and disappear when context clears", () => {
  const retained = findRetained([
    {
      id: "skill:guide",
      kind: "skill",
      name: "guide",
      tokens: 500,
      loaded: false,
      inContext: true,
    },
    {
      id: "tool:docs/read",
      kind: "tool",
      name: "docs/read",
      tokens: 200,
      loaded: false,
      inContext: true,
      definitionInContext: true,
    },
    {
      id: "tool:private/search",
      kind: "tool",
      name: "private/search",
      tokens: 150,
      loaded: false,
      inContext: true,
      definitionInContext: false,
    },
  ]);
  const snapshot = makeSnapshot({
    loaded: [{ id: "tool:active", kind: "tool", name: "active", tokens: 300 }],
    staying: retained,
    warning: makeWarning({
      score: "60",
      level: "slow-down",
      label: "Slow down",
      symbol: ">",
    }),
  });

  const unavailable = loadedItemsView(snapshot, undefined, {
    supported: false,
    reason: "This agent adapter cannot start a new session.",
  });
  const unavailableHtml = renderNodes(unavailable.body);
  assert.match(unavailableHtml, /Still in the conversation/);
  assert.match(unavailableHtml, /skill: guide/);
  assert.match(unavailableHtml, /tool: docs\/read/);
  assert.doesNotMatch(unavailableHtml, /private\/search/);
  assert.match(
    unavailableHtml,
    /This agent adapter cannot start a new session\./,
  );
  assert.match(unavailableHtml, /Start a new session in your agent\./);
  assert.doesNotMatch(unavailableHtml, /<button[^>]*>Start a new session/);
  assert.equal(countOccurrences(unavailableHtml, "<button"), 1);
  assert.match(
    unavailable.announcement,
    /Still in the conversation: skill guide, tool docs\/read/,
  );

  const supported = loadedItemsView(snapshot, undefined, { supported: true });
  const supportedHtml = renderNodes(supported.body);
  assert.match(supportedHtml, /Still in the conversation/);
  assert.match(supportedHtml, /skill: guide/);
  assert.match(supportedHtml, /tool: docs\/read/);
  assert.doesNotMatch(supportedHtml, /private\/search/);
  assert.match(supportedHtml, /Start a new session/);
  assert.match(
    supportedHtml,
    /The new session starts without this conversation\./,
  );
  assert.match(supportedHtml, /name="action" value="new-session"/);
  assert.match(supportedHtml, /name="confirm" value="yes"/);
  assert.equal(countOccurrences(supportedHtml, "<button"), 2);
  assert.match(
    supported.announcement,
    /Still in the conversation: skill guide, tool docs\/read/,
  );

  for (const html of [unavailableHtml, supportedHtml]) {
    assert.match(html, /<\/strong> 60<\/p>/);
    assert.match(html, /Slow down/);
    assert.match(html, /Unload active/);
    assert.equal(countOccurrences(html, 'name="action" value="unload"'), 1);
    assert.equal(countOccurrences(html, 'name="item" value="tool:active"'), 1);
  }
  const retainedSectionStart = "<section><h2>Still in the conversation</h2>";
  assert.equal(
    unavailableHtml.slice(0, unavailableHtml.indexOf(retainedSectionStart)),
    supportedHtml.slice(0, supportedHtml.indexOf(retainedSectionStart)),
  );

  const cleared = loadedItemsView({ ...snapshot, staying: [] }, undefined, {
    supported: true,
  });
  const clearedHtml = renderNodes(cleared.body);
  assert.doesNotMatch(clearedHtml, /Still in the conversation/);
  assert.doesNotMatch(clearedHtml, /Start a new session/);
  assert.doesNotMatch(
    clearedHtml,
    /The new session starts without this conversation\./,
  );
  assert.doesNotMatch(
    clearedHtml,
    /This agent adapter cannot start a new session\./,
  );
  assert.equal(cleared.announcement, null);
});
