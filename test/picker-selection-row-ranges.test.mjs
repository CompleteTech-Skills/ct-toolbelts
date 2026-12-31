import test from "node:test";
import assert from "node:assert/strict";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  renderNodes,
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
import { summarizeSelectionRowRanges } from "../packages/picker/src/picker-selection-row-ranges.ts";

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

function makeView(summary) {
  return {
    title: "Search skills, tools and belts",
    body: [summary.visual],
    announcement: summary.spoken,
  };
}

test("groups contiguous selected rows with endpoint labels and checks visual and spoken output", () => {
  const rows = [
    makeRow("a", "Alpha"),
    makeRow("b", "Beta"),
    makeRow("c", "Gamma"),
    makeRow("d", "Delta"),
    makeRow("e", "Epsilon"),
  ];
  const state = {
    state: "results",
    text: "tools",
    rows,
    skipped: [],
    selectedIds: ["a", "b", "c", "e"],
  };
  const snapshotBefore = structuredClone(state);
  const summary = summarizeSelectionRowRanges(state);

  assert.deepEqual(state, snapshotBefore);
  assert.equal(summary.visibleSelectedCount, 4);
  assert.equal(summary.outsideVisibleCount, 0);
  assert.deepEqual(summary.outsideVisibleIds, []);
  assert.equal(summary.ranges.length, 2);
  assert.deepEqual(summary.ranges[0], {
    startRow: 1,
    endRow: 3,
    startIndex: 0,
    endIndex: 2,
    startId: "a",
    endId: "c",
    startLabel: "Alpha",
    endLabel: "Gamma",
    count: 3,
  });
  assert.deepEqual(summary.ranges[1], {
    startRow: 5,
    endRow: 5,
    startIndex: 4,
    endIndex: 4,
    startId: "e",
    endId: "e",
    startLabel: "Epsilon",
    endLabel: "Epsilon",
    count: 1,
  });

  const view = makeView(summary);
  assert.deepEqual(accessibilityProblems(view), []);

  const html = renderNodes([summary.visual]);
  assert.match(html, /Selected result row ranges/);
  assert.match(html, /Rows 1–3: Alpha to Gamma/);
  assert.match(html, /Row 5: Epsilon/);
  assert.match(html, /0 selected identities outside visible results\./);

  const update = renderUpdate(view);
  assert.equal(update.announcement, summary.spoken);
  assert.match(
    update.announcement,
    /4 visible selected rows in 2 ranges\. Rows 1 to 3: Alpha to Gamma; Row 5: Epsilon\. 0 selected identities outside visible results\./,
  );
  const page = renderPage(view);
  assert.match(page, /aria-live="polite"/);
  assert.match(page, /Rows 1 to 3: Alpha to Gamma/);
});

test("distinguishes duplicate labels with distinct identities", () => {
  const rows = [
    makeRow("id-1", "Format JSON"),
    makeRow("id-2", "Format JSON"),
    makeRow("id-3", "Format JSON"),
  ];
  const state = {
    state: "results",
    text: "format",
    rows,
    skipped: [],
    selectedIds: ["id-2"],
  };
  const summary = summarizeSelectionRowRanges(state);

  assert.equal(summary.visibleSelectedCount, 1);
  assert.equal(summary.outsideVisibleCount, 0);
  assert.equal(summary.ranges.length, 1);
  assert.equal(summary.ranges[0].startRow, 2);
  assert.equal(summary.ranges[0].endRow, 2);
  assert.equal(summary.ranges[0].startId, "id-2");
  assert.equal(summary.ranges[0].endId, "id-2");

  const html = renderNodes([summary.visual]);
  assert.match(html, /Row 2: Format JSON/);
  assert.doesNotMatch(html, /Row 1:/);
  assert.doesNotMatch(html, /Row 3:/);
  assert.match(summary.spoken, /Row 2: Format JSON/);
});

test("reordering rows splits one contiguous range into separate ranges", () => {
  const a = makeRow("a", "Alpha");
  const b = makeRow("b", "Beta");
  const c = makeRow("c", "Gamma");
  const selectedIds = ["a", "b"];

  const combined = summarizeSelectionRowRanges({
    state: "results",
    text: "order",
    rows: [a, b, c],
    skipped: [],
    selectedIds,
  });
  assert.equal(combined.ranges.length, 1);
  assert.match(renderNodes([combined.visual]), /Rows 1–2: Alpha to Beta/);

  const split = summarizeSelectionRowRanges({
    state: "results",
    text: "order",
    rows: [a, c, b],
    skipped: [],
    selectedIds,
  });
  assert.equal(split.ranges.length, 2);
  assert.deepEqual(
    split.ranges.map((r) => [r.startRow, r.endRow, r.startLabel, r.endLabel]),
    [
      [1, 1, "Alpha", "Alpha"],
      [3, 3, "Beta", "Beta"],
    ],
  );

  const html = renderNodes([split.visual]);
  assert.match(html, /Row 1: Alpha/);
  assert.match(html, /Row 3: Beta/);
  assert.match(split.spoken, /2 visible selected rows in 2 ranges\./);
  assert.match(split.spoken, /Row 1: Alpha; Row 3: Beta\./);
});

