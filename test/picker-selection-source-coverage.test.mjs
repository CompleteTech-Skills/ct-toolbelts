import test from "node:test";
import assert from "node:assert/strict";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  compareSelectionSourceCoverage,
  pickerSelectionSourceCoverageView,
  selectionSourceCoverageSection,
} from "../packages/picker/src/picker-selection-source-coverage.ts";

function row(id, name, sources, kind = "skill") {
  return {
    id,
    kind,
    name,
    provider: null,
    sources,
    trust: "Trust not known",
    scores: [],
  };
}

function resultsState(text, rows, skipped = [], selectedIds = undefined) {
  return {
    state: "results",
    text,
    rows,
    skipped,
    ...(selectedIds === undefined ? {} : { selectedIds }),
  };
}

function toView(coverageView) {
  return {
    title: "Selection source coverage",
    body: [coverageView.section],
    announcement: coverageView.announcement,
  };
}

test("distinguishes a merged skill still found elsewhere when one site is skipped", () => {
  const currentRow = row("skill-merged", "Format helper", ["site-b"]);
  const currentState = resultsState(
    "format",
    [currentRow],
    [
      {
        source: "site-a",
        reason: "timeout",
        message: "internal timeout detail",
      },
    ],
    ["skill-merged"],
  );

  const summary = compareSelectionSourceCoverage({
    previousText: "format",
    previousSelection: [
      {
        id: "skill-merged",
        name: "Format helper",
        kind: "skill",
        sources: ["site-a", "site-b"],
      },
    ],
    currentState,
  });

  assert.equal(summary.queryChanged, false);
  assert.deepEqual(summary.safeSelectedIds, ["skill-merged"]);
  assert.deepEqual(summary.preservedRows, [currentRow]);
  assert.equal(summary.items.length, 1);
  assert.deepEqual(summary.items[0], {
    id: "skill-merged",
    name: "Format helper",
    kind: "skill",
    previousSources: ["site-a", "site-b"],
    currentSources: ["site-b"],
    skippedPreviousSources: [{ source: "site-a", reason: "timeout" }],
    foundElsewhere: true,
    status: "still-found",
    availability: "present",
    selectedForLoading: true,
  });

  const rendered = pickerSelectionSourceCoverageView({
    previousText: "format",
    previousSelection: [
      {
        id: "skill-merged",
        name: "Format helper",
        kind: "skill",
        sources: ["site-a", "site-b"],
      },
    ],
    currentState,
  });
  const html = renderNodes([rendered.section]);
  assert.match(html, /Still found elsewhere/);
  assert.match(html, /site-a: Timed out/);
  assert.match(html, /site-b/);
  assert.doesNotMatch(html, /internal timeout detail/);
  assert.match(rendered.announcement, /1 still found/);
  assert.match(rendered.announcement, /1 skipped source/);
  assert.deepEqual(accessibilityProblems(toView(rendered)), []);
});

test("leaves missing rows unresolved when all earlier sources were skipped and excludes them from loading", () => {
  const otherRow = row("skill-other", "Other helper", ["site-c"]);
  const currentState = resultsState(
    "format",
    [otherRow],
    [
      { source: "site-a", reason: "offline", message: "offline detail" },
      { source: "site-b", reason: "sign-in-needed", message: "secret detail" },
    ],
    ["skill-merged", "skill-other"],
  );

  const summary = compareSelectionSourceCoverage({
    previousText: "format",
    previousSelection: [
      {
        id: "skill-merged",
        name: "Format helper",
        kind: "skill",
        sources: ["site-a", "site-b"],
      },
    ],
    currentState,
  });

  assert.deepEqual(summary.safeSelectedIds, []);
  assert.deepEqual(summary.sanitizedState.selectedIds, ["skill-other"]);
  assert.deepEqual(summary.sanitizedState.rows, [otherRow]);
  assert.deepEqual(summary.items[0], {
    id: "skill-merged",
    name: "Format helper",
    kind: "skill",
    previousSources: ["site-a", "site-b"],
    currentSources: [],
    skippedPreviousSources: [
      { source: "site-a", reason: "offline" },
      { source: "site-b", reason: "sign-in-needed" },
    ],
    foundElsewhere: false,
    status: "missing-source-skipped",
    availability: "unresolved",
    selectedForLoading: false,
  });

  const rendered = pickerSelectionSourceCoverageView({
    previousText: "format",
    previousSelection: [
      {
        id: "skill-merged",
        name: "Format helper",
        kind: "skill",
        sources: ["site-a", "site-b"],
      },
    ],
    currentState,
  });
  const html = renderNodes([rendered.section]);
  assert.match(html, /Availability unresolved/);
  assert.match(html, /Not selected for loading/);
  assert.match(html, /site-a: Offline/);
  assert.match(html, /site-b: Sign-in needed/);
  assert.doesNotMatch(html, /secret detail|offline detail/);
  assert.doesNotMatch(html, /checked/);
  assert.deepEqual(accessibilityProblems(toView(rendered)), []);
});

