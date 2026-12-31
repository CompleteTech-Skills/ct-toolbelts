import test from "node:test";
import assert from "node:assert/strict";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  HEADING_FOCUS_TARGET_ID,
  OFF_PAGE_REVIEW_ACTION,
  RETURN_FROM_OFF_PAGE_ACTION,
  SELECTION_PAGE_NEXT_ACTION,
  SELECTION_PAGE_PREV_ACTION,
  SELECTION_SUMMARY_COUNTS_ID,
  createPagedSelectionController,
  summarizePagedSelection,
} from "../packages/picker/src/picker-selection-range-announcements.ts";
import {
  startSearchPreviewReturn,
  updateSearchPreviewReturn,
} from "../packages/picker/src/search-preview-return.ts";
import { buildSearchSelection } from "../packages/picker/src/search-result-selection.ts";
import { readPicks, searchView } from "../packages/picker/src/search-view.ts";
import { searchWithProgress } from "../packages/picker/src/search-progress-selection.ts";

function makeRow(id, name, overrides = {}) {
  return {
    id,
    kind: "skill",
    name,
    provider: "Example",
    sources: ["skills.sh"],
    trust: "Trust not known",
    scores: [],
    ...overrides,
  };
}

function makeMergedListing(id, name, overrides = {}) {
  return {
    id,
    name,
    foundOn: ["skills.sh"],
    origin: {
      repo: "github.com/example-org/sample-skills",
      path: `skills/${id}`,
    },
    listings: [
      {
        source: "skills.sh",
        id,
        name,
        description: `${name} description`,
        scores: [{ label: "stars", value: 10 }],
      },
    ],
    ...overrides,
  };
}

function collectElements(nodes, out = []) {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    out.push(node);
    collectElements(node.children, out);
  }
  return out;
}

function assertFocusTargetValid(state) {
  if (state.focusTarget.kind === "heading") {
    assert.equal(state.focusTarget.id, HEADING_FOCUS_TARGET_ID);
    assert.match(state.pageHtml, /<h1 tabindex="-1"/);
    return;
  }
  const elements = collectElements(state.view.body);
  const target = elements.find((el) => el.attrs?.id === state.focusTarget.id);
  assert.ok(
    target,
    `Expected focus target #${state.focusTarget.id} to exist in rendered view`,
  );
  assert.equal(target.attrs.disabled, undefined);
  assert.equal(target.attrs.hidden, undefined);
}

test("distinguishes selected on this page from total across all pages and renders accessible markup", () => {
  const rows = [
    makeRow("a", "Alpha"),
    makeRow("b", "Beta"),
    makeRow("c", "Gamma"),
    makeRow("d", "Delta"),
  ];
  const controller = createPagedSelectionController({
    text: "tools",
    rows,
    page: 1,
    pageSize: 2,
    selectedIds: ["a", "c", "d"],
  });
  const state = controller.state;

  assert.equal(state.summary.onPageSelectedCount, 1);
  assert.equal(state.summary.offPageSelectedCount, 2);
  assert.equal(state.summary.totalSelectedCount, 3);
  assert.equal(state.summary.hasPartialPageSelection, true);
  assert.equal(state.summary.pageRangeSummary.visibleSelectedCount, 1);
  assert.equal(state.summary.pageRangeSummary.outsideVisibleCount, 2);

  assert.deepEqual(accessibilityProblems(state.view), []);
  assertFocusTargetValid(state);

  assert.match(
    state.update.main,
    /1 selected on this page; 3 selected across all pages \(2 off this page\)\./,
  );
  assert.match(
    state.update.announcement ?? "",
    /Page 1 of 2\. 1 selected on this page; 3 selected across all pages \(2 off this page\)\./,
  );
  assert.match(
    state.pageHtml,
    new RegExp(`id="${SELECTION_SUMMARY_COUNTS_ID}"`),
  );
  assert.match(state.pageHtml, /aria-live="polite"/);
  assert.match(state.pageHtml, /Review off-page selection \(2\)/);
  assert.match(
    state.pageHtml,
    new RegExp(
      `id="${OFF_PAGE_REVIEW_ACTION}"[^>]*aria-describedby="${SELECTION_SUMMARY_COUNTS_ID}"`,
    ),
  );
  // On-page checkbox for "a" is checked; "b" is not.
  assert.match(state.update.main, /value="a"[^>]*checked/);
  assert.doesNotMatch(state.update.main, /value="b"[^>]*checked/);
});

