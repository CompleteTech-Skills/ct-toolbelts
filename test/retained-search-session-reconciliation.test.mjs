import assert from "node:assert/strict";
import test from "node:test";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { findRetained } from "../packages/picker/src/retained-items.ts";
import { composeRetainedReturnAfterFailedRestart } from "../packages/picker/src/retained-return-after-failed-restart.ts";
import { composeRetainedSearchView } from "../packages/picker/src/retained-search-badges.ts";
import {
  compareRetained,
  composeRetainedBeforeAfterView,
} from "../packages/picker/src/retained-session-before-after.ts";
import { handleNewSessionResponse } from "../packages/picker/src/retained-session-response.ts";

const skillAlpha = {
  id: 'usage:["skill","alpha"]',
  kind: "skill",
  name: "Shared guide",
  tokens: 800,
};

const skillBeta = {
  id: 'usage:["skill","beta"]',
  kind: "skill",
  name: "Shared guide",
  tokens: 500,
};

const hiddenTool = {
  id: 'usage:["tool","server","hidden"]',
  kind: "tool",
  name: "Off-page helper",
  tokens: 300,
};

const freshNamesake = {
  id: 'usage:["skill","fresh-namesake"]',
  kind: "skill",
  name: "Shared guide",
  tokens: 450,
};

const unrelatedSkill = {
  id: "result-unrelated",
  kind: "skill",
  name: "Unrelated helper",
  provider: "Example",
  sources: ["local"],
  trust: "Known",
  scores: [],
};

const searchRows = [
  {
    id: "result-alpha",
    kind: "skill",
    name: "Shared guide",
    provider: "Example A",
    sources: ["local"],
    trust: "Known",
    scores: [],
  },
  {
    id: "result-beta",
    kind: "skill",
    name: "Shared guide",
    provider: "Example B",
    sources: ["local"],
    trust: "Known",
    scores: [],
  },
  {
    id: "result-namesake",
    kind: "skill",
    name: "Shared guide",
    provider: "Fresh Example",
    sources: ["local"],
    trust: "Known",
    scores: [],
  },
  unrelatedSkill,
];

const resultToUsageIds = {
  "result-alpha": skillAlpha.id,
  "result-beta": skillBeta.id,
  "result-namesake": freshNamesake.id,
  "result-unrelated": 'usage:["skill","unrelated"]',
};

function makeSearchState(selectedIds = ["result-unrelated"]) {
  return {
    state: "results",
    text: "shared guide",
    rows: searchRows,
    skipped: [],
    selectedIds,
  };
}

function countNewSessionOffers(html) {
  return (html.match(/value="new-session"/g) ?? []).length;
}

function assertUnrelatedSelectionIntact(
  html,
  selectedIds = ["result-unrelated"],
) {
  assert.match(html, /id="selection-summary"/);
  for (const id of selectedIds) {
    assert.match(html, new RegExp(`data-selected-id="${id}"`));
  }
  assert.match(
    html,
    /id="result-item-3"[^>]*aria-describedby="result-3-details"[^>]*checked/,
  );
  assert.doesNotMatch(html, /id="result-retained-3"/);
}

