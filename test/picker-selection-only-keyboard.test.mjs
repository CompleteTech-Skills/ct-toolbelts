import test from "node:test";
import assert from "node:assert/strict";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { auditExternalFormControls } from "../packages/picker/src/picker-external-form-controls.ts";
import { findKeyboardActionAmbiguities } from "../packages/picker/src/picker-keyboard-action-equivalence.ts";
import { checkKeyboardReadingOrder } from "../packages/picker/src/picker-keyboard-reading-order.ts";
import { searchWithProgress } from "../packages/picker/src/search-progress-selection.ts";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";
import {
  PICK_ITEMS_ACTION,
  PICK_ITEMS_FORM_ID,
  REVIEW_SELECTED_ACTION,
  SHOW_ALL_RESULTS_ACTION,
  applySelectionReviewAction,
  createSelectionReviewState,
  selectionOnlyKeyboardView,
} from "../packages/picker/src/picker-selection-only-keyboard.ts";

const skillAlpha = {
  id: "skill-alpha",
  kind: "skill",
  name: "Lint helper",
  description: "Checks formatting rules.",
  provider: "Org One",
  sources: ["skills.sh"],
  trust: "verified",
  scores: [{ source: "skills.sh", label: "Stars", value: 42, max: 100 }],
};

const skillBetaSameName = {
  id: "skill-beta",
  kind: "skill",
  name: "Lint helper",
  description: "Checks TypeScript lint rules.",
  provider: "Org Two",
  sources: ["github"],
  trust: "community",
  scores: [{ source: "github", label: "Quality", value: 8, max: 10 }],
};

const skillGammaSameNameAndProvider = {
  id: "skill-gamma",
  kind: "skill",
  name: "Lint helper",
  provider: "Org One",
  sources: ["local"],
  trust: "local",
  scores: [],
};

const toolFormatter = {
  id: "tool-formatter",
  kind: "tool",
  name: "JSON formatter",
  provider: null,
  sources: ["npm"],
  trust: "unknown",
  scores: [{ source: "npm", label: "Health", value: "good" }],
};

const beltStarter = {
  id: "belt-starter",
  kind: "belt",
  name: "Frontend basics",
  description: "Starter set of skills and tools.",
  provider: "Team",
  sources: ["local"],
  trust: "local",
  scores: [],
};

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

function textOf(nodes) {
  return nodes
    .map((node) => (typeof node === "string" ? node : textOf(node.children)))
    .join("")
    .trim();
}

function findButton(view, id) {
  return collectElements(view.body).find(
    (node) => node.tag === "button" && node.attrs.id === id,
  );
}

function findCheckboxes(view) {
  return collectElements(view.body).filter(
    (node) => node.tag === "input" && node.attrs.type === "checkbox",
  );
}

test("all mode places review-selected native button before long results list and distinguishes it from load submit", () => {
  const search = {
    state: "results",
    text: "lint",
    rows: [skillAlpha, toolFormatter, beltStarter],
    skipped: skippedRateLimited,
    selectedIds: [skillAlpha.id, toolFormatter.id],
  };
  const state = createSelectionReviewState(search);
  const view = selectionOnlyKeyboardView(state);
  const html = renderNodes(view.body);

  assert.deepEqual(accessibilityProblems(view), []);

  const reviewPos = html.indexOf('id="review-selected-submit"');
  const resultsPos = html.indexOf('id="search-results"');
  assert.ok(reviewPos >= 0, "review button should be rendered");
  assert.ok(resultsPos > reviewPos, "review button must precede results list");

  const reviewBtn = findButton(view, "review-selected-submit");
  assert.equal(reviewBtn.attrs.type, "submit");
  assert.equal(reviewBtn.attrs.name, "action");
  assert.equal(reviewBtn.attrs.value, REVIEW_SELECTED_ACTION);
  assert.equal(reviewBtn.attrs.form, PICK_ITEMS_FORM_ID);
  assert.equal(textOf(reviewBtn.children), "Review selected results");

  const loadBtn = findButton(view, "pick-items-submit");
  assert.equal(loadBtn.attrs.type, "submit");
  assert.equal(loadBtn.attrs.name, "action");
  assert.equal(loadBtn.attrs.value, PICK_ITEMS_ACTION);
  assert.equal(textOf(loadBtn.children), "Choose selected");

  assert.match(html, /Partial results/);
  assert.match(html, /skillsmp: Rate limit reached/);
  assert.match(html, /2026-12-31T20:00:00\.000Z/);
  assert.match(view.announcement ?? "", /Showing all 3 results\./);
  assert.match(
    view.announcement ?? "",
    /When this view opened, 2 results were checked\./,
  );
  assert.match(view.announcement ?? "", /1 skipped source\./);
});

