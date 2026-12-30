import test from "node:test";
import assert from "node:assert/strict";
import {
  chooseSuggestion,
  suggestItems,
} from "../packages/core/src/belt-item-suggestion.ts";

const item = (id, overrides = {}) => ({
  id,
  name: `${id} name`,
  description: `${id} description`,
  kind: "skill",
  tokens: 100,
  private: false,
  ...overrides,
});

const context = { totalContext: 10_000 };

test("leaves out a confident no and preserves later-load choices", async () => {
  const first = item("first");
  const second = item("second", { kind: "tool", tokens: 200 });
  const calls = [];
  const result = await suggestItems({
    job: "write docs",
    items: [first, second],
    ask: async (input) => {
      calls.push(input);
      return { needed: input.item.name === second.name, confidence: 0.9 };
    },
    mayAsk: true,
    mayAskPrivate: false,
    minConfidence: 0.8,
    context,
  });

  assert.deepEqual(calls, [
    {
      job: "write docs",
      item: { name: first.name, description: first.description },
    },
    {
      job: "write docs",
      item: { name: second.name, description: second.description },
    },
  ]);
  assert.deepEqual(result.keep, [second]);
  assert.deepEqual(result.leaveOut, [first]);
  assert.equal(result.suggestedScore.itemCount, 1);
  assert.equal(result.fullScore.itemCount, 2);
  assert.deepEqual(result.choices, ["suggested", "full", "cancel"]);
  assert.deepEqual(chooseSuggestion(result, "suggested"), {
    status: "load",
    items: [second],
    canLoadLater: [first],
  });
});

test("low confidence, errors, and malformed answers keep their items", async () => {
  const items = [item("low"), item("error"), item("malformed")];
  const result = await suggestItems({
    job: "job",
    items,
    ask: async ({ item: asked }) => {
      if (asked.name === "error name") throw new Error("offline");
      if (asked.name === "malformed name")
        return { needed: false, confidence: Infinity };
      return { needed: false, confidence: 0.7 };
    },
    mayAsk: true,
    mayAskPrivate: false,
    minConfidence: 0.8,
    context,
  });
  assert.deepEqual(result.keep, items);
  assert.deepEqual(result.leaveOut, []);
  assert.deepEqual(result.choices, ["full", "cancel"]);
});

test("model off or asking disallowed keeps everything without calling", async () => {
  const items = [item("one"), item("two")];
  let calls = 0;
  for (const options of [
    { ask: null, mayAsk: true },
    {
      ask: async () => {
        calls += 1;
        return { needed: false, confidence: 1 };
      },
      mayAsk: false,
    },
  ]) {
    const result = await suggestItems({
      job: "job",
      items,
      ...options,
      mayAskPrivate: false,
      minConfidence: 0.8,
      context,
    });
    assert.deepEqual(result.keep, items);
    assert.deepEqual(result.leaveOut, []);
    assert.deepEqual(result.choices, ["full", "cancel"]);
  }
  assert.equal(calls, 0);
});

test("private items are not sent unless separately allowed", async () => {
  const items = [item("public"), item("private", { private: true })];
  const calls = [];
  const result = await suggestItems({
    job: "job",
    items,
    ask: async (input) => {
      calls.push(input);
      return { needed: false, confidence: 1 };
    },
    mayAsk: true,
    mayAskPrivate: false,
    minConfidence: 0.8,
    context,
  });
  assert.deepEqual(calls, [
    {
      job: "job",
      item: { name: items[0].name, description: items[0].description },
    },
  ]);
  assert.deepEqual(result.keep, [items[1]]);
  assert.deepEqual(result.leaveOut, [items[0]]);
});

test("all no answers restore the full belt and always offer full", async () => {
  const items = [item("one"), item("two")];
  const result = await suggestItems({
    job: "job",
    items,
    ask: async () => ({ needed: false, confidence: 1 }),
    mayAsk: true,
    mayAskPrivate: true,
    minConfidence: 0.8,
    context,
  });
  assert.deepEqual(result.keep, items);
  assert.deepEqual(result.leaveOut, []);
  assert.equal(result.fullScore.itemCount, 2);
  assert.equal(result.suggestedScore.itemCount, 2);
  assert.deepEqual(result.choices, ["full", "cancel"]);
  assert.deepEqual(chooseSuggestion(result, "full"), {
    status: "load",
    items,
    canLoadLater: [],
  });
});

test("full and cancel are explicit; unknown answers need a choice", async () => {
  const items = [item("one"), item("two")];
  const result = await suggestItems({
    job: "job",
    items,
    ask: async ({ item: asked }) => ({
      needed: asked.name === "two name",
      confidence: 1,
    }),
    mayAsk: true,
    mayAskPrivate: true,
    minConfidence: 0.8,
    context,
  });
  assert.deepEqual(chooseSuggestion(result, "full"), {
    status: "load",
    items,
    canLoadLater: [],
  });
  assert.deepEqual(chooseSuggestion(result, "cancel"), { status: "cancelled" });
  assert.deepEqual(chooseSuggestion(result, "maybe"), {
    status: "needs-choice",
  });
});

test("invalid confidence threshold throws", async () => {
  await assert.rejects(
    suggestItems({
      job: "job",
      items: [],
      ask: null,
      mayAsk: false,
      mayAskPrivate: false,
      minConfidence: 1.1,
      context,
    }),
    RangeError,
  );
});