test("handles a local belt with no remote sources alongside skipped remote sites", () => {
  const localBelt = row("belt-local", "Team belt", [], "belt");
  const partialWithLocal = resultsState(
    "team",
    [localBelt],
    [{ source: "remote-a", reason: "limit-reached", message: "429" }],
    ["belt-local"],
  );

  const present = compareSelectionSourceCoverage({
    previousText: "team",
    previousSelection: [
      { id: "belt-local", name: "Team belt", kind: "belt", sources: [] },
    ],
    currentState: partialWithLocal,
  });
  assert.deepEqual(present.safeSelectedIds, ["belt-local"]);
  assert.equal(present.items[0].status, "still-found");
  assert.equal(present.items[0].availability, "present");
  assert.equal(present.items[0].foundElsewhere, false);
  assert.deepEqual(present.items[0].skippedPreviousSources, []);

  const missingUnattributed = compareSelectionSourceCoverage({
    previousText: "team",
    previousSelection: [
      { id: "belt-local", name: "Team belt", kind: "belt", sources: [] },
    ],
    currentState: resultsState(
      "team",
      [],
      [{ source: "remote-a", reason: "not-installed", message: "missing" }],
      ["belt-local"],
    ),
  });
  assert.deepEqual(missingUnattributed.safeSelectedIds, []);
  assert.equal(missingUnattributed.items[0].status, "missing-unresolved");
  assert.equal(missingUnattributed.items[0].availability, "unresolved");
  assert.equal(missingUnattributed.items[0].selectedForLoading, false);

  const section = selectionSourceCoverageSection({
    previousText: "team",
    previousSelection: [
      { id: "belt-local", name: "Team belt", kind: "belt", sources: [] },
    ],
    currentState: resultsState(
      "team",
      [],
      [{ source: "remote-a", reason: "not-installed", message: "missing" }],
    ),
  });
  const html = renderNodes([section]);
  assert.match(html, /Team belt/);
  assert.match(html, /Availability unresolved/);
  assert.match(html, /remote-a: Not installed/);
});

test("tracks identical display names by result ID rather than name", () => {
  const surviving = row("id-two", "Code check", ["beta"]);
  const currentState = resultsState(
    "code",
    [surviving],
    [{ source: "alpha", reason: "bad-response", message: "bad json" }],
    ["id-one", "id-two"],
  );

  const summary = compareSelectionSourceCoverage({
    previousText: "code",
    previousSelection: [
      { id: "id-one", name: "Code check", kind: "skill", sources: ["alpha"] },
      { id: "id-two", name: "Code check", kind: "skill", sources: ["beta"] },
    ],
    currentState,
  });

  assert.deepEqual(summary.safeSelectedIds, ["id-two"]);
  assert.deepEqual(summary.sanitizedState.selectedIds, ["id-two"]);
  assert.equal(summary.items.length, 2);

  const first = summary.items.find((item) => item.id === "id-one");
  const second = summary.items.find((item) => item.id === "id-two");
  assert.equal(first.status, "missing-source-skipped");
  assert.equal(first.selectedForLoading, false);
  assert.equal(second.status, "still-found");
  assert.equal(second.selectedForLoading, true);
});

test("reflects recovery when a previously skipped source responds again", () => {
  const recoveredRows = [row("skill-a", "Lint", ["alpha"])];
  const recoveredState = resultsState(
    "lint",
    recoveredRows,
    [],
    ["skill-a", "skill-gone"],
  );

  const summary = compareSelectionSourceCoverage({
    previousText: "lint",
    previousSelection: [
      { id: "skill-a", name: "Lint", kind: "skill", sources: ["alpha"] },
      {
        id: "skill-gone",
        name: "Removed",
        kind: "skill",
        sources: ["alpha"],
      },
    ],
    currentState: recoveredState,
  });

  assert.deepEqual(summary.skipped, []);
  assert.deepEqual(summary.safeSelectedIds, ["skill-a"]);
  assert.deepEqual(summary.sanitizedState.selectedIds, ["skill-a"]);
  assert.equal(summary.items[0].status, "still-found");
  assert.equal(summary.items[0].availability, "present");
  assert.deepEqual(summary.items[0].skippedPreviousSources, []);
  assert.equal(summary.items[1].status, "missing-not-found");
  assert.equal(summary.items[1].availability, "not-found");
  assert.equal(summary.items[1].selectedForLoading, false);

  const rendered = pickerSelectionSourceCoverageView({
    previousText: "lint",
    previousSelection: [
      { id: "skill-a", name: "Lint", kind: "skill", sources: ["alpha"] },
      {
        id: "skill-gone",
        name: "Removed",
        kind: "skill",
        sources: ["alpha"],
      },
    ],
    currentState: recoveredState,
  });
  const html = renderNodes([rendered.section]);
  assert.match(html, /No source requests were skipped/);
  assert.match(html, /Not returned by responding sources/);
  assert.deepEqual(accessibilityProblems(toView(rendered)), []);
});

