import test from "node:test";
import assert from "node:assert/strict";
import {
  changeContext,
  startContext,
  toLoadScoreInput,
} from "../packages/core/src/available-context.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import {
  REFRESH_LOADED_ITEMS_ACTION,
  handleUnload,
} from "../packages/picker/src/loaded-items.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { describeScore } from "../packages/picker/src/score-warning.ts";

const CAPACITY = 10_000;
const MULTIPLIER = 5;

const retainedSkill = {
  id: "skill:retained-guide",
  kind: "skill",
  name: "Retained guide",
  tokens: 600,
};

const removedTool = {
  id: "tool:removed-search",
  kind: "tool",
  name: "Removed search",
  tokens: 400,
};

const lateTool = {
  id: "tool:late-definition",
  kind: "tool",
  name: "Late definition",
  tokens: 500,
};

const displayNames = new Map([
  [retainedSkill.id, retainedSkill.name],
  [removedTool.id, removedTool.name],
  [lateTool.id, lateTool.name],
]);

function isInContext(item) {
  return item.kind !== "tool" || item.definitionInContext !== false;
}

function expectedScore(measuredFreeSpace, measuredResidents, currentItems) {
  const capacity =
    measuredFreeSpace +
    measuredResidents
      .filter(isInContext)
      .reduce((sum, item) => sum + item.tokens, 0);
  const inContextItems = currentItems.filter(isInContext);
  const used = inContextItems.reduce((sum, item) => sum + item.tokens, 0);
  const count = inContextItems.length;
  const percentUsed = (used / capacity) * 100;
  const rawScore = (count + MULTIPLIER * percentUsed) / 2;
  const tenths = Math.round(rawScore * 10);
  const whole = Math.floor(tenths / 10);
  const frac = tenths % 10;
  const display = frac === 0 ? `${whole}` : `${whole}.${frac}`;
  const level =
    tenths >= 750
      ? "strong-warning"
      : tenths >= 500
        ? "slow-down"
        : tenths >= 250
          ? "warning"
          : "good";
  return { capacity, used, count, percentUsed, rawScore, display, level };
}

function toLoadedSnapshot(state, unloadedIds) {
  const scoreInput = toLoadScoreInput(state);
  const score = calculateLoadScore(scoreInput);
  const warning = describeScore(score, {
    estimate: state.available.estimate,
    personPresent: true,
    contextBasis: state.available.basis,
    contextEstimate: state.available.estimate,
  });
  const loaded = [];
  const staying = [];
  for (const item of state.items) {
    const row = {
      id: item.id,
      kind: item.kind,
      name: displayNames.get(item.id) ?? item.id,
      tokens: item.tokens,
    };
    if (unloadedIds.has(item.id)) {
      staying.push(row);
    } else if (isInContext(item)) {
      loaded.push(row);
    }
  }
  return { snapshot: { loaded, staying, warning }, scoreInput, score };
}

function unloadTargets(view) {
  const targets = [];
  const visit = (node) => {
    if (typeof node === "string") return;
    if (node.tag === "form") {
      const inputs = node.children.filter(
        (child) => typeof child !== "string" && child.tag === "input",
      );
      const values = Object.fromEntries(
        inputs.map((input) => [input.attrs.name, input.attrs.value]),
      );
      if (values.action === "unload") targets.push(values.item);
    }
    node.children.forEach(visit);
  };
  view.body.forEach(visit);
  return targets;
}

function sectionText(view, heading) {
  for (const node of view.body) {
    if (typeof node === "string" || node.tag !== "section") continue;
    const html = renderNodes([node]);
    if (html.includes(`<h2>${heading}</h2>`)) return html;
  }
  return null;
}