test("review labels stay accurate between checkbox edits and submission", () => {
  const state = createSelectionReviewState({
    state: "results",
    text: "lint",
    rows: [skillAlpha],
    skipped: [],
  });
  const view = selectionOnlyKeyboardView(state);
  const review = findButton(view, "review-selected-submit");
  assert.equal(textOf(review.children), "Review selected results");
  const initialPage = renderPage(view);
  assert.match(
    initialPage,
    /aria-live="polite"[^>]*>[^<]*When this view opened, 0 results were checked\./,
  );
  assert.doesNotMatch(initialPage, /currently checked|remains? checked/);
  assert.match(initialPage, /Selection when this view opened/);

  const [checkbox] = findCheckboxes(view);
  assert.equal(checkbox.attrs.checked, undefined);
  const entered = applySelectionReviewAction(state, {
    action: [review.attrs.value],
    item: [checkbox.attrs.value],
  });
  assert.match(
    entered.announcement,
    /When this view opened, 1 result was checked/,
  );
  const selected = selectionOnlyKeyboardView(entered.state);
  const selectedPage = renderPage(selected);
  assert.match(
    selectedPage,
    /aria-live="polite"[^>]*>[^<]*When this view opened, 1 result was checked\./,
  );
  assert.match(selectedPage, /Selection when this view opened/);
  assert.doesNotMatch(
    selectedPage,
    /Showing 1 checked result|remains? checked/,
  );
  const returned = applySelectionReviewAction(entered.state, {
    action: [SHOW_ALL_RESULTS_ACTION],
    item: [checkbox.attrs.value],
  });
  const all = selectionOnlyKeyboardView(returned.state);
  assert.doesNotMatch(renderPage(all), /remains? checked/);
  assert.match(all.announcement, /When this view opened, 1 result was checked/);
});

test("keyboard review flow enters checked-only view, preserves edits on return, and announces remaining count", () => {
  const search = {
    state: "results",
    text: "lint",
    rows: [skillAlpha, toolFormatter, beltStarter],
    skipped: skippedRateLimited,
    selectedIds: [skillAlpha.id, toolFormatter.id],
  };
  const initial = createSelectionReviewState(search);

  const entered = applySelectionReviewAction(initial, {
    action: [REVIEW_SELECTED_ACTION],
    item: [skillAlpha.id, toolFormatter.id],
  });
  assert.equal(entered.ok, true);
  assert.equal(entered.kind, "review");
  assert.equal(entered.state.mode, "selected");
  assert.deepEqual(entered.state.selectedIds, [
    skillAlpha.id,
    toolFormatter.id,
  ]);
  assert.match(entered.announcement, /Reviewing 2 results\./);
  assert.match(
    entered.announcement,
    /When this view opened, 2 results were checked\./,
  );
  assert.match(entered.announcement, /1 skipped source\./);

  const reviewView = selectionOnlyKeyboardView(entered.state);
  assert.deepEqual(accessibilityProblems(reviewView), []);
  const reviewCheckboxes = findCheckboxes(reviewView);
  assert.equal(reviewCheckboxes.length, 2);
  assert.deepEqual(
    reviewCheckboxes.map((cb) => cb.attrs.value),
    [skillAlpha.id, toolFormatter.id],
  );
  assert.ok(reviewCheckboxes.every((cb) => cb.attrs.checked === true));

  const returnBtn = findButton(reviewView, "show-all-results-submit");
  assert.equal(returnBtn.attrs.type, "submit");
  assert.equal(returnBtn.attrs.name, "action");
  assert.equal(returnBtn.attrs.value, SHOW_ALL_RESULTS_ACTION);
  assert.equal(returnBtn.attrs.form, PICK_ITEMS_FORM_ID);
  assert.equal(textOf(returnBtn.children), "Return to all results");

  const reviewHtml = renderNodes(reviewView.body);
  assert.match(reviewHtml, /skillsmp: Rate limit reached/);
  assert.doesNotMatch(reviewHtml, /Frontend basics/);

  // User unchecks toolFormatter and returns to all results.
  const returned = applySelectionReviewAction(entered.state, {
    action: [SHOW_ALL_RESULTS_ACTION],
    item: [skillAlpha.id],
  });
  assert.equal(returned.ok, true);
  assert.equal(returned.kind, "review");
  assert.equal(returned.state.mode, "all");
  assert.deepEqual(returned.state.selectedIds, [skillAlpha.id]);
  assert.match(returned.announcement, /Showing all 3 results\./);
  assert.match(
    returned.announcement,
    /When this view opened, 1 result was checked\./,
  );

  const allView = selectionOnlyKeyboardView(returned.state);
  assert.deepEqual(accessibilityProblems(allView), []);
  const allCheckboxes = findCheckboxes(allView);
  assert.equal(allCheckboxes.length, 2);
  assert.equal(allCheckboxes[0].attrs.value, skillAlpha.id);
  assert.equal(allCheckboxes[0].attrs.checked, true);
  assert.equal(allCheckboxes[1].attrs.value, toolFormatter.id);
  assert.equal(allCheckboxes[1].attrs.checked, undefined);
});

