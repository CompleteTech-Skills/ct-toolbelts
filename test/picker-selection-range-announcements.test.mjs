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
  assert.equal(state.summary.pageRangeSummary.outsideVisibleCount, 0);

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
  assert.match(reviewResult.state.update.main, /tool, ToolCo, page 2, row 3/);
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
  assert.match(updated.update.announcement ?? "", /page 2, row 3/);
  assert.match(updated.update.announcement ?? "", /page 1, row 2/);

  // Off-page review shows disambiguating id for repeated names.
  const review = controller.handle({
    action: [OFF_PAGE_REVIEW_ACTION],
    version: [updated.version],
  });
  assert.equal(review.handled, true);
  assert.match(review.state.update.main, /id: id-3/);
  assert.match(review.state.update.main, /page 2, row 3/);

  // Updating with the exact same selection produces no redundant announcement.
  const unchanged = controller.updateSelection(["id-1", "id-3"]);
  assert.equal(unchanged.summary.announcement, null);
  assert.equal(unchanged.update.announcement, null);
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
  assert.match(state.update.main, /No selected rows\./);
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

  let previewReturn = startSearchPreviewReturn(snapshotBefore);
  previewReturn = updateSearchPreviewReturn(previewReturn, snapshotBefore, {
    action: ["pick-items"],
    item: ["s1", "s3"],
  });

  const controller = createPagedSelectionController({
    text: "json",
    rows: snapshotBefore.rows,
    page: 1,
    pageSize: 2,
    selectedIds: ["s1", "s3"],
  });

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
