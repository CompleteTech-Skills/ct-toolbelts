import test from "node:test";
import assert from "node:assert/strict";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { composeRetainedSearchView } from "../packages/picker/src/retained-search-badges.ts";

function row(id, name) {
  return {
    id,
    kind: "skill",
    name,
    provider: "example",
    sources: ["skills.sh"],
    trust: "Trust not known",
    scores: [],
  };
}

function countOccurrences(text, needle) {
  return text.split(needle).length - 1;
}

test("retained aliases stay deduplicated across result page navigation", () => {
  const firstAlias = row("listing-first", "Shared helper");
  const secondAlias = row("listing-second", "Shared helper");
  const unrelated = row("listing-unrelated", "Unrelated helper");
  const retained = {
    id: '["skill","Shared helper"]',
    kind: "skill",
    name: "Shared helper",
    tokens: 720,
  };
  const retainedSnapshot = { staying: [retained] };
  const resultToUsageIds = new Map([
    [firstAlias.id, retained.id],
    [secondAlias.id, retained.id],
  ]);
  const newSession = { supported: true };

  const compose = (rows, snapshot = retainedSnapshot) =>
    composeRetainedSearchView({
      searchState: {
        state: "results",
        text: "helper",
        rows,
        skipped: [],
      },
      retainedSnapshot: snapshot,
      resultToUsageIds,
      newSession,
    });

  const bothAliases = compose([firstAlias, secondAlias]);
  const bothAliasesHtml = renderNodes(bothAliases.view.body);
  assert.deepEqual(
    bothAliases.matched.map(({ resultId, usageId }) => ({ resultId, usageId })),
    [
      { resultId: firstAlias.id, usageId: retained.id },
      { resultId: secondAlias.id, usageId: retained.id },
    ],
  );
  assert.equal(bothAliases.retainedItems.length, 1);
  assert.equal(
    countOccurrences(bothAliasesHtml, "about 720 tokens (estimate)"),
    1,
  );
  assert.equal(countOccurrences(bothAliasesHtml, 'value="new-session"'), 1);
  assert.match(bothAliasesHtml, /id="result-retained-0"/);
  assert.match(bothAliasesHtml, /id="result-retained-1"/);

  // Moving forward replaces the visible page, while the retained snapshot and
  // explicit identity mappings remain stable for the rest of the search.
  const unrelatedPage = compose([unrelated]);
  const unrelatedHtml = renderNodes(unrelatedPage.view.body);
  assert.deepEqual(unrelatedPage.matched, []);
  assert.equal(unrelatedPage.retainedItems.length, 1);
  assert.match(unrelatedHtml, /listing-unrelated/);
  assert.doesNotMatch(unrelatedHtml, /result-retained-/);
  assert.equal(
    countOccurrences(unrelatedHtml, "about 720 tokens (estimate)"),
    1,
  );
  assert.equal(countOccurrences(unrelatedHtml, 'value="new-session"'), 1);
  assert.match(unrelatedHtml, /Still in the conversation/);

  // Returning to the result set after one alias disappeared still marks the
  // remaining listing and represents the shared usage identity only once.
  const backPage = compose([secondAlias]);
  const backHtml = renderNodes(backPage.view.body);
  assert.deepEqual(
    backPage.matched.map(({ resultId }) => resultId),
    [secondAlias.id],
  );
  assert.equal(backPage.retainedItems.length, 1);
  assert.match(backHtml, /id="result-retained-0"/);
  assert.equal(countOccurrences(backHtml, 'value="new-session"'), 1);

  const cleared = compose([secondAlias], { staying: [] });
  const clearedHtml = renderNodes(cleared.view.body);
  assert.deepEqual(cleared.matched, []);
  assert.deepEqual(cleared.retainedItems, []);
  assert.doesNotMatch(clearedHtml, /result-retained-/);
  assert.equal(countOccurrences(clearedHtml, 'value="new-session"'), 0);
  assert.doesNotMatch(clearedHtml, /Still in the conversation/);
});
