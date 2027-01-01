import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  handleUnload,
  REFRESH_LOADED_ITEMS_ACTION,
  unloadControlId,
} from "../packages/picker/src/loaded-items.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { describeScore } from "../packages/picker/src/score-warning.ts";

const TOTAL_CONTEXT = 10_000;

function row(id, name, tokens, kind = "skill") {
  return { id, kind, name, tokens };
}

function makeSnapshot(loaded, staying, totalContext = TOTAL_CONTEXT) {
  const score = calculateLoadScore({
    items: [
      ...loaded.map((item) => ({
        kind: item.kind,
        tokens: item.tokens,
        loaded: true,
      })),
      ...staying.map((item) => ({
        kind: item.kind,
        tokens: item.tokens,
        loaded: false,
        inContext: true,
      })),
    ],
    totalContext,
  });
  return {
    loaded,
    staying,
    warning: describeScore(score, {
      estimate: false,
      personPresent: true,
    }),
  };
}

function findSections(view) {
  const sections = [];
  const visit = (node) => {
    if (typeof node === "string") return;
    if (node.tag === "section") sections.push(node);
    node.children.forEach(visit);
  };
  view.body.forEach(visit);
  return sections;
}

function sectionByHeading(view, heading) {
  return findSections(view).find((section) =>
    section.children.some(
      (child) =>
        typeof child !== "string" &&
        child.tag === "h2" &&
        renderNodes(child.children) === heading,
    ),
  );
}

function formTargets(nodes) {
  const found = [];
  const visit = (node) => {
    if (typeof node === "string") return;
    if (node.tag === "form") {
      const values = Object.fromEntries(
        node.children
          .filter((child) => typeof child !== "string" && child.tag === "input")
          .map((child) => [child.attrs.name, child.attrs.value]),
      );
      if (values.action === "unload") found.push(values.item);
    }
    node.children.forEach(visit);
  };
  nodes.forEach(visit);
  return found;
}

function unloadButtonLabels(nodes) {
  const labels = [];
  const visit = (node) => {
    if (typeof node === "string") return;
    if (node.tag === "button" && node.attrs.id?.startsWith("unload-item-")) {
      labels.push(renderNodes(node.children));
    }
    node.children.forEach(visit);
  };
  nodes.forEach(visit);
  return labels;
}

function listRowTexts(section) {
  if (!section) return [];
  const items = [];
  const visit = (node) => {
    if (typeof node === "string") return;
    if (node.tag === "li") {
      items.push(renderNodes(node.children));
      return;
    }
    node.children.forEach(visit);
  };
  section.children.forEach(visit);
  return items;
}

function parsedTokens(section) {
  return listRowTexts(section).map((text) => {
    const match = text.match(/about (\d+) tokens \(estimate\)/);
    assert.ok(match, `expected token count in row: ${text}`);
    return Number(match[1]);
  });
}

function assertDescending(values) {
  for (let i = 1; i < values.length; i += 1) {
    assert.ok(
      values[i - 1] >= values[i],
      `expected descending sizes, got ${values.join(", ")}`,
    );
  }
}

function statusText(view) {
  const status = view.body.find(
    (node) =>
      typeof node !== "string" &&
      node.tag === "p" &&
      node.attrs.role === "status",
  );
  return status ? renderNodes(status.children) : "";
}

function createDeps(snapshots, unloadResult = { ok: true }, extra = {}) {
  let readIndex = 0;
  const unloadCalls = [];
  const deps = {
    async read() {
      const index = Math.min(readIndex, snapshots.length - 1);
      readIndex += 1;
      return snapshots[index];
    },
    async unload(id) {
      unloadCalls.push(id);
      return unloadResult;
    },
    ...extra,
  };
  return {
    deps,
    getReads: () => readIndex,
    unloadCalls,
  };
}

