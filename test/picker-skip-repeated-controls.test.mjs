import test from "node:test";
import assert from "node:assert/strict";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { auditExternalFormControls } from "../packages/picker/src/picker-external-form-controls.ts";
import { checkKeyboardReadingOrder } from "../packages/picker/src/picker-keyboard-reading-order.ts";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";
import {
  PICK_ITEMS_ACTION,
  PICK_ITEMS_FORM_ID,
  REMOVED_SELECTION_NOTICE_ID,
  RETURN_TO_RESULTS_ACTION,
  RETURN_TO_RESULTS_BUTTON_ID,
  SELECTION_ACTIONS_SECTION_ID,
  SKIP_NAVIGATION_ID,
  SKIP_TO_SELECTION_ACTION,
  SKIP_TO_SELECTION_BUTTON_ID,
  applySkipRepeatedControlsAction,
  createSkipRepeatedControlsState,
  refreshSkipRepeatedControlsSearch,
  skipRepeatedControlsView,
} from "../packages/picker/src/picker-skip-repeated-controls.ts";

function makeLongMixedRows() {
  const rows = [];
  for (let i = 1; i <= 12; i += 1) {
    if (i % 4 === 0) {
      rows.push({
        id: `belt-${i}`,
        kind: "belt",
        name: `Belt bundle ${i}`,
        description: `Curated bundle number ${i}.`,
        provider: "Team",
        sources: ["local"],
        trust: "local",
        scores: [],
      });
    } else if (i % 2 === 0) {
      rows.push({
        id: `tool-${i}`,
        kind: "tool",
        name: `Tool helper ${i}`,
        description: `Runs check ${i}.`,
        provider: "Org Tools",
        sources: ["npm"],
        trust: "verified",
        scores: [{ source: "npm", label: "Health", value: "good" }],
      });
    } else {
      rows.push({
        id: `skill-${i}`,
        kind: "skill",
        name: `Skill helper ${i}`,
        description: `Guides step ${i}.`,
        provider: "Org Skills",
        sources: ["skills.sh"],
        trust: "community",
        scores: [
          { source: "skills.sh", label: "Stars", value: i * 5, max: 100 },
        ],
      });
    }
  }
  return rows;
}

const skippedRateLimited = [
  {
    source: "skillsmp",
    reason: "limit-reached",
    message: "Source rate limit reached.",
    retryAt: Date.UTC(2026, 11, 31, 20, 0, 0),
  },
];

const skippedOffline = [
  {
    source: "skills.sh",
    reason: "offline",
    message: "Source is offline.",
  },
];

function collectElements(nodes, out = []) {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    out.push(node);
    collectElements(node.children, out);
  }
  return out;
}

function findById(view, id) {
  return collectElements(view.body).find((node) => node.attrs.id === id);
}

function findCheckboxes(view) {
  return collectElements(view.body).filter(
    (node) => node.tag === "input" && node.attrs.type === "checkbox",
  );
}

function assertAccessibleAndNormalTabOrder(view) {
  assert.deepEqual(accessibilityProblems(view), []);
  assert.deepEqual(auditExternalFormControls(view), []);
  const order = checkKeyboardReadingOrder(view);
  assert.equal(order.hasPositiveTabindex, false);
  assert.equal(order.matchesDocumentOrder, true);
  const page = renderPage(view);
  assert.match(
    page,
    /<div id="announcement" aria-live="polite" aria-atomic="true"/,
  );
  return page;
}

