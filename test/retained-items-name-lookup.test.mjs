import assert from "node:assert/strict";
import test from "node:test";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { isNewSessionRequest } from "../packages/picker/src/retained-items.ts";
import {
  CLEAR_RETAINED_ITEMS_FILTER_ACTION,
  FILTER_RETAINED_ITEMS_ACTION,
  buildRetainedItemsLookupView,
  createRetainedItemsLookup,
  filterRetainedItems,
} from "../packages/picker/src/retained-items-name-lookup.ts";

const item = (id, kind, name, tokens, overrides = {}) => ({
  id,
  kind,
  name,
  tokens,
  loaded: false,
  inContext: true,
  ...overrides,
});

function extractListLabels(html) {
  return [...html.matchAll(/<li><strong>([\s\S]*?)<\/strong>/g)].map(
    (match) => match[1],
  );
}

test("filters retained items by name and kind with keyboard-operable accessible controls", () => {
  const items = [
    item("skill-1", "skill", "Site Check", 200),
    item("tool-1", "tool", "check_links", 150),
    item("tool-2", "tool", "read_file", 90),
    item("loaded-1", "tool", "check_loaded", 500, { loaded: true }),
    item("gone-1", "skill", "check_gone", 400, { inContext: false }),
  ];

  const lookup = createRetainedItemsLookup({
    items,
    newSession: { supported: true },
  });

  const initialHtml = renderNodes(lookup.view().body);
  assert.deepEqual(accessibilityProblems(lookup.view()), []);
  assert.deepEqual(extractListLabels(initialHtml), [
    "skill: Site Check",
    "tool: check_links",
    "tool: read_file",
  ]);
  assert.match(initialHtml, /for="retained-lookup-query"/);
  assert.match(initialHtml, /id="retained-lookup-query"/);
  assert.match(initialHtml, /type="search"/);
  assert.match(initialHtml, /for="retained-lookup-kind"/);
  assert.match(initialHtml, /id="retained-lookup-kind"/);
  assert.match(initialHtml, /Filter retained items/);

  const filtered = lookup.handle({
    action: [FILTER_RETAINED_ITEMS_ACTION],
    query: ["CHECK"],
    kind: ["tool"],
  });
  assert.deepEqual(accessibilityProblems(filtered.view), []);
  assert.equal(filtered.result.status, "matches");
  assert.equal(filtered.result.totalCount, 3);
  assert.equal(filtered.result.matchCount, 1);
  assert.equal(filtered.result.totalTokens, 440);
  assert.equal(filtered.sessionTriggered, false);
  const filteredHtml = renderNodes(filtered.view.body);
  assert.deepEqual(extractListLabels(filteredHtml), ["tool: check_links"]);
  assert.match(filteredHtml, /Showing 1 of 3 retained items/);
  assert.match(filteredHtml, /Total retained: 3 \(440 tokens estimated\)\./);
  assert.match(filteredHtml, /Start a new session/);
  assert.match(filteredHtml, /Clear filter/);
});

test("clears filters and restores all retained items", () => {
  const items = [
    item("s-1", "skill", "alpha", 100),
    item("t-1", "tool", "beta", 50),
  ];
  const lookup = createRetainedItemsLookup({
    items,
    newSession: { supported: true },
    initialFilter: { query: "beta", kind: "tool" },
  });

  assert.equal(lookup.state().result.matchCount, 1);
  const cleared = lookup.handle({
    action: [CLEAR_RETAINED_ITEMS_FILTER_ACTION],
  });
  assert.deepEqual(accessibilityProblems(cleared.view), []);
  assert.deepEqual(cleared.result.filter, { query: "", kind: "all" });
  assert.equal(cleared.result.status, "matches");
  assert.equal(cleared.result.matchCount, 2);
  assert.equal(cleared.result.totalCount, 2);
  assert.equal(cleared.sessionTriggered, false);
  const html = renderNodes(cleared.view.body);
  assert.deepEqual(extractListLabels(html), ["skill: alpha", "tool: beta"]);
  assert.match(html, /Filter cleared\./);
  assert.doesNotMatch(html, /Clear filter/);
});

