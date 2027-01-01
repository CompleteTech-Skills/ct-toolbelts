import test from "node:test";
import assert from "node:assert/strict";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { selectedScoreCoverageView } from "../packages/picker/src/selected-score-coverage.ts";

function row(id, name, sources, scores = []) {
  return {
    id,
    kind: "skill",
    name,
    provider: null,
    sources,
    trust: "Trust not known",
    scores,
  };
}

function resultsState(rows, skipped = [], selectedIds = []) {
  return { state: "results", text: "format", rows, skipped, selectedIds };
}

function textOf(node) {
  return typeof node === "string" ? node : node.children.map(textOf).join(" ");
}

test("limits per-source coverage to selected IDs and distinguishes listing, attribution, and skips", () => {
  const first = row(
    "a",
    "Same name",
    ["alpha", "beta"],
    [
      { source: "alpha", label: "Stars", value: 0 },
      { source: "other", label: "Rank", value: 2 },
    ],
  );
  const second = row("b", "Same name", ["alpha"], []);
  const unselected = row(
    "c",
    "Unselected gain",
    ["beta"],
    [{ source: "beta", label: "Stars", value: 9 }],
  );
  const view = selectedScoreCoverageView({
    previousText: "format",
    previousSelection: [
      { id: "a", name: "Same name", sources: ["alpha", "beta"] },
      { id: "b", name: "Same name", sources: ["alpha"] },
    ],
    currentState: resultsState(
      [first, second, unselected],
      [{ source: "gamma", reason: "timeout", message: "private detail" }],
      ["a", "b"],
    ),
  });

  assert.equal(view.summary.scores.displayedResults, 2);
  assert.equal(view.summary.scores.scoredResults, 1);
  assert.equal(view.summary.scores.unscoredResults, 1);
  assert.deepEqual(
    view.summary.scores.sources.map((source) => [
      source.source,
      source.listedRows,
      source.scoredRows,
      source.unscoredRows,
      source.unlistedScoredRows,
    ]),
    [
      ["alpha", 2, 1, 1, 0],
      ["beta", 1, 0, 1, 0],
      ["other", 0, 0, 0, 1],
    ],
  );
  const html = renderNodes([view.section]);
  assert.match(html, /2 displayed rows/);
  assert.match(html, /1 with at least one published score/);
  assert.match(html, /1 with no published score/);
  assert.match(html, /scored by other without source listing/);
  assert.match(html, /gamma: Timed out/);
  assert.doesNotMatch(html, /Unselected gain/);
  assert.doesNotMatch(html, /private detail/);
  assert.match(
    view.announcement,
    /2 selected displayed rows: 1 with a published score and 1 with no published score/,
  );
  assert.match(view.announcement, /2 still found/);
  assert.deepEqual(
    accessibilityProblems({
      title: "Selected",
      body: [view.section],
      announcement: view.announcement,
    }),
    [],
  );
});

test("uses selected IDs and preserves offline cached score coverage", () => {
  const cached = row(
    "cached",
    "Cached result",
    ["alpha"],
    [{ source: "alpha", label: "Stars", value: 0 }],
  );
  const state = {
    ...resultsState(
      [cached],
      [{ source: "alpha", reason: "offline" }],
      ["cached"],
    ),
    state: "offline",
  };
  const view = selectedScoreCoverageView({
    previousText: "format",
    previousSelection: [{ id: "cached", sources: ["alpha"] }],
    currentState: state,
  });
  assert.equal(view.summary.scores.state, "offline");
  assert.equal(view.summary.scores.scoredResults, 1);
  const html = renderNodes([view.section]);
  assert.match(html, /Offline saved results/);
  assert.match(html, /alpha \(cached; skipped: Offline\)/);
  assert.match(html, /alpha: Offline/);
  assert.match(
    view.announcement,
    /1 selected displayed row: 1 with a published score and 0 with no published score/,
  );
});

test("reports a selected row missing after refresh without counting newly scored unselected rows", () => {
  const remaining = row("remaining", "Remaining", ["alpha"], []);
  const newResult = row(
    "new",
    "New scored result",
    ["beta"],
    [{ source: "beta", label: "Stars", value: 8 }],
  );
  const view = selectedScoreCoverageView({
    previousText: "format",
    previousSelection: [
      { id: "gone", name: "Gone", sources: ["alpha"] },
      { id: "remaining", name: "Remaining", sources: ["alpha"] },
    ],
    currentState: resultsState(
      [remaining, newResult],
      [],
      ["gone", "remaining"],
    ),
  });
  assert.equal(view.summary.scores.displayedResults, 1);
  assert.equal(view.summary.scores.unscoredResults, 1);
  assert.equal(view.summary.selection.items[0].status, "missing-not-found");
  const html = renderNodes([view.section]);
  assert.match(html, /Gone/);
  assert.match(html, /Not returned by responding sources/);
  assert.doesNotMatch(html, /New scored result/);
  assert.match(
    view.announcement,
    /1 selected displayed row: 0 with a published score and 1 with no published score/,
  );
  assert.match(view.announcement, /1 not returned/);
});

test("renders an empty selection with matching zero counts", () => {
  const view = selectedScoreCoverageView({
    previousText: "format",
    previousSelection: [],
    currentState: resultsState([row("unselected", "Unselected", ["alpha"])]),
  });
  assert.equal(view.summary.scores.displayedResults, 0);
  const html = renderNodes([view.section]);
  assert.match(html, /0 displayed rows/);
  assert.match(html, /No previously selected items to compare/);
  assert.match(
    view.announcement,
    /0 selected displayed rows: 0 with a published score and 0 with no published score/,
  );
  assert.deepEqual(
    accessibilityProblems({
      title: "Selected",
      body: [view.section],
      announcement: view.announcement,
    }),
    [],
  );
});
