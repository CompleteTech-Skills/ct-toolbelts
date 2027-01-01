import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SCORE_SETTINGS } from "../packages/core/src/score-settings.ts";
import {
  renderNodes,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
import {
  describeScore,
  mayLoad,
} from "../packages/picker/src/score-warning.ts";
import { compareWarningWithRetainedFloor } from "../packages/picker/src/warning-retained-floor.ts";

function collectElements(node, tag, out = []) {
  if (!node || typeof node !== "object") return out;
  if (node.tag === tag) out.push(node);
  if (Array.isArray(node.children)) {
    for (const child of node.children) collectElements(child, tag, out);
  }
  return out;
}

function textOf(node) {
  if (typeof node === "string") return node;
  if (!node || typeof node !== "object" || !Array.isArray(node.children)) {
    return "";
  }
  return node.children.map(textOf).join(" ");
}

test("retained-only strong warning stays strong and keeps confirmation authoritative", () => {
  const input = {
    totalContext: 10_000,
    items: [
      // Previously unloaded, still retained in context: 3,000 tokens -> 30% -> (1 + 150) / 2 = 75.5
      { kind: "skill", tokens: 3_000, loaded: false, inContext: true },
    ],
  };

  const present = compareWarningWithRetainedFloor({
    input,
    options: { estimate: false, personPresent: true },
  });
  const absent = compareWarningWithRetainedFloor({
    input,
    options: { estimate: false, personPresent: false },
  });

  assert.equal(present.status, "retained-warning");
  assert.equal(present.removableItemCount, 0);
  assert.equal(present.retainedItemCount, 1);
  assert.equal(present.retainedTokens, 3_000);
  assert.equal(present.currentScore.display, "75.5");
  assert.equal(present.projectedScore.display, "75.5");
  assert.equal(present.currentWarning.level, "strong-warning");
  assert.equal(present.projectedWarning.level, "strong-warning");
  assert.equal(present.confirm, "click");
  assert.equal(mayLoad(present.currentWarning, false), false);
  assert.equal(mayLoad(present.currentWarning, true), true);

  assert.equal(absent.confirm, "waiting");
  assert.equal(mayLoad(absent.currentWarning, true), false);

  const expectedCurrent = describeScore(present.currentScore, {
    estimate: false,
    personPresent: true,
  });
  assert.deepEqual(present.currentWarning, expectedCurrent);
  assert.deepEqual(present.projectedWarning, expectedCurrent);

  const rendered = textOf({
    tag: "div",
    attrs: {},
    children: present.view.body,
  });
  assert.match(rendered, /No active items remain to remove/i);
  assert.match(rendered, /already retained text/i);
  assert.match(rendered, /Optimistic assumption/i);
  assert.match(rendered, /confirmation click is still required/i);
  assert.match(rendered, /does not unload items or grant confirmation/i);
  assert.deepEqual(collectElements(present.view.body, "form"), []);
  assert.deepEqual(collectElements(present.view.body, "button"), []);
});

test("level drops after active removal but remains elevated and preserves measured capacity", () => {
  const originalItems = [
    // Active resident item: 2,000 tokens at freeContext measurement time.
    { kind: "tool", tokens: 2_000, loaded: true, resident: true },
    // Previously unloaded resident item: 2,000 tokens still retained in context.
    {
      kind: "skill",
      tokens: 2_000,
      loaded: false,
      resident: true,
      inContext: true,
    },
  ];
  const snapshotBefore = structuredClone(originalItems);

  // freeContext (6,000) + resident (2,000 + 2,000) = measured capacity 10,000
  // Present: 2 items, 4,000 tokens -> 40% -> (2 + 200) / 2 = 101 (strong-warning)
  // Projected: 1 retained item, 2,000 tokens, capacity STILL 10,000 -> 20% -> (1 + 100) / 2 = 50.5 (slow-down)
  const result = compareWarningWithRetainedFloor({
    input: { freeContext: 6_000, items: originalItems },
    options: { estimate: false, personPresent: true },
    settings: DEFAULT_SCORE_SETTINGS,
  });

  // Never mutates caller input.
  assert.deepEqual(originalItems, snapshotBefore);

  assert.equal(result.status, "retained-warning");
  assert.equal(result.removableItemCount, 1);
  assert.equal(result.retainedItemCount, 1);
  assert.equal(result.retainedTokens, 2_000);
  assert.equal(result.currentScore.contextCapacity, 10_000);
  assert.equal(result.projectedScore.contextCapacity, 10_000);
  assert.equal(result.currentScore.display, "101");
  assert.equal(result.projectedScore.display, "50.5");
  assert.equal(result.currentWarning.level, "strong-warning");
  assert.equal(result.projectedWarning.level, "slow-down");

  // Current confirmation requirement remains authoritative even though projection is slow-down.
  assert.equal(result.confirm, "click");
  assert.equal(result.currentWarning.confirm, "click");
  assert.equal(result.projectedWarning.confirm, "none");
  assert.equal(mayLoad(result.currentWarning, false), false);

  assert.match(result.explanation, /Strong warning \(101\)/);
  assert.match(result.explanation, /Slow down \(50\.5\)/);
  assert.match(result.explanation, /already retained text/i);
  assert.match(
    result.assumption,
    /assumes all removed active items actually leave context/i,
  );
  assert.match(result.assumption, /does not guarantee/i);

  const html = renderNodes(result.view.body);
  assert.match(html, /Strong warning/);
  assert.match(html, /Slow down/);
  assert.match(html, /Optimistic assumption/);
  assert.equal(renderUpdate(result.view).title, "Retained load comparison");
});

test("non-context resident tools do not inflate retained capacity or removal counts", () => {
  const result = compareWarningWithRetainedFloor({
    input: {
      freeContext: 6_000,
      items: [
        {
          kind: "tool",
          tokens: 2_000,
          loaded: true,
          definitionInContext: false,
          resident: true,
        },
        { kind: "skill", tokens: 2_000, loaded: false, inContext: true },
      ],
    },
    options: { estimate: false, personPresent: true },
  });

  assert.equal(result.currentScore.contextCapacity, 6_000);
  assert.equal(result.projectedScore.contextCapacity, 6_000);
  assert.equal(result.currentScore.display, "83.8");
  assert.equal(result.projectedScore.display, "83.8");
  assert.equal(result.removableItemCount, 0);
  assert.equal(result.retainedItemCount, 1);
  assert.equal(result.retainedTokens, 2_000);
});

test("explicitly out-of-context loaded residents do not affect the projection", () => {
  const result = compareWarningWithRetainedFloor({
    input: {
      freeContext: 6_000,
      items: [
        {
          kind: "skill",
          tokens: 2_000,
          loaded: true,
          inContext: false,
          resident: true,
        },
        { kind: "skill", tokens: 2_000, loaded: false, inContext: true },
      ],
    },
    options: { estimate: false, personPresent: true },
  });

  assert.equal(result.currentScore.contextCapacity, 6_000);
  assert.equal(result.projectedScore.contextCapacity, 6_000);
  assert.equal(result.removableItemCount, 0);
  assert.equal(result.retainedItemCount, 1);
  assert.equal(result.retainedTokens, 2_000);
});

test("unknown capacity produces unknown status and never promises clearance", () => {
  const result = compareWarningWithRetainedFloor({
    input: {
      items: [
        { kind: "tool", tokens: 1_500, loaded: true },
        { kind: "skill", tokens: 1_200, loaded: false, inContext: true },
      ],
    },
    options: {
      estimate: true,
      contextBasis: "unknown",
      personPresent: false,
    },
  });

  assert.equal(result.status, "unknown");
  assert.equal(result.currentScore.level, null);
  assert.equal(result.projectedScore.level, null);
  assert.equal(result.currentWarning.score, "unknown");
  assert.equal(result.projectedWarning.score, "unknown");
  assert.equal(result.confirm, "none");
  assert.equal(result.removableItemCount, 1);
  assert.equal(result.retainedItemCount, 1);
  assert.equal(result.retainedTokens, 1_200);
  assert.match(result.explanation, /Context capacity is unknown/i);
  assert.match(result.assumption, /does not guarantee/i);
  assert.match(
    result.currentWarning.note ?? "",
    /context capacity is unknown/i,
  );
});

test("estimated input with no retained items drops optimistically to good and preserves estimate notes", () => {
  const result = compareWarningWithRetainedFloor({
    input: {
      totalContext: 10_000,
      items: [
        { kind: "tool", tokens: 1_200, loaded: true },
        { kind: "skill", tokens: 1_000, loaded: true },
      ],
    },
    options: {
      estimate: true,
      usageBasis: "estimated",
      contextBasis: "user-setting",
      personPresent: true,
    },
  });

  assert.equal(result.status, "clears-optimistically");
  assert.equal(result.removableItemCount, 2);
  assert.equal(result.retainedItemCount, 0);
  assert.equal(result.retainedTokens, 0);
  assert.equal(result.currentWarning.level, "slow-down");
  assert.equal(result.projectedWarning.level, "good");
  assert.equal(result.projectedScore.display, "0");
  assert.equal(result.confirm, "none");
  assert.match(
    result.currentWarning.note ?? "",
    /item sizes are estimated and context size uses your setting/i,
  );
  assert.match(
    result.projectedWarning.note ?? "",
    /item sizes are estimated and context size uses your setting/i,
  );
  assert.match(result.explanation, /optimistic assumption/i);
  assert.match(result.explanation, /not guaranteed/i);
});

test("honors custom score settings for both current and projected warnings", () => {
  const customSettings = {
    warning: 20,
    slowDown: 40,
    strongWarning: 60,
    multiplier: 4,
  };

  // Retained: 1,500 / 10,000 = 15% -> (1 + 4 * 15) / 2 = 30.5 -> Warning under custom settings
  // Active: +1,500 -> 30% -> (2 + 4 * 30) / 2 = 61 -> Strong warning under custom settings
  const result = compareWarningWithRetainedFloor({
    input: {
      totalContext: 10_000,
      items: [
        { kind: "tool", tokens: 1_500, loaded: true },
        { kind: "skill", tokens: 1_500, loaded: false, inContext: true },
      ],
    },
    options: { estimate: false, personPresent: true },
    settings: customSettings,
  });

  assert.equal(result.status, "retained-warning");
  assert.equal(result.currentScore.display, "61");
  assert.equal(result.currentWarning.level, "strong-warning");
  assert.equal(result.projectedScore.display, "30.5");
  assert.equal(result.projectedWarning.level, "warning");
  assert.equal(result.confirm, "click");
});