test("keeps total retained count and new-session offer visible when no items match", () => {
  const items = [
    item("s-1", "skill", "review", 120),
    item("t-1", "tool", "search", 80),
  ];
  const lookup = createRetainedItemsLookup({
    items,
    newSession: { supported: true },
  });

  const noMatch = lookup.handle({
    action: [FILTER_RETAINED_ITEMS_ACTION],
    query: ["nonexistent"],
    kind: ["all"],
  });
  assert.deepEqual(accessibilityProblems(noMatch.view), []);
  assert.equal(noMatch.result.status, "no-matches");
  assert.equal(noMatch.result.totalCount, 2);
  assert.equal(noMatch.result.matchCount, 0);
  assert.equal(noMatch.result.totalTokens, 200);
  const html = renderNodes(noMatch.view.body);
  assert.match(html, /No retained items match name &quot;nonexistent&quot;\./);
  assert.match(html, /2 unloaded items still occupy context\./);
  assert.match(html, /Total retained: 2 \(200 tokens estimated\)\./);
  assert.match(html, /Start a new session/);
  assert.match(html, /name="action" value="new-session"/);
  assert.match(html, /Clear filter/);
  assert.doesNotMatch(html, /No unloaded items remain in context\./);
});

test("clearly distinguishes no remaining items from no matches", () => {
  const result = filterRetainedItems([], { query: "anything", kind: "tool" });
  const view = buildRetainedItemsLookupView(result, { supported: true });
  assert.deepEqual(accessibilityProblems(view), []);
  assert.equal(result.status, "empty");
  assert.equal(result.totalCount, 0);
  assert.equal(result.totalTokens, 0);
  const html = renderNodes(view.body);
  assert.match(html, /No unloaded items remain in context\./);
  assert.doesNotMatch(html, /No retained items match/);
  assert.doesNotMatch(html, /Start a new session/);
  assert.doesNotMatch(html, /name="action" value="new-session"/);
});

test("excludes unseen tool definitions from counts, tokens, and matches", () => {
  const items = [
    item("t-unseen", "tool", "hidden_tool", 999, {
      definitionInContext: false,
    }),
    item("t-seen", "tool", "visible_tool", 110, { definitionInContext: true }),
    item("s-plain", "skill", "hidden_skill", 50, {
      definitionInContext: false,
    }),
  ];
  const result = filterRetainedItems(items, { query: "hidden", kind: "all" });
  assert.equal(result.status, "matches");
  assert.equal(result.totalCount, 2);
  assert.equal(result.totalTokens, 160);
  assert.deepEqual(
    result.matches.map((entry) => entry.item.id),
    ["s-plain"],
  );
  const toolOnly = filterRetainedItems(items, {
    query: "hidden_tool",
    kind: "tool",
  });
  assert.equal(toolOnly.status, "no-matches");
  assert.equal(toolOnly.totalCount, 2);
  assert.equal(toolOnly.totalTokens, 160);
});

test("preserves same-name rows independently without leaking internal ids", () => {
  const items = [
    item("secret-alpha-1", "tool", "search", 120),
    item("secret-beta-2", "tool", "search", 120),
    item("secret-gamma-3", "skill", "search", 90),
  ];
  const lookup = createRetainedItemsLookup({
    items,
    newSession: { supported: true },
  });

  const allHtml = renderNodes(lookup.view().body);
  assert.deepEqual(extractListLabels(allHtml), [
    "tool: search (1 of 2)",
    "tool: search (2 of 2)",
    "skill: search",
  ]);
  assert.doesNotMatch(allHtml, /secret-alpha-1|secret-beta-2|secret-gamma-3/);

  const toolsOnly = lookup.handle({
    action: [FILTER_RETAINED_ITEMS_ACTION],
    query: ["search"],
    kind: ["tool"],
  });
  const toolsHtml = renderNodes(toolsOnly.view.body);
  assert.deepEqual(extractListLabels(toolsHtml), [
    "tool: search (1 of 2)",
    "tool: search (2 of 2)",
  ]);
  assert.equal(toolsOnly.result.matchCount, 2);
  assert.equal(toolsOnly.result.totalCount, 3);
  assert.doesNotMatch(toolsHtml, /secret-alpha-1|secret-beta-2|secret-gamma-3/);
});

