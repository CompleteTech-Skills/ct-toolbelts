import assert from "node:assert/strict";
import test from "node:test";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";
import { estimateItemSize } from "../packages/core/src/item-size.ts";

function key(event) {
  return event.kind === "tool"
    ? `tool:${event.serverId}:${event.name}`
    : `skill:${event.name}`;
}

function usageItem(usage, expectedKey) {
  const item = usage.items.find((candidate) =>
    candidate.kind === "tool"
      ? `tool:${candidate.serverId}:${candidate.name}` === expectedKey
      : `skill:${candidate.name}` === expectedKey,
  );
  assert.ok(item, `missing ${expectedKey}`);
  return item;
}

function codePoints(text) {
  return [...text].length;
}

function checkHistory(events, expectedText, expectedDefinitions) {
  for (let length = 1; length <= events.length; length += 1) {
    const prefix = events.slice(0, length);
    const usage = contextUsage({ events: prefix, trace: true });
    const previous = contextUsage({ events: prefix.slice(0, -1) });
    const latest = prefix.at(-1);
    const trace = usage.eventTrace.at(-1);

    assert.equal(usage.basis, "estimated", `prefix ${length} basis`);
    for (const [expectedKey, text] of expectedText[length - 1]) {
      const item = usageItem(usage, expectedKey);
      assert.equal(
        item.tokens,
        estimateItemSize(text),
        `${expectedKey} size after prefix ${length} (${codePoints(text)} code points)`,
      );
      assert.equal(
        item.inContext,
        text.length > 0,
        `${expectedKey} visibility after prefix ${length}`,
      );
      if (item.kind === "tool") {
        assert.equal(
          item.definitionInContext,
          expectedDefinitions[length - 1].get(expectedKey),
          `${expectedKey} definition visibility after prefix ${length}`,
        );
      }
    }

    const latestKey = key(latest);
    const before = previous.items.find((item) =>
      item.kind === "tool"
        ? `tool:${item.serverId}:${item.name}` === latestKey
        : `skill:${item.name}` === latestKey,
    );
    const after = usageItem(usage, latestKey);
    assert.equal(trace.position, length - 1);
    assert.equal(trace.beforeTokens, before?.tokens ?? 0);
    assert.equal(trace.afterTokens, after.tokens);
    assert.equal(trace.tokenDelta, after.tokens - (before?.tokens ?? 0));
    assert.equal(trace.kind, latest.kind);
    assert.equal(trace.name, latest.name);
    if (latest.kind === "tool") assert.equal(trace.serverId, latest.serverId);
  }
}

test("tool definitions switch between visible, retained, lookup-only, empty, and fresh delivery", () => {
  const name = "lookup";
  const skillKey = "skill:lookup-guide";
  const toolA = `tool:server-a:${name}`;
  const toolB = `tool:server-b:${name}`;
  const first = "A normal schema.";
  const retained = "A retained schema.";
  const fresh = "A fresh schema arrives.";
  const second = "B normal schema, distinct.";
  const expandedSkill = "Guide: check identifiers before lookup.";
  const events = [
    { kind: "tool", serverId: "server-a", name, event: "loaded", text: first },
    {
      kind: "tool",
      serverId: "server-a",
      name,
      event: "unloaded",
      text: retained,
      textMode: "current",
    },
    {
      kind: "tool",
      serverId: "server-a",
      name,
      event: "loaded",
      codeMode: true,
    },
    { kind: "tool", serverId: "server-a", name, event: "called" },
    { kind: "tool", serverId: "server-a", name, event: "called" },
    { kind: "skill", name: "lookup-guide", event: "loaded", text: "Guide." },
    {
      kind: "skill",
      name: "lookup-guide",
      event: "instructions-read",
      text: expandedSkill,
      textMode: "current",
    },
    {
      kind: "tool",
      serverId: "server-a",
      name,
      event: "definition-shown",
      text: "",
      textMode: "current",
    },
    { kind: "tool", serverId: "server-a", name, event: "called" },
    {
      kind: "tool",
      serverId: "server-a",
      name,
      event: "loaded",
      text: fresh,
      codeMode: false,
    },
  ];

  const expectedText = [
    new Map([[toolA, first]]),
    new Map([[toolA, retained]]),
    new Map([[toolA, retained]]),
    new Map([[toolA, retained]]),
    new Map([[toolA, retained]]),
    new Map([
      [toolA, retained],
      [skillKey, "Guide."],
    ]),
    new Map([
      [toolA, retained],
      [skillKey, expandedSkill],
    ]),
    new Map([
      [toolA, ""],
      [skillKey, expandedSkill],
    ]),
    new Map([
      [toolA, ""],
      [skillKey, expandedSkill],
    ]),
    new Map([
      [toolA, fresh],
      [skillKey, expandedSkill],
    ]),
  ];
  const expectedDefinitions = [
    new Map([[toolA, true]]),
    new Map([[toolA, true]]),
    new Map([[toolA, true]]),
    new Map([[toolA, true]]),
    new Map([[toolA, true]]),
    new Map([[toolA, true]]),
    new Map([[toolA, true]]),
    new Map([[toolA, false]]),
    new Map([[toolA, false]]),
    new Map([[toolA, true]]),
  ];
  checkHistory(events, expectedText, expectedDefinitions);

  const reverseEvents = [
    { kind: "tool", serverId: "server-b", name, event: "loaded", text: second },
    {
      kind: "tool",
      serverId: "server-b",
      name,
      event: "unloaded",
      text: "B retained instead.",
      textMode: "current",
    },
    {
      kind: "tool",
      serverId: "server-b",
      name,
      event: "loaded",
      codeMode: true,
    },
    { kind: "tool", serverId: "server-b", name, event: "called" },
    {
      kind: "tool",
      serverId: "server-b",
      name,
      event: "definition-shown",
      text: "",
      textMode: "current",
    },
    {
      kind: "tool",
      serverId: "server-b",
      name,
      event: "loaded",
      text: "B fresh definition.",
      codeMode: false,
    },
  ];
  const reverseExpectedText = [
    new Map([[toolB, second]]),
    new Map([[toolB, "B retained instead."]]),
    new Map([[toolB, "B retained instead."]]),
    new Map([[toolB, "B retained instead."]]),
    new Map([[toolB, ""]]),
    new Map([[toolB, "B fresh definition."]]),
  ];
  const reverseExpectedDefinitions = [
    new Map([[toolB, true]]),
    new Map([[toolB, true]]),
    new Map([[toolB, true]]),
    new Map([[toolB, true]]),
    new Map([[toolB, false]]),
    new Map([[toolB, true]]),
  ];
  checkHistory(reverseEvents, reverseExpectedText, reverseExpectedDefinitions);

  const separated = contextUsage({
    events: [...events.slice(0, 1), ...reverseEvents.slice(0, 1)],
  });
  assert.equal(usageItem(separated, toolA).tokens, estimateItemSize(first));
  assert.equal(usageItem(separated, toolB).tokens, estimateItemSize(second));
});