test("clearing the final selection restores all current rows and announces zero remaining", () => {
  const search = {
    state: "results",
    text: "lint",
    rows: [skillAlpha, toolFormatter],
    skipped: [],
    selectedIds: [skillAlpha.id],
  };
  const inReview = createSelectionReviewState(search, "selected", [
    skillAlpha.id,
  ]);

  const clearedByReturn = applySelectionReviewAction(inReview, {
    action: [SHOW_ALL_RESULTS_ACTION],
  });
  assert.equal(clearedByReturn.ok, true);
  assert.equal(clearedByReturn.kind, "review");
  assert.equal(clearedByReturn.state.mode, "all");
  assert.deepEqual(clearedByReturn.state.selectedIds, []);
  assert.match(clearedByReturn.announcement, /Showing all 2 results\./);
  assert.match(
    clearedByReturn.announcement,
    /When this view opened, 0 results were checked\./,
  );

  const clearedView = selectionOnlyKeyboardView(clearedByReturn.state);
  assert.deepEqual(accessibilityProblems(clearedView), []);
  assert.match(
    renderPage(clearedView),
    /aria-live="polite"[^>]*>[^<]*When this view opened, 0 results were checked\./,
  );
  assert.equal(findCheckboxes(clearedView).length, 2);
  assert.ok(findCheckboxes(clearedView).every((cb) => !cb.attrs.checked));

  const clearedByReview = applySelectionReviewAction(inReview, {
    action: [REVIEW_SELECTED_ACTION],
  });
  assert.equal(clearedByReview.ok, true);
  assert.equal(clearedByReview.kind, "review");
  assert.equal(clearedByReview.state.mode, "all");
  assert.deepEqual(clearedByReview.state.selectedIds, []);
  assert.match(
    clearedByReview.announcement,
    /When this view opened, 0 results were checked\./,
  );

  const emptySelectedView = selectionOnlyKeyboardView(
    createSelectionReviewState(search, "selected", []),
  );
  assert.deepEqual(accessibilityProblems(emptySelectedView), []);
  assert.match(
    renderNodes(emptySelectedView.body),
    /No selected results are currently checked\./,
  );
  assert.ok(findButton(emptySelectedView, "show-all-results-submit"));
});

