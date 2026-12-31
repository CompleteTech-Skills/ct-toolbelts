import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { estimateItemSize } from "../packages/core/src/item-size.ts";
import { summarizeOtherItems } from "../packages/picker/src/other-items.ts";
import { loadedItemsWithOtherView } from "../packages/picker/src/other-usage-summary.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const snapshot = {
  loaded: [{ id: "managed-tool", kind: "tool", name: "managed", tokens: 40 }],
  staying: [],
  warning: {
    score: "4",
    level: "good",
    label: "Good",
    symbol: "✓",
    message: "The load is small.",
    note: "Estimate.",
    confirm: "none",
  },
};

function section(view) {
  const found = view.body.find((node) =>
    node.children?.some(
      (child) =>
        child.tag === "h2" && child.children[0] === "Not loaded by Tool Belts",
    ),
  );
  assert.ok(found);
  return found;
}

function loadScore() {
  return calculateLoadScore({
    items: [...snapshot.loaded, ...snapshot.staying].map(
      ({ kind, tokens }) => ({
        kind,
        tokens,
        loaded: true,
      }),
    ),
    totalContext: 10_000,
  });
}

test("other inventory totals per-item ceilings and stays outside Tool Belts load actions", () => {
  const descriptions = ["😀", "e\u0301", "", "x", "y"];
  const items = descriptions.map((description, index) => ({
    kind: index % 2 === 0 ? "tool" : "skill",
    name: `synthetic-${index}`,
    tokens: estimateItemSize(description),
  }));
  const report = { supported: true, items };
  const expectedTokens = descriptions.reduce(
    (total, description) => total + estimateItemSize(description),
    0,
  );
  const combinedEstimate = estimateItemSize(descriptions.join(""));
  assert.ok(expectedTokens > combinedEstimate);

  const beforeScore = loadScore();
  const before = loadedItemsWithOtherView(snapshot, report);
  const beforeSummary = summarizeOtherItems(items);
  assert.deepEqual(beforeSummary, {
    count: 5,
    knownTokens: expectedTokens,
    unknownSizes: 0,
  });
  const beforeHtml = renderNodes([section(before)]);
  assert.match(
    beforeHtml,
    new RegExp(`5 items: about ${expectedTokens} tokens \\(estimate\\)`),
  );
  assert.match(
    beforeHtml,
    /These use context too\. They do not change the load score/,
  );
  assert.doesNotMatch(beforeHtml, /<form\b|<button\b|<input\b|Unload /);

  const reducedItems = items.slice(1);
  const after = loadedItemsWithOtherView(snapshot, {
    supported: true,
    items: reducedItems,
  });
  const afterSummary = summarizeOtherItems(reducedItems);
  const afterHtml = renderNodes([section(after)]);
  assert.equal(afterSummary.knownTokens, expectedTokens - items[0].tokens);
  assert.match(
    afterHtml,
    new RegExp(
      `4 items: about ${afterSummary.knownTokens} tokens \\(estimate\\)`,
    ),
  );
  assert.notEqual(afterSummary.knownTokens, beforeSummary.knownTokens);
  assert.deepEqual(loadScore(), beforeScore);
  assert.doesNotMatch(afterHtml, /<form\b|<button\b|<input\b|Unload /);
});
