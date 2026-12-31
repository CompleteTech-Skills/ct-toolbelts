import assert from "node:assert/strict";
import test from "node:test";
import { estimateItemSize } from "../packages/core/src/item-size.ts";
import { loadedItemsView } from "../packages/picker/src/loaded-items.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  findRetained,
  retainedAnnouncement,
  retainedSection,
} from "../packages/picker/src/retained-items.ts";
import { describeScore } from "../packages/picker/src/score-warning.ts";
import { scoreSession } from "../packages/server/src/session-score-input.ts";
import { itemKey, planUnload } from "../packages/server/src/unload-plan.ts";
import { presentUnloadReport } from "../packages/server/src/unload-report-labels.ts";

const TOTAL_CONTEXT = 10_000;

const skill = (name, shown = `skill ${name}`) => ({
  kind: "skill",
  name,
  shown,
});

const tool = (server, name, shown = `tool ${server}/${name}`) => ({
  kind: "tool",
  server,
  name,
  shown,
});

const displayName = (item) =>
  item.kind === "tool" ? `${item.server}/${item.name}` : item.name;

const contextEntry = (item, tokens) => ({
  kind: item.kind,
  name: displayName(item),
  tokens,
});

function planRetainedEntries(plan) {
  const byKey = new Map();
  for (const entry of [...plan.staysInContext, ...plan.earlierInContext]) {
    const key = `${entry.kind}:${entry.name}`;
    assert.equal(
      byKey.has(key),
      false,
      `Duplicate retained entry in plan: ${key}`,
    );
    byKey.set(key, {
      id: key,
      kind: entry.kind,
      name: entry.name,
      tokens: entry.tokens,
    });
  }
  return [...byKey.values()];
}

function stateToPickerInputs(state) {
  const loadedByKey = new Map();
  for (const items of Object.values(state.loads)) {
    for (const item of items) {
      const key = itemKey(item);
      const existing = loadedByKey.get(key);
      const estimated = estimateItemSize(item.shown);
      if (!existing || estimated > existing.estimated) {
        loadedByKey.set(key, { item, estimated });
      }
    }
  }

  const sessionItems = [];
  const loaded = [];
  for (const [key, { item, estimated }] of loadedByKey) {
    const entry = Object.hasOwn(state.inContext, key)
      ? state.inContext[key]
      : undefined;
    const tokens = entry ? entry.tokens : estimated;
    const name = displayName(item);
    loaded.push({ id: key, kind: item.kind, name, tokens });
    sessionItems.push({
      id: key,
      kind: item.kind,
      name,
      tokens,
      loaded: true,
      inContext: entry !== undefined,
    });
  }

  for (const [key, entry] of Object.entries(state.inContext)) {
    if (loadedByKey.has(key)) continue;
    sessionItems.push({
      id: key,
      kind: entry.kind,
      name: entry.name,
      tokens: entry.tokens,
      loaded: false,
      inContext: true,
    });
  }

  const staying = findRetained(sessionItems);
  const score = scoreSession(state, { totalContext: TOTAL_CONTEXT });
  const warning = describeScore(score, {
    estimate: false,
    personPresent: true,
  });

  return { loaded, staying, warning };
}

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

function parseAnnouncementItems(announcement) {
  if (announcement === null) return [];
  const match = announcement.match(
    /^Still in the conversation: (.+?)\. These unloaded items still use context and count in the load score\.$/,
  );
  assert.ok(match, `Unexpected announcement format: ${announcement}`);
  return match[1].split(", ");
}