for (const search of [
  { state: "results", rows: [beltStarter], skipped: [] },
  { state: "offline", rows: [], skipped: skippedOffline },
  {
    state: "results",
    rows: [toolFormatter],
    skipped: [],
    beltNotice: "No matching belts.",
  },
]) {
  test(`return works without visible checkboxes for ${search.rows[0]?.kind ?? "empty offline"} results`, () => {
    const state = createSelectionReviewState(
      { ...search, text: "lint", selectedIds: [skillAlpha.id] },
      "selected",
    );
    const view = selectionOnlyKeyboardView(state);
    const button = findButton(view, "show-all-results-submit");
    assert.equal(button.attrs.form, PICK_ITEMS_FORM_ID);
    assert.deepEqual(auditExternalFormControls(view), []);
    assert.deepEqual(findCheckboxes(view), []);
    assert.doesNotMatch(
      textOf(view.body),
      /Choose from the available individual/,
    );
    assert.equal(findButton(view, "pick-items-submit"), undefined);

    const returned = applySelectionReviewAction(state, {
      action: [button.attrs.value],
    });
    assert.equal(returned.state.mode, "all");
    const all = selectionOnlyKeyboardView(returned.state);
    assert.deepEqual(auditExternalFormControls(all), []);
    assert.deepEqual(accessibilityProblems(all), []);
    if (search.rows.length)
      assert.ok(textOf(all.body).includes(search.rows[0].name));
    else assert.match(textOf(all.body), /No saved results/);
  });
}

test("same-name belt buttons identify the belt their form submits", () => {
  const local = { ...beltStarter, id: "saved", provider: "Local" };
  const view = selectionOnlyKeyboardView(
    createSelectionReviewState({
      state: "results",
      text: "frontend",
      rows: [local, beltStarter],
      skipped: [],
    }),
  );
  const beltForms = collectElements(view.body).filter(
    (node) =>
      node.tag === "form" &&
      node.children.some(
        (child) =>
          child.attrs?.name === "action" && child.attrs.value === "view-belt",
      ),
  );
  assert.deepEqual(
    beltForms.map(({ children }) => [
      textOf(children.find((node) => node.tag === "button").children),
      children.find((node) => node.attrs?.name === "belt").attrs.value,
    ]),
    [
      ["View belt: Frontend basics (Local)", local.id],
      ["View belt: Frontend basics (Team)", beltStarter.id],
    ],
  );
});

test("belt buttons distinguish a provider that matches another provider plus ID", () => {
  const belt = { ...beltStarter, name: "Lint" };
  const view = selectionOnlyKeyboardView(
    createSelectionReviewState({
      state: "results",
      text: "lint",
      rows: [
        { ...belt, id: "East" },
        { ...belt, id: "West" },
        { ...belt, id: "other", provider: "Team, East" },
      ],
      skipped: [],
    }),
  );
  assert.deepEqual(findKeyboardActionAmbiguities(view), []);
  assert.deepEqual(
    checkKeyboardReadingOrder(view)
      .keyboardOrder.filter(({ id }) => id?.startsWith("view-belt-"))
      .map(({ label }) => label),
    [
      "View belt: Lint (Team, East) (result 1)",
      "View belt: Lint (Team, West)",
      "View belt: Lint (Team, East) (result 3)",
    ],
  );
});

function checkboxLabels(view) {
  return checkKeyboardReadingOrder(view)
    .keyboardOrder.filter(({ id }) => id?.startsWith("result-item-"))
    .map(({ label }) => label);
}

test("canonically equivalent providers keep distinct checkbox labels and original IDs in review", () => {
  const tool = { ...toolFormatter, name: "lint" };
  const rows = [
    { ...tool, id: "east", provider: "Café" },
    { ...tool, id: "west-Cafe\u0301", provider: "Cafe\u0301" },
  ];
  const state = createSelectionReviewState({
    state: "results",
    text: "lint",
    rows,
    skipped: [],
  });
  const labels = checkboxLabels(selectionOnlyKeyboardView(state));
  assert.deepEqual(
    labels.map((label) => label.normalize("NFC")),
    ["Select lint (Café) (result 1)", "Select lint (Café) (result 2)"],
  );

  for (const selection of [[0, 1], [0], [1]]) {
    const ids = selection.map((index) => rows[index].id);
    const review = applySelectionReviewAction(state, {
      action: [REVIEW_SELECTED_ACTION],
      item: ids,
    });
    assert.equal(review.state.mode, "selected");
    const view = selectionOnlyKeyboardView(review.state);
    assert.deepEqual(
      checkboxLabels(view),
      selection.map((index) => labels[index]),
    );
    const pick = applySelectionReviewAction(review.state, {
      action: [PICK_ITEMS_ACTION],
      item: findCheckboxes(view).map((box) => box.attrs.value),
    });
    assert.deepEqual(pick.ids, ids);
  }
});

