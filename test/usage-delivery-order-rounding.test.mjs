import test from "node:test";
import assert from "node:assert/strict";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";
import { estimateItemsSize } from "../packages/core/src/item-size.ts";
import {
  applyUsageContext,
  startUsageContext,
} from "../packages/core/src/usage-context-bridge.ts";

const histories = {
  skill: [
    {
      kind: "skill",
      name: "guide",
      event: "loaded",
      text: "αβγ",
      textMode: "current",
      resident: true,
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: "δε",
      textMode: "additional",
      part: "instructions.md",
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: "δε",
      textMode: "additional",
      part: "instructions.md",
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: "🙂x",
      textMode: "additional",
      part: "reference.md",
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: "🛰️a",
      textMode: "current",
    },
    { kind: "skill", name: "guide", event: "unloaded" },
  ],
  toolA: [
    {
      kind: "tool",
      serverId: "server-a",
      name: "lookup",
      event: "loaded",
      codeMode: true,
    },
    {
      kind: "tool",
      serverId: "server-a",
      name: "lookup",
      event: "definition-shown",
      text: "🧭ab",
      textMode: "current",
      codeMode: true,
    },
    {
      kind: "tool",
      serverId: "server-a",
      name: "lookup",
      event: "unloaded",
    },
  ],
  toolB: [
    {
      kind: "tool",
      serverId: "server-b",
      name: "lookup",
      event: "loaded",
      text: "一二三",
      textMode: "current",
    },
    {
      kind: "tool",
      serverId: "server-b",
      name: "lookup",
      event: "called",
    },
    {
      kind: "tool",
      serverId: "server-b",
      name: "lookup",
      event: "unloaded",
    },
  ],
};

function identity(event) {
  return JSON.stringify([
    event.kind,
    event.kind === "tool" ? event.serverId : "",
    event.name,
  ]);
}

// This ledger stores each item's full current text, then delegates only the
// final per-item rounding to the shared public estimator.
function ledger(events) {
  const items = new Map();
  for (const event of events) {
    const id = identity(event);
    let item = items.get(id);
    if (!item) {
      item = { text: "", represented: new Set(), parts: new Map() };
      items.set(id, item);
    }
    if (event.text === undefined) continue;
    if (event.textMode === "current") {
      item.text = event.text;
      item.represented = new Set([event.text]);
      item.parts.clear();
    } else if (event.part !== undefined) {
      let fragments = item.parts.get(event.part);
      if (!fragments) {
        fragments = new Set();
        item.parts.set(event.part, fragments);
      }
      if (!fragments.has(event.text)) {
        item.text += event.text;
        fragments.add(event.text);
      }
    } else if (!item.represented.has(event.text)) {
      item.text += event.text;
      item.represented.add(event.text);
    }
  }
  return [...items].map(([id, item]) => ({ id, context: item.text }));
}

function interleave(order) {
  const offsets = Object.fromEntries(
    Object.keys(histories).map((key) => [key, 0]),
  );
  return order.flatMap((key) => {
    const index = offsets[key]++;
    return histories[key][index] ? [histories[key][index]] : [];
  });
}

test("shared estimate is invariant across delivery interleavings at every prefix", () => {
  const first = interleave([
    "skill",
    "toolA",
    "toolB",
    "skill",
    "toolA",
    "toolB",
    "skill",
    "toolA",
    "toolB",
    "skill",
    "skill",
    "skill",
  ]);
  const second = interleave([
    "toolB",
    "toolB",
    "toolB",
    "skill",
    "skill",
    "skill",
    "skill",
    "skill",
    "skill",
    "toolA",
    "toolA",
    "toolA",
  ]);
  assert.equal(first.length, 12);
  assert.equal(second.length, first.length);

  for (const [scheduleName, history] of [
    ["first", first],
    ["second", second],
  ]) {
    for (let end = 1; end <= history.length; end += 1) {
      const prefix = history.slice(0, end);
      const expectedItems = ledger(prefix);
      const expectedTotal = estimateItemsSize(expectedItems);
      const usage = contextUsage({ events: prefix });
      const actualTotal = usage.items.reduce(
        (sum, item) => sum + item.tokens,
        0,
      );
      assert.equal(usage.basis, "estimated", `${scheduleName} prefix ${end}`);
      assert.equal(actualTotal, expectedTotal, `${scheduleName} prefix ${end}`);
      for (const expected of expectedItems) {
        const item = usage.items.find(
          (candidate) => identity(candidate) === expected.id,
        );
        assert.ok(
          item,
          `${scheduleName} prefix ${end}: missing ${expected.id}`,
        );
        assert.equal(
          item.tokens,
          estimateItemsSize([expected]),
          `${scheduleName} prefix ${end}: ${expected.id}`,
        );
      }
    }
  }
});

test("current size and observed residency stay separate after unload without a report", () => {
  const events = [...histories.skill, ...histories.toolA, ...histories.toolB];
  const usage = contextUsage({ events });
  const state = applyUsageContext(
    startUsageContext({
      report: { totalWindow: 100_000, freeSpace: null },
      userSetting: null,
    }),
    { events },
  );
  const skill = usage.items.find((item) => item.kind === "skill");
  const bridgedSkill = state.items.find((item) => item.kind === "skill");
  assert.equal(skill.loaded, false);
  assert.equal(skill.resident, true);
  assert.equal(
    skill.tokens,
    estimateItemsSize([{ id: "guide", context: "🛰️a" }]),
  );
  assert.equal(skill.residentTokens, 1);
  assert.equal(bridgedSkill.loaded, false);
  assert.equal(bridgedSkill.resident, true);
  assert.equal(state.usageBasis, "estimated");
  assert.equal(state.usageEstimate, true);
  assert.equal(state.estimate, true);
  assert.equal(
    state.context.items.some((item) => item.id === bridgedSkill.id),
    true,
  );
});