function assertRetainedParity(state, plan, newSession) {
  const snapshot = stateToPickerInputs(state);
  const expected = planRetainedEntries(plan).sort(
    (a, b) =>
      b.tokens - a.tokens ||
      (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );

  // Picker staying list matches server plan's retained union.
  assert.deepEqual(snapshot.staying, expected);

  // Direct helper parity with loadedItemsView.
  const directSection = retainedSection(snapshot.staying, newSession);
  const directAnnouncement = retainedAnnouncement(snapshot.staying);
  const view = loadedItemsView(snapshot, undefined, newSession);
  const html = renderNodes(view.body);
  const viewRetained = findSectionByHeading(view, "Still in the conversation");

  assert.equal(view.announcement, directAnnouncement);

  if (expected.length === 0) {
    assert.equal(directSection, null);
    assert.equal(viewRetained, undefined);
    assert.equal(directAnnouncement, null);
    assert.equal(countOccurrences(html, "Unloaded, still in context"), 0);
    assert.equal(countOccurrences(html, "Start a new session"), 0);
    assert.doesNotMatch(html, /name="action" value="new-session"/);
    assert.doesNotMatch(plan.message, /new session/i);
    return { view, html, snapshot };
  }

  assert.ok(directSection);
  assert.ok(viewRetained);
  assert.equal(renderNodes([viewRetained]), renderNodes([directSection]));

  // Each retained item appears exactly once in the visible list.
  const listItems = collectElements(viewRetained, "li");
  assert.equal(listItems.length, expected.length);
  assert.equal(
    countOccurrences(html, "Unloaded, still in context"),
    expected.length,
  );
  const expectedLabels = expected.map((item) => `${item.kind}: ${item.name}`);
  const actualLabels = listItems.map((li) =>
    textContent(collectElements(li, "strong")[0]),
  );
  assert.deepEqual(actualLabels, expectedLabels);
  assert.equal(new Set(actualLabels).size, actualLabels.length);

  // Announced item list and count match the visible list.
  const announcedItems = parseAnnouncementItems(view.announcement);
  assert.equal(announcedItems.length, listItems.length);
  assert.deepEqual(
    announcedItems,
    expected.map((item) => `${item.kind} ${item.name}`),
  );
  assert.equal(new Set(announcedItems).size, announcedItems.length);

  // Fresh-session offer matches server report.
  assert.match(plan.message, /Start a new session to clear it\./);
  if (newSession.supported) {
    assert.equal(countOccurrences(html, "Start a new session"), 1);
    assert.equal(
      countOccurrences(html, 'name="action" value="new-session"'),
      1,
    );
    assert.equal(countOccurrences(html, 'name="confirm" value="yes"'), 1);
  } else {
    assert.equal(countOccurrences(html, newSession.reason), 1);
    assert.equal(
      countOccurrences(html, "Start a new session in your agent."),
      1,
    );
    assert.doesNotMatch(html, /name="action" value="new-session"/);
  }

  return { view, html, snapshot };
}

function makeInitialState() {
  const usedSkill = skill("deploy");
  const sharedTool = tool("docs", "search");
  const unusedTool = tool("git", "status");
  const earlierSkill = skill("legacy");
  return {
    usedSkill,
    sharedTool,
    unusedTool,
    earlierSkill,
    state: {
      loads: {
        alpha: [usedSkill, sharedTool],
        beta: [sharedTool, unusedTool],
      },
      inContext: {
        [itemKey(usedSkill)]: contextEntry(usedSkill, 240),
        [itemKey(sharedTool)]: contextEntry(sharedTool, 180),
        [itemKey(earlierSkill)]: contextEntry(earlierSkill, 90),
      },
    },
  };
}

test("server unload report and picker retained section stay in parity over successive unloads and reopened empty session", () => {
  const newSession = { supported: true };
  const {
    usedSkill,
    sharedTool,
    unusedTool,
    earlierSkill,
    state: state0,
  } = makeInitialState();
  const loadKinds = { alpha: "belt", beta: "belt" };

  // Before any unload, only the earlier retained item appears in the picker.
  const initialSnapshot = stateToPickerInputs(state0);
  assert.deepEqual(
    initialSnapshot.staying.map((row) => row.id),
    [itemKey(earlierSkill)],
  );
  const initialView = loadedItemsView(initialSnapshot, undefined, newSession);
  assert.deepEqual(parseAnnouncementItems(initialView.announcement), [
    "skill legacy",
  ]);
  assert.equal(
    collectElements(
      findSectionByHeading(initialView, "Still in the conversation"),
      "li",
    ).length,
    1,
  );

  // First unload: remove belt alpha. Used skill becomes retained; shared tool stays loaded.
  const plan1 = planUnload(state0, "alpha");
  const report1 = presentUnloadReport(plan1, state0.loads, "alpha", loadKinds);
  assert.deepEqual(plan1.removed, [usedSkill]);
  assert.deepEqual(plan1.sharedKept, ["docs/search"]);
  assert.deepEqual(plan1.staysInContext, [
    { name: "deploy", kind: "skill", tokens: 240 },
  ]);
  assert.deepEqual(plan1.earlierInContext, [
    { name: "legacy", kind: "skill", tokens: 90 },
  ]);
  assert.match(report1, /Shared items kept loaded: tool docs\/search\./);
  assert.match(report1, /Still in context: skill deploy \(240 tokens\)\./);
  assert.match(
    report1,
    /Earlier items still in context: skill legacy \(90 tokens\)\./,
  );
  assert.match(report1, /Start a new session to clear items/);

  const state1 = { ...state0, loads: plan1.loads };
  const afterFirst = assertRetainedParity(state1, plan1, newSession);
  const loadedAfterFirst = findSectionByHeading(
    afterFirst.view,
    "Loaded items",
  );
  assert.match(textContent(loadedAfterFirst), /docs\/search/);
  assert.doesNotMatch(
    textContent(
      findSectionByHeading(afterFirst.view, "Still in the conversation"),
    ),
    /docs\/search/,
  );

  // Second unload: remove belt beta. Shared tool now becomes retained for the first time.
  const plan2 = planUnload(state1, "beta");
  const report2 = presentUnloadReport(plan2, state1.loads, "beta", loadKinds);
  assert.deepEqual(plan2.removed, [sharedTool, unusedTool]);
  assert.deepEqual(plan2.sharedKept, []);
  assert.deepEqual(plan2.stillLoaded, []);
  assert.deepEqual(plan2.staysInContext, [
    { name: "docs/search", kind: "tool", tokens: 180 },
  ]);
  assert.deepEqual(plan2.earlierInContext, [
    { name: "deploy", kind: "skill", tokens: 240 },
    { name: "legacy", kind: "skill", tokens: 90 },
  ]);
  assert.match(report2, /Still in context: tool docs\/search \(180 tokens\)\./);
  assert.match(report2, /Earlier items still in context: skill deploy/);
  assert.doesNotMatch(report2, /Still in context:[^.]*git\/status/);
  assert.doesNotMatch(
    report2,
    /Earlier items still in context:[^.]*git\/status/,
  );

  const state2 = { ...state1, loads: plan2.loads };
  const afterSecond = assertRetainedParity(state2, plan2, newSession);
  assert.match(afterSecond.html, /No loaded items\./);
  assert.equal(
    collectElements(
      findSectionByHeading(afterSecond.view, "Loaded items"),
      "button",
    ).length,
    0,
  );
  assert.doesNotMatch(afterSecond.html, /git\/status/);

  // Third unload with no loads left: all three remain as earlier retained items.
  const plan3 = planUnload(state2);
  const report3 = presentUnloadReport(
    plan3,
    state2.loads,
    undefined,
    loadKinds,
  );
  assert.deepEqual(plan3.removed, []);
  assert.deepEqual(plan3.staysInContext, []);
  assert.equal(plan3.earlierInContext.length, 3);
  assert.match(plan3.message, /^Nothing was loaded\./);
  assert.match(report3, /Earlier items still in context:/);
  assert.match(report3, /Start a new session to clear items/);
  assertRetainedParity(state2, plan3, newSession);

  // Reopen an empty session: server report and picker view both clear retained items and offer.
  const emptyState = { loads: {}, inContext: {} };
  const emptyPlan = planUnload(emptyState);
  const emptyReport = presentUnloadReport(emptyPlan, emptyState.loads);
  assert.deepEqual(emptyPlan.staysInContext, []);
  assert.deepEqual(emptyPlan.earlierInContext, []);
  assert.equal(emptyPlan.message, "Nothing was loaded.");
  assert.equal(emptyReport, "Nothing was unloaded.");
  const emptyResult = assertRetainedParity(emptyState, emptyPlan, newSession);
  assert.match(emptyResult.html, /No loaded items\./);
});

test("unsupported new-session fallback matches retained list parity and clears on reopened empty session", () => {
  const unsupported = {
    supported: false,
    reason: "This agent cannot start a new session.",
  };
  const { state: state0 } = makeInitialState();

  const plan1 = planUnload(state0, "alpha");
  const state1 = { ...state0, loads: plan1.loads };
  assertRetainedParity(state1, plan1, unsupported);

  const plan2 = planUnload(state1, "beta");
  const state2 = { ...state1, loads: plan2.loads };
  assertRetainedParity(state2, plan2, unsupported);

  const emptyState = { loads: {}, inContext: {} };
  const emptyPlan = planUnload(emptyState);
  const emptyResult = assertRetainedParity(emptyState, emptyPlan, unsupported);
  assert.doesNotMatch(
    emptyResult.html,
    /This agent cannot start a new session\./,
  );
  assert.doesNotMatch(emptyResult.html, /Start a new session in your agent\./);
});