test("long mixed result set places labelled skip action before repeated controls and preserves tab order", () => {
  const rows = makeLongMixedRows();
  const state = createSkipRepeatedControlsState({
    state: "results",
    text: "helper",
    rows,
    skipped: [],
    selectedIds: ["skill-1", "tool-6"],
  });

  const view = skipRepeatedControlsView(state);
  const html = assertAccessibleAndNormalTabOrder(view);

  const skipIndex = html.indexOf(`id="${SKIP_NAVIGATION_ID}"`);
  const resultsIndex = html.indexOf('id="search-results"');
  const selectionIndex = html.indexOf(`id="${SELECTION_ACTIONS_SECTION_ID}"`);
  assert.ok(skipIndex > -1, "skip navigation should render");
  assert.ok(resultsIndex > skipIndex, "skip navigation should precede results");
  assert.ok(
    selectionIndex > resultsIndex,
    "selection actions section should follow results",
  );

  const skipButton = findById(view, SKIP_TO_SELECTION_BUTTON_ID);
  assert.equal(skipButton.tag, "button");
  assert.equal(skipButton.attrs.type, "submit");
  assert.equal(skipButton.attrs.name, "action");
  assert.equal(skipButton.attrs.value, SKIP_TO_SELECTION_ACTION);
  assert.equal(skipButton.attrs.form, PICK_ITEMS_FORM_ID);

  // Pick form must not carry a competing hidden action input.
  const pickForm = findById(view, PICK_ITEMS_FORM_ID);
  const hiddenActions = collectElements(pickForm.children).filter(
    (node) => node.tag === "input" && node.attrs.name === "action",
  );
  assert.equal(hiddenActions.length, 0);

  const checked = findCheckboxes(view)
    .filter((node) => node.attrs.checked === true)
    .map((node) => node.attrs.value);
  assert.deepEqual(checked, ["skill-1", "tool-6"]);
  assert.match(view.announcement ?? "", /Full search results/);
  assert.match(view.announcement ?? "", /12 results/);
  assert.match(view.announcement ?? "", /2 selected results/);
});

test("skip opens compact selection review and return restores full list with checked IDs preserved without search or load", () => {
  const rows = makeLongMixedRows();
  let searchCalls = 0;
  let loadCalls = 0;
  const runAction = (state, values) => {
    const result = applySkipRepeatedControlsAction(state, values);
    if (result.ok && result.kind === "pick") loadCalls += 1;
    return result;
  };

  const initial = createSkipRepeatedControlsState({
    state: "results",
    text: "helper",
    rows,
    skipped: [],
    selectedIds: ["skill-1", "tool-6"],
  });

  const skipOutcome = runAction(initial, {
    action: [SKIP_TO_SELECTION_ACTION],
    item: ["skill-1", "tool-6", "skill-9"],
  });
  assert.equal(skipOutcome.ok, true);
  assert.equal(skipOutcome.kind, "navigate");
  assert.equal(skipOutcome.destination, "selection");
  assert.equal(searchCalls, 0);
  assert.equal(loadCalls, 0);

  const compactView = skipRepeatedControlsView(skipOutcome.state);
  assertAccessibleAndNormalTabOrder(compactView);
  assert.equal(findById(compactView, "search-results"), undefined);
  assert.ok(findById(compactView, SELECTION_ACTIONS_SECTION_ID));
  assert.ok(findById(compactView, RETURN_TO_RESULTS_BUTTON_ID));
  assert.deepEqual(
    findCheckboxes(compactView).map((node) => node.attrs.value),
    ["skill-1", "tool-6", "skill-9"],
  );
  assert.match(skipOutcome.announcement, /Selection review/);
  assert.match(
    skipOutcome.announcement,
    /3 selected results out of 12 results/,
  );

  // Uncheck tool-6 in compact review and return to full list.
  const returnOutcome = runAction(skipOutcome.state, {
    action: [RETURN_TO_RESULTS_ACTION],
    item: ["skill-1", "skill-9"],
  });
  assert.equal(returnOutcome.ok, true);
  assert.equal(returnOutcome.kind, "navigate");
  assert.equal(returnOutcome.destination, "results");
  assert.equal(searchCalls, 0);
  assert.equal(loadCalls, 0);

  const restoredView = skipRepeatedControlsView(returnOutcome.state);
  assertAccessibleAndNormalTabOrder(restoredView);
  assert.ok(findById(restoredView, "search-results"));
  assert.ok(findById(restoredView, SKIP_TO_SELECTION_BUTTON_ID));
  assert.deepEqual(
    findCheckboxes(restoredView)
      .filter((node) => node.attrs.checked === true)
      .map((node) => node.attrs.value),
    ["skill-1", "skill-9"],
  );
  assert.match(returnOutcome.announcement, /Full search results/);
  assert.match(returnOutcome.announcement, /2 selected results/);
});