test("leaves previous selection unresolved on a different query without mutating current results", () => {
  const newQueryRow = row("new-item", "Formatter", ["alpha"]);
  const currentState = resultsState(
    "format",
    [newQueryRow],
    [{ source: "beta", reason: "error", message: "boom" }],
    ["old-item"],
  );
  const frozenBefore = JSON.stringify(currentState);

  const summary = compareSelectionSourceCoverage({
    previousText: "lint",
    previousSelection: [
      { id: "old-item", name: "Linter", kind: "skill", sources: ["beta"] },
    ],
    currentState,
  });

  assert.equal(summary.queryChanged, true);
  assert.deepEqual(summary.safeSelectedIds, []);
  assert.deepEqual(summary.sanitizedState.selectedIds, []);
  assert.deepEqual(summary.preservedRows, [newQueryRow]);
  assert.equal(summary.items[0].status, "query-changed");
  assert.equal(summary.items[0].availability, "unresolved");
  assert.equal(summary.items[0].selectedForLoading, false);
  assert.equal(JSON.stringify(currentState), frozenBefore);

  const rendered = pickerSelectionSourceCoverageView({
    previousText: "lint",
    previousSelection: [
      { id: "old-item", name: "Linter", kind: "skill", sources: ["beta"] },
    ],
    currentState,
  });
  const html = renderNodes([rendered.section]);
  assert.match(html, /Search query changed/);
  assert.match(html, /Availability unresolved/);
  assert.match(html, /beta: Search failed/);
  assert.doesNotMatch(html, /boom/);
  assert.deepEqual(accessibilityProblems(toView(rendered)), []);
});

test("treats offline cached matches from a skipped source as unresolved and escapes untrusted text", () => {
  const cachedRow = row("xss-id", '<script>alert("x")</script>', ["alpha"]);
  const currentState = {
    state: "offline",
    text: "helper",
    rows: [cachedRow],
    skipped: [{ source: "alpha", reason: "offline", message: "offline" }],
    selectedIds: ["xss-id"],
  };

  const rendered = pickerSelectionSourceCoverageView({
    previousText: "helper",
    previousSelection: [
      {
        id: "xss-id",
        name: '<script>alert("x")</script>',
        kind: "skill",
        sources: ["alpha"],
      },
    ],
    currentState,
  });

  assert.equal(rendered.summary.items[0].status, "still-found");
  assert.equal(rendered.summary.items[0].availability, "unresolved");
  const html = renderNodes([rendered.section]);
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /&lt;script&gt;alert\(&quot;x&quot;\)&lt;\/script&gt;/);
  assert.deepEqual(accessibilityProblems(toView(rendered)), []);
});

test("leaves selection unresolved for empty, loading and error states", () => {
  const previousSelection = [
    { id: "skill-1", name: "Helper", kind: "skill", sources: ["alpha"] },
  ];

  for (const state of [
    { state: "empty" },
    { state: "loading", text: "helper" },
    { state: "error", text: "helper", message: "network down" },
  ]) {
    const summary = compareSelectionSourceCoverage({
      previousText: "helper",
      previousSelection,
      currentState: state,
    });
    assert.deepEqual(summary.safeSelectedIds, []);
    assert.deepEqual(summary.preservedRows, []);
    assert.equal(summary.items[0].status, "unresolved-state");
    assert.equal(summary.items[0].availability, "unresolved");
    assert.equal(summary.items[0].selectedForLoading, false);
  }
});

test("deduplicates repeated previous IDs and source labels", () => {
  const currentState = resultsState(
    "dedupe",
    [],
    [
      { source: "alpha", reason: "timeout", message: "first" },
      { source: "alpha", reason: "offline", message: "second" },
    ],
  );

  const summary = compareSelectionSourceCoverage({
    previousText: "dedupe",
    previousSelection: [
      {
        id: "dup-id",
        name: "Same",
        kind: "skill",
        sources: ["alpha", "alpha", "  "],
      },
      { id: "dup-id", name: "Same", kind: "skill", sources: ["beta"] },
    ],
    currentState,
  });

  assert.equal(summary.items.length, 1);
  assert.deepEqual(summary.items[0].previousSources, ["alpha", "beta"]);
  assert.deepEqual(summary.items[0].skippedPreviousSources, [
    { source: "alpha", reason: "timeout" },
    { source: "alpha", reason: "offline" },
  ]);
});