test("unloading the largest active item while a different retained skill expands raises the level, then clearing drops it", async () => {
  const target = row("skill:largest", "Largest", 900);
  const middle = row("skill:middle", "Middle", 400);
  const smallest = row("tool:alpha", "Alpha", 150, "tool");
  const retainedBefore = row("skill:retained", "Retained", 200);
  const retainedExpanded = row("skill:retained", "Retained", 1800);

  const initial = makeSnapshot([smallest, target, middle], [retainedBefore]);
  const afterUnload = makeSnapshot([smallest, middle], [retainedExpanded]);
  const afterClear = makeSnapshot([smallest, middle], []);

  assert.equal(initial.warning.level, "warning");
  assert.equal(afterUnload.warning.level, "slow-down");
  assert.equal(afterClear.warning.level, "good");

  const { deps, getReads, unloadCalls } = createDeps([
    initial,
    afterUnload,
    afterClear,
  ]);

  const unloadView = await handleUnload({ item: [target.id] }, deps);
  assert.deepEqual(unloadCalls, [target.id]);
  assert.equal(getReads(), 2);
  assert.equal(unloadView.outcome, "Largest unloaded.");

  const unloadHtml = renderNodes(unloadView.body);
  assert.match(unloadHtml, new RegExp(afterUnload.warning.score));
  assert.match(unloadHtml, /&gt; Slow down/);
  assert.match(
    statusText(unloadView),
    new RegExp(
      `Largest unloaded\\. ${afterUnload.warning.score} Slow down .*Still counting: Retained\\.`,
    ),
  );
  assert.equal(unloadView.announcement, statusText(unloadView));

  const loadedAfterUnload = sectionByHeading(unloadView, "Loaded items");
  assert.ok(loadedAfterUnload);
  assert.deepEqual(parsedTokens(loadedAfterUnload), [400, 150]);
  assertDescending(parsedTokens(loadedAfterUnload));
  assert.deepEqual(formTargets([loadedAfterUnload]), [middle.id, smallest.id]);

  const retainedAfterUnload = sectionByHeading(
    unloadView,
    "Unloaded, but still counting",
  );
  assert.ok(retainedAfterUnload);
  const retainedHtml = renderNodes([retainedAfterUnload]);
  assert.match(retainedHtml, /skill: Retained — about 1800 tokens/);
  assert.deepEqual(formTargets([retainedAfterUnload]), []);
  assert.doesNotMatch(
    unloadHtml,
    new RegExp(unloadControlId(retainedBefore.id)),
  );

  const refreshView = await handleUnload(
    { action: [REFRESH_LOADED_ITEMS_ACTION] },
    deps,
  );
  assert.deepEqual(unloadCalls, [target.id]);
  assert.equal(getReads(), 3);
  assert.equal(refreshView.outcome, "Loaded items and score refreshed.");

  const refreshHtml = renderNodes(refreshView.body);
  assert.match(refreshHtml, new RegExp(afterClear.warning.score));
  assert.match(refreshHtml, /\+ Good/);
  assert.doesNotMatch(refreshHtml, /Unloaded, but still counting/);
  assert.equal(
    sectionByHeading(refreshView, "Unloaded, but still counting"),
    undefined,
  );
  assert.match(
    refreshView.announcement,
    new RegExp(
      `Loaded items and score refreshed\\. ${afterClear.warning.score} Good`,
    ),
  );
  assert.doesNotMatch(refreshView.announcement, /Still counting/);

  const loadedAfterClear = sectionByHeading(refreshView, "Loaded items");
  assert.deepEqual(parsedTokens(loadedAfterClear), [400, 150]);
  assert.deepEqual(formTargets([loadedAfterClear]), [middle.id, smallest.id]);
});

