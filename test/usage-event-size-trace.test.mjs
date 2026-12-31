import assert from "node:assert/strict";
import test from "node:test";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";

test("traces each event against ordinary prefix replay without exposing text", () => {
  const events = [
    {
      kind: "skill",
      name: "guide",
      event: "loaded",
      text: "a",
      textMode: "current",
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: "x",
      textMode: "additional",
      part: "a.md",
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: "abcd",
      textMode: "additional",
      part: "b.md",
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: "abcd",
      textMode: "additional",
      part: "b.md",
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: "",
      textMode: "current",
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: "",
      textMode: "additional",
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: "\ud83d",
      textMode: "additional",
      part: "unicode-a",
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: "\ude00",
      textMode: "additional",
      part: "unicode-b",
    },
    {
      kind: "skill",
      name: "guide",
      event: "instructions-read",
      text: "😀",
      textMode: "additional",
      part: "unicode-c",
    },
    {
      kind: "tool",
      serverId: "one",
      name: "lookup",
      event: "definition-shown",
      text: "same",
      textMode: "current",
    },
    {
      kind: "tool",
      serverId: "two",
      name: "lookup",
      event: "definition-shown",
      text: "same",
      textMode: "current",
    },
  ];

  const result = contextUsage({ events, trace: true });
  assert.equal(result.basis, "estimated");
  assert.equal(result.eventTrace.length, events.length);

  for (let position = 0; position < events.length; position += 1) {
    const row = result.eventTrace[position];
    const previous = contextUsage({ events: events.slice(0, position) });
    const prefix = contextUsage({ events: events.slice(0, position + 1) });
    const event = events[position];
    const item = prefix.items.find(
      (candidate) =>
        candidate.kind === event.kind &&
        candidate.name === event.name &&
        (candidate.kind !== "tool" || candidate.serverId === event.serverId),
    );
    assert.equal(row.position, position);
    const previousItem = previous.items.find(
      (candidate) =>
        candidate.kind === event.kind &&
        candidate.name === event.name &&
        (candidate.kind !== "tool" || candidate.serverId === event.serverId),
    );
    assert.equal(row.beforeTokens, previousItem?.tokens ?? 0);
    assert.equal(row.afterTokens, item.tokens);
    assert.equal(row.tokenDelta, row.afterTokens - row.beforeTokens);
    assert.equal(JSON.stringify(row).includes("abcd"), false);
  }

  assert.equal(result.eventTrace[1].contentEffect, "added");
  assert.equal(result.eventTrace[1].tokenDelta, 0);
  assert.equal(result.eventTrace[2].contentEffect, "added");
  assert.equal(result.eventTrace[3].contentEffect, "repeated");
  assert.equal(result.eventTrace[4].contentEffect, "replaced");
  assert.equal(result.eventTrace[4].afterTokens, 0);
  assert.equal(result.eventTrace[5].contentEffect, "repeated");
  assert.equal(result.eventTrace[6].contentEffect, "added");
  assert.equal(result.eventTrace[7].contentEffect, "added");
  assert.equal(result.eventTrace[7].tokenDelta, 0);
  assert.equal(result.eventTrace[8].tokenDelta, 0);
  assert.deepEqual(
    result.eventTrace.slice(-2).map((row) => row.tokenDelta),
    [1, 1],
  );
  assert.deepEqual(
    result.eventTrace.slice(-2).map((row) => row.serverId),
    ["one", "two"],
  );
});

test("trace is absent by default and reported usage remains reported", () => {
  const events = [
    { kind: "skill", name: "guide", event: "loaded", text: "text" },
  ];
  assert.equal("eventTrace" in contextUsage({ events }), false);
  const reported = contextUsage({ events, reported: [], trace: true });
  assert.equal(reported.basis, "reported");
  assert.deepEqual(reported.items, []);
  assert.deepEqual(reported.eventTrace, []);
});
