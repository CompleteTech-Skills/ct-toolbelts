import assert from "node:assert/strict";
import test from "node:test";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { findRetained } from "../packages/picker/src/retained-items.ts";
import { composeRetainedBeltView } from "../packages/picker/src/retained-belt-preview.ts";
import { composeRetainedBeforeAfterView } from "../packages/picker/src/retained-session-before-after.ts";
import { composeRetainedSearchView } from "../packages/picker/src/retained-search-badges.ts";
import {
  returnToSearchResults,
  startSearchPreviewReturn,
} from "../packages/picker/src/search-preview-return.ts";

const warning = {
  score: 12,
  level: "good",
  label: "Good",
  symbol: "✓",
  message: null,
  note: null,
  confirm: "none",
};

const skillA = {
  id: 'usage:["skill","shared-a"]',
  kind: "skill",
  name: "Shared guide",
  tokens: 800,
};
const skillB = {
  id: 'usage:["skill","shared-b"]',
  kind: "skill",
  name: "Shared guide",
  tokens: 500,
};
const unseenTool = {
  id: 'usage:["tool","server","shared-tool"]',
  kind: "tool",
  name: "Shared guide",
  tokens: 350,
};

function countNewSessionOffers(html) {
  return (html.match(/value="new-session"/g) ?? []).length;
}