test("supports keyboard review of off-page names and return without losing checked rows", () => {
  const rows = [
    makeRow("a", "Alpha"),
    makeRow("b", "Beta"),
    makeRow("c", "Gamma", { kind: "tool", provider: "ToolCo" }),
    makeRow("d", "Delta"),
  ];
  const controller = createPagedSelectionController({
    text: "tools",
    rows,
    page: 1,
    pageSize: 2,
    selectedIds: ["a", "c"],
  });

  const reviewResult = controller.handle({
    action: [OFF_PAGE_REVIEW_ACTION],
    version: [controller.state.version],
  });
  assert.equal(reviewResult.handled, true);
  assert.equal(reviewResult.state.mode, "off-page-review");
  assert.deepEqual(accessibilityProblems(reviewResult.state.view), []);
  assertFocusTargetValid(reviewResult.state);
  assert.equal(reviewResult.state.focusTarget.id, RETURN_FROM_OFF_PAGE_ACTION);

  assert.match(reviewResult.state.update.main, /Gamma/);
  assert.match(reviewResult.state.update.main, /tool, ToolCo, page 2, row 1/);
  assert.match(reviewResult.state.update.main, /Return to page 1 results/);
  assert.match(
    reviewResult.state.update.announcement ?? "",
    /Showing 1 off-page selected item\. 1 selected on page 1; 2 selected across all pages\./,
  );

  const returnResult = controller.handle({
    action: [RETURN_FROM_OFF_PAGE_ACTION],
    version: [reviewResult.state.version],
  });
  assert.equal(returnResult.handled, true);
  assert.equal(returnResult.state.mode, "results");
  assert.equal(returnResult.state.page, 1);
  assert.deepEqual(accessibilityProblems(returnResult.state.view), []);
  assertFocusTargetValid(returnResult.state);
  assert.equal(returnResult.state.focusTarget.id, OFF_PAGE_REVIEW_ACTION);

  // On-page checked row and off-page count are both preserved.
  assert.match(returnResult.state.update.main, /value="a"[^>]*checked/);
  assert.equal(returnResult.state.summary.onPageSelectedCount, 1);
  assert.equal(returnResult.state.summary.offPageSelectedCount, 1);
  assert.equal(returnResult.state.summary.totalSelectedCount, 2);
  assert.match(
    returnResult.state.update.announcement ?? "",
    /Returned to page 1 of 2\. 1 selected on this page; 2 selected across all pages \(1 off this page\)\./,
  );
});

test("disambiguates repeated names and announces identity changes when count stays constant", () => {
  const rows = [
    makeRow("id-1", "Format JSON"),
    makeRow("id-2", "Format JSON"),
    makeRow("id-3", "Format JSON"),
    makeRow("id-4", "Validate JSON"),
  ];
  const controller = createPagedSelectionController({
    text: "json",
    rows,
    page: 1,
    pageSize: 2,
    selectedIds: ["id-1", "id-2"],
  });

  // Swap id-2 for id-3 (same name "Format JSON", same count 2).
  const updated = controller.updateSelection(["id-1", "id-3"]);
  assert.equal(updated.summary.diff.countChanged, false);
  assert.equal(updated.summary.diff.identitiesChanged, true);
  assert.equal(updated.summary.diff.sameCountDifferentIdentities, true);
  assert.equal(updated.summary.onPageSelectedCount, 1);
  assert.equal(updated.summary.offPageSelectedCount, 1);
  assert.equal(updated.summary.totalSelectedCount, 2);

  assert.match(updated.update.announcement ?? "", /count unchanged/i);
  assert.match(updated.update.announcement ?? "", /Added Format JSON.*id-3/);
  assert.match(updated.update.announcement ?? "", /Removed Format JSON.*id-2/);
  assert.match(updated.update.announcement ?? "", /page 2, row 1/);
  assert.match(updated.update.announcement ?? "", /page 1, row 2/);

  // Off-page review shows disambiguating id for repeated names.
  const review = controller.handle({
    action: [OFF_PAGE_REVIEW_ACTION],
    version: [updated.version],
  });
  assert.equal(review.handled, true);
  assert.match(review.state.update.main, /id: id-3/);
  assert.match(review.state.update.main, /page 2, row 1/);

  // Updating with the exact same selection produces no redundant announcement.
  const unchanged = controller.updateSelection(["id-1", "id-3"]);
  assert.equal(unchanged.summary.announcement, null);
  assert.equal(unchanged.update.announcement, null);
});

test("duplicate-name announcements and review use the row shown and spoken on page two", () => {
  const rows = ["a", "b", "c", "d"].map((id) => makeRow(id, "Format"));
  for (const [id, number] of [
    ["c", 1],
    ["d", 2],
  ]) {
    const controller = createPagedSelectionController({
      text: "format",
      rows,
      pageSize: 2,
      page: 2,
    });
    const selected = controller.updateSelection([id]);
    const range = selected.summary.pageRangeSummary;
    assert.equal(range.ranges[0].startId, id);
    assert.equal(range.ranges[0].startRow, number);
    const rowLabel = `Row ${number}: Format`;
    assert.ok(selected.update.main.includes(rowLabel));
    assert.ok(range.spoken.includes(rowLabel));
    const position = `page 2, row ${number}`;
    assert.ok(selected.update.announcement.includes(`${position}, id ${id}`));
    act(controller, SELECTION_PAGE_PREV_ACTION);
    const review = act(controller, OFF_PAGE_REVIEW_ACTION);
    assert.ok(review.update.main.includes(`${position} (id: ${id})`));
  }
});

