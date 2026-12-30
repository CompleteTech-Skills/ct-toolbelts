import test from "node:test";
import assert from "node:assert/strict";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { estimateItemSize } from "../packages/core/src/item-size.ts";

test("reported usage, including an empty list, takes precedence", () => {
  const items = [
    { kind: "skill", name: "given", tokens: 7, loaded: true, resident: true },
  ];
  assert.deepEqual(contextUsage({ reported: items, events: [] }), {
    basis: "reported",
    items,
  });
  assert.deepEqual(
    contextUsage({
      reported: [],
      events: [
        { kind: "tool", serverId: "server", name: "x", event: "called" },
      ],
    }),
    {
      basis: "reported",
      items: [],
    },
  );
});

test("estimates each distinct shown text once per item", () => {
  const description = "skill description";
  const instructions = "complete skill instructions";
  const definition = "looked up tool fields";
  const usage = contextUsage({
    events: [
      { kind: "skill", name: "writer", event: "loaded", text: description },
      {
        kind: "skill",
        name: "writer",
        event: "instructions-read",
        text: instructions,
      },
      {
        kind: "tool",
        serverId: "server",
        name: "search",
        event: "definition-shown",
        text: definition,
      },
      {
        kind: "tool",
        serverId: "server",
        name: "search",
        event: "called",
        text: definition,
      },
      {
        kind: "skill",
        name: "writer",
        event: "instructions-read",
        text: instructions,
      },
    ],
  });
  assert.equal(usage.basis, "estimated");
  assert.deepEqual(
    usage.items.map(({ kind, name, tokens }) => ({ kind, name, tokens })),
    [
      {
        kind: "skill",
        name: "writer",
        tokens: estimateItemSize(description + instructions),
      },
      { kind: "tool", name: "search", tokens: estimateItemSize(definition) },
    ],
  );
});

test("keeps first-seen order and lists an undefined called tool at zero tokens", () => {
  const usage = contextUsage({
    events: [
      { kind: "skill", name: "first", event: "loaded" },
      { kind: "tool", serverId: "server", name: "unknown", event: "called" },
      { kind: "skill", name: "first", event: "unloaded" },
    ],
  });
  assert.deepEqual(usage.items, [
    { kind: "skill", name: "first", tokens: 0, loaded: false, resident: true },
    {
      kind: "tool",
      serverId: "server",
      name: "unknown",
      tokens: 0,
      loaded: false,
      resident: true,
    },
  ]);
});

test("unloading preserves tokens and reloading changes only loaded state", () => {
  const text = "some instructions";
  const usage = contextUsage({
    events: [
      { kind: "skill", name: "skill", event: "loaded", text },
      { kind: "skill", name: "skill", event: "unloaded" },
      { kind: "skill", name: "skill", event: "loaded", text },
    ],
  });
  assert.deepEqual(usage.items, [
    {
      kind: "skill",
      name: "skill",
      tokens: estimateItemSize(text),
      loaded: true,
      resident: true,
    },
  ]);
});

test("keeps a skill and tool with the same name separate", () => {
  const usage = contextUsage({
    events: [
      { kind: "skill", name: "same", event: "loaded", text: "skill" },
      {
        kind: "tool",
        serverId: "server",
        name: "same",
        event: "definition-shown",
        text: "tool",
      },
    ],
  });
  assert.deepEqual(
    usage.items.map(({ kind, name }) => [kind, name]),
    [
      ["skill", "same"],
      ["tool", "same"],
    ],
  );
});

test("handles prototype-like names as ordinary item names", () => {
  const usage = contextUsage({
    events: [
      { kind: "tool", serverId: "server", name: "__proto__", event: "called" },
      { kind: "skill", name: "constructor", event: "loaded" },
    ],
  });
  assert.deepEqual(
    usage.items.map(({ name }) => name),
    ["__proto__", "constructor"],
  );
});

test("rejects unknown kinds and event names", () => {
  assert.throws(
    () =>
      contextUsage({ events: [{ kind: "other", name: "x", event: "called" }] }),
    TypeError,
  );
  assert.throws(
    () =>
      contextUsage({
        events: [
          { kind: "tool", serverId: "server", name: "x", event: "shown" },
        ],
      }),
    TypeError,
  );
});

test("does not mutate the supplied events", () => {
  const events = [
    {
      kind: "tool",
      serverId: "server",
      name: "tool",
      event: "called",
      text: "call",
    },
  ];
  const snapshot = structuredClone(events);
  contextUsage({ events });
  assert.deepEqual(events, snapshot);
});

test("rounds combined fragments once and replaces expanded context", () => {
  const usage = contextUsage({
    events: [
      { kind: "skill", name: "fragments", event: "loaded", text: "a" },
      {
        kind: "skill",
        name: "fragments",
        event: "instructions-read",
        text: "b",
      },
      { kind: "skill", name: "expanded", event: "loaded", text: "abcd" },
      {
        kind: "skill",
        name: "expanded",
        event: "instructions-read",
        text: "abcdefgh",
      },
      { kind: "skill", name: "expanded", event: "loaded", text: "abcd" },
      { kind: "skill", name: "revised", event: "loaded", text: "old text" },
      {
        kind: "skill",
        name: "revised",
        event: "instructions-read",
        text: "new",
        textMode: "current",
      },
    ],
  });
  assert.deepEqual(
    usage.items.map((item) => item.tokens),
    [1, 2, 1],
  );
});

test("retained unloaded context contributes to score alongside new loads", () => {
  const usage = contextUsage({
    events: [
      { kind: "skill", name: "old", event: "loaded", text: "abcd" },
      { kind: "skill", name: "old", event: "unloaded" },
    ],
  });
  assert.equal(usage.items[0].loaded, false);
  const result = calculateLoadScore({
    items: [...usage.items, { kind: "tool", tokens: 3, loaded: true }],
    freeContext: 99,
  });
  assert.equal(result.itemCount, 2);
  assert.equal(result.tokensUsed, 4);
  assert.equal(result.contextCapacity, 100);
  assert.equal(result.display, "11");
});

test("separates identically named tools by server and load state", () => {
  const usage = contextUsage({
    events: [
      {
        kind: "tool",
        serverId: "one",
        name: "search",
        event: "loaded",
        text: "abcd",
      },
      {
        kind: "tool",
        serverId: "two",
        name: "search",
        event: "loaded",
        text: "abcdefgh",
      },
      { kind: "tool", serverId: "one", name: "search", event: "unloaded" },
    ],
  });
  assert.deepEqual(
    usage.items.map(({ serverId, name, tokens, loaded }) => [
      serverId,
      name,
      tokens,
      loaded,
    ]),
    [
      ["one", "search", 1, false],
      ["two", "search", 2, true],
    ],
  );
  const score = calculateLoadScore({ items: usage.items, totalContext: 100 });
  assert.equal(score.itemCount, 2);
  assert.equal(score.tokensUsed, 3);
  assert.throws(
    () =>
      contextUsage({
        events: [{ kind: "tool", name: "search", event: "called" }],
      }),
    TypeError,
  );
});
