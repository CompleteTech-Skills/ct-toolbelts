import assert from "node:assert/strict";
import test from "node:test";
import {
  applyUsageContext,
  getScoreInput,
  startUsageContext,
  usageItemId,
} from "../packages/core/src/usage-context-bridge.ts";
import { loadedItemsView } from "../packages/picker/src/loaded-items.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { buildLoadedSnapshot } from "../packages/picker/src/usage-unload-snapshot.ts";

const TOTAL_WINDOW = 10_000;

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
      (element) => textContent(element) === heading,
    );
    if (h2 !== undefined) return node;
  }
  return undefined;
}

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

function assertSingleContextCost(state, expectedTokensById) {
  const expectedIds = Object.keys(expectedTokensById).sort();
  const contextItems = state.context.items;
  const scoreItems = getScoreInput(state).input.items;

  assert.equal(contextItems.length, expectedIds.length);
  assert.equal(scoreItems.length, expectedIds.length);
  assert.deepEqual(contextItems.map((item) => item.id).sort(), expectedIds);

  for (const [id, tokens] of Object.entries(expectedTokensById)) {
    assert.equal(contextItems.find((item) => item.id === id)?.tokens, tokens);
  }

  const expectedByKindAndTokens = contextItems
    .map(({ kind, tokens }) => `${kind}:${tokens}`)
    .sort();
  assert.deepEqual(
    scoreItems.map(({ kind, tokens }) => `${kind}:${tokens}`).sort(),
    expectedByKindAndTokens,
  );

  const expectedTotal = Object.values(expectedTokensById).reduce(
    (sum, tokens) => sum + tokens,
    0,
  );
  assert.equal(
    contextItems.reduce((sum, item) => sum + item.tokens, 0),
    expectedTotal,
  );
  assert.equal(
    scoreItems.reduce((sum, item) => sum + item.tokens, 0),
    expectedTotal,
  );
}

const skillItem = (loaded) => ({
  kind: "skill",
  name: "guide",
  tokens: 600,
  loaded,
  inContext: true,
  resident: true,
});

const toolItem = (loaded) => ({
  kind: "tool",
  serverId: "docs",
  name: "search",
  tokens: 300,
  loaded,
  inContext: true,
  resident: true,
});

const skillId = usageItemId({ kind: "skill", name: "guide" });
const toolId = usageItemId({
  kind: "tool",
  serverId: "docs",
  name: "search",
});
const expectedCosts = {
  [skillId]: 600,
  [toolId]: 300,
};

function startWithTwoRetained() {
  const initial = startUsageContext({
    report: { totalWindow: TOTAL_WINDOW, freeSpace: null },
    userSetting: null,
  });
  return applyUsageContext(initial, {
    basis: "reported",
    items: [skillItem(false), toolItem(false)],
  });
}

