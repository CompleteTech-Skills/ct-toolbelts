import test from "node:test";
import assert from "node:assert/strict";
import { suggestItems } from "../packages/core/src/belt-item-suggestion.ts";
import {
  readSuggestionChoice,
  subsetComparisonScreen,
} from "../packages/picker/src/subset-comparison-screen.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const item = (id, overrides = {}) => ({
  id,
  name: `${id} name`,
  description: `${id} description`,
  kind: "skill",
  tokens: 100,
  private: false,
  ...overrides,
});

async function makeSuggestion({ context = { totalContext: 10_000 } } = {}) {
  const items = [
    item("first"),
    item("second", { kind: "tool", tokens: 200 }),
    item("third", { tokens: 300 }),
  ];
  const result = await suggestItems({
    job: "write docs",
    items,
    ask: async ({ item: asked }) => ({
      needed: asked.name !== "first name",
      confidence: 1,
    }),
    mayAsk: true,
    mayAskPrivate: false,
    minConfidence: 0.8,
    context,
  });
  return { items, result };
}

test("shows kept and omitted items, meaningful scores, and all supported choices", async () => {
  const { result } = await makeSuggestion();
  const html = renderNodes(subsetComparisonScreen(result).body);

  assert.match(html, /Items to load/);
  assert.match(html, /tool: second name/);
  assert.match(html, /skill: third name/);
  assert.match(html, /Items left out/);
  assert.match(html, /skill: first name/);
  assert.match(html, /Suggested load score: Good \(\d+(?:\.\d+)?\)/);
  assert.match(html, /Full belt load score: Good \(\d+(?:\.\d+)?\)/);
  assert.match(html, /name="choice" value="suggested"/);
  assert.match(html, /name="choice" value="full"/);
  assert.match(html, /name="choice" value="cancel"/);
});

test("unknown scores say why the score is unavailable", async () => {
  const { result } = await makeSuggestion({ context: {} });
  const html = renderNodes(subsetComparisonScreen(result).body);

  assert.match(html, /Suggested load score: Unknown/);
  assert.match(html, /Full belt load score: Unknown/);
  assert.match(html, /context size is not known/);
});

test("full choice preserves original order and suggested choice keeps later items", async () => {
  const { items, result } = await makeSuggestion();

  assert.deepEqual(readSuggestionChoice({ choice: ["full"] }, result), {
    status: "load",
    items,
    canLoadLater: [],
  });
  assert.deepEqual(readSuggestionChoice({ choice: ["suggested"] }, result), {
    status: "load",
    items: [items[1], items[2]],
    canLoadLater: [items[0]],
  });
});

test("strong scores require confirmation for each load choice", async () => {
  const { result } = await makeSuggestion({ context: { totalContext: 500 } });
  assert.equal(result.suggestedScore.level, "strong-warning");
  assert.equal(result.fullScore.level, "strong-warning");

  const html = renderNodes(subsetComparisonScreen(result).body);
  assert.equal((html.match(/Load anyway/g) ?? []).length, 2);

  for (const choice of ["suggested", "full"]) {
    assert.deepEqual(readSuggestionChoice({ choice: [choice] }, result), {
      status: "needs-choice",
    });
    assert.equal(
      readSuggestionChoice({ choice: [choice], confirmed: ["yes"] }, result)
        .status,
      "load",
    );
    assert.deepEqual(
      readSuggestionChoice({ choice: [choice], confirmed: ["no"] }, result),
      { status: "needs-choice" },
    );
  }
});

test("cancellation is returned and unavailable or malformed choices are refused", async () => {
  const { result } = await makeSuggestion();
  assert.deepEqual(readSuggestionChoice({ choice: ["cancel"] }, result), {
    status: "cancelled",
  });
  assert.deepEqual(readSuggestionChoice({ choice: ["unavailable"] }, result), {
    status: "needs-choice",
  });
  assert.deepEqual(
    readSuggestionChoice({ choice: ["full", "cancel"] }, result),
    {
      status: "needs-choice",
    },
  );
});

test("only offers the full belt when no suggested subset is available", async () => {
  const items = [item("one"), item("two")];
  const result = await suggestItems({
    job: "job",
    items,
    ask: async () => ({ needed: true, confidence: 1 }),
    mayAsk: true,
    mayAskPrivate: false,
    minConfidence: 0.8,
    context: { totalContext: 10_000 },
  });
  const html = renderNodes(subsetComparisonScreen(result).body);

  assert.deepEqual(result.choices, ["full", "cancel"]);
  assert.doesNotMatch(html, /value="suggested"/);
  assert.match(html, /value="full"/);
  assert.deepEqual(readSuggestionChoice({ choice: ["suggested"] }, result), {
    status: "needs-choice",
  });
  assert.deepEqual(readSuggestionChoice({ choice: ["full"] }, result), {
    status: "load",
    items,
    canLoadLater: [],
  });
});