test("reconciles search badges and retained explanations across cancelled restart, failed restart, reload, and fresh session with a namesake result", async () => {
  const newSessionSupported = { supported: true };
  let startCalls = 0;

  // Step 1: Initial snapshot with alpha, beta, and an off-page retained tool.
  const initialSessionItems = [
    { ...skillAlpha, loaded: false, inContext: true },
    { ...skillBeta, loaded: false, inContext: true },
    {
      ...hiddenTool,
      loaded: false,
      inContext: true,
      definitionInContext: true,
    },
  ];
  const initialRetained = findRetained(initialSessionItems);
  assert.deepEqual(
    initialRetained.map(({ id }) => id),
    [skillAlpha.id, skillBeta.id, hiddenTool.id],
  );

  const initialSearch = composeRetainedSearchView({
    searchState: makeSearchState(),
    retainedSnapshot: { staying: initialRetained },
    resultToUsageIds,
    newSession: newSessionSupported,
  });
  const initialHtml = renderNodes(initialSearch.view.body);
  assert.deepEqual(
    initialSearch.matched.map(({ resultId }) => resultId),
    ["result-alpha", "result-beta"],
  );
  assert.match(initialHtml, /id="result-retained-0"/);
  assert.match(initialHtml, /id="result-retained-1"/);
  assert.doesNotMatch(initialHtml, /id="result-retained-2"/);
  assert.match(
    initialHtml,
    /id="result-item-0"[^>]*aria-describedby="result-0-details result-retained-0"/,
  );
  assert.match(
    initialHtml,
    /id="result-item-1"[^>]*aria-describedby="result-1-details result-retained-1"/,
  );
  assert.match(initialHtml, /estimated 1300 tokens/);
  assert.doesNotMatch(initialHtml, /Off-page helper/);
  assert.equal(countNewSessionOffers(initialHtml), 1);
  assert.match(
    initialSearch.view.announcement ?? "",
    /Still in the conversation: skill Shared guide, skill Shared guide\./,
  );
  assertUnrelatedSelectionIntact(initialHtml);

  // Step 2: Cancelled restart (missing confirmation) does not invoke agent or change state.
  const cancelled = await handleNewSessionResponse(
    { action: ["new-session"], confirm: ["no"] },
    {
      readState: async () => ({
        snapshot: { sessionId: "session-1", items: initialSessionItems },
        newSession: newSessionSupported,
      }),
      startNewSession: async () => {
        startCalls += 1;
        return { status: "failed", reason: "Should not be called" };
      },
    },
  );
  assert.equal(cancelled.outcome, "missing-confirmation");
  assert.equal(cancelled.requestSent, false);
  assert.equal(startCalls, 0);

  const afterCancelRetained = findRetained(cancelled.snapshot.items);
  const cancelDiff = compareRetained(
    initialRetained,
    afterCancelRetained,
    cancelled.snapshot.items,
  );
  assert.equal(cancelDiff.unchanged, true);
  assert.deepEqual(
    cancelDiff.stayed.map(({ id }) => id),
    [skillAlpha.id, skillBeta.id, hiddenTool.id],
  );
  assert.equal(cancelDiff.departed.length, 0);

  const afterCancelSearch = composeRetainedSearchView({
    searchState: makeSearchState(),
    retainedSnapshot: { staying: afterCancelRetained },
    resultToUsageIds,
    newSession: newSessionSupported,
  });
  const afterCancelHtml = renderNodes(afterCancelSearch.view.body);
  assert.deepEqual(
    afterCancelSearch.matched.map(({ resultId }) => resultId),
    ["result-alpha", "result-beta"],
  );
  assert.equal(countNewSessionOffers(afterCancelHtml), 1);
  assert.equal(
    afterCancelSearch.view.announcement,
    initialSearch.view.announcement,
  );
  assertUnrelatedSelectionIntact(afterCancelHtml);

  // Step 3: Failed restart keeps session unchanged and agrees across return view, diff, and search.
  const failed = await handleNewSessionResponse(
    { action: ["new-session"], confirm: ["yes"] },
    {
      readState: async () => ({
        snapshot: { sessionId: "session-1", items: initialSessionItems },
        newSession: newSessionSupported,
      }),
      startNewSession: async () => {
        startCalls += 1;
        return { status: "failed", reason: "Host declined restart." };
      },
    },
  );
  assert.equal(failed.outcome, "failed");
  assert.equal(failed.requestSent, true);
  assert.equal(startCalls, 1);

  const failedReturn = composeRetainedReturnAfterFailedRestart({
    before: initialRetained,
    outcome: { started: false, reason: "Host declined restart." },
    latestSnapshot: { ok: true, items: initialSessionItems },
    newSession: newSessionSupported,
  });
  assert.equal(failedReturn.status, "refreshed");
  assert.equal(failedReturn.sessionChanged, false);
  assert.equal(failedReturn.actionOffered, true);
  assert.equal(failedReturn.diff?.unchanged, true);
  assert.match(failedReturn.announcement, /The new session did not start\./);
  assert.match(failedReturn.announcement, /Host declined restart\./);
  assert.equal(countNewSessionOffers(renderNodes(failedReturn.body)), 1);

  const afterFailDiff = compareRetained(
    afterCancelRetained,
    findRetained(failed.snapshot.items),
    failed.snapshot.items,
  );
  assert.equal(afterFailDiff.unchanged, true);

  const afterFailSearch = composeRetainedSearchView({
    searchState: makeSearchState(),
    retainedSnapshot: { staying: findRetained(failed.snapshot.items) },
    resultToUsageIds,
    newSession: newSessionSupported,
  });
  const afterFailHtml = renderNodes(afterFailSearch.view.body);
  assert.deepEqual(
    afterFailSearch.matched.map(({ resultId }) => resultId),
    ["result-alpha", "result-beta"],
  );
  assert.equal(countNewSessionOffers(afterFailHtml), 1);
  assert.match(afterFailHtml, /estimated 1300 tokens/);
  assertUnrelatedSelectionIntact(afterFailHtml);

  // Step 4: One item (alpha) is loaded again while beta and the off-page tool remain retained.
  const reloadedSnapshot = [
    { ...skillAlpha, loaded: true, inContext: true },
    { ...skillBeta, loaded: false, inContext: true },
    {
      ...hiddenTool,
      loaded: false,
      inContext: true,
      definitionInContext: true,
    },
  ];
  const reloadedRetained = findRetained(reloadedSnapshot);
  const reloadDiff = compareRetained(
    initialRetained,
    reloadedRetained,
    reloadedSnapshot,
  );
  assert.equal(reloadDiff.unchanged, false);
  assert.deepEqual(
    reloadDiff.departed.map(({ item, reason }) => [item.id, reason]),
    [[skillAlpha.id, "reloaded"]],
  );
  assert.deepEqual(
    reloadDiff.stayed.map(({ id }) => id),
    [skillBeta.id, hiddenTool.id],
  );

  const reloadComparison = composeRetainedBeforeAfterView({
    before: initialRetained,
    after: reloadedRetained,
    currentSnapshot: reloadedSnapshot,
    newSession: newSessionSupported,
  });
  assert.ok(
    reloadComparison.announcement?.includes(
      `Reloaded: skill Shared guide (${skillAlpha.id}).`,
    ),
  );

  const afterReloadSearch = composeRetainedSearchView({
    searchState: makeSearchState(),
    retainedSnapshot: { staying: reloadedRetained },
    resultToUsageIds,
    newSession: newSessionSupported,
  });
  const afterReloadHtml = renderNodes(afterReloadSearch.view.body);
  assert.deepEqual(
    afterReloadSearch.matched.map(({ resultId }) => resultId),
    ["result-beta"],
  );
  assert.doesNotMatch(afterReloadHtml, /id="result-retained-0"/);
  assert.match(
    afterReloadHtml,
    /id="result-item-0"[^>]*aria-describedby="result-0-details"/,
  );
  assert.match(afterReloadHtml, /id="result-retained-1"/);
  assert.match(
    afterReloadHtml,
    /id="result-item-1"[^>]*aria-describedby="result-1-details result-retained-1"/,
  );
  assert.doesNotMatch(afterReloadHtml, /id="result-retained-2"/);
  assert.match(afterReloadHtml, /estimated 500 tokens/);
  assert.equal(countNewSessionOffers(afterReloadHtml), 1);
  assert.match(
    afterReloadSearch.view.announcement ?? "",
    /Still in the conversation: skill Shared guide\./,
  );
  assertUnrelatedSelectionIntact(afterReloadHtml);

  // Step 5: Successful fresh session clears old retained items and contains a namesake result.
  const freshSessionItems = [
    { ...skillBeta, loaded: false, inContext: false },
    {
      ...hiddenTool,
      loaded: false,
      inContext: false,
      definitionInContext: false,
    },
    { ...freshNamesake, loaded: true, inContext: true },
  ];
  const started = await handleNewSessionResponse(
    { action: ["new-session"], confirm: ["yes"] },
    {
      readState: async () => ({
        snapshot: { sessionId: "session-1", items: reloadedSnapshot },
        newSession: newSessionSupported,
      }),
      startNewSession: async () => {
        startCalls += 1;
        return {
          status: "started",
          snapshot: { sessionId: "session-2", items: freshSessionItems },
        };
      },
    },
  );
  assert.equal(started.outcome, "started");
  assert.equal(started.requestSent, true);
  assert.equal(startCalls, 2);
  assert.equal(started.snapshot.sessionId, "session-2");

  const freshRetained = findRetained(started.snapshot.items);
  assert.deepEqual(freshRetained, []);

  const freshDiff = compareRetained(
    reloadedRetained,
    freshRetained,
    started.snapshot.items,
  );
  assert.deepEqual(
    freshDiff.departed.map(({ item, reason }) => [item.id, reason]),
    [
      [skillBeta.id, "left-context"],
      [hiddenTool.id, "left-context"],
    ],
  );
  assert.equal(freshDiff.stayed.length, 0);
  assert.equal(freshDiff.added.length, 0);

  const afterStartSearch = composeRetainedSearchView({
    searchState: makeSearchState(),
    retainedSnapshot: { staying: freshRetained },
    resultToUsageIds,
    newSession: newSessionSupported,
  });
  const afterStartHtml = renderNodes(afterStartSearch.view.body);
  assert.deepEqual(afterStartSearch.matched, []);
  assert.doesNotMatch(afterStartHtml, /result-retained-/);
  assert.doesNotMatch(afterStartHtml, /Still in the conversation/);
  assert.equal(countNewSessionOffers(afterStartHtml), 0);
  assert.doesNotMatch(
    afterStartSearch.view.announcement ?? "",
    /Still in the conversation/,
  );
  assertUnrelatedSelectionIntact(afterStartHtml);
});

