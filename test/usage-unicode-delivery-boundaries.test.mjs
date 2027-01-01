import test from "node:test";
import assert from "node:assert/strict";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";
import { estimateItemsSize } from "../packages/core/src/item-size.ts";

function itemId(item) {
  return item.kind === "tool"
    ? `tool:${item.serverId}:${item.name}`
    : `skill:${item.name}`;
}

function expectedItems(textById) {
  return Object.entries(textById).map(([id, context]) => ({ id, context }));
}

test("Unicode part delivery, replacement, replay, and unload use current per-item text", () => {
  const high = "\uD83E";
  const low = "\uDDED";
  const combining = "e\u0301";
  const repeated = "猫";
  const replacement = "🧭";
  const later = "a\u0308z";
  const alphaDefinition = "🧪ab";
  const betaDefinition = "e\u0301xy";

  assert.equal(Array.from(high + low).length, 1);
  assert.equal(Array.from(combining).length, 2);
  assert.notEqual((high + low).length, Array.from(high + low).length);

  const events = [
    {
      kind: "skill",
      name: "unicode-notes",
      event: "loaded",
      text: high,
      textMode: "additional",
      part: "instructions/head",
    },
    {
      kind: "skill",
      name: "unicode-notes",
      event: "instructions-read",
      text: low,
      textMode: "additional",
      part: "instructions/tail",
    },
    {
      kind: "skill",
      name: "unicode-notes",
      event: "instructions-read",
      text: combining,
      textMode: "additional",
      part: "references/accent.md",
    },
    {
      kind: "skill",
      name: "unicode-notes",
      event: "instructions-read",
      text: repeated,
      textMode: "additional",
      part: "references/one.md",
    },
    {
      kind: "skill",
      name: "unicode-notes",
      event: "instructions-read",
      text: repeated,
      textMode: "additional",
      part: "references/two.md",
    },
    {
      kind: "skill",
      name: "unicode-notes",
      event: "instructions-read",
      text: replacement,
      textMode: "current",
    },
    {
      kind: "skill",
      name: "unicode-notes",
      event: "instructions-read",
      text: later,
      textMode: "additional",
      part: "references/later.md",
    },
    {
      kind: "skill",
      name: "unicode-notes",
      event: "instructions-read",
      text: repeated,
      textMode: "additional",
      part: "references/one.md",
    },
    {
      kind: "tool",
      serverId: "alpha",
      name: "lookup",
      event: "loaded",
      codeMode: true,
    },
    {
      kind: "tool",
      serverId: "beta",
      name: "lookup",
      event: "loaded",
      codeMode: true,
    },
    {
      kind: "tool",
      serverId: "alpha",
      name: "lookup",
      event: "definition-shown",
      text: alphaDefinition,
      textMode: "additional",
      part: "definition/first",
      codeMode: true,
    },
    {
      kind: "tool",
      serverId: "beta",
      name: "lookup",
      event: "definition-shown",
      text: betaDefinition,
      textMode: "additional",
      part: "definition/main",
      codeMode: true,
    },
    { kind: "tool", serverId: "alpha", name: "lookup", event: "unloaded" },
    {
      kind: "tool",
      serverId: "beta",
      name: "lookup",
      event: "definition-shown",
      text: "🛰️",
      textMode: "additional",
      part: "definition/extra",
      codeMode: true,
    },
    { kind: "tool", serverId: "beta", name: "lookup", event: "unloaded" },
  ];

  // Each stage's complete text is reconstructed here from the intended
  // current strings, independently of the fragment identity ledger.
  const snapshots = [
    { "skill:unicode-notes": high },
    { "skill:unicode-notes": high + low },
    { "skill:unicode-notes": high + low + combining },
    { "skill:unicode-notes": high + low + combining + repeated },
    { "skill:unicode-notes": high + low + combining + repeated + repeated },
    { "skill:unicode-notes": replacement },
    { "skill:unicode-notes": replacement + later },
    { "skill:unicode-notes": replacement + later + repeated },
    {
      "skill:unicode-notes": replacement + later + repeated,
      "tool:alpha:lookup": "",
    },
    {
      "skill:unicode-notes": replacement + later + repeated,
      "tool:alpha:lookup": "",
      "tool:beta:lookup": "",
    },
    {
      "skill:unicode-notes": replacement + later + repeated,
      "tool:alpha:lookup": alphaDefinition,
      "tool:beta:lookup": "",
    },
    {
      "skill:unicode-notes": replacement + later + repeated,
      "tool:alpha:lookup": alphaDefinition,
      "tool:beta:lookup": betaDefinition,
    },
    {
      "skill:unicode-notes": replacement + later + repeated,
      "tool:alpha:lookup": alphaDefinition,
      "tool:beta:lookup": betaDefinition,
    },
    {
      "skill:unicode-notes": replacement + later + repeated,
      "tool:alpha:lookup": alphaDefinition,
      "tool:beta:lookup": betaDefinition + "🛰️",
    },
    {
      "skill:unicode-notes": replacement + later + repeated,
      "tool:alpha:lookup": alphaDefinition,
      "tool:beta:lookup": betaDefinition + "🛰️",
    },
  ];

  for (let index = 0; index < events.length; index += 1) {
    const usage = contextUsage({ events: events.slice(0, index + 1) });
    const expected = expectedItems(snapshots[index]);
    const estimate = estimateItemsSize(expected);
    const actualById = new Map(usage.items.map((item) => [itemId(item), item]));

    assert.equal(usage.basis, "estimated", `stage ${index + 1}`);
    assert.equal(usage.items.length, expected.length, `stage ${index + 1}`);
    assert.equal(
      usage.items.reduce((sum, item) => sum + item.tokens, 0),
      estimate,
      `stage ${index + 1}: total estimate`,
    );
    for (const item of expected) {
      assert.equal(
        actualById.get(item.id)?.tokens,
        estimateItemsSize([item]),
        `stage ${index + 1}: ${item.id} estimate`,
      );
    }
  }

  const afterReplacement = contextUsage({ events: events.slice(0, 6) });
  assert.equal(
    afterReplacement.items[0].tokens,
    estimateItemsSize([{ id: "skill:unicode-notes", context: replacement }]),
  );
  const afterDiscardedPartReplay = contextUsage({ events: events.slice(0, 8) });
  assert.equal(
    afterDiscardedPartReplay.items[0].tokens,
    estimateItemsSize([
      { id: "skill:unicode-notes", context: replacement + later + repeated },
    ]),
  );
  assert.equal(afterDiscardedPartReplay.items[0].loaded, true);
  const afterUnload = contextUsage({ events });
  assert.equal(
    afterUnload.items.find((item) => item.serverId === "alpha").loaded,
    false,
  );
  assert.equal(
    afterUnload.items.find((item) => item.serverId === "beta").loaded,
    false,
  );
});
