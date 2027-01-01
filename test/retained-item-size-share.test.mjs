import assert from "node:assert/strict";
import test from "node:test";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";
import {
  buildRetainedItemSizeShareView,
  summarizeRetainedItemSizeShare,
} from "../packages/picker/src/retained-item-size-share.ts";

const sessionItem = (id, tokens, overrides = {}) => ({
  id,
  kind: "skill",
  name: id,
  tokens,
  loaded: false,
  inContext: true,
  ...overrides,
});

const row = (id, tokens, overrides = {}) => ({
  id,
  kind: "skill",
  name: id,
  tokens,
  ...overrides,
});

test("shows a large retained skill alongside total counted item tokens and largest contributors", () => {
  const result = buildRetainedItemSizeShareView({
    items: [
      sessionItem("skill:big", 800, { name: "large-skill" }),
      sessionItem("tool:small", 100, {
        kind: "tool",
        name: "small-tool",
        definitionInContext: true,
      }),
      sessionItem("skill:active", 100, {
        name: "active-skill",
        loaded: true,
      }),
    ],
    loaded: [row("skill:active", 100, { name: "active-skill" })],
    staying: [
      row("skill:big", 800, { name: "large-skill" }),
      row("tool:small", 100, { kind: "tool", name: "small-tool" }),
    ],
    newSession: { supported: true },
  });

  assert.equal(result.summary.loadedTokens, 100);
  assert.equal(result.summary.retainedTokens, 900);
  assert.equal(result.summary.totalTokens, 1000);
  assert.equal(result.summary.retainedSharePercent, 90);
  assert.deepEqual(
    result.summary.contributors.map((item) => [item.id, item.sharePercent]),
    [
      ["skill:big", 80],
      ["tool:small", 10],
    ],
  );

  const html = renderNodes(result.body);
  assert.match(html, /Retained context share/);
  assert.match(
    html,
    /About 900 retained tokens out of 1000 counted item tokens \(90% — estimate from supplied usage evidence\)\./,
  );
  assert.match(html, /Largest remaining contributors/);
  assert.match(
    html,
    /skill: large-skill — about 800 tokens \(80% of counted items, estimate\)/,
  );
  assert.match(
    html,
    /tool: small-tool — about 100 tokens \(10% of counted items, estimate\)/,
  );
  assert.match(html, /Still in the conversation/);
  assert.match(html, /Start a new session/);
  assert.match(html, /name="action" value="new-session"/);
  assert.doesNotMatch(html, /name="action" value="unload"/);
  assert.doesNotMatch(html, /Unload /);
});

test("excludes an unseen tool definition from retained share and contributors", () => {
  const result = buildRetainedItemSizeShareView({
    items: [
      sessionItem("tool:unseen", 500, {
        kind: "tool",
        name: "unseen-tool",
        loaded: false,
        inContext: true,
        definitionInContext: false,
      }),
      sessionItem("skill:kept", 200, { name: "kept-skill" }),
    ],
    loaded: [row("skill:live", 300, { name: "live-skill" })],
    staying: [
      row("tool:unseen", 500, { kind: "tool", name: "unseen-tool" }),
      row("skill:kept", 200, { name: "kept-skill" }),
    ],
    newSession: {
      supported: false,
      reason: "This agent cannot start a new session.",
    },
    evidenceLabel: "session usage report",
  });

  assert.deepEqual(
    result.summary.retained.map((item) => item.id),
    ["skill:kept"],
  );
  assert.equal(result.summary.loadedTokens, 300);
  assert.equal(result.summary.retainedTokens, 200);
  assert.equal(result.summary.totalTokens, 500);
  assert.equal(result.summary.retainedSharePercent, 40);

  const html = renderNodes(result.body);
  assert.doesNotMatch(html, /unseen-tool/);
  assert.match(html, /estimate from session usage report/);
  assert.match(html, /This agent cannot start a new session\./);
  assert.match(html, /Start a new session in your agent\./);
  assert.doesNotMatch(html, /<button\b/i);
  assert.doesNotMatch(html, /<form\b/i);
});

test("handles zero-token rows and omits percentages when denominator is zero", () => {
  const result = buildRetainedItemSizeShareView({
    items: [
      sessionItem("skill:zero-a", 0, { name: "zero-alpha" }),
      sessionItem("tool:zero-b", 0, {
        kind: "tool",
        name: "zero-beta",
        definitionInContext: true,
      }),
    ],
    loaded: [row("skill:loaded-zero", 0, { name: "loaded-zero" })],
    newSession: { supported: true },
  });

  assert.equal(result.summary.loadedTokens, 0);
  assert.equal(result.summary.retainedTokens, 0);
  assert.equal(result.summary.totalTokens, 0);
  assert.equal(result.summary.retainedSharePercent, null);
  assert.deepEqual(result.summary.contributors, []);
  assert.equal(result.summary.retained.length, 2);

  const html = renderNodes(result.body);
  assert.match(
    html,
    /About 0 retained tokens out of 0 counted item tokens \(estimate from supplied usage evidence\)\./,
  );
  assert.doesNotMatch(html, /%/);
  assert.doesNotMatch(html, /Largest remaining contributors/);
  assert.match(html, /zero-alpha/);
  assert.match(html, /zero-beta/);
  assert.match(html, /Start a new session/);
  assert.doesNotMatch(html, /name="action" value="unload"/);
  assert.doesNotMatch(result.announcement ?? "", /%/);
});

