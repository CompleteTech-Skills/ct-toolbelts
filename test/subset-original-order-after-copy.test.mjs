import assert from "node:assert/strict";
import test from "node:test";
import {
  chooseSuggestion,
  suggestItems,
} from "../packages/core/src/belt-item-suggestion.ts";

const makeItem = (id, overrides = {}) => ({
  id,
  name: `${id} name`,
  description: `${id} description`,
  kind: "skill",
  tokens: 100,
  private: false,
  ...overrides,
});

const context = { totalContext: 10_000 };

const copyWays = [
  ["direct", (value) => value],
  ["structuredClone", (value) => structuredClone(value)],
  ["JSON round trip", (value) => JSON.parse(JSON.stringify(value))],
];

test("alternating omissions preserve original mixed order across direct, structuredClone, and JSON copies", async () => {
  const items = [
    makeItem("s1", { kind: "skill", tokens: 100 }),
    makeItem("t1", { kind: "tool", tokens: 200 }),
    makeItem("s2", { kind: "skill", tokens: 150 }),
    makeItem("t2", { kind: "tool", tokens: 250 }),
    makeItem("s3", { kind: "skill", tokens: 175 }),
  ];
  const omitNames = new Set(["s1 name", "s2 name", "s3 name"]);

  const suggestion = await suggestItems({
    job: "audit release notes",
    items,
    ask: async ({ item }) => ({
      needed: !omitNames.has(item.name),
      confidence: 0.95,
    }),
    mayAsk: true,
    mayAskPrivate: false,
    minConfidence: 0.8,
    context,
  });

  assert.deepEqual(suggestion.keep, [items[1], items[3]]);
  assert.deepEqual(suggestion.leaveOut, [items[0], items[2], items[4]]);
  assert.deepEqual(suggestion.choices, ["suggested", "full", "cancel"]);
  assert.deepEqual(suggestion.originalOrder, ["s1", "t1", "s2", "t2", "s3"]);

  for (const [label, copy] of copyWays) {
    await t_case(
      label,
      copy(suggestion),
      items,
      [items[1], items[3]],
      [items[0], items[2], items[4]],
    );
  }
});

async function t_case(label, copied, expectedFull, expectedKeep, expectedOut) {
  assert.deepEqual(
    chooseSuggestion(copied, "full"),
    {
      status: "load",
      items: expectedFull,
      canLoadLater: [],
    },
    `${label}: full choice must restore original interleaved order`,
  );
  assert.deepEqual(
    chooseSuggestion(copied, "suggested"),
    {
      status: "load",
      items: expectedKeep,
      canLoadLater: expectedOut,
    },
    `${label}: suggested choice must keep omitted items for later selection`,
  );
  assert.deepEqual(
    chooseSuggestion(copied, "cancel"),
    { status: "cancelled" },
    `${label}: cancel choice must cancel`,
  );
}

test("repeated names with distinct identities keep their original slots after copy", async () => {
  const items = [
    makeItem("tool-a", {
      name: "search",
      description: "first search tool",
      kind: "tool",
      tokens: 110,
    }),
    makeItem("skill-b", {
      name: "search",
      description: "second search skill",
      kind: "skill",
      tokens: 220,
    }),
    makeItem("tool-c", {
      name: "search",
      description: "third search tool",
      kind: "tool",
      tokens: 330,
    }),
    makeItem("skill-d", {
      name: "search",
      description: "fourth search skill",
      kind: "skill",
      tokens: 440,
    }),
  ];
  const omitDescriptions = new Set(["first search tool", "third search tool"]);

  const suggestion = await suggestItems({
    job: "find references",
    items,
    ask: async ({ item }) => ({
      needed: !omitDescriptions.has(item.description),
      confidence: 0.9,
    }),
    mayAsk: true,
    mayAskPrivate: false,
    minConfidence: 0.8,
    context,
  });

  assert.deepEqual(suggestion.originalOrder, [
    "tool-a",
    "skill-b",
    "tool-c",
    "skill-d",
  ]);
  for (const [label, copy] of copyWays) {
    const copied = copy(suggestion);
    const full = chooseSuggestion(copied, "full");
    assert.equal(full.status, "load", `${label}: expected load`);
    assert.deepEqual(full.items, items, `${label}: full order mismatch`);
    assert.deepEqual(full.canLoadLater, [], `${label}: unexpected later items`);

    const suggested = chooseSuggestion(copied, "suggested");
    assert.equal(suggested.status, "load", `${label}: expected load`);
    assert.deepEqual(suggested.items, [items[1], items[3]]);
    assert.deepEqual(suggested.canLoadLater, [items[0], items[2]]);
  }
});