test("offline literal names cannot reuse canonically equivalent numbered labels", () => {
  const state = createSelectionReviewState({
    state: "offline",
    text: "café",
    rows: [
      { ...skillAlpha, id: "a", name: "Cafe\u0301" },
      { ...skillAlpha, id: "b", name: "Cafe\u0301 " },
      { ...skillAlpha, id: "c", name: "Café (result 1)" },
    ],
    skipped: [],
  });
  const labels = checkboxLabels(selectionOnlyKeyboardView(state));
  assert.equal(new Set(labels.map((label) => label.normalize("NFC"))).size, 3);
});

test("checkbox labels keep original result numbers after whitespace collapses and review filters rows", () => {
  const tool = { ...toolFormatter, name: "Lint" };
  const search = {
    state: "results",
    text: "lint",
    rows: [
      beltStarter,
      { ...tool, id: "a", provider: "Org One" },
      { ...tool, id: "b", provider: "Org  One" },
      { ...tool, id: "c", name: "Lint (Org One) (result 2)" },
    ],
    skipped: [],
    selectedIds: ["b"],
  };
  const all = selectionOnlyKeyboardView(createSelectionReviewState(search));
  const labels = checkboxLabels(all);
  assert.equal(new Set(labels).size, 3);
  assert.match(labels[0], /result 2/);
  assert.equal(labels[1], "Select Lint (Org One) (result 3)");
  const review = selectionOnlyKeyboardView(
    createSelectionReviewState(search, "selected"),
  );
  assert.deepEqual(checkboxLabels(review), [labels[1]]);
  const elements = collectElements(review.body);
  for (const id of ["result-name-0", "selected-results-list"]) {
    const node = elements.find((node) => node.attrs.id === id);
    assert.ok(
      textOf(node.children)
        .replace(/\s+/g, " ")
        .includes(labels[1].slice("Select ".length)),
    );
  }
});

test("same-name results keep distinct rendered action values and unique accessible labels", () => {
  const search = {
    state: "results",
    text: "lint",
    rows: [skillAlpha, skillBetaSameName, skillGammaSameNameAndProvider],
    skipped: [],
    selectedIds: [skillBetaSameName.id],
  };
  const state = createSelectionReviewState(search, "all");
  const view = selectionOnlyKeyboardView(state);
  assert.deepEqual(accessibilityProblems(view), []);

  const checkboxes = findCheckboxes(view);
  assert.deepEqual(
    checkboxes.map((cb) => cb.attrs.value),
    [skillAlpha.id, skillBetaSameName.id, skillGammaSameNameAndProvider.id],
  );
  assert.deepEqual(
    checkboxes.map((cb) => Boolean(cb.attrs.checked)),
    [false, true, false],
  );

  const labels = collectElements(view.body)
    .filter((node) => node.tag === "label" && node.attrs.for !== "search-text")
    .map((node) => textOf(node.children));
  assert.equal(new Set(labels).size, 3);
  assert.deepEqual(labels, [
    "Select Lint helper (Org One, skill-alpha)",
    "Select Lint helper (Org Two)",
    "Select Lint helper (Org One, skill-gamma)",
  ]);

  const reviewState = applySelectionReviewAction(state, {
    action: [REVIEW_SELECTED_ACTION],
    item: [skillBetaSameName.id],
  });
  assert.equal(reviewState.ok, true);
  const reviewView = selectionOnlyKeyboardView(reviewState.state);
  assert.deepEqual(accessibilityProblems(reviewView), []);
  const html = renderNodes(reviewView.body);
  assert.match(html, /value="skill-beta"/);
  assert.doesNotMatch(html, /value="skill-alpha"/);
  assert.doesNotMatch(html, /value="skill-gamma"/);
  assert.deepEqual(
    applySelectionReviewAction(reviewState.state, {
      action: [SHOW_ALL_RESULTS_ACTION],
      item: [skillAlpha.id],
    }),
    { ok: false, message: `Unknown item: ${skillAlpha.id}.` },
  );
});

