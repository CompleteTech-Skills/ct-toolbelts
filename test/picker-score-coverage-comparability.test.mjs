import assert from "node:assert/strict";
import test from "node:test";
import { resultScoreComparisonView } from "../packages/picker/src/result-score-comparability.ts";
import {
  FOCUS_COVERAGE_RESULTS_ACTION,
  navigateSourceScoreCoverage,
  pickerSourceScoreCoverageView,
} from "../packages/picker/src/picker-source-score-coverage.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function row(id, name, sources, scores) {
  return {
    id,
    kind: "skill",
    name,
    provider: "Example provider",
    sources,
    trust: "Trust not known",
    scores,
  };
}

function focus(state, source, bucket) {
  const result = navigateSourceScoreCoverage(state, {
    action: [FOCUS_COVERAGE_RESULTS_ACTION],
    text: [state.text],
    source: [source],
    bucket: [bucket],
  });
  assert.equal(result.ok, true);
  return result.target.rowIds;
}

function compareRows(state, ids) {
  assert.equal(ids.length, 2);
  const rowsById = new Map(state.rows.map((item) => [item.id, item]));
  const rows = ids.map((id) => rowsById.get(id));
  assert.ok(rows.every((item) => item !== undefined));
  return renderNodes(resultScoreComparisonView(rows, ids).body);
}

test("coverage focus feeds exact source-attributed comparison rows across a dropped source", () => {
  const cachedRows = [
    row(
      "same-a",
      "Shared listing",
      ["alpha", "beta"],
      [
        { source: "alpha", label: "Quality", value: 0, max: 10 },
        { source: "beta", label: "Rating", value: 4, max: 5 },
      ],
    ),
    row(
      "same-b",
      "Shared listing",
      ["alpha", "beta"],
      [
        { source: "alpha", label: "Quality", value: 7 },
        { source: "beta", label: "Rating", value: 2, max: 10 },
      ],
    ),
    row("empty-a", "Unscored listing A", ["alpha", "beta"], []),
    row("empty-b", "Unscored listing B", ["alpha", "beta"], []),
  ];
  const online = {
    state: "results",
    text: "shared listing",
    rows: cachedRows,
    skipped: [],
    selectedIds: ["same-a", "same-b"],
  };

  assert.deepEqual(focus(online, "alpha", "scored"), ["same-a", "same-b"]);
  const alphaCompared = compareRows(online, focus(online, "alpha", "scored"));
  assert.match(alphaCompared, /Shared listing \(same-a\)/);
  assert.match(alphaCompared, /Shared listing \(same-b\)/);
  assert.match(alphaCompared, /alpha: Quality/);
  assert.match(alphaCompared, /0 \/ 10/);
  assert.match(
    alphaCompared,
    /7 — Not comparable: value type or maximum differs/,
  );
  assert.match(alphaCompared, /beta: Rating 4 \/ 5/);
  assert.match(alphaCompared, /beta: Rating 2 \/ 10/);
  assert.doesNotMatch(alphaCompared, /empty-a|empty-b/);

  const betaCompared = compareRows(online, focus(online, "beta", "scored"));
  assert.match(betaCompared, /beta: Rating/);
  assert.match(betaCompared, /4 \/ 5/);
  assert.match(betaCompared, /2 \/ 10/);
  assert.match(betaCompared, /alpha: Quality 0 \/ 10/);
  assert.match(betaCompared, /alpha: Quality 7 — Not comparable/);
  assert.doesNotMatch(betaCompared, /empty-a|empty-b/);

  const unscoredIds = focus(online, "alpha", "unscored");
  assert.deepEqual(unscoredIds, ["empty-a", "empty-b"]);
  const unscoredCompared = compareRows(online, unscoredIds);
  assert.match(unscoredCompared, /Unscored listing A \(empty-a\)/);
  assert.match(unscoredCompared, /Unscored listing B \(empty-b\)/);
  assert.match(unscoredCompared, /No matching measures/);
  assert.doesNotMatch(unscoredCompared, /same-a|same-b|alpha:|beta:/);

  const offline = {
    state: "offline",
    text: online.text,
    rows: cachedRows,
    skipped: [{ source: "beta", reason: "offline", message: "fixture detail" }],
    selectedIds: ["same-a", "same-b"],
  };
  const coverageHtml = renderNodes(pickerSourceScoreCoverageView(offline).body);
  assert.match(coverageHtml, /beta: Offline/);
  assert.match(coverageHtml, /listed rows with no score/);
  assert.match(coverageHtml, /beta \(cached; skipped: Offline\)/);
  assert.match(coverageHtml, /cached; skipped: Offline/);
  assert.doesNotMatch(coverageHtml, /fixture detail/);

  assert.deepEqual(focus(offline, "beta", "unscored"), ["empty-a", "empty-b"]);
  const cachedBetaIds = focus(offline, "beta", "scored");
  assert.deepEqual(cachedBetaIds, ["same-a", "same-b"]);
  const cachedBetaCompared = compareRows(offline, cachedBetaIds);
  assert.match(cachedBetaCompared, /Shared listing \(same-a\)/);
  assert.match(cachedBetaCompared, /Shared listing \(same-b\)/);
  assert.match(cachedBetaCompared, /beta: Rating/);
  assert.match(cachedBetaCompared, /4 \/ 5/);
  assert.match(cachedBetaCompared, /2 \/ 10/);
  assert.doesNotMatch(cachedBetaCompared, /empty-a|empty-b/);
});