test("tracks a missing selection outside visible results and updates when it reappears", () => {
  const a = makeRow("a", "Alpha");
  const b = makeRow("b", "Beta");
  const skipped = [
    { source: "skillsmp", reason: "timeout", message: "Timed out" },
  ];

  const partialMissing = summarizeSelectionRowRanges({
    state: "results",
    text: "search",
    rows: [a],
    skipped,
    selectedIds: ["a", "b"],
  });
  assert.equal(partialMissing.isPartial, true);
  assert.equal(partialMissing.isOffline, false);
  assert.equal(partialMissing.skippedCount, 1);
  assert.equal(partialMissing.visibleSelectedCount, 1);
  assert.equal(partialMissing.outsideVisibleCount, 1);
  assert.deepEqual(partialMissing.outsideVisibleIds, ["b"]);

  const missingHtml = renderNodes([partialMissing.visual]);
  assert.match(missingHtml, /Partial results \(1 skipped source\)\./);
  assert.match(missingHtml, /Row 1: Alpha/);
  assert.match(missingHtml, /1 selected identity outside visible results\./);
  assert.match(partialMissing.spoken, /Partial results \(1 skipped source\)\./);
  assert.match(
    partialMissing.spoken,
    /1 selected identity outside visible results\./,
  );

  const reappeared = summarizeSelectionRowRanges({
    state: "results",
    text: "search",
    rows: [a, b],
    skipped: [],
    selectedIds: ["a", "b"],
  });
  assert.equal(reappeared.isPartial, false);
  assert.equal(reappeared.visibleSelectedCount, 2);
  assert.equal(reappeared.outsideVisibleCount, 0);
  assert.deepEqual(reappeared.outsideVisibleIds, []);
  assert.equal(reappeared.ranges.length, 1);
  assert.match(renderNodes([reappeared.visual]), /Rows 1–2: Alpha to Beta/);
  assert.match(
    reappeared.spoken,
    /0 selected identities outside visible results\./,
  );
});

test("reports offline results and offline partial results with skipped sources", () => {
  const rows = [makeRow("a", "Alpha"), makeRow("b", "Beta")];
  const offline = summarizeSelectionRowRanges({
    state: "offline",
    text: "cached",
    rows,
    skipped: [{ source: "skills.sh", reason: "offline", message: "Offline" }],
    selectedIds: ["a", "b", "missing-1", "missing-2"],
  });

  assert.equal(offline.isOffline, true);
  assert.equal(offline.isPartial, true);
  assert.equal(offline.skippedCount, 1);
  assert.equal(offline.visibleSelectedCount, 2);
  assert.equal(offline.outsideVisibleCount, 2);

  const view = makeView(offline);
  assert.deepEqual(accessibilityProblems(view), []);
  const html = renderNodes([offline.visual]);
  assert.match(html, /Offline partial results \(1 skipped source\)\./);
  assert.match(html, /Rows 1–2: Alpha to Beta/);
  assert.match(html, /2 selected identities outside visible results\./);
  assert.match(
    offline.spoken,
    /Offline partial results \(1 skipped source\)\./,
  );
  assert.match(
    offline.spoken,
    /2 selected identities outside visible results\./,
  );
});

test("ignores belt rows as selectable positions and deduplicates repeated selectedIds", () => {
  const rows = [
    makeRow("skill-1", "Lint"),
    makeRow("belt-1", "Starter Belt", { kind: "belt" }),
    makeRow("tool-1", "Formatter", { kind: "tool" }),
  ];
  const summary = summarizeSelectionRowRanges({
    state: "results",
    text: "lint",
    rows,
    skipped: [],
    selectedIds: ["skill-1", "skill-1", "belt-1", "tool-1"],
  });

  assert.equal(summary.totalSelectedIds, 3);
  assert.equal(summary.visibleSelectedCount, 2);
  assert.equal(summary.outsideVisibleCount, 1);
  assert.deepEqual(summary.outsideVisibleIds, ["belt-1"]);
  assert.equal(summary.ranges.length, 2);
  assert.deepEqual(
    summary.ranges.map((r) => [r.startRow, r.endRow, r.startId]),
    [
      [1, 1, "skill-1"],
      [3, 3, "tool-1"],
    ],
  );
});

test("handles empty result lists, empty state, loading state, and error state", () => {
  const emptyResults = summarizeSelectionRowRanges({
    state: "results",
    text: "none",
    rows: [],
    skipped: [],
    selectedIds: ["ghost"],
  });
  assert.equal(emptyResults.visibleSelectedCount, 0);
  assert.equal(emptyResults.outsideVisibleCount, 1);
  assert.deepEqual(emptyResults.ranges, []);
  assert.match(renderNodes([emptyResults.visual]), /No visible results\./);
  assert.match(
    emptyResults.spoken,
    /No visible results\. 1 selected identity outside visible results\./,
  );
  assert.deepEqual(accessibilityProblems(makeView(emptyResults)), []);

  const emptyState = summarizeSelectionRowRanges({ state: "empty" });
  assert.equal(emptyState.state, "empty");
  assert.match(emptyState.spoken, /No search results yet/);
  assert.deepEqual(accessibilityProblems(makeView(emptyState)), []);

  const loadingState = summarizeSelectionRowRanges({
    state: "loading",
    text: "lint",
  });
  assert.equal(loadingState.state, "loading");
  assert.match(loadingState.spoken, /Searching\./);

  const errorState = summarizeSelectionRowRanges({
    state: "error",
    text: "lint",
    message: "Boom",
  });
  assert.equal(errorState.state, "error");
  assert.match(errorState.spoken, /Search failed\./);
});

test("escapes special characters in endpoint labels as plain text", () => {
  const summary = summarizeSelectionRowRanges({
    state: "results",
    text: "xss",
    rows: [makeRow("x1", "<script>alert(1)</script>")],
    skipped: [],
    selectedIds: ["x1"],
  });
  const html = renderNodes([summary.visual]);
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
});