test("reordered rows preserve identity by id and rendered checkbox values", () => {
  const reordered = {
    state: "results",
    text: "lint",
    rows: [toolFormatter, skillBetaSameName, skillAlpha],
    skipped: [],
    selectedIds: [skillAlpha.id, toolFormatter.id],
  };
  const view = selectionOnlyKeyboardView(createSelectionReviewState(reordered));
  assert.deepEqual(accessibilityProblems(view), []);

  const checkboxes = findCheckboxes(view);
  assert.deepEqual(
    checkboxes.map((cb) => ({
      value: cb.attrs.value,
      checked: cb.attrs.checked === true,
    })),
    [
      { value: toolFormatter.id, checked: true },
      { value: skillBetaSameName.id, checked: false },
      { value: skillAlpha.id, checked: true },
    ],
  );

  const review = applySelectionReviewAction(
    createSelectionReviewState(reordered),
    {
      action: [REVIEW_SELECTED_ACTION],
      item: [skillAlpha.id, toolFormatter.id],
    },
  );
  assert.equal(review.ok, true);
  const reviewCheckboxes = findCheckboxes(
    selectionOnlyKeyboardView(review.state),
  );
  assert.deepEqual(
    reviewCheckboxes.map((cb) => cb.attrs.value),
    [toolFormatter.id, skillAlpha.id],
  );
});

test("review and return edit only visible selections while a source is pending", () => {
  const initial = createSelectionReviewState({
    state: "results",
    text: "lint",
    rows: [skillAlpha],
    skipped: [],
    selectedIds: [skillAlpha.id, toolFormatter.id],
    pendingSources: ["slow"],
  });
  const [checkbox] = findCheckboxes(selectionOnlyKeyboardView(initial));
  const checked = [checkbox.attrs.value];
  const entered = applySelectionReviewAction(initial, {
    action: [REVIEW_SELECTED_ACTION],
    item: checked,
  });
  assert.equal(entered.state.mode, "selected");

  for (const [state, action] of [
    [initial, REVIEW_SELECTED_ACTION],
    [entered.state, SHOW_ALL_RESULTS_ACTION],
  ]) {
    for (const keep of [true, false]) {
      const result = applySelectionReviewAction(state, {
        action: [action],
        ...(keep ? { item: checked } : {}),
      });
      const expected = keep
        ? [skillAlpha.id, toolFormatter.id]
        : [toolFormatter.id];
      assert.deepEqual(result.state.selectedIds, expected);
      assert.deepEqual(result.state.search.selectedIds, expected);
      assert.match(
        result.announcement,
        keep
          ? /When this view opened, 1 result was checked/
          : /When this view opened, 0 results were checked/,
      );

      const refreshed = selectionOnlyKeyboardView({
        ...result.state,
        search: {
          ...result.state.search,
          pendingSources: [],
          rows: [skillAlpha, toolFormatter],
        },
      });
      assert.deepEqual(
        findCheckboxes(refreshed)
          .filter((box) => box.attrs.checked)
          .map((box) => box.attrs.value),
        expected,
      );
    }
  }

  const load = applySelectionReviewAction(entered.state, {
    action: [PICK_ITEMS_ACTION],
    item: checked,
  });
  assert.deepEqual(load.ids, checked);
  assert.deepEqual(
    applySelectionReviewAction(entered.state, {
      action: [PICK_ITEMS_ACTION],
      item: [toolFormatter.id],
    }),
    { ok: false, message: `Unknown item: ${toolFormatter.id}.` },
  );
});