test("handles pages with no visible selected rows while selections exist off-page", () => {
  const rows = [
    makeRow("p1-a", "First"),
    makeRow("p1-b", "Second"),
    makeRow("p2-a", "Third"),
    makeRow("p2-b", "Fourth"),
  ];
  const controller = createPagedSelectionController({
    text: "items",
    rows,
    page: 1,
    pageSize: 2,
    selectedIds: ["p2-a", "p2-b"],
  });

  const state = controller.state;
  assert.equal(state.summary.onPageSelectedCount, 0);
  assert.equal(state.summary.offPageSelectedCount, 2);
  assert.equal(state.summary.totalSelectedCount, 2);
  assert.deepEqual(accessibilityProblems(state.view), []);
  assert.match(
    state.update.main,
    /0 selected on this page; 2 selected across all pages \(2 off this page\)\./,
  );
  assert.match(state.update.main, /No selected rows in visible results\./);
  assert.match(
    state.update.main,
    /2 selected identities outside visible results/,
  );
  assert.match(state.update.main, /Selected results on this page/);
  assert.match(
    state.update.main,
    /No individual results selected on this page/,
  );
  assert.doesNotMatch(
    state.pageHtml,
    /0 selected identities outside|No individual results selected \(/,
  );
  assert.equal(
    state.summary.pageRangeSummary.spoken,
    "No selected rows in visible results. 2 selected identities outside visible results.",
  );
  assert.match(state.update.main, /Review off-page selection \(2\)/);

  // Moving to page 2 keeps both selections checked.
  const next = controller.handle({
    action: [SELECTION_PAGE_NEXT_ACTION],
    version: [state.version],
  });
  assert.equal(next.handled, true);
  assert.equal(next.state.page, 2);
  assert.equal(next.state.summary.onPageSelectedCount, 2);
  assert.equal(next.state.summary.offPageSelectedCount, 0);
  assert.match(next.state.update.main, /value="p2-a"[^>]*checked/);
  assert.match(next.state.update.main, /value="p2-b"[^>]*checked/);
});

test("announces when a refreshed result disappears and exits review if none remain off-page", () => {
  const initialRows = [
    makeRow("a", "Alpha"),
    makeRow("b", "Beta"),
    makeRow("c", "Gamma"),
    makeRow("d", "Delta"),
  ];
  const controller = createPagedSelectionController({
    text: "tools",
    rows: initialRows,
    page: 1,
    pageSize: 2,
    selectedIds: ["a", "c"],
  });

  const review = controller.handle({
    action: [OFF_PAGE_REVIEW_ACTION],
    version: [controller.state.version],
  });
  assert.equal(review.handled, true);
  assert.equal(review.state.mode, "off-page-review");

  // Refresh removes "c" (the only off-page selected item).
  const refreshed = controller.refresh({
    text: "tools",
    rows: [makeRow("a", "Alpha"), makeRow("b", "Beta"), makeRow("d", "Delta")],
  });

  assert.equal(refreshed.mode, "results");
  assert.equal(refreshed.focusTarget.id, HEADING_FOCUS_TARGET_ID);
  assert.equal(refreshed.summary.onPageSelectedCount, 1);
  assert.equal(refreshed.summary.offPageSelectedCount, 0);
  assert.equal(refreshed.summary.totalSelectedCount, 1);
  assert.deepEqual(refreshed.summary.missingSelectedIds, ["c"]);
  assert.equal(refreshed.summary.removedDuringRefresh.length, 1);
  assert.equal(refreshed.summary.removedDuringRefresh[0].id, "c");
  assert.match(refreshed.update.main, /No longer in results: Gamma/);
  assert.match(refreshed.update.announcement, /Returned to page 1/);
  assert.match(
    refreshed.update.announcement ?? "",
    /No longer in results: Gamma/,
  );
  assert.deepEqual(accessibilityProblems(refreshed.view), []);
});

test("reconciles return from score preview and preserves remaining selections", () => {
  const snapshotBefore = buildSearchSelection({
    text: "json",
    combined: {
      results: [
        makeMergedListing("s1", "JSON Lint"),
        makeMergedListing("s2", "JSON Format"),
        makeMergedListing("s3", "JSON Schema"),
        makeMergedListing("s4", "JSON Diff"),
      ],
      skipped: [],
    },
    respondingSources: 1,
  });

  const controller = createPagedSelectionController({
    text: "json",
    rows: snapshotBefore.rows,
    page: 1,
    pageSize: 2,
    selectedIds: ["s1", "s3"],
  });

  const previewReturn = submitPreview(controller.state, snapshotBefore, [
    "s1",
    "s3",
  ]);

  // Returning with unchanged snapshot keeps both on-page and off-page selections.
  const returnedSame = controller.returnFromScorePreview(
    snapshotBefore,
    previewReturn,
  );
  assert.equal(returnedSame.mode, "results");
  assert.equal(returnedSame.summary.onPageSelectedCount, 1);
  assert.equal(returnedSame.summary.offPageSelectedCount, 1);
  assert.equal(returnedSame.summary.totalSelectedCount, 2);
  assert.equal(returnedSame.focusTarget.id, OFF_PAGE_REVIEW_ACTION);
  assert.match(
    returnedSame.update.announcement ?? "",
    /Returned from score preview/,
  );
  assert.match(returnedSame.update.main, /value="s1"[^>]*checked/);

  // Returning after "s3" disappeared reconciles it away and announces removal.
  const snapshotAfter = buildSearchSelection({
    text: "json",
    combined: {
      results: [
        makeMergedListing("s1", "JSON Lint"),
        makeMergedListing("s2", "JSON Format"),
        makeMergedListing("s4", "JSON Diff"),
      ],
      skipped: [],
    },
    respondingSources: 1,
  });
  const returnedMissing = controller.returnFromScorePreview(
    snapshotAfter,
    previewReturn,
  );
  assert.equal(returnedMissing.summary.onPageSelectedCount, 1);
  assert.equal(returnedMissing.summary.offPageSelectedCount, 0);
  assert.equal(returnedMissing.summary.totalSelectedCount, 1);
  assert.equal(returnedMissing.focusTarget.id, HEADING_FOCUS_TARGET_ID);
  assert.match(
    returnedMissing.update.announcement ?? "",
    /Returned from score preview.*No longer in results: JSON Schema/,
  );
  assert.deepEqual(accessibilityProblems(returnedMissing.view), []);
});

test("refuses stale, malformed, unknown, and out-of-bounds actions with no side effects", () => {
  const rows = [makeRow("a", "Alpha"), makeRow("b", "Beta")];
  const controller = createPagedSelectionController({
    text: "tools",
    rows,
    page: 1,
    pageSize: 2,
    selectedIds: ["a"],
  });
  const before = controller.state;

  const stale = controller.handle({
    action: [SELECTION_PAGE_NEXT_ACTION],
    version: ["999"],
  });
  assert.equal(stale.handled, false);
  assert.equal(stale.state, before);

  const extra = controller.handle({
    action: [OFF_PAGE_REVIEW_ACTION],
    version: [before.version],
    extra: ["nope"],
  });
  assert.equal(extra.handled, false);
  assert.equal(extra.state, before);

  const noOffPage = controller.handle({
    action: [OFF_PAGE_REVIEW_ACTION],
    version: [before.version],
  });
  assert.equal(noOffPage.handled, false);
  assert.equal(noOffPage.state, before);

  const outOfBounds = controller.handle({
    action: [SELECTION_PAGE_PREV_ACTION],
    version: [before.version],
  });
  assert.equal(outOfBounds.handled, false);
  assert.equal(outOfBounds.state, before);

  const returnOutsideReview = controller.handle({
    action: [RETURN_FROM_OFF_PAGE_ACTION],
    version: [before.version],
  });
  assert.equal(returnOutsideReview.handled, false);
  assert.equal(returnOutsideReview.state, before);

  const unknown = controller.handle({
    action: ["delete-all"],
    version: [before.version],
  });
  assert.equal(unknown.handled, false);
  assert.equal(unknown.state, before);
});

test("ignores belt rows, deduplicates ids, and escapes HTML in rendered names", () => {
  const summary = summarizePagedSelection({
    text: "safe",
    rows: [
      makeRow("belt-1", "Starter Belt", { kind: "belt" }),
      makeRow("s1", "<script>alert(1)</script>"),
      makeRow("s2", "Safe Tool", { kind: "tool" }),
    ],
    page: 1,
    pageSize: 2,
    selectedIds: ["belt-1", "s1", "s1", "s2"],
  });

  assert.equal(summary.onPageSelectedCount, 1);
  assert.equal(summary.offPageSelectedCount, 1);
  assert.equal(summary.totalSelectedCount, 2);
  assert.deepEqual(summary.missingSelectedIds, ["belt-1"]);

  const controller = createPagedSelectionController({
    text: "safe",
    rows: [
      makeRow("belt-1", "Starter Belt", { kind: "belt" }),
      makeRow("s1", "<script>alert(1)</script>"),
      makeRow("s2", "Safe Tool", { kind: "tool" }),
    ],
    page: 1,
    pageSize: 2,
    selectedIds: ["belt-1", "s1", "s2"],
  });
  assert.doesNotMatch(controller.state.update.main, /<script>/);
  assert.match(
    controller.state.update.main,
    /&lt;script&gt;alert\(1\)&lt;\/script&gt;/,
  );
  assert.deepEqual(accessibilityProblems(controller.state.view), []);
});

const sampleRows = [
  makeRow("a", "Alpha"),
  makeRow("b", "Beta"),
  makeRow("c", "Gamma"),
  makeRow("d", "Delta"),
];
const page = { text: "tools", rows: sampleRows, pageSize: 2 };
const timeout = { source: "slow", reason: "timeout", message: "Timed out" };

function act(controller, action) {
  const result = controller.handle({
    action: [action],
    version: [controller.state.version],
  });
  assert.equal(result.handled, true);
  assertFocusTargetValid(result.state);
  return result.state;
}

function submitPreview(state, snapshot, expected, checked) {
  const elements = collectElements(state.view.body);
  const form = elements.find(
    (node) => node.tag === "form" && node.attrs.id === "pick-items-form",
  );
  assert.ok(form);
  const inside = new Set(collectElements(form.children));
  assert.ok(
    [...inside].some(
      (node) =>
        node.tag === "button" &&
        node.attrs.type === "submit" &&
        !node.attrs.disabled,
    ),
  );
  const values = {};
  for (const node of elements) {
    const { name, value, type, form: owner, disabled } = node.attrs;
    if (node.tag !== "input" || disabled || !name) continue;
    if (owner ? owner !== form.attrs.id : !inside.has(node)) continue;
    if (
      type === "checkbox" &&
      !(checked ? checked.includes(value) : node.attrs.checked)
    ) {
      continue;
    }
    (values[name] ??= []).push(value);
  }
  assert.deepEqual(values.action, ["pick-items"]);
  assert.deepEqual(readPicks(values, snapshot.rows), {
    ok: true,
    ids: expected,
  });
  return updateSearchPreviewReturn(
    startSearchPreviewReturn(snapshot),
    snapshot,
    values,
  );
}

function searchSnapshot(rows = sampleRows) {
  return buildSearchSelection({
    text: page.text,
    combined: {
      results: rows.map((row) => makeMergedListing(row.id, row.name)),
      skipped: [],
    },
    respondingSources: 1,
  });
}

test("Choose selected submits off-page checks once even with no visible checks or only belts", () => {
  const skills = searchSnapshot();
  for (const first of [
    skills.rows[0],
    makeRow("belt", "Starter", { kind: "belt" }),
  ]) {
    const rows = [first, ...skills.rows.slice(1)];
    const snapshot = { ...skills, rows, state: { ...skills.state, rows } };
    const controller = createPagedSelectionController({
      ...page,
      rows,
      pageSize: 1,
      selectedIds: ["c", "c", "missing", "belt"],
    });
    const state = controller.state;
    assert.deepEqual(accessibilityProblems(state.view), []);
    assert.equal(state.summary.pageRangeSummary.totalSelectedIds, 1);
    assert.match(
      state.summary.pageRangeSummary.spoken,
      /1 selected identity outside visible results/,
    );
    const preview = submitPreview(state, snapshot, ["c"]);
    const returned = controller.returnFromScorePreview(snapshot, preview);
    assert.deepEqual(
      returned.summary.offPageSelected.map((item) => item.id),
      ["c"],
    );
  }
});

test("refresh announces an equal-count swap in the open review", () => {
  const controller = createPagedSelectionController({
    ...page,
    selectedIds: ["c"],
  });
  act(controller, OFF_PAGE_REVIEW_ACTION);
  const refreshed = controller.refresh({ ...page, selectedIds: ["d"] });
  assert.equal(refreshed.mode, "off-page-review");
  assertFocusTargetValid(refreshed);
  assert.match(refreshed.update.announcement, /Added Delta.*Removed Gamma/);
  assert.equal(controller.refresh(page).update.announcement, null);
});

const reordered = {
  ...page,
  rows: [sampleRows[2], sampleRows[1], sampleRows[0], sampleRows[3]],
};

test("refresh names checked rows trading places in review without changing the selection", () => {
  const controller = createPagedSelectionController({
    ...page,
    selectedIds: ["a", "c"],
  });
  act(controller, OFF_PAGE_REVIEW_ACTION);
  const state = controller.refresh(reordered);
  assert.equal(state.mode, "off-page-review");
  assertFocusTargetValid(state);
  assert.match(state.update.main, /data-off-page-id="a"/);
  assert.doesNotMatch(state.update.main, /data-off-page-id="c"/);
  assert.equal(state.summary.diff.identitiesChanged, false);
  assert.match(
    state.update.announcement,
    /1 selected on this page; 2 selected across all pages \(1 off this page\)/,
  );
  assert.match(state.update.announcement, /Moved off this page: Alpha/);
  assert.match(state.update.announcement, /Moved onto this page: Gamma/);
  assert.doesNotMatch(state.update.announcement, /Added|Removed|Returned/);
  assert.equal(controller.refresh(reordered).update.announcement, null);
});

test("refresh announces automatic return when the only off-page check moves onto the page", () => {
  const controller = createPagedSelectionController({
    ...page,
    selectedIds: ["c"],
  });
  act(controller, OFF_PAGE_REVIEW_ACTION);
  const state = controller.refresh(reordered);
  assert.equal(state.mode, "results");
  assert.equal(state.focusTarget.id, HEADING_FOCUS_TARGET_ID);
  assertFocusTargetValid(state);
  assert.match(state.update.main, /value="c"[^>]*checked/);
  assert.match(state.update.announcement, /Returned to page 1 of 2/);
  assert.match(state.update.announcement, /Moved onto this page: Gamma/);
  assert.match(
    state.update.announcement,
    /1 selected on this page; 1 selected across all pages/,
  );
  assert.equal(controller.refresh(reordered).update.announcement, null);
});

test("standalone comparisons clamp the requested page separately for each result set", () => {
  const summary = summarizePagedSelection({
    ...page,
    page: 2,
    previousRows: sampleRows,
    rows: sampleRows.slice(0, 2),
    previousSelectedIds: ["a"],
    selectedIds: ["a"],
  });
  assert.equal(summary.page, 1);
  assert.match(summary.announcement, /Moved onto this page: Alpha/);
});

test("results announce page movements alongside changed checks after resizing", () => {
  const controller = createPagedSelectionController({
    ...page,
    selectedIds: ["a", "b"],
  });
  const resized = { ...page, pageSize: 1, selectedIds: ["b", "c"] };
  const state = controller.refresh(resized);
  assert.match(state.update.announcement, /Added Gamma.*Removed Alpha/);
  assert.match(state.update.announcement, /Moved off this page: Beta/);
  assert.doesNotMatch(
    state.update.announcement,
    /Moved off this page: .*Gamma|Returned/,
  );
  assert.equal(controller.refresh(resized).update.announcement, null);
});

for (const transition of ["updateSelection", "refresh"]) {
  test(
    transition +
      " redirects focus when the review button disappears after return",
    () => {
      const controller = createPagedSelectionController({
        ...page,
        selectedIds: ["c"],
      });
      act(controller, OFF_PAGE_REVIEW_ACTION);
      act(controller, RETURN_FROM_OFF_PAGE_ACTION);
      const state =
        transition === "updateSelection"
          ? controller.updateSelection([])
          : controller.refresh({ ...page, rows: sampleRows.slice(0, 2) });
      assertFocusTargetValid(state);
      assert.equal(state.focusTarget.kind, "heading");
    },
  );
}

test("diffs consecutive displayed checks while keeping the request for a missing row", () => {
  const controller = createPagedSelectionController({
    ...page,
    selectedIds: ["a", "c"],
  });
  const fewer = { ...page, rows: sampleRows.slice(0, 1) };
  assert.match(
    controller.refresh(fewer).update.announcement,
    /No longer in results: Gamma/,
  );
  for (const state of [
    controller.refresh(fewer),
    controller.updateSelection(["a", "c"]),
  ]) {
    assert.equal(state.summary.diff.countChanged, false);
    assert.equal(state.summary.diff.identitiesChanged, false);
    assert.deepEqual(state.summary.diff.removedMissingIds, []);
    assert.equal(state.update.announcement, null);
  }
  const restored = controller.refresh(page);
  assert.equal(restored.summary.totalSelectedCount, 2);
  assert.equal(restored.summary.diff.countChanged, true);
  assert.match(restored.update.announcement, /Added Gamma/);
  assert.equal(controller.refresh(page).update.announcement, null);
});

test("inherited checks follow preview identity fields, including across an absence", () => {
  for (const change of [
    { kind: "tool" },
    { name: "New" },
    { provider: "Other" },
    { sources: ["other"] },
  ]) {
    const controller = createPagedSelectionController({
      ...page,
      selectedIds: ["a"],
    });
    const row = makeRow("a", "Alpha", change);
    const refreshed = controller.refresh({ ...page, rows: [row] });
    assert.equal(refreshed.summary.totalSelectedCount, 0);
    assert.equal(refreshed.summary.diff.identitiesChanged, true);
    assert.match(refreshed.update.announcement, /Alpha/);
    assert.doesNotMatch(refreshed.update.main, /value="a"[^>]*checked/);
    assert.equal(
      controller.refresh({ ...page, rows: [row] }).summary.totalSelectedCount,
      0,
    );
  }
  const controller = createPagedSelectionController({
    ...page,
    selectedIds: ["a"],
  });
  assert.equal(
    controller.refresh({
      ...page,
      rows: [makeRow("a", "Alpha", { trust: "Updated" })],
    }).update.announcement,
    null,
  );
  controller.refresh({ ...page, rows: [] });
  assert.equal(
    controller.refresh({ ...page, rows: [makeRow("a", "New")] }).summary
      .totalSelectedCount,
    0,
  );
});

test("distinguishes equal-count replacements across snapshots, including reused IDs", () => {
  for (const row of [
    makeRow("b", "Format"),
    makeRow("a", "Format", { sources: ["other"] }),
  ]) {
    const summary = summarizePagedSelection({
      ...page,
      rows: [row],
      selectedIds: [row.id],
      previousRows: [makeRow("a", "Format")],
      previousSelectedIds: ["a"],
    });
    assert.equal(summary.diff.sameCountDifferentIdentities, true);
    assert.notEqual(
      summary.diff.added[0].displayLabel,
      summary.diff.removed[0].displayLabel,
    );
    assert.match(
      summary.announcement,
      row.id === "b"
        ? /Added Format.*id b.*Removed Format.*id a/
        : /Added Format.*other.*Removed Format.*skills.sh/,
    );
  }
});

test("search progress keeps pending and skipped checks distinct from confirmed missing picks in review and results", async () => {
  const updates = [];
  let expire;
  const progress = searchWithProgress({
    text: page.text,
    input: page.text,
    timeLimitMs: 10,
    sources: [
      {
        source: "skills.sh",
        search: async () => ({ ok: true, results: sampleRows.slice(0, 3) }),
      },
      { source: "slow", search: () => new Promise(() => {}) },
    ],
    selectedIds: ["a", "c", "d"],
    rowFromResult: (row) => row,
    startTimer: (callback) => {
      expire = callback;
      return () => {};
    },
    onUpdate: (snapshot) => updates.push(snapshot),
  });
  await new Promise((resolve) => setImmediate(resolve));
  const pending = updates.at(-1);
  expire();
  const skipped = await progress;
  const controller = createPagedSelectionController({
    ...page,
    selectedIds: pending.selectedIds,
  });
  const assertUnchecked = (state, reason) => {
    assert.deepEqual(state.summary.missingSelectedIds, []);
    assert.deepEqual(state.summary.removedDuringRefresh, []);
    assert.equal(state.summary.totalSelectedCount, 2);
    assert.deepEqual(state.summary.pageRangeSummary.outsideVisibleIds, ["c"]);
    for (const text of [
      state.update.main,
      state.update.announcement,
      state.summary.summaryText,
    ]) {
      assert.doesNotMatch(text, /no longer|removed/i);
      assert.match(text, /could not be checked/i);
      assert.match(text, reason);
    }
  };
  assertUnchecked(controller.refresh(pending), /still searching.*slow/i);
  assertUnchecked(
    act(controller, OFF_PAGE_REVIEW_ACTION),
    /still searching.*slow/i,
  );
  assertUnchecked(controller.refresh(skipped), /skipped.*slow/i);
  assertUnchecked(
    act(controller, RETURN_FROM_OFF_PAGE_ACTION),
    /skipped.*slow/i,
  );
  const confirmed = controller.refresh({
    ...skipped,
    skipped: [],
    unresolvedSelectionIds: ["d"],
  });
  assert.deepEqual(confirmed.summary.missingSelectedIds, ["d"]);
  assert.match(confirmed.update.main, /no longer available: d/);
  assert.match(confirmed.update.announcement, /no longer/i);
  assert.doesNotMatch(
    controller.updateSelection(["a"]).update.main,
    /no longer/,
  );
});

test("an explicit unresolved list limits confirmed removals even with no pending or skipped source", () => {
  const controller = createPagedSelectionController({
    ...page,
    selectedIds: ["a", "c", "d"],
  });
  const state = controller.refresh({
    ...page,
    rows: sampleRows.slice(0, 2),
    unresolvedSelectionIds: ["c"],
  });
  assert.deepEqual(state.summary.missingSelectedIds, ["c"]);
  assert.deepEqual(
    state.summary.removedDuringRefresh.map((item) => item.id),
    ["c"],
  );
  assert.match(state.update.main, /could not be checked.*d/i);
  assert.doesNotMatch(state.update.announcement, /Delta/);
});

test("preview compares changed form checks to the last display and reports discarded submissions separately", () => {
  const snapshot = searchSnapshot();
  const controller = createPagedSelectionController({
    ...page,
    rows: snapshot.rows,
    selectedIds: ["a", "missing"],
  });
  const preview = submitPreview(controller.state, snapshot, ["b"], ["b"]);
  const returned = controller.returnFromScorePreview(snapshot, preview);
  assert.equal(returned.summary.diff.sameCountDifferentIdentities, true);
  assert.match(returned.update.announcement, /Added Beta.*Removed Alpha/);
  assert.deepEqual(returned.summary.diff.removedMissingIds, []);
  const changed = submitPreview(returned, snapshot, ["a", "b"], ["a", "b"]);
  const discarded = controller.returnFromScorePreview(
    searchSnapshot(sampleRows.slice(1)),
    changed,
  );
  assert.equal(discarded.summary.diff.identitiesChanged, false);
  assert.match(discarded.update.announcement, /could not be restored.*a/i);
});

test("preview preserves complete failure in the results, live update and row ranges", () => {
  const snapshot = buildSearchSelection({
    text: page.text,
    combined: { results: [], skipped: [timeout] },
    respondingSources: 0,
  });
  const controller = createPagedSelectionController(page);
  const state = controller.returnFromScorePreview(
    snapshot,
    startSearchPreviewReturn(snapshot),
  );
  assert.equal(state.summary.pageRangeSummary.skippedCount, 1);
  for (const text of [
    state.update.main,
    state.update.announcement,
    state.summary.pageRangeSummary.spoken,
  ]) {
    assert.match(text, /All sources failed/);
    assert.doesNotMatch(text, /Partial results|sources that responded/);
  }
  assert.equal(state.summary.pageRangeSummary.isPartial, false);
});

test("preview carries belt notices, pending sources and unresolved selections from search", () => {
  const snapshot = buildSearchSelection({
    text: page.text,
    combined: { results: [], skipped: [] },
    respondingSources: 1,
    belts: { matches: [], next: "single-items", publicUnavailable: false },
  });
  const controller = createPagedSelectionController(page);
  const state = controller.returnFromScorePreview(
    {
      ...snapshot,
      state: {
        ...snapshot.state,
        pendingSources: ["slow"],
        unresolvedSelectionIds: ["lost"],
      },
    },
    startSearchPreviewReturn(snapshot),
  );
  assert.ok(state.update.main.includes(snapshot.state.beltNotice));
  assert.match(state.update.main, /Still searching.*slow/);
  assert.match(state.update.main, /no longer available: lost/);
});

test("preview distinguishes unverified picks from removals without reselecting them", () => {
  const snapshot = searchSnapshot();
  const controller = createPagedSelectionController({
    ...page,
    rows: snapshot.rows,
    selectedIds: ["a", "c"],
  });
  const preview = submitPreview(controller.state, snapshot, ["a", "c"]);
  const partial = buildSearchSelection({
    text: page.text,
    combined: {
      results: [makeMergedListing("a", "Alpha")],
      skipped: [timeout],
    },
    respondingSources: 1,
  });
  const returned = controller.returnFromScorePreview(partial, preview);
  assert.equal(returned.summary.totalSelectedCount, 1);
  for (const text of [returned.update.main, returned.update.announcement]) {
    assert.doesNotMatch(text, /removed|no longer/i);
    assert.match(text, /could not be checked.*c.*skipped.*slow/i);
  }
  assert.equal(
    controller.refresh(snapshot.state).summary.totalSelectedCount,
    1,
  );
});

test("an update reports both a deliberate deselection and a missing result", () => {
  const controller = createPagedSelectionController({
    ...page,
    selectedIds: ["a", "c"],
  });
  const state = controller.refresh({
    ...page,
    rows: sampleRows.slice(0, 2),
    selectedIds: [],
  });
  assert.match(state.update.announcement, /No longer in results: Gamma/);
  assert.match(state.update.announcement, /Removed Alpha/);
});

test("identifies both sides when two selected rows exchange names", () => {
  const summary = summarizePagedSelection({
    ...page,
    previousRows: sampleRows,
    previousSelectedIds: ["a", "b"],
    rows: [makeRow("a", "Beta"), makeRow("b", "Alpha")],
    selectedIds: ["a", "b"],
  });
  assert.match(
    summary.announcement,
    /Added Beta.*id a.*Alpha.*id b.*Removed Alpha.*id a.*Beta.*id b/,
  );
});

for (const source of ["initialization", "refresh", "preview return"]) {
  test(`paging retains the checked identity when rows from ${source} are reused`, () => {
    const snapshot = searchSnapshot(sampleRows.slice(0, 2));
    const { rows } = snapshot;
    const options = {
      text: snapshot.text,
      rows,
      pageSize: 1,
      selectedIds: ["b"],
    };
    const controller = createPagedSelectionController(options);
    if (source === "refresh") controller.refresh({ text: snapshot.text, rows });
    if (source === "preview return") {
      const preview = submitPreview(controller.state, snapshot, ["b"]);
      controller.returnFromScorePreview(snapshot, preview);
    }

    const original = structuredClone(rows[1]);
    rows[1].name = "Replacement";
    rows[1].sources[0] = "another source";
    const next = act(controller, SELECTION_PAGE_NEXT_ACTION);
    assert.deepEqual(next.summary.pageRows, [original]);
    assert.match(next.update.main, /value="b"[^>]*checked/);
    assert.doesNotMatch(next.update.main, /Replacement/);

    const changed = controller.refresh({ text: snapshot.text, rows });
    assert.equal(changed.summary.totalSelectedCount, 0);
    assert.match(changed.update.announcement, /No longer in results: Beta/);
    assert.doesNotMatch(changed.update.main, /value="b"[^>]*checked/);
  });
}

test("editing a published page cannot change the row or sources used for review and refresh", () => {
  const rows = [makeRow("a", "Alpha"), makeRow("b", "Beta")];
  const controller = createPagedSelectionController({
    ...page,
    rows,
    pageSize: 1,
    selectedIds: ["a"],
  });
  const [published] = controller.state.summary.pageRows;
  published.name = "Replacement";
  published.sources[0] = "another source";
  act(controller, SELECTION_PAGE_NEXT_ACTION);
  const review = act(controller, OFF_PAGE_REVIEW_ACTION);
  assert.match(review.update.main, /Alpha/);
  assert.deepEqual(review.summary.offPageSelected[0].sources, ["skills.sh"]);
  assert.deepEqual(rows[0], makeRow("a", "Alpha"));
  review.summary.offPageSelected[0].sources[0] = "another source";
  rows[0].sources[0] = "another source";
  const changed = controller.refresh({ text: page.text, rows });
  assert.equal(changed.summary.totalSelectedCount, 0);
  assert.match(changed.update.announcement, /No longer in results: Alpha/);
});

test("paging keeps source status and unresolved picks from the last refresh", () => {
  const controller = createPagedSelectionController(page);
  const skipped = [{ ...timeout }];
  const pendingSources = ["pending"];
  const unresolvedSelectionIds = ["lost"];
  controller.refresh({
    ...page,
    selectedIds: ["lost", "unverified"],
    skipped,
    pendingSources,
    unresolvedSelectionIds,
  });
  skipped[0].source = "changed";
  pendingSources.length = 0;
  unresolvedSelectionIds.length = 0;
  const next = act(controller, SELECTION_PAGE_NEXT_ACTION);
  assert.deepEqual(next.summary.missingSelectedIds, ["lost"]);
  assert.match(next.update.announcement, /could not be checked: unverified/);
  assert.match(next.update.announcement, /Still searching: pending/);
  assert.match(next.update.announcement, /Skipped sources: slow/);
});

for (const state of [
  { state: "error", text: page.text, message: "Index unavailable" },
  { state: "loading", text: page.text },
  { state: "empty" },
]) {
  test(`preview return preserves the ${state.state} search view until results arrive`, () => {
    const snapshot = searchSnapshot();
    const controller = createPagedSelectionController({
      ...page,
      rows: snapshot.rows,
      selectedIds: ["a", "c"],
    });
    const preview = submitPreview(controller.state, snapshot, ["a", "c"]);
    const returned = controller.returnFromScorePreview(
      { ...searchSnapshot([]), state },
      preview,
    );
    const expected = searchView(state);
    assert.deepEqual(returned.view, expected);
    assert.equal(returned.update.announcement, expected.announcement);
    assert.equal(returned.summary.announcement, expected.announcement);
    assert.equal(returned.summary.pageRangeSummary.state, state.state);
    assert.deepEqual(returned.summary.pageRows, []);
    assert.equal(returned.summary.totalSelectedCount, 0);
    assert.doesNotMatch(
      returned.update.main,
      /No results|paged-selection-summary|pick-items/,
    );
    assertFocusTargetValid(returned);
    assert.equal(returned.focusTarget.kind, "heading");
    assert.equal(
      controller.handle({
        action: [SELECTION_PAGE_NEXT_ACTION],
        version: [returned.version],
      }).handled,
      false,
    );
    assert.deepEqual(controller.updateSelection(["a"]).view, expected);

    const refreshed = controller.refresh({
      text: page.text,
      rows: snapshot.rows,
    });
    assert.equal(refreshed.summary.pageRangeSummary.state, "results");
    assert.equal(refreshed.summary.totalSelectedCount, 0);
    assert.match(refreshed.update.announcement, /Page 1 of 2/);
    assert.match(refreshed.update.main, /Alpha/);
  });
}
