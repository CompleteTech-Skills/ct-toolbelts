import assert from "node:assert/strict";
import test from "node:test";
import {
  handleLoadedItemsSizeNavigation,
  loadedItemsSizePage,
} from "../packages/picker/src/loaded-items-size-navigation.ts";
import {
  sortBySize,
  unloadControlId,
} from "../packages/picker/src/loaded-items.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { explainUnloadRefreshSizeAttribution } from "../packages/picker/src/unload-refresh-size-attribution.ts";
import { explainUnloadSizeOrderMovement } from "../packages/picker/src/unload-size-order-movement.ts";

const warning = (score, label = "Good") => ({
  score,
  level: "good",
  label,
  symbol: "+",
  message: null,
  note: null,
  confirm: "none",
});

const row = (id, kind, name, tokens) => ({ id, kind, name, tokens });
const largest = row("largest", "skill", "Largest", 1_000);
const sameSkill = row("same-skill", "skill", "Shared", 700);
const sameTool = row("same-tool", "tool", "Shared", 500);
const neighbor = row("neighbor", "skill", "Neighbor", 300);
const tieNeighbor = row("tie-neighbor", "tool", "Neighbor", 300);
const stillCounting = row("still-counting", "skill", "Old", 200);

const before = {
  loaded: [largest, sameSkill, sameTool, neighbor, tieNeighbor],
  staying: [stillCounting],
  warning: warning("40"),
};

function refreshed(order) {
  const byId = new Map([
    ["same-skill", row("same-skill", "skill", "Shared", 450)],
    ["same-tool", row("same-tool", "tool", "Shared", 700)],
    ["neighbor", row("neighbor", "skill", "Neighbor", 300)],
    ["tie-neighbor", row("tie-neighbor", "tool", "Neighbor", 300)],
  ]);
  return {
    loaded: order.map((id) => byId.get(id)),
    staying: [stillCounting],
    warning: warning("25"),
  };
}

async function runLocalUnload(after) {
  const reads = [before, before, after, after];
  const unloadCalls = [];
  const deps = {
    async read() {
      const snapshot = reads.shift();
      assert.ok(
        snapshot,
        "handler should make only local before and after reads",
      );
      return snapshot;
    },
    async unload(id) {
      unloadCalls.push(id);
      return { ok: true };
    },
  };
  const page = await handleLoadedItemsSizeNavigation(
    { action: ["unload"], item: [largest.id] },
    deps,
  );
  assert.deepEqual(unloadCalls, [largest.id]);
  assert.deepEqual(reads, []);
  return page;
}

test("unload rank movement agrees with refreshed attribution and rendered rows", async () => {
  const final = refreshed([
    "same-skill",
    "tie-neighbor",
    "same-tool",
    "neighbor",
  ]);
  const page = await runLocalUnload(final);
  const movement = explainUnloadSizeOrderMovement(before, final);
  const attribution = explainUnloadRefreshSizeAttribution(before, final);

  assert.deepEqual(
    movement.removedLeaders.map(({ id }) => id),
    [largest.id],
  );
  assert.deepEqual(
    movement.afterLeaders.map(({ id }) => id),
    [sameTool.id],
  );
  assert.deepEqual(
    sortBySize(final.loaded).map(({ id }) => id),
    [sameTool.id, "same-skill", neighbor.id, tieNeighbor.id],
  );
  assert.equal(
    final.loaded.find((item) => item.id === neighbor.id).tokens,
    final.loaded.find((item) => item.id === tieNeighbor.id).tokens,
  );
  assert.equal(movement.kind, "size-change");
  assert.equal(movement.afterTied, false);
  assert.deepEqual(
    movement.leaderSizeChanges.map(
      ({ id, beforeTokens, afterTokens, deltaTokens }) => ({
        id,
        beforeTokens,
        afterTokens,
        deltaTokens,
      }),
    ),
    [
      {
        id: sameTool.id,
        beforeTokens: 500,
        afterTokens: 700,
        deltaTokens: 200,
      },
    ],
  );
  assert.match(attribution, /Removed from context: skill Largest/);
  assert.match(
    attribution,
    /skill Shared \(id same-skill\) changed from about 700 to about 450 tokens \(-250\)/,
  );
  assert.match(
    attribution,
    /tool Shared \(id same-tool\) changed from about 500 to about 700 tokens \(\+200\)/,
  );
  assert.match(attribution, /Score before: 40 Good\. Score after: 25 Good\./);

  const beforeRanks = new Map(
    sortBySize(before.loaded).map((item, index) => [item.id, index + 1]),
  );
  const afterRanks = new Map(
    sortBySize(final.loaded).map((item, index) => [item.id, index + 1]),
  );
  assert.deepEqual(
    [sameSkill, sameTool, neighbor, tieNeighbor].map((item) => [
      item.id,
      beforeRanks.get(item.id),
      afterRanks.get(item.id),
    ]),
    [
      [sameSkill.id, 2, 2],
      [sameTool.id, 3, 1],
      [neighbor.id, 4, 3],
      [tieNeighbor.id, 5, 4],
    ],
  );
  assert.equal(
    final.loaded.find((item) => item.id === neighbor.id).tokens,
    neighbor.tokens,
  );
  assert.equal(
    final.loaded.find((item) => item.id === tieNeighbor.id).tokens,
    tieNeighbor.tokens,
  );

  const rendered = renderNodes(page.view.body);
  const loadedSection = rendered.match(
    /<section><h2>Loaded items<\/h2><ul>(.*?)<\/ul><\/section>/,
  );
  assert.ok(loadedSection, rendered);
  assert.deepEqual(
    Array.from(
      loadedSection[1].matchAll(
        /<li>(skill|tool): ([^<]+?) — about (\d+) tokens \(estimate\)/g,
      ),
      ([, kind, name, tokens]) => [kind, name, Number(tokens)],
    ),
    [
      ["tool", "Shared", 700],
      ["skill", "Shared", 450],
      ["skill", "Neighbor", 300],
      ["tool", "Neighbor", 300],
    ],
  );
  assert.match(rendered, /Unloaded, but still counting/);
  assert.match(rendered, /skill: Old — about 200 tokens/);
  assert.match(rendered, new RegExp(`id="${unloadControlId(sameTool.id)}"`));
  assert.match(rendered, new RegExp(`id="${unloadControlId(sameSkill.id)}"`));
  assert.match(rendered, new RegExp(`id="${unloadControlId(neighbor.id)}"`));
  assert.match(rendered, new RegExp(`id="${unloadControlId(tieNeighbor.id)}"`));
  assert.doesNotMatch(
    rendered,
    new RegExp(`id="${unloadControlId(largest.id)}"`),
  );
  assert.doesNotMatch(
    rendered,
    new RegExp(`id="${unloadControlId(stillCounting.id)}"`),
  );

  const permuted = refreshed([
    "neighbor",
    "same-tool",
    "tie-neighbor",
    "same-skill",
  ]);
  const permutedPage = await runLocalUnload(permuted);
  const permutedMovement = explainUnloadSizeOrderMovement(before, permuted);
  const permutedAttribution = explainUnloadRefreshSizeAttribution(
    before,
    permuted,
  );
  assert.deepEqual(permutedMovement, movement);
  assert.equal(permutedAttribution, attribution);
  assert.equal(renderNodes(permutedPage.view.body), rendered);
  assert.deepEqual(
    loadedItemsSizePage(permuted).view.body,
    loadedItemsSizePage(final).view.body,
  );
});