test("reintroducing retained items one by one removes stale retention markings and keeps cost once", () => {
  const newSession = { supported: true };

  // Stage 1: two retained items, no active rows.
  const bothRetained = startWithTwoRetained();
  assertSingleContextCost(bothRetained, expectedCosts);

  const retainedSnapshot = buildLoadedSnapshot(bothRetained);
  const initialScore = retainedSnapshot.warning.score;
  assert.deepEqual(retainedSnapshot.loaded, []);
  assert.deepEqual(
    retainedSnapshot.staying.map((row) => [row.id, row.name, row.tokens]),
    [
      [skillId, "guide", 600],
      [toolId, "docs/search", 300],
    ],
  );

  const retainedView = loadedItemsView(retainedSnapshot, undefined, newSession);
  const retainedHtml = renderNodes(retainedView.body);
  assert.match(retainedHtml, /No loaded items\./);
  assert.equal(
    collectElements(
      findSectionByHeading(retainedView, "Loaded items"),
      "button",
    ).length,
    0,
  );
  assert.ok(findSectionByHeading(retainedView, "Still in the conversation"));
  assert.equal(countOccurrences(retainedHtml, "Unloaded, still in context"), 2);
  assert.equal(countOccurrences(retainedHtml, "Start a new session"), 1);
  assert.equal(
    countOccurrences(retainedHtml, 'name="action" value="new-session"'),
    1,
  );
  assert.equal(countOccurrences(retainedHtml, 'name="confirm" value="yes"'), 1);
  assert.equal(
    retainedView.announcement,
    "Still in the conversation: skill guide, tool docs/search. These unloaded items still use context and count in the load score.",
  );

  // Stage 2: reintroduce the skill while leaving the tool retained.
  const oneReturned = applyUsageContext(bothRetained, {
    basis: "reported",
    items: [skillItem(true), toolItem(false)],
  });
  assertSingleContextCost(oneReturned, expectedCosts);

  const oneReturnedSnapshot = buildLoadedSnapshot(oneReturned);
  assert.equal(oneReturnedSnapshot.warning.score, initialScore);
  assert.deepEqual(
    oneReturnedSnapshot.loaded.map((row) => [row.id, row.name, row.tokens]),
    [[skillId, "guide", 600]],
  );
  assert.deepEqual(
    oneReturnedSnapshot.staying.map((row) => [row.id, row.name, row.tokens]),
    [[toolId, "docs/search", 300]],
  );

  const oneReturnedView = loadedItemsView(
    oneReturnedSnapshot,
    undefined,
    newSession,
  );
  const oneReturnedHtml = renderNodes(oneReturnedView.body);
  const oneReturnedLoadedSection = findSectionByHeading(
    oneReturnedView,
    "Loaded items",
  );
  const oneReturnedRetainedSection = findSectionByHeading(
    oneReturnedView,
    "Still in the conversation",
  );
  assert.ok(oneReturnedLoadedSection);
  assert.ok(oneReturnedRetainedSection);
  assert.deepEqual(
    collectElements(oneReturnedLoadedSection, "button").map(textContent),
    ["Unload guide"],
  );
  assert.equal(countOccurrences(oneReturnedHtml, "Unload guide"), 1);
  assert.doesNotMatch(oneReturnedHtml, /Unload docs\/search/);
  assert.equal(
    countOccurrences(oneReturnedHtml, "Unloaded, still in context"),
    1,
  );
  assert.doesNotMatch(textContent(oneReturnedRetainedSection), /guide/);
  assert.match(textContent(oneReturnedRetainedSection), /docs\/search/);
  assert.equal(countOccurrences(oneReturnedHtml, "Start a new session"), 1);
  assert.equal(
    oneReturnedView.announcement,
    "Still in the conversation: tool docs/search. These unloaded items still use context and count in the load score.",
  );
  assert.doesNotMatch(oneReturnedView.announcement ?? "", /guide/);

  // Stage 3: reintroduce both items.
  const bothReturned = applyUsageContext(oneReturned, {
    basis: "reported",
    items: [skillItem(true), toolItem(true)],
  });
  assertSingleContextCost(bothReturned, expectedCosts);

  const bothReturnedSnapshot = buildLoadedSnapshot(bothReturned);
  assert.equal(bothReturnedSnapshot.warning.score, initialScore);
  assert.deepEqual(
    bothReturnedSnapshot.loaded.map((row) => [row.id, row.name, row.tokens]),
    [
      [skillId, "guide", 600],
      [toolId, "docs/search", 300],
    ],
  );
  assert.deepEqual(bothReturnedSnapshot.staying, []);

  const bothReturnedView = loadedItemsView(
    bothReturnedSnapshot,
    undefined,
    newSession,
  );
  const bothReturnedHtml = renderNodes(bothReturnedView.body);
  const bothReturnedLoadedSection = findSectionByHeading(
    bothReturnedView,
    "Loaded items",
  );
  assert.ok(bothReturnedLoadedSection);
  assert.deepEqual(
    collectElements(bothReturnedLoadedSection, "button").map(textContent),
    ["Unload guide", "Unload docs/search"],
  );
  assert.equal(
    findSectionByHeading(bothReturnedView, "Still in the conversation"),
    undefined,
  );
  assert.doesNotMatch(bothReturnedHtml, /Unloaded, still in context/);
  assert.doesNotMatch(bothReturnedHtml, /Start a new session/);
  assert.doesNotMatch(bothReturnedHtml, /name="action" value="new-session"/);
  assert.doesNotMatch(bothReturnedHtml, /name="confirm" value="yes"/);
  assert.equal(bothReturnedView.announcement, null);
});