test("equal visible names with different IDs keep the requested removal and retained exclusion distinct", async () => {
  const activeTarget = row("skill:active-target", "Shared", 900);
  const activePeer = row("skill:active-peer", "Shared", 350);
  const activeSmall = row("tool:small", "Small", 150, "tool");
  const retainedBefore = row("skill:retained-other", "Shared", 250);
  const retainedExpanded = row("skill:retained-other", "Shared", 1900);

  const initial = makeSnapshot(
    [activeSmall, activeTarget, activePeer],
    [retainedBefore],
  );
  const afterUnload = makeSnapshot(
    [activeSmall, activePeer],
    [retainedExpanded],
  );
  const afterClear = makeSnapshot([activeSmall, activePeer], []);

  assert.equal(initial.warning.level, "warning");
  assert.equal(afterUnload.warning.level, "slow-down");
  assert.equal(afterClear.warning.level, "good");

  const { deps, getReads, unloadCalls } = createDeps([
    initial,
    afterUnload,
    afterClear,
  ]);

  const unloadView = await handleUnload({ item: [activeTarget.id] }, deps);
  assert.deepEqual(unloadCalls, [activeTarget.id]);
  assert.equal(getReads(), 2);
  assert.equal(unloadView.outcome, "Shared unloaded.");
  assert.match(
    unloadView.announcement,
    new RegExp(
      `Shared unloaded\\. ${afterUnload.warning.score} Slow down .*Still counting: Shared\\.`,
    ),
  );

  const loadedSection = sectionByHeading(unloadView, "Loaded items");
  assertDescending(parsedTokens(loadedSection));
  assert.deepEqual(parsedTokens(loadedSection), [350, 150]);
  assert.deepEqual(formTargets([loadedSection]), [
    activePeer.id,
    activeSmall.id,
  ]);
  const labels = unloadButtonLabels([loadedSection]);
  assert.equal(new Set(labels).size, labels.length);

  const retainedSection = sectionByHeading(
    unloadView,
    "Unloaded, but still counting",
  );
  assert.ok(retainedSection);
  assert.match(
    renderNodes([retainedSection]),
    /skill: Shared — about 1900 tokens/,
  );
  assert.deepEqual(formTargets([retainedSection]), []);
  assert.doesNotMatch(
    renderNodes(unloadView.body),
    new RegExp(unloadControlId(retainedBefore.id)),
  );
  assert.doesNotMatch(
    renderNodes(unloadView.body),
    new RegExp(unloadControlId(activeTarget.id)),
  );

  const refreshView = await handleUnload(
    { action: [REFRESH_LOADED_ITEMS_ACTION] },
    deps,
  );
  assert.deepEqual(unloadCalls, [activeTarget.id]);
  assert.equal(getReads(), 3);
  assert.match(
    renderNodes(refreshView.body),
    new RegExp(afterClear.warning.score),
  );
  assert.equal(
    sectionByHeading(refreshView, "Unloaded, but still counting"),
    undefined,
  );
  assert.doesNotMatch(refreshView.announcement, /Still counting/);
  assert.deepEqual(
    formTargets([sectionByHeading(refreshView, "Loaded items")]),
    [activePeer.id, activeSmall.id],
  );
});

test("target itself moving into retained context and expanding raises the level without keeping an unload control", async () => {
  const target = row("skill:target", "TargetSkill", 900);
  const middle = row("skill:mid", "Mid", 400);
  const small = row("tool:small", "Small", 120, "tool");
  const targetRetained = row("skill:target", "TargetSkill", 1900);

  const initial = makeSnapshot([small, target, middle], []);
  const afterUnload = makeSnapshot([small, middle], [targetRetained]);
  const afterClear = makeSnapshot([small, middle], []);

  assert.equal(initial.warning.level, "warning");
  assert.equal(afterUnload.warning.level, "slow-down");
  assert.equal(afterClear.warning.level, "good");

  const { deps, getReads, unloadCalls } = createDeps([
    initial,
    afterUnload,
    afterClear,
  ]);

  const unloadView = await handleUnload({ item: [target.id] }, deps);
  assert.deepEqual(unloadCalls, [target.id]);
  assert.equal(getReads(), 2);
  assert.equal(unloadView.outcome, "TargetSkill unloaded.");
  assert.match(
    unloadView.announcement,
    new RegExp(
      `TargetSkill unloaded\\. ${afterUnload.warning.score} Slow down .*Still counting: TargetSkill\\.`,
    ),
  );

  const loadedSection = sectionByHeading(unloadView, "Loaded items");
  assert.deepEqual(parsedTokens(loadedSection), [400, 120]);
  assertDescending(parsedTokens(loadedSection));
  assert.deepEqual(formTargets([loadedSection]), [middle.id, small.id]);

  const retainedSection = sectionByHeading(
    unloadView,
    "Unloaded, but still counting",
  );
  assert.ok(retainedSection);
  assert.match(
    renderNodes([retainedSection]),
    /skill: TargetSkill — about 1900 tokens/,
  );
  assert.deepEqual(formTargets([retainedSection]), []);
  assert.doesNotMatch(
    renderNodes(unloadView.body),
    new RegExp(unloadControlId(target.id)),
  );

  const refreshView = await handleUnload(
    { action: [REFRESH_LOADED_ITEMS_ACTION] },
    deps,
  );
  assert.deepEqual(unloadCalls, [target.id]);
  assert.equal(getReads(), 3);
  assert.match(
    renderNodes(refreshView.body),
    new RegExp(afterClear.warning.score),
  );
  assert.equal(
    sectionByHeading(refreshView, "Unloaded, but still counting"),
    undefined,
  );
  assert.doesNotMatch(refreshView.announcement, /Still counting/);
  assert.deepEqual(
    formTargets([sectionByHeading(refreshView, "Loaded items")]),
    [middle.id, small.id],
  );
});