test("skipped sources explain only selections still missing after the last source responds", async () => {
  const slow = Promise.withResolvers();
  const updates = [];
  const running = searchWithProgress({
    text: "lint",
    input: "lint",
    timeLimitMs: 100,
    startTimer: () => () => {},
    selectedIds: [skillAlpha.id, "missing"],
    sources: [
      {
        source: "unavailable",
        search: async () => ({
          ok: false,
          kind: "offline",
          message: "Offline",
        }),
      },
      { source: "slow", search: () => slow.promise },
    ],
    rowFromResult: (row) => row,
    onUpdate: (snapshot) => updates.push(snapshot),
  });
  await new Promise((resolve) => setImmediate(resolve));
  const partial = updates.at(-1);
  slow.resolve({ ok: true, results: [skillAlpha] });
  const final = await running;
  const render = (snapshot) =>
    selectionOnlyKeyboardView(
      createSelectionReviewState({ state: "results", ...snapshot }),
    );
  const waiting = render(partial);
  assert.match(waiting.announcement, /1 source still searching/);
  assert.match(textOf(waiting.body), /unavailable: Offline/);
  assert.doesNotMatch(renderNodes(waiting.body), /could not be checked/);
  assert.doesNotMatch(waiting.announcement, /could not be checked/);

  const finished = render(final);
  assert.equal(findCheckboxes(finished)[0].attrs.checked, true);
  assert.match(
    textOf(finished.body),
    /1 selected item could not be checked because these sources were skipped: unavailable\. \(missing\)/,
  );
  assert.match(
    finished.announcement,
    /1 selected item could not be checked because sources were skipped: unavailable/,
  );
});

test("missing selected ID is warned in view and announcement and refused on submit", () => {
  const search = {
    state: "results",
    text: "lint",
    rows: [skillAlpha, toolFormatter],
    skipped: skippedRateLimited,
    selectedIds: [skillAlpha.id, "missing-id"],
    unresolvedSelectionIds: ["gone-id"],
  };
  const state = createSelectionReviewState(search, "selected");
  const view = selectionOnlyKeyboardView(state);
  assert.deepEqual(accessibilityProblems(view), []);

  const html = renderNodes(view.body);
  assert.match(html, /gone-id/);
  assert.match(html, /missing-id/);
  assert.match(html, /could not be checked because these sources were skipped/);
  assert.match(view.announcement ?? "", /1 selected item no longer available/);
  assert.match(
    view.announcement ?? "",
    /1 selected item could not be checked because sources were skipped: skillsmp/,
  );

  const refused = applySelectionReviewAction(state, {
    action: [REVIEW_SELECTED_ACTION],
    item: [skillAlpha.id, "missing-id"],
  });
  assert.deepEqual(refused, {
    ok: false,
    message: "Unknown item: missing-id.",
  });
  // Original state stays unchanged.
  assert.deepEqual(state.selectedIds, [skillAlpha.id, "missing-id"]);
  assert.equal(state.mode, "selected");
});

test("offline results keep offline status, skipped sources, and review actions accessible", () => {
  const offline = {
    state: "offline",
    text: "lint",
    rows: [skillAlpha, toolFormatter],
    skipped: skippedOffline,
    selectedIds: [toolFormatter.id],
  };
  const state = createSelectionReviewState(offline, "all");
  const allView = selectionOnlyKeyboardView(state);
  assert.deepEqual(accessibilityProblems(allView), []);
  const allPage = renderPage(allView);
  assert.match(allPage, /Offline/);
  assert.match(allPage, /You are offline\. Showing saved results\./);
  assert.match(allPage, /skills\.sh: Offline/);
  assert.match(allPage, /aria-live="polite"/);
  assert.match(allView.announcement ?? "", /Offline\./);
  assert.match(
    allView.announcement ?? "",
    /When this view opened, 1 result was checked\./,
  );

  const entered = applySelectionReviewAction(state, {
    action: [REVIEW_SELECTED_ACTION],
    item: [toolFormatter.id],
  });
  assert.equal(entered.ok, true);
  assert.equal(entered.state.search.state, "offline");
  const reviewView = selectionOnlyKeyboardView(entered.state);
  assert.deepEqual(accessibilityProblems(reviewView), []);
  const reviewHtml = renderNodes(reviewView.body);
  assert.match(reviewHtml, /You are offline\. Showing saved results\./);
  assert.match(reviewHtml, /skills\.sh: Offline/);
  assert.match(reviewHtml, /Return to all results/);
  assert.match(entered.announcement, /Offline\./);
  assert.match(entered.announcement, /Reviewing 1 result\./);
});