test("malformed originalOrder refuses full load without scrambling while cancel still works", async () => {
  const items = [
    makeItem("a", { kind: "skill" }),
    makeItem("b", { kind: "tool" }),
    makeItem("c", { kind: "skill" }),
  ];

  const base = await suggestItems({
    job: "check order",
    items,
    ask: async ({ item }) => ({
      needed: item.name !== "b name",
      confidence: 0.95,
    }),
    mayAsk: true,
    mayAskPrivate: false,
    minConfidence: 0.8,
    context,
  });

  const malformedValues = [
    ["undefined", undefined],
    ["null", null],
    ["string", "a,b,c"],
    ["number", 42],
    ["object", { 0: "a", 1: "b", 2: "c" }],
    ["non-string entry", ["a", 2, "c"]],
    ["too short", ["a", "b"]],
    ["too long", ["a", "b", "c", "d"]],
    ["duplicate id", ["a", "a", "c"]],
    ["unknown id", ["a", "x", "c"]],
  ];

  for (const [label, badOrder] of malformedValues) {
    const copied = structuredClone({ ...base, originalOrder: badOrder });
    assert.ok(Object.hasOwn(copied, "originalOrder"));

    assert.deepEqual(
      chooseSuggestion(copied, "full"),
      { status: "needs-choice" },
      `${label}: malformed originalOrder must refuse full load`,
    );
    assert.deepEqual(
      chooseSuggestion(copied, "cancel"),
      { status: "cancelled" },
      `${label}: cancel must still succeed`,
    );
    assert.deepEqual(
      chooseSuggestion(copied, "suggested"),
      {
        status: "load",
        items: [items[0], items[2]],
        canLoadLater: [items[1]],
      },
      `${label}: suggested choice still exposes omitted items`,
    );
  }
});

test("duplicate identities across keep and leaveOut refuse reconstruction on copied suggestions", async () => {
  const first = makeItem("dup", { name: "first", kind: "skill" });
  const second = makeItem("dup", { name: "second", kind: "tool" });
  const suggestion = await suggestItems({
    job: "duplicate ids",
    items: [first, second],
    ask: async ({ item }) => ({
      needed: item.name === "second",
      confidence: 0.95,
    }),
    mayAsk: true,
    mayAskPrivate: false,
    minConfidence: 0.8,
    context,
  });

  // Direct suggestion still uses the WeakMap snapshot.
  assert.deepEqual(chooseSuggestion(suggestion, "full"), {
    status: "load",
    items: [first, second],
    canLoadLater: [],
  });

  // Copied suggestion cannot disambiguate duplicate ids, so full refuses.
  const copied = JSON.parse(JSON.stringify(suggestion));
  assert.deepEqual(chooseSuggestion(copied, "full"), {
    status: "needs-choice",
  });
  assert.deepEqual(chooseSuggestion(copied, "cancel"), {
    status: "cancelled",
  });
});

test("legacy plain suggestion without originalOrder stays compatible", async () => {
  const items = [
    makeItem("first", { kind: "skill" }),
    makeItem("second", { kind: "tool" }),
    makeItem("third", { kind: "skill" }),
  ];

  const base = await suggestItems({
    job: "legacy caller",
    items,
    ask: async ({ item }) => ({
      needed: item.name !== "second name",
      confidence: 0.95,
    }),
    mayAsk: true,
    mayAskPrivate: false,
    minConfidence: 0.8,
    context,
  });

  const legacy = JSON.parse(JSON.stringify(base));
  delete legacy.originalOrder;

  assert.deepEqual(chooseSuggestion(legacy, "full"), {
    status: "load",
    items: [items[0], items[2], items[1]],
    canLoadLater: [],
  });
  assert.deepEqual(chooseSuggestion(legacy, "suggested"), {
    status: "load",
    items: [items[0], items[2]],
    canLoadLater: [items[1]],
  });
  assert.deepEqual(chooseSuggestion(legacy, "cancel"), {
    status: "cancelled",
  });
});

test("mutating returned originalOrder on a direct suggestion does not affect cached full choice", async () => {
  const items = [
    makeItem("one", { kind: "skill" }),
    makeItem("two", { kind: "tool" }),
    makeItem("three", { kind: "skill" }),
  ];
  const suggestion = await suggestItems({
    job: "tamper check",
    items,
    ask: async ({ item }) => ({
      needed: item.name !== "two name",
      confidence: 0.95,
    }),
    mayAsk: true,
    mayAskPrivate: false,
    minConfidence: 0.8,
    context,
  });

  suggestion.originalOrder[0] = "corrupted";
  assert.deepEqual(chooseSuggestion(suggestion, "full"), {
    status: "load",
    items,
    canLoadLater: [],
  });
});
