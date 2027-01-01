import assert from "node:assert/strict";
import test from "node:test";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";
import { estimateItemSize } from "../packages/core/src/item-size.ts";

test("replays duplicate and distinct parts across contractions and unloads", () => {
  const events = [
    {
      kind: "skill",
      name: "guide",
      event: "loaded",
      text: "S0",
      textMode: "current",
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      part: "one",
      text: "SAME",
      textMode: "additional",
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      part: "two",
      text: "SAME",
      textMode: "additional",
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: "SAME-skill",
      textMode: "current",
      resident: true,
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      part: "one",
      text: "SAME",
      textMode: "additional",
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      part: "fresh",
      text: "NEW",
      textMode: "additional",
    },

    {
      kind: "tool",
      serverId: "server-a",
      name: "lookup",
      event: "loaded",
      text: "A0",
      textMode: "current",
    },
    {
      kind: "tool",
      serverId: "server-a",
      name: "lookup",
      event: "definition-shown",
      part: "one",
      text: "TWIN",
      textMode: "additional",
    },
    {
      kind: "tool",
      serverId: "server-a",
      name: "lookup",
      event: "definition-shown",
      part: "two",
      text: "TWIN",
      textMode: "additional",
    },
    {
      kind: "tool",
      serverId: "server-a",
      name: "lookup",
      event: "definition-shown",
      text: "shortA",
      textMode: "current",
      resident: true,
    },
    {
      kind: "tool",
      serverId: "server-a",
      name: "lookup",
      event: "definition-shown",
      part: "one",
      text: "TWIN",
      textMode: "additional",
    },
    {
      kind: "tool",
      serverId: "server-a",
      name: "lookup",
      event: "definition-shown",
      part: "one",
      text: "TWIN",
      textMode: "additional",
    },
    {
      kind: "tool",
      serverId: "server-a",
      name: "lookup",
      event: "definition-shown",
      part: "fresh",
      text: "A-NEW",
      textMode: "additional",
    },

    {
      kind: "tool",
      serverId: "server-b",
      name: "lookup",
      event: "loaded",
      text: "B0",
      textMode: "current",
    },
    {
      kind: "tool",
      serverId: "server-b",
      name: "lookup",
      event: "definition-shown",
      part: "keep",
      text: "KEEP",
      textMode: "additional",
    },
    {
      kind: "tool",
      serverId: "server-b",
      name: "lookup",
      event: "definition-shown",
      part: "drop",
      text: "DROP",
      textMode: "additional",
    },
    {
      kind: "tool",
      serverId: "server-b",
      name: "lookup",
      event: "definition-shown",
      text: "BKEEP",
      textMode: "current",
      resident: true,
    },
    {
      kind: "tool",
      serverId: "server-b",
      name: "lookup",
      event: "definition-shown",
      part: "keep",
      text: "KEEP",
      textMode: "additional",
    },
    {
      kind: "tool",
      serverId: "server-b",
      name: "lookup",
      event: "definition-shown",
      part: "fresh",
      text: "B-NEW",
      textMode: "additional",
    },

    { kind: "skill", name: "guide", event: "unloaded" },
    { kind: "tool", serverId: "server-a", name: "lookup", event: "unloaded" },
    { kind: "tool", serverId: "server-b", name: "lookup", event: "unloaded" },
  ];

  // Each row is an independently written expected context after that event.
  // Equal strings in two named parts intentionally remain indistinguishable.
  const expected = [
    ["skill", "", "guide", "S0", "replaced"],
    ["skill", "", "guide", "S0SAME", "added"],
    ["skill", "", "guide", "S0SAMESAME", "added"],
    ["skill", "", "guide", "SAME-skill", "replaced"],
    ["skill", "", "guide", "SAME-skill", "repeated"],
    ["skill", "", "guide", "SAME-skillNEW", "added"],
    ["tool", "server-a", "lookup", "A0", "replaced"],
    ["tool", "server-a", "lookup", "A0TWIN", "added"],
    ["tool", "server-a", "lookup", "A0TWINTWIN", "added"],
    ["tool", "server-a", "lookup", "shortA", "replaced"],
    ["tool", "server-a", "lookup", "shortATWIN", "added"],
    ["tool", "server-a", "lookup", "shortATWIN", "repeated"],
    ["tool", "server-a", "lookup", "shortATWINA-NEW", "added"],
    ["tool", "server-b", "lookup", "B0", "replaced"],
    ["tool", "server-b", "lookup", "B0KEEP", "added"],
    ["tool", "server-b", "lookup", "B0KEEPDROP", "added"],
    ["tool", "server-b", "lookup", "BKEEP", "replaced"],
    ["tool", "server-b", "lookup", "BKEEP", "repeated"],
    ["tool", "server-b", "lookup", "BKEEPB-NEW", "added"],
    ["skill", "", "guide", "SAME-skillNEW", "none"],
    ["tool", "server-a", "lookup", "shortATWINA-NEW", "none"],
    ["tool", "server-b", "lookup", "BKEEPB-NEW", "none"],
  ];

  const usage = contextUsage({ events, trace: true });
  assert.equal(usage.basis, "estimated");
  const priorText = new Map();
  const expectedTrace = expected.map(
    ([kind, serverId, name, text, contentEffect], position) => {
      const key = `${kind}:${serverId}:${name}`;
      const beforeTokens = estimateItemSize(priorText.get(key) ?? "");
      const afterTokens = estimateItemSize(text);
      priorText.set(key, text);
      return {
        kind,
        ...(kind === "tool" ? { serverId } : {}),
        position,
        name,
        event: events[position].event,
        beforeTokens,
        afterTokens,
        tokenDelta: afterTokens - beforeTokens,
        contentEffect,
      };
    },
  );
  assert.deepEqual(usage.eventTrace, expectedTrace);

  assert.deepEqual(usage.items, [
    {
      kind: "skill",
      name: "guide",
      tokens: estimateItemSize("SAME-skillNEW"),
      loaded: false,
      resident: true,
      residentTokens: estimateItemSize("SAME-skill"),
      inContext: true,
    },
    {
      kind: "tool",
      serverId: "server-a",
      name: "lookup",
      tokens: estimateItemSize("shortATWINA-NEW"),
      loaded: false,
      resident: true,
      residentTokens: estimateItemSize("shortA"),
      inContext: true,
      definitionInContext: true,
    },
    {
      kind: "tool",
      serverId: "server-b",
      name: "lookup",
      tokens: estimateItemSize("BKEEPB-NEW"),
      loaded: false,
      resident: true,
      residentTokens: estimateItemSize("BKEEP"),
      inContext: true,
      definitionInContext: true,
    },
  ]);
});