test("empty results, empty search state, and loading state omit skip navigation", () => {
  const cases = [
    { state: "empty" },
    { state: "loading", text: "helper" },
    { state: "results", text: "none", rows: [], skipped: [] },
    { state: "offline", text: "none", rows: [], skipped: skippedOffline },
  ];

  for (const search of cases) {
    const state = createSkipRepeatedControlsState(search);
    const view = skipRepeatedControlsView(state);
    assertAccessibleAndNormalTabOrder(view);
    assert.equal(findById(view, SKIP_NAVIGATION_ID), undefined);
    assert.equal(findById(view, SKIP_TO_SELECTION_BUTTON_ID), undefined);
    assert.equal(findById(view, RETURN_TO_RESULTS_BUTTON_ID), undefined);
  }
});

test("belts-only results still provide skip and return navigation using standalone forms", () => {
  const rows = [
    {
      id: "belt-1",
      kind: "belt",
      name: "Starter belt",
      provider: "Team",
      sources: ["local"],
      trust: "local",
      scores: [],
    },
  ];
  const initial = createSkipRepeatedControlsState({
    state: "results",
    text: "starter",
    rows,
    skipped: [],
  });
  const view = skipRepeatedControlsView(initial);
  assertAccessibleAndNormalTabOrder(view);
  assert.ok(findById(view, SKIP_NAVIGATION_ID));
  assert.equal(
    findById(view, SKIP_TO_SELECTION_BUTTON_ID).attrs.form,
    undefined,
  );

  const nav = applySkipRepeatedControlsAction(initial, {
    action: [SKIP_TO_SELECTION_ACTION],
  });
  assert.equal(nav.ok, true);
  assert.equal(nav.destination, "selection");

  const compact = skipRepeatedControlsView(nav.state);
  assertAccessibleAndNormalTabOrder(compact);
  assert.equal(findById(compact, "search-results"), undefined);
  assert.ok(findById(compact, RETURN_TO_RESULTS_BUTTON_ID));
  assert.equal(
    findById(compact, RETURN_TO_RESULTS_BUTTON_ID).attrs.form,
    undefined,
  );
});

test("partial results state preserves skipped source info and announces partial status", () => {
  const rows = makeLongMixedRows();
  const state = createSkipRepeatedControlsState({
    state: "results",
    text: "helper",
    rows,
    skipped: skippedRateLimited,
    selectedIds: ["skill-1"],
  });

  const view = skipRepeatedControlsView(state);
  const html = assertAccessibleAndNormalTabOrder(view);
  assert.match(html, /Partial results/);
  assert.match(html, /skillsmp/);
  assert.match(view.announcement ?? "", /Partial results: 1 skipped source/);

  const skipped = applySkipRepeatedControlsAction(state, {
    action: [SKIP_TO_SELECTION_ACTION],
    item: ["skill-1"],
  });
  assert.equal(skipped.ok, true);
  assert.match(skipped.announcement, /Selection review/);
  assert.match(skipped.announcement, /Partial results: 1 skipped source/);
});

test("offline state with saved rows keeps skip navigation, selection review, and offline announcement", () => {
  const rows = makeLongMixedRows();
  const state = createSkipRepeatedControlsState({
    state: "offline",
    text: "helper",
    rows,
    skipped: skippedOffline,
    selectedIds: ["tool-2"],
  });

  const view = skipRepeatedControlsView(state);
  const html = assertAccessibleAndNormalTabOrder(view);
  assert.match(html, /Offline/);
  assert.match(view.announcement ?? "", /Offline\./);

  const nav = applySkipRepeatedControlsAction(state, {
    action: [SKIP_TO_SELECTION_ACTION],
    item: ["tool-2"],
  });
  assert.equal(nav.ok, true);
  const compact = skipRepeatedControlsView(nav.state);
  assertAccessibleAndNormalTabOrder(compact);
  assert.equal(findById(compact, "search-results"), undefined);
  assert.match(renderNodes(compact.body), /Offline/);
  assert.match(compact.announcement ?? "", /Selection review/);
  assert.match(compact.announcement ?? "", /Offline\./);
});

