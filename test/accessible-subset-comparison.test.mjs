import test from "node:test";
import assert from "node:assert/strict";
import { suggestItems } from "../packages/core/src/belt-item-suggestion.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  readSuggestionChoice,
  subsetComparisonScreen,
} from "../packages/picker/src/subset-comparison-screen.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const makeItem = (id, description, tokens) => ({
  id,
  name: "Shared name",
  description,
  kind: "skill",
  tokens,
  private: false,
});

async function makeSuggestion({ items, context = { totalContext: 10_000 } }) {
  return suggestItems({
    job: "write documentation",
    items,
    ask: async ({ item }) => ({
      needed: item.description !== "Leave this one out",
      confidence: 1,
    }),
    mayAsk: true,
    mayAskPrivate: false,
    minConfidence: 0.8,
    context,
  });
}

function formsIn(view) {
  return view.body.filter(
    (node) => typeof node !== "string" && node.tag === "form",
  );
}

test("comparison choices read in order with scores, item details, and accessible choice groups", async () => {
  const items = [
    makeItem("keep", "Keep this one", 100),
    makeItem("omit", "Leave this one out", 5_000),
  ];
  const suggestion = await makeSuggestion({ items });
  const view = subsetComparisonScreen(suggestion);
  const html = renderNodes(view.body);
  const forms = formsIn(view);

  assert.deepEqual(accessibilityProblems(view), []);
  assert.match(html, /Suggested load score: Good/);
  assert.match(html, /Full belt load score: Strong warning/);
  assert.match(html, /Shared name.*Keep this one/s);
  assert.match(html, /Shared name.*Leave this one out/s);
  assert.match(view.announcement, /Suggested load score: Good \(3\)/);
  assert.match(view.announcement, /Full belt load score: Strong warning/);
  assert.match(view.announcement, /may not perform as well/);
  assert.equal(forms.length, 3);
  assert.match(renderNodes([forms[0]]), /<legend>Suggested choice/);
  assert.match(renderNodes([forms[0]]), /Keep this one/);
  assert.match(renderNodes([forms[0]]), /Leave this one out/);
  assert.match(renderNodes([forms[1]]), /<legend>Full belt choice/);
  assert.match(renderNodes([forms[1]]), /Leave this one out/);

  assert.deepEqual(
    readSuggestionChoice({ choice: ["suggested"] }, suggestion),
    {
      status: "load",
      items: [items[0]],
      canLoadLater: [items[1]],
    },
  );
  assert.deepEqual(readSuggestionChoice({ choice: ["full"] }, suggestion), {
    status: "needs-choice",
  });
  assert.deepEqual(
    readSuggestionChoice({ choice: ["full"], confirmed: ["yes"] }, suggestion),
    {
      status: "load",
      items,
      canLoadLater: [],
    },
  );
  assert.deepEqual(readSuggestionChoice({ choice: ["cancel"] }, suggestion), {
    status: "cancelled",
  });
});

test("unknown scores and full-only choices are understandable and selectable", async () => {
  const items = [makeItem("first", "First detail", 100)];
  const unknown = await makeSuggestion({ items, context: {} });
  const unknownView = subsetComparisonScreen(unknown);
  const unknownHtml = renderNodes(unknownView.body);

  assert.deepEqual(accessibilityProblems(unknownView), []);
  assert.match(unknownHtml, /Suggested load score: Unknown \(unavailable\)/);
  assert.match(unknownHtml, /Full belt load score: Unknown \(unavailable\)/);
  assert.match(unknownView.announcement, /Suggested load score: Unknown/);
  assert.match(unknownView.announcement, /Full belt load score: Unknown/);
  assert.match(unknownView.announcement, /context size is not known/);

  const fullOnly = await makeSuggestion({ items });
  const fullView = subsetComparisonScreen(fullOnly);
  const fullForms = formsIn(fullView);
  assert.deepEqual(fullOnly.choices, ["full", "cancel"]);
  assert.deepEqual(accessibilityProblems(fullView), []);
  assert.equal(fullForms.length, 2);
  assert.match(renderNodes([fullForms[0]]), /<legend>Full belt choice/);
  assert.doesNotMatch(renderNodes(fullView.body), /Load suggested items/);
  assert.deepEqual(readSuggestionChoice({ choice: ["full"] }, fullOnly), {
    status: "load",
    items,
    canLoadLater: [],
  });
  assert.deepEqual(readSuggestionChoice({ choice: ["cancel"] }, fullOnly), {
    status: "cancelled",
  });
});