test("omitting the still-retained item in a partial fresh observation preserves it without double counting", () => {
  const newSession = { supported: true };
  const bothRetained = startWithTwoRetained();
  const initialScore = buildLoadedSnapshot(bothRetained).warning.score;

  const toolReturned = applyUsageContext(bothRetained, {
    basis: "reported",
    items: [toolItem(true)],
  });
  assertSingleContextCost(toolReturned, expectedCosts);

  const partialSnapshot = buildLoadedSnapshot(toolReturned);
  assert.equal(partialSnapshot.warning.score, initialScore);
  assert.deepEqual(
    partialSnapshot.loaded.map((row) => [row.id, row.name, row.tokens]),
    [[toolId, "docs/search", 300]],
  );
  assert.deepEqual(
    partialSnapshot.staying.map((row) => [row.id, row.name, row.tokens]),
    [[skillId, "guide", 600]],
  );

  const partialView = loadedItemsView(partialSnapshot, undefined, newSession);
  const partialHtml = renderNodes(partialView.body);
  assert.deepEqual(
    collectElements(
      findSectionByHeading(partialView, "Loaded items"),
      "button",
    ).map(textContent),
    ["Unload docs/search"],
  );
  assert.equal(countOccurrences(partialHtml, "Unloaded, still in context"), 1);
  assert.match(partialView.announcement ?? "", /skill guide/);
  assert.doesNotMatch(partialView.announcement ?? "", /docs\/search/);

  const bothReturned = applyUsageContext(toolReturned, {
    basis: "reported",
    items: [skillItem(true)],
  });
  assertSingleContextCost(bothReturned, expectedCosts);

  const fullSnapshot = buildLoadedSnapshot(bothReturned);
  assert.equal(fullSnapshot.warning.score, initialScore);
  assert.deepEqual(fullSnapshot.staying, []);
  const fullView = loadedItemsView(fullSnapshot, undefined, newSession);
  const fullHtml = renderNodes(fullView.body);
  assert.deepEqual(
    collectElements(
      findSectionByHeading(fullView, "Loaded items"),
      "button",
    ).map(textContent),
    ["Unload guide", "Unload docs/search"],
  );
  assert.doesNotMatch(fullHtml, /Still in the conversation/);
  assert.doesNotMatch(fullHtml, /Start a new session/);
  assert.equal(fullView.announcement, null);
});

test("unsupported new-session fallback clears once both retained items return", () => {
  const unsupported = {
    supported: false,
    reason: "This agent cannot start a new session.",
  };

  const bothRetained = startWithTwoRetained();
  const initialSnapshot = buildLoadedSnapshot(bothRetained);
  const initialView = loadedItemsView(initialSnapshot, undefined, unsupported);
  const initialHtml = renderNodes(initialView.body);
  assert.match(initialHtml, /This agent cannot start a new session\./);
  assert.match(initialHtml, /Start a new session in your agent\./);
  assert.doesNotMatch(initialHtml, /<button\b/i);

  const oneReturned = applyUsageContext(bothRetained, {
    basis: "reported",
    items: [toolItem(true), skillItem(false)],
  });
  assertSingleContextCost(oneReturned, expectedCosts);

  const oneSnapshot = buildLoadedSnapshot(oneReturned);
  assert.equal(oneSnapshot.warning.score, initialSnapshot.warning.score);
  const oneView = loadedItemsView(oneSnapshot, undefined, unsupported);
  const oneHtml = renderNodes(oneView.body);
  assert.deepEqual(
    collectElements(
      findSectionByHeading(oneView, "Loaded items"),
      "button",
    ).map(textContent),
    ["Unload docs/search"],
  );
  assert.match(oneHtml, /This agent cannot start a new session\./);
  assert.equal(
    oneView.announcement,
    "Still in the conversation: skill guide. These unloaded items still use context and count in the load score.",
  );

  const bothReturned = applyUsageContext(oneReturned, {
    basis: "reported",
    items: [skillItem(true), toolItem(true)],
  });
  assertSingleContextCost(bothReturned, expectedCosts);

  const finalSnapshot = buildLoadedSnapshot(bothReturned);
  assert.equal(finalSnapshot.warning.score, initialSnapshot.warning.score);
  const finalView = loadedItemsView(finalSnapshot, undefined, unsupported);
  const finalHtml = renderNodes(finalView.body);
  assert.doesNotMatch(finalHtml, /Still in the conversation/);
  assert.doesNotMatch(finalHtml, /This agent cannot start a new session\./);
  assert.doesNotMatch(finalHtml, /Start a new session in your agent\./);
  assert.equal(finalView.announcement, null);
});