test("resident accounting stays exact through unload view refresh and fresh reading", async (t) => {
  // Start with a 10,000-token window and load two resident items plus one
  // code-mode tool whose definition has not entered context yet.
  const started = startContext({
    report: { totalWindow: CAPACITY, freeSpace: null },
    userSetting: null,
  });

  const loadedInitial = changeContext(
    started,
    {
      type: "load",
      items: [
        {
          id: retainedSkill.id,
          kind: retainedSkill.kind,
          tokens: retainedSkill.tokens,
        },
        {
          id: removedTool.id,
          kind: removedTool.kind,
          tokens: removedTool.tokens,
        },
        {
          id: lateTool.id,
          kind: lateTool.kind,
          tokens: lateTool.tokens,
          definitionInContext: false,
        },
      ],
    },
    {
      phase: "start",
      report: { totalWindow: CAPACITY, freeSpace: null },
      userSetting: null,
    },
  );

  // Measure mid-session while retainedSkill (600) and removedTool (400) are
  // resident and lateTool's definition is not yet in context.
  const measurementSnapshot = loadedInitial.items.map((item) => ({ ...item }));
  const measuredFreeSpace =
    CAPACITY - (retainedSkill.tokens + removedTool.tokens);
  const initialMeasurement = {
    phase: "mid-session",
    report: { totalWindow: null, freeSpace: measuredFreeSpace },
    userSetting: null,
  };

  // Unload retainedSkill without removing its text from context.
  const afterRetain = changeContext(
    loadedInitial,
    { type: "unload", ids: [retainedSkill.id] },
    initialMeasurement,
    measurementSnapshot,
  );

  // Now reveal lateTool's definition after measurement.
  const beforeState = changeContext(
    afterRetain,
    {
      type: "expand",
      items: [
        {
          id: lateTool.id,
          kind: lateTool.kind,
          tokens: lateTool.tokens,
          definitionInContext: true,
        },
      ],
    },
    initialMeasurement,
    measurementSnapshot,
  );

  // Simulate unloading removedTool with its text removed from context while
  // keeping the original measurement snapshot for capacity.
  const afterState = changeContext(
    beforeState,
    {
      type: "unload",
      ids: [removedTool.id],
      removedIds: [removedTool.id],
    },
    initialMeasurement,
    measurementSnapshot,
  );

  const beforeExpected = expectedScore(
    measuredFreeSpace,
    measurementSnapshot,
    beforeState.items,
  );
  const afterExpected = expectedScore(
    measuredFreeSpace,
    measurementSnapshot,
    afterState.items,
  );

  const unloadedIds = new Set([retainedSkill.id]);
  const before = toLoadedSnapshot(beforeState, unloadedIds);
  const after = toLoadedSnapshot(afterState, unloadedIds);

  await t.test(
    "before and after snapshots match independent capacity and usage sums",
    () => {
      assert.equal(before.score.contextCapacity, beforeExpected.capacity);
      assert.equal(before.score.tokensUsed, beforeExpected.used);
      assert.equal(before.score.itemCount, beforeExpected.count);
      assert.equal(before.score.rawScore, beforeExpected.rawScore);
      assert.equal(before.score.display, "39");
      assert.equal(before.score.level, "warning");

      assert.equal(after.score.contextCapacity, afterExpected.capacity);
      assert.equal(after.score.tokensUsed, afterExpected.used);
      assert.equal(after.score.itemCount, afterExpected.count);
      assert.equal(after.score.rawScore, afterExpected.rawScore);
      assert.equal(after.score.display, "28.5");
      assert.equal(after.score.level, "warning");

      // Double-counting or dropping any item would shift the count or tokens.
      const beforeResidentTokens = before.scoreInput.items
        .filter((item) => item.resident)
        .reduce((sum, item) => sum + (item.residentTokens ?? 0), 0);
      assert.equal(beforeResidentTokens, 1_000);
      assert.equal(before.scoreInput.items.length, 3);
      assert.equal(after.scoreInput.items.length, 3);
      const removedEntry = after.scoreInput.items.find(
        (item) => item.loaded === false,
      );
      assert.deepEqual(removedEntry, {
        kind: "tool",
        tokens: removedTool.tokens,
        loaded: false,
        inContext: false,
        resident: true,
        residentTokens: removedTool.tokens,
      });
    },
  );

  await t.test(
    "handleUnload renders refreshed warning and staying rows after unload",
    async () => {
      let reads = 0;
      const unloadCalls = [];
      const view = await handleUnload(
        { action: ["unload"], item: [removedTool.id] },
        {
          async read() {
            reads += 1;
            return reads === 1 ? before.snapshot : after.snapshot;
          },
          async unload(id) {
            unloadCalls.push(id);
            return { ok: true };
          },
        },
      );

      assert.equal(reads, 2);
      assert.deepEqual(unloadCalls, [removedTool.id]);

      const html = renderNodes(view.body);
      assert.match(html, /<strong>! Warning<\/strong> 28\.5/);
      assert.match(html, /Results may suffer with this much loaded\./);
      assert.match(view.announcement ?? "", /Removed search unloaded\./);
      assert.match(view.announcement ?? "", /28\.5 Warning/);
      assert.match(view.announcement ?? "", /Still counting: Retained guide\./);

      // Staying section lists only the retained skill, without an unload control.
      const stayingHtml = sectionText(view, "Unloaded, but still counting");
      assert.ok(stayingHtml !== null);
      assert.match(
        stayingHtml,
        /skill: Retained guide — about 600 tokens \(estimate\)/,
      );
      assert.doesNotMatch(stayingHtml, /Removed search/);
      assert.doesNotMatch(stayingHtml, /Late definition/);

      // Loaded section keeps only the post-measurement definition.
      assert.deepEqual(unloadTargets(view), [lateTool.id]);
      const loadedHtml = sectionText(view, "Loaded items");
      assert.ok(loadedHtml !== null);
      assert.match(
        loadedHtml,
        /tool: Late definition — about 500 tokens \(estimate\)/,
      );
      assert.doesNotMatch(loadedHtml, /Removed search/);
      assert.doesNotMatch(loadedHtml, /Retained guide/);
    },
  );

  await t.test(
    "fresh free-space reading with the same capacity preserves score and rows",
    async () => {
      const freshFreeSpace =
        CAPACITY - (retainedSkill.tokens + lateTool.tokens);
      const freshMeasurement = {
        phase: "mid-session",
        report: { totalWindow: null, freeSpace: freshFreeSpace },
        userSetting: null,
      };
      const freshState = changeContext(
        afterState,
        { type: "load", items: [] },
        freshMeasurement,
      );
      const freshExpected = expectedScore(
        freshFreeSpace,
        freshState.items,
        freshState.items,
      );
      const fresh = toLoadedSnapshot(freshState, unloadedIds);

      assert.equal(freshExpected.capacity, afterExpected.capacity);
      assert.equal(freshExpected.used, afterExpected.used);
      assert.equal(freshExpected.count, afterExpected.count);
      assert.equal(fresh.score.contextCapacity, freshExpected.capacity);
      assert.equal(fresh.score.tokensUsed, freshExpected.used);
      assert.equal(fresh.score.itemCount, freshExpected.count);
      assert.equal(fresh.score.rawScore, freshExpected.rawScore);
      assert.equal(fresh.score.display, after.score.display);
      assert.equal(fresh.score.level, after.score.level);
      assert.equal(fresh.scoreInput.items.length, 2);

      const view = await handleUnload(
        { action: [REFRESH_LOADED_ITEMS_ACTION] },
        {
          async read() {
            return fresh.snapshot;
          },
          async unload() {
            assert.fail("refresh must not call unload");
          },
        },
      );

      const html = renderNodes(view.body);
      assert.match(html, /<strong>! Warning<\/strong> 28\.5/);
      assert.match(
        view.announcement ?? "",
        /Loaded items and score refreshed\. 28\.5 Warning/,
      );
      assert.match(view.announcement ?? "", /Still counting: Retained guide\./);

      const stayingHtml = sectionText(view, "Unloaded, but still counting");
      assert.ok(stayingHtml !== null);
      assert.match(
        stayingHtml,
        /skill: Retained guide — about 600 tokens \(estimate\)/,
      );
      assert.doesNotMatch(stayingHtml, /Removed search/);
      assert.deepEqual(unloadTargets(view), [lateTool.id]);
    },
  );

  await t.test(
    "refused unload leaves rendered warning and rows unchanged",
    async () => {
      let reads = 0;
      const unloadCalls = [];
      const view = await handleUnload(
        { action: ["unload"], item: [removedTool.id] },
        {
          async read() {
            reads += 1;
            return before.snapshot;
          },
          async unload(id) {
            unloadCalls.push(id);
            return { ok: false, message: "Still active." };
          },
        },
      );

      assert.equal(reads, 2);
      assert.deepEqual(unloadCalls, [removedTool.id]);
      const html = renderNodes(view.body);
      assert.match(html, /<strong>! Warning<\/strong> 39/);
      assert.match(
        view.announcement ?? "",
        /Removed search was not unloaded\. Still active\./,
      );
      assert.deepEqual(unloadTargets(view), [lateTool.id, removedTool.id]);
      const stayingHtml = sectionText(view, "Unloaded, but still counting");
      assert.ok(stayingHtml !== null);
      assert.match(stayingHtml, /Retained guide/);
    },
  );
});