test("refresh removing previous selection clears removed IDs and reports them in rendered output and announcement", () => {
  const initialRows = makeLongMixedRows();
  const initial = createSkipRepeatedControlsState({
    state: "results",
    text: "helper",
    rows: initialRows,
    skipped: [],
    selectedIds: ["skill-1", "tool-6"],
  });
  const inReview = applySkipRepeatedControlsAction(initial, {
    action: [SKIP_TO_SELECTION_ACTION],
    item: ["skill-1", "tool-6"],
  });
  assert.equal(inReview.ok, true);

  // Refresh removes tool-6 and keeps only skill-1.
  const refreshedRows = initialRows.filter((row) => row.id !== "tool-6");
  const refreshed = refreshSkipRepeatedControlsSearch(inReview.state, {
    state: "results",
    text: "helper",
    rows: refreshedRows,
    skipped: [],
  });
  assert.deepEqual(refreshed.selectedIds, ["skill-1"]);
  assert.deepEqual(refreshed.removedSelectionIds, ["tool-6"]);

  const view = skipRepeatedControlsView(refreshed);
  assertAccessibleAndNormalTabOrder(view);
  assert.ok(findById(view, REMOVED_SELECTION_NOTICE_ID));
  assert.match(renderNodes(view.body), /tool-6/);
  assert.match(
    view.announcement ?? "",
    /Previous selection removed after refresh: tool-6/,
  );
  assert.deepEqual(
    findCheckboxes(view).map((node) => node.attrs.value),
    ["skill-1"],
  );

  // Refresh to empty rows resets mode to results, omits navigation, and reports removal.
  const emptied = refreshSkipRepeatedControlsSearch(refreshed, {
    state: "results",
    text: "helper",
    rows: [],
    skipped: [],
  });
  assert.equal(emptied.mode, "results");
  assert.deepEqual(emptied.selectedIds, []);
  assert.deepEqual(emptied.removedSelectionIds, ["skill-1"]);
  const emptyView = skipRepeatedControlsView(emptied);
  assertAccessibleAndNormalTabOrder(emptyView);
  assert.equal(findById(emptyView, SKIP_NAVIGATION_ID), undefined);
  assert.ok(findById(emptyView, REMOVED_SELECTION_NOTICE_ID));
  assert.match(
    emptyView.announcement ?? "",
    /Previous selection removed after refresh: skill-1/,
  );
});

test("refused actions fail without mutating state, and pick-items validates via readPicks", () => {
  const rows = makeLongMixedRows();
  const state = createSkipRepeatedControlsState({
    state: "results",
    text: "helper",
    rows,
    skipped: [],
    selectedIds: ["skill-1"],
  });
  const snapshot = structuredClone(state);

  assert.equal(applySkipRepeatedControlsAction(state, {}).ok, false);
  assert.equal(
    applySkipRepeatedControlsAction(state, { action: ["search"] }).ok,
    false,
  );
  assert.equal(
    applySkipRepeatedControlsAction(state, {
      action: [SKIP_TO_SELECTION_ACTION, PICK_ITEMS_ACTION],
    }).ok,
    false,
  );
  assert.equal(
    applySkipRepeatedControlsAction(state, {
      action: [SKIP_TO_SELECTION_ACTION],
      item: ["missing-id"],
    }).ok,
    false,
  );
  assert.equal(
    applySkipRepeatedControlsAction(state, {
      action: [PICK_ITEMS_ACTION],
      item: ["belt-4"],
    }).ok,
    false,
  );

  // Navigation refused when there are no result controls.
  const empty = createSkipRepeatedControlsState({ state: "empty" });
  assert.equal(
    applySkipRepeatedControlsAction(empty, {
      action: [SKIP_TO_SELECTION_ACTION],
    }).ok,
    false,
  );

  assert.deepEqual(state, snapshot);

  const picked = applySkipRepeatedControlsAction(state, {
    action: [PICK_ITEMS_ACTION],
    item: ["skill-1", "tool-2"],
  });
  assert.equal(picked.ok, true);
  assert.equal(picked.kind, "pick");
  assert.deepEqual(picked.ids, ["skill-1", "tool-2"]);
  assert.match(picked.announcement, /Submitting 2 selected results to load/);
});