test("updates filtered view when a later snapshot releases or reloads an item", () => {
  const lookup = createRetainedItemsLookup({
    items: [
      item("t-1", "tool", "search", 120),
      item("t-2", "tool", "search", 80),
      item("s-1", "skill", "review", 60),
    ],
    newSession: { supported: true },
    initialFilter: { query: "search", kind: "tool" },
  });

  assert.deepEqual(extractListLabels(renderNodes(lookup.view().body)), [
    "tool: search (1 of 2)",
    "tool: search (2 of 2)",
  ]);

  const reloaded = lookup.update([
    item("t-1", "tool", "search", 120, { loaded: true }),
    item("t-2", "tool", "search", 80),
    item("s-1", "skill", "review", 60),
  ]);
  assert.equal(reloaded.result.status, "matches");
  assert.equal(reloaded.result.totalCount, 2);
  assert.equal(reloaded.result.matchCount, 1);
  assert.deepEqual(extractListLabels(renderNodes(reloaded.view.body)), [
    "tool: search",
  ]);

  const released = lookup.update([
    item("t-1", "tool", "search", 120, { loaded: true }),
    item("t-2", "tool", "search", 80, { inContext: false }),
    item("s-1", "skill", "review", 60),
  ]);
  assert.equal(released.result.status, "no-matches");
  assert.equal(released.result.totalCount, 1);
  assert.equal(released.result.matchCount, 0);
  const releasedHtml = renderNodes(released.view.body);
  assert.match(releasedHtml, /1 unloaded item still occupies context\./);
  assert.match(releasedHtml, /Start a new session/);

  const emptied = lookup.update([
    item("t-1", "tool", "search", 120, { loaded: true }),
    item("t-2", "tool", "search", 80, { inContext: false }),
    item("s-1", "skill", "review", 60, { loaded: true }),
  ]);
  assert.equal(emptied.result.status, "empty");
  assert.equal(emptied.result.totalCount, 0);
  assert.match(
    renderNodes(emptied.view.body),
    /No unloaded items remain in context\./,
  );
  assert.doesNotMatch(renderNodes(emptied.view.body), /Start a new session/);
});

test("shows manual guidance without a session button when new session is unavailable", () => {
  const unavailable = {
    supported: false,
    reason: "This agent requires a manual restart.",
  };
  const lookup = createRetainedItemsLookup({
    items: [item("s-1", "skill", "deploy", 75)],
    newSession: unavailable,
  });

  const matchingHtml = renderNodes(lookup.view().body);
  assert.deepEqual(accessibilityProblems(lookup.view()), []);
  assert.match(matchingHtml, /This agent requires a manual restart\./);
  assert.match(matchingHtml, /Start a new session in your agent\./);
  assert.doesNotMatch(matchingHtml, /name="action" value="new-session"/);

  const noMatch = lookup.handle({
    action: [FILTER_RETAINED_ITEMS_ACTION],
    query: ["missing"],
    kind: ["all"],
  });
  const noMatchHtml = renderNodes(noMatch.view.body);
  assert.deepEqual(accessibilityProblems(noMatch.view), []);
  assert.match(noMatchHtml, /This agent requires a manual restart\./);
  assert.match(noMatchHtml, /Start a new session in your agent\./);
  assert.match(noMatchHtml, /1 unloaded item still occupies context\./);
  assert.doesNotMatch(noMatchHtml, /name="action" value="new-session"/);
});

test("narrowing the view never mutates items, changes scoring, or triggers a session action", () => {
  const items = [
    item("s-1", "skill", "lint", 130),
    item("t-1", "tool", "format", 70),
  ];
  const before = structuredClone(items);
  const lookup = createRetainedItemsLookup({
    items,
    newSession: { supported: true },
  });

  const filterValues = {
    action: [FILTER_RETAINED_ITEMS_ACTION],
    query: ["lint"],
    kind: ["skill"],
  };
  assert.equal(isNewSessionRequest(filterValues), false);
  const narrowed = lookup.handle(filterValues);
  assert.equal(narrowed.sessionTriggered, false);
  assert.equal(narrowed.result.totalCount, 2);
  assert.equal(narrowed.result.totalTokens, 200);
  assert.deepEqual(items, before);

  const refusedSession = lookup.handle({
    action: ["new-session"],
    confirm: ["yes"],
  });
  assert.equal(refusedSession.sessionTriggered, false);
  assert.equal(refusedSession.result.totalCount, 2);
  assert.equal(refusedSession.result.totalTokens, 200);
  assert.match(
    renderNodes(refusedSession.view.body),
    /Narrowing the view does not start a session\./,
  );
  assert.deepEqual(refusedSession.result.filter, {
    query: "lint",
    kind: "skill",
  });

  const invalidKind = lookup.handle({
    action: [FILTER_RETAINED_ITEMS_ACTION],
    query: ["format"],
    kind: ["invalid"],
  });
  assert.equal(invalidKind.sessionTriggered, false);
  assert.deepEqual(invalidKind.result.filter, {
    query: "lint",
    kind: "skill",
  });
  assert.match(
    renderNodes(invalidKind.view.body),
    /Choose all, skill, or tool\./,
  );
  assert.deepEqual(items, before);
});