test("distinguishes an item missing from search results from one removed from context, and tracks fresh namesake retained identity", () => {
  const newSessionSupported = { supported: true };
  const beforeItems = [
    {
      ...hiddenTool,
      loaded: false,
      inContext: true,
      definitionInContext: true,
    },
    { ...skillBeta, loaded: false, inContext: true },
  ];
  const beforeRetained = findRetained(beforeItems);

  // Off-page tool stays in context even though it is absent from search results.
  // skillBeta leaves context even though its row is visible in search results.
  const afterItems = [
    {
      ...hiddenTool,
      loaded: false,
      inContext: true,
      definitionInContext: true,
    },
    { ...skillBeta, loaded: false, inContext: false },
  ];
  const afterRetained = findRetained(afterItems);
  const diff = compareRetained(beforeRetained, afterRetained, afterItems);

  assert.deepEqual(
    diff.stayed.map(({ id }) => id),
    [hiddenTool.id],
  );
  assert.deepEqual(
    diff.departed.map(({ item, reason }) => [item.id, reason]),
    [[skillBeta.id, "left-context"]],
  );

  // Search results contain beta (now gone from context) and omit hiddenTool (still retained).
  const searchAfter = composeRetainedSearchView({
    searchState: makeSearchState(["result-unrelated"]),
    retainedSnapshot: { staying: afterRetained },
    resultToUsageIds,
    newSession: newSessionSupported,
  });
  const searchAfterHtml = renderNodes(searchAfter.view.body);
  assert.deepEqual(searchAfter.matched, []);
  assert.doesNotMatch(searchAfterHtml, /result-retained-/);
  assert.doesNotMatch(searchAfterHtml, /Still in the conversation/);
  assert.equal(countNewSessionOffers(searchAfterHtml), 0);
  assertUnrelatedSelectionIntact(searchAfterHtml);

  // Full before/after explanation still reports hiddenTool as already retained and beta as left context.
  const beforeAfter = composeRetainedBeforeAfterView({
    before: beforeRetained,
    after: afterRetained,
    currentSnapshot: afterItems,
    newSession: newSessionSupported,
  });
  const beforeAfterHtml = renderNodes(beforeAfter.body);
  assert.match(beforeAfterHtml, /Already retained: tool Off-page helper\./);
  assert.match(beforeAfterHtml, /Left context: skill Shared guide\./);
  assert.equal(countNewSessionOffers(beforeAfterHtml), 1);

  // If a fresh session reports a different unloaded item with the same name,
  // only that exact mapped usageId is marked in search results.
  const namesakeRetainedSnapshot = [
    { ...freshNamesake, loaded: false, inContext: true },
  ];
  const namesakeRetained = findRetained(namesakeRetainedSnapshot);
  const namesakeSearch = composeRetainedSearchView({
    searchState: makeSearchState(["result-unrelated"]),
    retainedSnapshot: { staying: namesakeRetained },
    resultToUsageIds,
    newSession: { supported: false, reason: "Restart manually in this agent." },
  });
  const namesakeHtml = renderNodes(namesakeSearch.view.body);
  assert.deepEqual(
    namesakeSearch.matched.map(({ resultId, usageId }) => [resultId, usageId]),
    [["result-namesake", freshNamesake.id]],
  );
  assert.doesNotMatch(namesakeHtml, /id="result-retained-0"/);
  assert.doesNotMatch(namesakeHtml, /id="result-retained-1"/);
  assert.match(namesakeHtml, /id="result-retained-2"/);
  assert.equal(countNewSessionOffers(namesakeHtml), 0);
  assert.match(namesakeHtml, /Restart manually in this agent\./);
  assert.match(namesakeHtml, /Start a new session in your agent\./);
  assert.match(
    namesakeSearch.view.announcement ?? "",
    /Still in the conversation: skill Shared guide\./,
  );
  assertUnrelatedSelectionIntact(namesakeHtml);
});