for (const state of ["results", "offline"]) {
  test(`Choose selected accepts only visible checkboxes in ${state} review`, () => {
    const search = {
      state,
      text: "lint",
      rows: [skillAlpha, toolFormatter],
      skipped: [],
      selectedIds: [skillAlpha.id],
    };
    const review = createSelectionReviewState(search, "selected");
    assert.deepEqual(
      findCheckboxes(selectionOnlyKeyboardView(review)).map(
        (box) => box.attrs.value,
      ),
      [skillAlpha.id],
    );
    for (const id of [toolFormatter.id, "missing"]) {
      for (const item of [[id], [skillAlpha.id, id]]) {
        assert.deepEqual(
          applySelectionReviewAction(review, {
            action: [PICK_ITEMS_ACTION],
            item,
          }),
          { ok: false, message: `Unknown item: ${id}.` },
        );
      }
    }
    assert.deepEqual(review.selectedIds, [skillAlpha.id]);
    assert.deepEqual(review.search.selectedIds, [skillAlpha.id]);
    const all = createSelectionReviewState(search);
    const pick = applySelectionReviewAction(all, {
      action: [PICK_ITEMS_ACTION],
      item: [toolFormatter.id],
    });
    assert.deepEqual(pick.ids, [toolFormatter.id]);
  });
}

test("load submission uses readPicks validation and refuses invalid actions without side effects", () => {
  const search = {
    state: "results",
    text: "lint",
    rows: [skillAlpha, toolFormatter, beltStarter],
    skipped: [],
    selectedIds: [skillAlpha.id],
  };
  const state = createSelectionReviewState(search, "selected");

  const validPick = applySelectionReviewAction(state, {
    action: [PICK_ITEMS_ACTION],
    item: [skillAlpha.id],
  });
  assert.equal(validPick.ok, true);
  assert.equal(validPick.kind, "pick");
  assert.deepEqual(validPick.ids, [skillAlpha.id]);
  assert.match(validPick.announcement, /Submitting 1 selected result to load/);

  assert.deepEqual(
    applySelectionReviewAction(state, { action: [PICK_ITEMS_ACTION] }),
    { ok: false, message: "Select at least one skill or tool." },
  );
  assert.deepEqual(
    applySelectionReviewAction(state, {
      action: [PICK_ITEMS_ACTION],
      item: [skillAlpha.id, skillAlpha.id],
    }),
    { ok: false, message: `Duplicate selection: ${skillAlpha.id}.` },
  );
  assert.deepEqual(
    applySelectionReviewAction(state, {
      action: [PICK_ITEMS_ACTION],
      item: [beltStarter.id],
    }),
    {
      ok: false,
      message: "Belts cannot be picked as items. Use View belt instead.",
    },
  );
  assert.deepEqual(
    applySelectionReviewAction(state, {
      action: [REVIEW_SELECTED_ACTION, PICK_ITEMS_ACTION],
      item: [skillAlpha.id],
    }),
    { ok: false, message: "Provide exactly one valid action." },
  );
  assert.deepEqual(
    applySelectionReviewAction(state, {
      action: ["unknown"],
      item: [skillAlpha.id],
    }),
    { ok: false, message: "Unsupported action: unknown." },
  );

  // Original state was never mutated by any refused call.
  assert.equal(state.mode, "selected");
  assert.deepEqual(state.selectedIds, [skillAlpha.id]);
});

test("non-result search states delegate cleanly and refuse selection review actions", () => {
  for (const search of [
    { state: "empty" },
    { state: "loading", text: "lint" },
    { state: "error", text: "lint", message: "Timeout" },
  ]) {
    const state = createSelectionReviewState(search);
    const view = selectionOnlyKeyboardView(state);
    assert.deepEqual(accessibilityProblems(view), []);
    const refused = applySelectionReviewAction(state, {
      action: [REVIEW_SELECTED_ACTION],
    });
    assert.equal(refused.ok, false);
  }
});