test("new-session support view announces retained growth and clears cleanly on later refresh", async () => {
  const target = row("skill:largest", "Largest", 900);
  const peer = row("skill:peer", "Peer", 300);
  const retainedBefore = row("skill:retained", "Retained", 200);
  const retainedExpanded = row("skill:retained", "Retained", 2100);

  const initial = makeSnapshot([peer, target], [retainedBefore]);
  const afterUnload = makeSnapshot([peer], [retainedExpanded]);
  const afterClear = makeSnapshot([peer], []);

  assert.equal(initial.warning.level, "warning");
  assert.equal(afterUnload.warning.level, "slow-down");
  assert.equal(afterClear.warning.level, "good");

  const { deps, getReads, unloadCalls } = createDeps(
    [initial, afterUnload, afterClear],
    { ok: true },
    { newSession: { supported: true } },
  );

  const unloadView = await handleUnload({ item: [target.id] }, deps);
  assert.deepEqual(unloadCalls, [target.id]);
  assert.equal(getReads(), 2);
  assert.match(
    unloadView.announcement,
    new RegExp(
      `Largest unloaded\\. ${afterUnload.warning.score} Slow down .*Still in the conversation: skill Retained\\.`,
    ),
  );

  const retainedSection = sectionByHeading(
    unloadView,
    "Still in the conversation",
  );
  assert.ok(retainedSection);
  assert.match(renderNodes([retainedSection]), /skill: Retained/);
  assert.match(renderNodes([retainedSection]), /about 2100 tokens/);
  assert.deepEqual(formTargets([retainedSection]), []);
  assert.doesNotMatch(
    renderNodes(unloadView.body),
    new RegExp(unloadControlId(retainedBefore.id)),
  );

  const refreshView = await handleUnload(
    { action: [REFRESH_LOADED_ITEMS_ACTION] },
    deps,
  );
  assert.deepEqual(unloadCalls, [target.id]);
  assert.equal(getReads(), 3);
  assert.equal(
    sectionByHeading(refreshView, "Still in the conversation"),
    undefined,
  );
  assert.doesNotMatch(refreshView.announcement, /Still in the conversation/);
  assert.match(
    refreshView.announcement,
    new RegExp(
      `Loaded items and score refreshed\\. ${afterClear.warning.score} Good`,
    ),
  );
});

test("refused unload during retained growth keeps active target controllable and retained skill without unload control", async () => {
  const target = row("skill:largest", "Largest", 900);
  const peer = row("skill:peer", "Peer", 300);
  const retainedBefore = row("skill:retained", "Retained", 200);
  const retainedExpanded = row("skill:retained", "Retained", 1500);

  const initial = makeSnapshot([peer, target], [retainedBefore]);
  const afterRefusal = makeSnapshot([peer, target], [retainedExpanded]);

  const { deps, getReads, unloadCalls } = createDeps([initial, afterRefusal], {
    ok: false,
    message: "Still busy.",
  });

  const refusedView = await handleUnload({ item: [target.id] }, deps);
  assert.deepEqual(unloadCalls, [target.id]);
  assert.equal(getReads(), 2);
  assert.equal(refusedView.outcome, "Largest was not unloaded. Still busy.");
  assert.equal(refusedView.announcement, refusedView.outcome);

  const loadedSection = sectionByHeading(refusedView, "Loaded items");
  assert.deepEqual(parsedTokens(loadedSection), [900, 300]);
  assert.deepEqual(formTargets([loadedSection]), [target.id, peer.id]);

  const retainedSection = sectionByHeading(
    refusedView,
    "Unloaded, but still counting",
  );
  assert.ok(retainedSection);
  assert.match(
    renderNodes([retainedSection]),
    /skill: Retained — about 1500 tokens/,
  );
  assert.deepEqual(formTargets([retainedSection]), []);
  assert.match(
    renderNodes(refusedView.body),
    new RegExp(afterRefusal.warning.score),
  );
});