test("reconciles retained badges across search, belt preview, refresh, and return", () => {
  const initialSnapshot = [
    { ...skillA, loaded: false, inContext: true },
    { ...skillB, loaded: false, inContext: true },
    {
      ...unseenTool,
      loaded: false,
      inContext: true,
      definitionInContext: false,
    },
  ];
  const refreshedSnapshot = [
    { ...skillA, loaded: true, inContext: true },
    { ...skillB, loaded: false, inContext: true },
    {
      ...unseenTool,
      loaded: false,
      inContext: true,
      definitionInContext: true,
    },
  ];
  const before = findRetained(initialSnapshot);
  const after = findRetained(refreshedSnapshot);
  const searchRows = [
    {
      id: "result-skill-a",
      kind: "skill",
      name: "Shared guide",
      provider: "Example",
      sources: ["local"],
      trust: "Known",
      scores: [],
    },
    {
      id: "result-skill-b",
      kind: "skill",
      name: "Shared guide",
      provider: "Other example",
      sources: ["local"],
      trust: "Known",
      scores: [],
    },
    {
      id: "result-tool",
      kind: "tool",
      name: "Shared guide",
      provider: "Example",
      sources: ["local-tools"],
      trust: "Known",
      scores: [],
    },
  ];
  const searchSnapshot = {
    text: "shared guide",
    rows: searchRows,
    skipped: [],
    state: {
      state: "results",
      text: "shared guide",
      rows: searchRows,
      skipped: [],
    },
  };
  const resultToUsageIds = {
    "result-skill-a": skillA.id,
    "result-skill-b": skillB.id,
    "result-tool": unseenTool.id,
  };
  const newSession = { supported: true };

  const searchBefore = composeRetainedSearchView({
    searchState: searchSnapshot.state,
    retainedSnapshot: { staying: before },
    resultToUsageIds,
    newSession,
  });
  const searchBeforeHtml = renderNodes(searchBefore.view.body);
  assert.deepEqual(
    searchBefore.matched.map(({ resultId }) => resultId),
    ["result-skill-a", "result-skill-b"],
  );
  assert.match(searchBeforeHtml, /id="result-retained-0"/);
  assert.match(searchBeforeHtml, /id="result-retained-1"/);
  assert.doesNotMatch(searchBeforeHtml, /id="result-retained-2"/);
  assert.match(
    searchBeforeHtml,
    /id="result-item-0"[^>]*aria-describedby="result-0-details result-retained-0"/,
  );
  assert.match(
    searchBefore.view.announcement ?? "",
    /Still in the conversation: skill Shared guide, skill Shared guide\./,
  );
  assert.equal(countNewSessionOffers(searchBeforeHtml), 1);

  const beltInput = {
    requestId: "synthetic-belt-preview",
    name: "Shared guide belt",
    items: [
      {
        id: "belt-skill-a",
        kind: "skill",
        name: "Shared guide",
        provider: "Example",
        trust: "Known",
        tokens: 800,
      },
      {
        id: "belt-tool",
        kind: "tool",
        name: "Shared guide",
        provider: "Example",
        trust: "Known",
        tokens: 350,
      },
    ],
    warning,
  };
  const beltItemToUsageIds = {
    "belt-skill-a": skillA.id,
    "belt-tool": unseenTool.id,
  };
  const beltBefore = composeRetainedBeltView({
    beltInput,
    retainedSnapshot: { staying: before },
    beltItemToUsageIds,
    newSession,
  });
  const beltBeforeHtml = renderNodes(beltBefore.view.body);
  assert.deepEqual(
    beltBefore.matched.map(({ beltItemId }) => beltItemId),
    ["belt-skill-a"],
  );
  assert.match(beltBeforeHtml, /id="belt-retained-0"/);
  assert.doesNotMatch(beltBeforeHtml, /id="belt-retained-1"/);
  assert.match(
    beltBefore.view.announcement ?? "",
    /Still in the conversation: skill Shared guide\./,
  );
  assert.equal(countNewSessionOffers(beltBeforeHtml), 1);

  const returnedState = returnToSearchResults(
    searchSnapshot,
    startSearchPreviewReturn(searchSnapshot),
  );
  const returnedSearch = composeRetainedSearchView({
    searchState: returnedState,
    retainedSnapshot: { staying: after },
    resultToUsageIds,
    newSession,
  });
  const returnedHtml = renderNodes(returnedSearch.view.body);
  assert.deepEqual(
    returnedSearch.matched.map(({ resultId }) => resultId),
    ["result-skill-b", "result-tool"],
  );
  assert.doesNotMatch(returnedHtml, /id="result-retained-0"/);
  assert.match(
    returnedHtml,
    /id="result-item-0"[^>]*aria-describedby="result-0-details"/,
  );
  assert.match(returnedHtml, /id="result-retained-1"/);
  assert.match(returnedHtml, /id="result-retained-2"/);
  assert.match(
    returnedHtml,
    /id="result-item-1"[^>]*aria-describedby="result-1-details result-retained-1"/,
  );
  assert.match(
    returnedHtml,
    /id="result-item-2"[^>]*aria-describedby="result-2-details result-retained-2"/,
  );
  assert.match(
    returnedSearch.view.announcement ?? "",
    /Still in the conversation: skill Shared guide, tool Shared guide\./,
  );
  assert.equal(countNewSessionOffers(returnedHtml), 1);

  const beltAfter = composeRetainedBeltView({
    beltInput,
    retainedSnapshot: { staying: after },
    beltItemToUsageIds,
    newSession,
  });
  const beltAfterHtml = renderNodes(beltAfter.view.body);
  assert.deepEqual(
    beltAfter.matched.map(({ beltItemId }) => beltItemId),
    ["belt-tool"],
  );
  assert.match(beltAfterHtml, /id="belt-retained-0"/);
  assert.doesNotMatch(beltAfterHtml, /id="belt-retained-1"/);
  assert.match(
    beltAfter.view.announcement ?? "",
    /Still in the conversation: tool Shared guide\./,
  );
  assert.equal(countNewSessionOffers(beltAfterHtml), 1);

  const comparison = composeRetainedBeforeAfterView({
    before,
    after,
    currentSnapshot: refreshedSnapshot,
    newSession,
  });
  const comparisonHtml = renderNodes(comparison.body);
  assert.deepEqual(
    comparison.diff.added.map(({ id }) => id),
    [unseenTool.id],
  );
  assert.deepEqual(
    comparison.diff.stayed.map(({ id }) => id),
    [skillB.id],
  );
  assert.deepEqual(
    comparison.diff.departed.map(({ item, reason }) => [item.id, reason]),
    [[skillA.id, "reloaded"]],
  );
  assert.match(comparisonHtml, /Newly retained: tool Shared guide/);
  assert.match(comparisonHtml, /Already retained: skill Shared guide/);
  assert.match(comparisonHtml, /Reloaded: skill Shared guide/);
  assert.ok(
    comparison.announcement?.includes(
      `Newly retained: tool Shared guide (${unseenTool.id}). Already retained: skill Shared guide (${skillB.id}). Reloaded: skill Shared guide (${skillA.id}).`,
    ),
  );
  assert.equal(countNewSessionOffers(comparisonHtml), 1);
});
