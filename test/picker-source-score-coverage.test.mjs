import test from "node:test";
import assert from "node:assert/strict";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { searchView } from "../packages/picker/src/search-view.ts";
import {
  FOCUS_COVERAGE_RESULTS_ACTION,
  navigateSourceScoreCoverage,
  pickerSourceScoreCoverageView,
  sourceScoreCoverageSection,
  summarizeSourceScoreCoverage,
} from "../packages/picker/src/picker-source-score-coverage.ts";

function row(id, name, sources, scores = [], extra = {}) {
  return {
    id,
    kind: "skill",
    name,
    provider: null,
    sources,
    trust: "Trust not known",
    scores,
    ...extra,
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

test("counts zero-valued scores as published and deduplicates multiple and duplicate measures per row", () => {
  const state = resultsState(
    "format",
    [
      row(
        "r1",
        "Zero score skill",
        ["alpha"],
        [
          { source: "alpha", label: "Stars", value: 0 },
          { source: "alpha", label: "Stars", value: 0 },
          { source: "alpha", label: "Rating", value: 0, max: 5 },
        ],
      ),
      row(
        "r2",
        "Incompatible scale skill",
        ["alpha"],
        [
          { source: "alpha", label: "Rating", value: "A" },
          { source: "alpha", label: "Rating", value: 4, max: 10 },
        ],
      ),
      row("r3", "No score skill", ["alpha"], []),
      row(
        "r4",
        "Blank string score skill",
        ["alpha"],
        [{ source: "alpha", label: "Rating", value: "   " }],
      ),
    ],
    [],
    ["r1", "r3"],
  );

  const summary = summarizeSourceScoreCoverage(state);
  assert.deepEqual(summary, {
    state: "results",
    text: "format",
    displayedResults: 4,
    scoredResults: 2,
    unscoredResults: 2,
    unattributedResults: 0,
    sources: [
      {
        source: "alpha",
        listedRows: 4,
        scoredRows: 2,
        unscoredRows: 2,
        unlistedScoredRows: 0,
        listedRowIds: ["r1", "r2", "r3", "r4"],
        scoredRowIds: ["r1", "r2"],
        unscoredRowIds: ["r3", "r4"],
        unlistedScoredRowIds: [],
        skippedReasons: [],
      },
    ],
    skipped: [],
    selectedIds: ["r1", "r3"],
  });

  const view = pickerSourceScoreCoverageView(state);
  assert.deepEqual(accessibilityProblems(view), []);
  const html = renderNodes(view.body);
  assert.match(html, /4 displayed rows/);
  assert.match(html, /2 with at least one published score/);
  assert.match(html, /2 with no published score/);
  assert.match(html, /Incompatible scales are not combined/);
  assert.match(html, /trust is not inferred/i);
  assert.match(html, /No source requests were skipped/);
});

test("counts one result listed by several sources independently per site", () => {
  const state = resultsState("lint", [
    row(
      "shared-1",
      "Shared linter",
      ["alpha", "beta", "alpha"],
      [
        { source: "alpha", label: "Stars", value: 12 },
        { source: "alpha", label: "Downloads", value: 99 },
      ],
    ),
    row(
      "shared-2",
      "Second shared linter",
      ["alpha", "beta"],
      [
        { source: "alpha", label: "Stars", value: 0 },
        { source: "beta", label: "Quality", value: 3, max: 5 },
      ],
    ),
    row(
      "unlisted-score",
      "Cross-scored helper",
      ["alpha"],
      [{ source: "gamma", label: "Rank", value: 1, max: 10 }],
    ),
  ]);

  const summary = summarizeSourceScoreCoverage(state);
  assert.equal(summary.displayedResults, 3);
  assert.equal(summary.scoredResults, 3);
  assert.equal(summary.unscoredResults, 0);
  assert.deepEqual(summary.sources, [
    {
      source: "alpha",
      listedRows: 3,
      scoredRows: 2,
      unscoredRows: 1,
      unlistedScoredRows: 0,
      listedRowIds: ["shared-1", "shared-2", "unlisted-score"],
      scoredRowIds: ["shared-1", "shared-2"],
      unscoredRowIds: ["unlisted-score"],
      unlistedScoredRowIds: [],
      skippedReasons: [],
    },
    {
      source: "beta",
      listedRows: 2,
      scoredRows: 1,
      unscoredRows: 1,
      unlistedScoredRows: 0,
      listedRowIds: ["shared-1", "shared-2"],
      scoredRowIds: ["shared-2"],
      unscoredRowIds: ["shared-1"],
      unlistedScoredRowIds: [],
      skippedReasons: [],
    },
    {
      source: "gamma",
      listedRows: 0,
      scoredRows: 0,
      unscoredRows: 0,
      unlistedScoredRows: 1,
      listedRowIds: [],
      scoredRowIds: [],
      unscoredRowIds: [],
      unlistedScoredRowIds: ["unlisted-score"],
      skippedReasons: [],
    },
  ]);

  const html = renderNodes([sourceScoreCoverageSection(state)]);
  assert.match(html, /Scored, not listed/);
});

test("reserves generated source slugs so every navigation button ID is unique", () => {
  const state = resultsState("lint", [
    row("r1", "One", ["alpha", "alpha!", "alpha-1"]),
  ]);
  const view = pickerSourceScoreCoverageView(state);
  assert.deepEqual(accessibilityProblems(view), []);
  const html = renderNodes(view.body);
  assert.match(html, /id="coverage-alpha-listed"/);
  assert.match(html, /id="coverage-alpha-1-listed"/);
  assert.match(html, /id="coverage-alpha-2-listed"/);
});

test("keeps offline saved results and partial responses separate from skipped sources", () => {
  const offlineState = {
    state: "offline",
    text: "deploy",
    rows: [
      row(
        "c1",
        "Cached with score",
        ["alpha"],
        [{ source: "alpha", label: "Stars", value: 5 }],
      ),
      row("c2", "Cached unscored", ["alpha"], []),
    ],
    skipped: [
      { source: "alpha", reason: "offline", message: "internal detail" },
      { source: "beta", reason: "timeout", message: "secret timeout" },
    ],
    selectedIds: ["c1"],
  };

  const offlineSummary = summarizeSourceScoreCoverage(offlineState);
  assert.equal(offlineSummary.state, "offline");
  assert.deepEqual(offlineSummary.sources[0].skippedReasons, ["offline"]);
  assert.deepEqual(offlineSummary.skipped, [
    { source: "alpha", reason: "offline", label: "Offline" },
    { source: "beta", reason: "timeout", label: "Timed out" },
  ]);

  const offlineView = pickerSourceScoreCoverageView(offlineState);
  assert.deepEqual(accessibilityProblems(offlineView), []);
  const offlineHtml = renderNodes(offlineView.body);
  assert.match(offlineHtml, /Offline saved results/);
  assert.match(offlineHtml, /alpha: Offline/);
  assert.match(offlineHtml, /beta: Timed out/);
  assert.match(
    offlineHtml,
    /counted separately from listed rows with no score/,
  );
  assert.doesNotMatch(offlineHtml, /internal detail/);
  assert.doesNotMatch(offlineHtml, /secret timeout/);

  const partialState = resultsState(
    "deploy",
    [row("p1", "Partial item", ["alpha"], [])],
    [{ source: "gamma", reason: "sign-in-needed", message: "token missing" }],
    ["p1"],
  );
  const partialHtml = renderNodes([sourceScoreCoverageSection(partialState)]);
  assert.match(partialHtml, /Partial results/);
  assert.match(partialHtml, /gamma: Sign-in needed/);
  assert.doesNotMatch(partialHtml, /token missing/);
  assert.doesNotMatch(partialHtml, /beta: Timed out/);

  const replacedQuery = resultsState(
    "test",
    [
      row(
        "n1",
        "New query item",
        ["delta"],
        [{ source: "delta", label: "Stars", value: 2 }],
      ),
    ],
    [],
    [],
  );
  const replacedHtml = renderNodes([sourceScoreCoverageSection(replacedQuery)]);
  assert.match(replacedHtml, /delta/);
  assert.match(replacedHtml, /No source requests were skipped/);
  assert.doesNotMatch(replacedHtml, /alpha/);
  assert.doesNotMatch(replacedHtml, /gamma/);

  const staleNav = navigateSourceScoreCoverage(replacedQuery, {
    action: [FOCUS_COVERAGE_RESULTS_ACTION],
    text: ["deploy"],
    source: ["alpha"],
    bucket: ["unscored"],
  });
  assert.equal(staleNav.ok, false);
  assert.deepEqual(staleNav.state.selectedIds, []);
});

test("navigates by keyboard to matching results without modifying selectedIds", () => {
  const state = resultsState(
    "lint",
    [
      row(
        "r0",
        "First",
        ["alpha"],
        [{ source: "alpha", label: "Stars", value: 1 }],
      ),
      row("r1", "Second", ["alpha"], []),
      row("r2", "Third", ["beta"], []),
    ],
    [],
    ["r0", "r2"],
  );
  const beforeSelected = [...state.selectedIds];

  const nav = navigateSourceScoreCoverage(state, {
    action: [FOCUS_COVERAGE_RESULTS_ACTION],
    text: ["lint"],
    source: ["alpha"],
    bucket: ["unscored"],
  });

  assert.equal(nav.ok, true);
  assert.deepEqual(nav.state.selectedIds, beforeSelected);
  assert.deepEqual(state.selectedIds, beforeSelected);
  assert.deepEqual(nav.target.rowIds, ["r1"]);
  assert.deepEqual(nav.target.targetElementIds, ["result-1"]);
  assert.equal(nav.target.focusId, "result-item-1");
  const searchHtml = renderNodes(searchView(state).body);
  assert.match(searchHtml, /id="result-item-1"/);
  assert.match(nav.target.announcement, /Selection unchanged/);

  const view = pickerSourceScoreCoverageView(state, {
    activeTarget: nav.target,
  });
  assert.deepEqual(accessibilityProblems(view), []);
  const html = renderNodes(view.body);
  assert.match(html, /Focused results/);
  assert.match(html, /Second \(r1\)/);
  assert.match(html, /result-1/);
});

test("returns the focusable View belt control for belt navigation", () => {
  const state = resultsState("lint", [
    row("belt-1", "First belt", ["alpha"], [], { kind: "belt" }),
  ]);
  const nav = navigateSourceScoreCoverage(state, {
    action: [FOCUS_COVERAGE_RESULTS_ACTION],
    text: ["lint"],
    source: ["alpha"],
    bucket: ["listed"],
  });

  assert.equal(nav.ok, true);
  assert.equal(nav.target.targetElementIds[0], "result-0");
  assert.equal(nav.target.focusId, "view-belt-0");
  assert.match(renderNodes(searchView(state).body), /id="view-belt-0"/);
});

test("revalidates active navigation after same-query result refreshes", () => {
  const original = resultsState("lint", [
    row("a", "First", ["alpha"], []),
    row("b", "Second", ["alpha"], []),
  ]);
  const nav = navigateSourceScoreCoverage(original, {
    action: [FOCUS_COVERAGE_RESULTS_ACTION],
    text: ["lint"],
    source: ["alpha"],
    bucket: ["listed"],
  });
  assert.equal(nav.ok, true);

  const refreshed = resultsState("lint", [row("b", "Second", ["alpha"], [])]);
  const view = pickerSourceScoreCoverageView(refreshed, {
    activeTarget: nav.target,
  });
  const html = renderNodes(view.body);
  assert.doesNotMatch(html, /Focused results/);
  assert.doesNotMatch(html, /result-1/);
  assert.match(view.announcement, /1 displayed row/);
  assert.doesNotMatch(view.announcement, /Focused 2 results/);

  const emptyRefresh = resultsState("lint", []);
  const emptyView = pickerSourceScoreCoverageView(emptyRefresh, {
    activeTarget: nav.target,
  });
  assert.doesNotMatch(renderNodes(emptyView.body), /Focused results/);
  assert.doesNotMatch(emptyView.announcement, /Focused 2 results/);
});

test("keeps full navigation button ids unique across source and bucket names", () => {
  const state = resultsState("lint", [
    row(
      "r1",
      "First",
      ["x-unlisted"],
      [{ source: "x-unlisted", label: "Stars", value: 1 }],
    ),
    row("r2", "Second", ["x"], []),
    row("r3", "Third", ["other"], [{ source: "x", label: "Stars", value: 1 }]),
  ]);
  const view = pickerSourceScoreCoverageView(state);
  assert.deepEqual(accessibilityProblems(view), []);
  const html = renderNodes(view.body);
  const ids = [...html.matchAll(/id="([^"]+)"/g)].map((match) => match[1]);
  assert.equal(ids.length, new Set(ids).size);
});

test("rejects invalid navigation actions and escapes plain text safely", () => {
  const state = resultsState(
    "lint",
    [
      row(
        "xss",
        "<script>alert(1)</script>",
        ["<img src=x onerror=alert(1)>"],
        [],
      ),
    ],
    [],
    ["xss"],
  );

  const badAction = navigateSourceScoreCoverage(state, {
    action: ["pick-items"],
    text: ["lint"],
    source: ["<img src=x onerror=alert(1)>"],
    bucket: ["unscored"],
  });
  assert.equal(badAction.ok, false);
  assert.deepEqual(badAction.state.selectedIds, ["xss"]);

  const badBucket = navigateSourceScoreCoverage(state, {
    action: [FOCUS_COVERAGE_RESULTS_ACTION],
    text: ["lint"],
    source: ["<img src=x onerror=alert(1)>"],
    bucket: ["trust"],
  });
  assert.equal(badBucket.ok, false);
  assert.deepEqual(badBucket.state.selectedIds, ["xss"]);

  const view = pickerSourceScoreCoverageView(state);
  assert.deepEqual(accessibilityProblems(view), []);
  const html = renderNodes(view.body);
  assert.doesNotMatch(html, /<img\b/i);
  assert.doesNotMatch(html, /<script\b/i);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
});

test("handles empty, loading and error states without stale coverage", () => {
  assert.equal(summarizeSourceScoreCoverage({ state: "empty" }), null);
  assert.equal(sourceScoreCoverageSection({ state: "empty" }), null);
  assert.equal(
    sourceScoreCoverageSection({ state: "loading", text: "lint" }),
    null,
  );
  assert.equal(
    sourceScoreCoverageSection({
      state: "error",
      text: "lint",
      message: "network error",
    }),
    null,
  );

  for (const state of [
    { state: "empty" },
    { state: "loading", text: "lint" },
    { state: "error", text: "lint", message: "network error" },
  ]) {
    const view = pickerSourceScoreCoverageView(state);
    assert.deepEqual(accessibilityProblems(view), []);
  }
});
