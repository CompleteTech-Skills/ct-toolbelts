import test from "node:test";
import assert from "node:assert/strict";
import { searchView } from "../packages/picker/src/search-view.ts";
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

test("only pages with a retained match show the summary and one new-session offer", () => {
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
  assert.deepEqual(bothAliases.retainedItems, [retained]);
  assert.match(
    bothAliases.view.announcement,
    /Still in the conversation: skill Shared helper\./,
  );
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
  assert.deepEqual(unrelatedPage.retainedItems, []);
  assert.equal(unrelatedPage.view.announcement, "1 result, 0 skipped sources.");
  assert.match(unrelatedHtml, /listing-unrelated/);
  assert.doesNotMatch(unrelatedHtml, /result-retained-/);
  assert.doesNotMatch(unrelatedHtml, /about 720 tokens \(estimate\)/);
  assert.equal(countOccurrences(unrelatedHtml, 'value="new-session"'), 0);
  assert.doesNotMatch(unrelatedHtml, /Still in the conversation/);

  // Returning to the result set after one alias disappeared still marks the
  // remaining listing and represents the shared usage identity only once.
  const backPage = compose([secondAlias]);
  const backHtml = renderNodes(backPage.view.body);
  assert.deepEqual(
    backPage.matched.map(({ resultId }) => resultId),
    [secondAlias.id],
  );
  assert.deepEqual(backPage.retainedItems, [retained]);
  assert.match(
    backPage.view.announcement,
    /Still in the conversation: skill Shared helper\./,
  );
  assert.equal(countOccurrences(backHtml, "about 720 tokens (estimate)"), 1);
  assert.match(backHtml, /id="result-retained-0"/);
  assert.equal(countOccurrences(backHtml, 'value="new-session"'), 1);

  const cleared = compose([secondAlias], { staying: [] });
  const clearedHtml = renderNodes(cleared.view.body);
  assert.deepEqual(cleared.matched, []);
  assert.deepEqual(cleared.retainedItems, []);
  assert.equal(cleared.view.announcement, "1 result, 0 skipped sources.");
  assert.doesNotMatch(clearedHtml, /result-retained-/);
  assert.equal(countOccurrences(clearedHtml, 'value="new-session"'), 0);
  assert.doesNotMatch(clearedHtml, /Still in the conversation/);
});

test("matched pages describe only the retained identities that matched", () => {
  const skill = row("listing-skill", "Shared name");
  const retainedSkill = {
    id: '["skill","Shared name"]',
    kind: "skill",
    name: "Shared name",
    tokens: 720,
  };
  const retainedTool = {
    id: '["tool","shared-server","Shared name"]',
    kind: "tool",
    name: "Shared name",
    tokens: 240,
  };
  const composed = composeRetainedSearchView({
    searchState: {
      state: "results",
      text: "shared",
      rows: [skill],
      skipped: [],
    },
    retainedSnapshot: { staying: [retainedSkill, retainedTool] },
    resultToUsageIds: new Map([[skill.id, retainedSkill.id]]),
    newSession: { supported: true },
  });

  assert.deepEqual(
    composed.matched.map(({ usageId }) => usageId),
    [retainedSkill.id],
  );
  assert.deepEqual(composed.retainedItems, [retainedSkill]);
  assert.match(composed.view.announcement ?? "", /skill Shared name/);
  assert.doesNotMatch(composed.view.announcement ?? "", /tool Shared name/);
  const html = renderNodes(composed.view.body);
  assert.equal(countOccurrences(html, 'value="new-session"'), 1);
  assert.match(html, /about 720 tokens/);
  assert.doesNotMatch(html, /about 240 tokens/);
});

test("an offline page without a matching kind omits retained guidance and announcements", () => {
  const skill = row("listing-skill", "Shared name");
  const tool = {
    id: '["tool","shared-server","Shared name"]',
    kind: "tool",
    name: skill.name,
    tokens: 240,
  };
  const searchState = {
    state: "offline",
    text: "shared",
    rows: [skill],
    skipped: [{ source: "skills.sh", reason: "offline", message: "Offline" }],
    selectedIds: [skill.id],
  };
  const composed = composeRetainedSearchView({
    searchState,
    retainedSnapshot: { staying: [tool] },
    resultToUsageIds: { [skill.id]: tool.id },
    newSession: { supported: false, reason: "Start a session manually." },
  });

  assert.deepEqual(composed.matched, []);
  assert.deepEqual(composed.retainedItems, []);
  assert.deepEqual(composed.view, searchView(searchState));
});