test("excludes a returning item that is loaded again even if still in staying", () => {
  const result = buildRetainedItemSizeShareView({
    items: [
      sessionItem("skill:returning", 400, {
        name: "returning-skill",
        loaded: true,
      }),
      sessionItem("skill:still-out", 100, { name: "still-out-skill" }),
    ],
    loaded: [row("skill:returning", 400, { name: "returning-skill" })],
    staying: [
      row("skill:returning", 400, { name: "returning-skill" }),
      row("skill:still-out", 100, { name: "still-out-skill" }),
    ],
    newSession: { supported: true },
  });

  assert.deepEqual(
    result.summary.retained.map((item) => item.id),
    ["skill:still-out"],
  );
  assert.equal(result.summary.loadedTokens, 400);
  assert.equal(result.summary.retainedTokens, 100);
  assert.equal(result.summary.totalTokens, 500);
  assert.equal(result.summary.retainedSharePercent, 20);

  const html = renderNodes(result.body);
  assert.doesNotMatch(html, /returning-skill/);
  assert.match(html, /still-out-skill/);
  assert.doesNotMatch(html, /name="action" value="unload"/);
});

test("handles a final empty session with null sections and zero totals", () => {
  const result = buildRetainedItemSizeShareView({
    items: [],
    loaded: [],
    staying: [],
    newSession: { supported: true },
  });

  assert.deepEqual(result.summary.retained, []);
  assert.equal(result.summary.loadedTokens, 0);
  assert.equal(result.summary.retainedTokens, 0);
  assert.equal(result.summary.totalTokens, 0);
  assert.equal(result.summary.retainedSharePercent, null);
  assert.deepEqual(result.summary.contributors, []);
  assert.equal(result.shareSection, null);
  assert.equal(result.retained, null);
  assert.deepEqual(result.body, []);
  assert.equal(result.announcement, null);
});

test("includes staying-only rows not listed in items without double counting", () => {
  const summary = summarizeRetainedItemSizeShare({
    items: [sessionItem("skill:a", 250, { name: "alpha" })],
    loaded: [row("skill:live", 500, { name: "live" })],
    staying: [
      row("skill:a", 250, { name: "alpha" }),
      row("skill:b", 250, { name: "beta" }),
    ],
    newSession: { supported: true },
  });

  assert.deepEqual(
    summary.retained.map((item) => item.id),
    ["skill:a", "skill:b"],
  );
  assert.equal(summary.retainedTokens, 500);
  assert.equal(summary.totalTokens, 1000);
  assert.equal(summary.retainedSharePercent, 50);
});

test("disambiguates duplicate contributor names by stable id and honors topContributorsLimit", () => {
  const result = buildRetainedItemSizeShareView({
    items: [
      sessionItem("skill:1", 300, { name: "helper" }),
      sessionItem("skill:2", 200, { name: "helper" }),
      sessionItem("skill:3", 100, { name: "third" }),
    ],
    loaded: [],
    newSession: { supported: true },
    topContributorsLimit: 2,
  });

  assert.deepEqual(
    result.summary.contributors.map((item) => item.id),
    ["skill:1", "skill:2"],
  );
  const html = renderNodes(result.body);
  assert.match(html, /helper \(skill:1\)/);
  assert.match(html, /helper \(skill:2\)/);
  assert.match(html, /third/);
});

test("rejects duplicate ids, invalid tokens, and invalid contributor limits without mutating inputs", () => {
  const items = [sessionItem("skill:a", 10)];
  const loaded = [row("skill:b", 20)];
  const itemsCopy = structuredClone(items);
  const loadedCopy = structuredClone(loaded);

  summarizeRetainedItemSizeShare({
    items,
    loaded,
    newSession: { supported: true },
  });
  assert.deepEqual(items, itemsCopy);
  assert.deepEqual(loaded, loadedCopy);

  assert.throws(
    () =>
      summarizeRetainedItemSizeShare({
        items: [sessionItem("dup", 1), sessionItem("dup", 2)],
        loaded: [],
        newSession: { supported: true },
      }),
    RangeError,
  );
  assert.throws(
    () =>
      summarizeRetainedItemSizeShare({
        items: [],
        loaded: [row("bad", -1)],
        newSession: { supported: true },
      }),
    RangeError,
  );
  assert.throws(
    () =>
      summarizeRetainedItemSizeShare({
        items: [],
        loaded: [],
        staying: [row("bad", Number.NaN)],
        newSession: { supported: true },
      }),
    RangeError,
  );
  assert.throws(
    () =>
      summarizeRetainedItemSizeShare({
        items: [],
        loaded: [],
        newSession: { supported: true },
        topContributorsLimit: 0,
      }),
    RangeError,
  );
});

test("escapes hostile item names and evidence labels in rendered HTML", () => {
  const hostile = `<img src=x onerror="alert(1)">`;
  const result = buildRetainedItemSizeShareView({
    items: [
      sessionItem("skill:1", 100, { name: hostile }),
      sessionItem("skill:2", 100, { name: hostile }),
    ],
    loaded: [],
    newSession: { supported: false, reason: `No: ${hostile}` },
    evidenceLabel: hostile,
  });

  const page = renderPage({
    title: "Retained size share",
    body: result.body,
    announcement: result.announcement,
  });
  assert.doesNotMatch(page, /<img\b/i);
  assert.doesNotMatch(page, /onerror="/i);
  assert.match(page, /&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;/);
});
