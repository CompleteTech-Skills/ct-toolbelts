import test from "node:test";
import assert from "node:assert/strict";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { pickerScoreCoverageAfterSourceSplit } from "../packages/picker/src/picker-score-coverage-after-source-split.ts";

function row(id, name, provider, sources, scores = []) {
  return {
    id,
    kind: "skill",
    name,
    provider,
    sources,
    trust: "Unknown",
    scores,
  };
}

function results(rows, options = {}) {
  return {
    state: options.state ?? "results",
    text: "site check",
    rows,
    skipped: options.skipped ?? [],
  };
}

test("recomputes source coverage after a shared result splits and keeps each score on its current row", () => {
  const before = results([
    row(
      "old-shared",
      "Checker",
      "Old provider",
      ["alpha", "beta"],
      [{ source: "alpha", label: "Quality", value: 8, max: 10 }],
    ),
  ]);
  const current = results([
    row(
      "alpha-current",
      "Checker",
      "Alpha Labs",
      ["alpha"],
      [{ source: "alpha", label: "Quality", value: 0, max: 10 }],
    ),
    row(
      "beta-current",
      "Checker",
      "Beta Works",
      ["beta"],
      [{ source: "beta", label: "Rating", value: 9, max: 10 }],
    ),
  ]);

  const view = pickerScoreCoverageAfterSourceSplit({
    previousState: before,
    currentState: current,
    source: "alpha",
  });
  assert.equal(view.summary.previous.listedRows, 1);
  assert.equal(view.summary.previous.scoredRows, 1);
  assert.equal(view.summary.current.listedRows, 1);
  assert.equal(view.summary.current.scoredRows, 1);
  assert.deepEqual(
    view.summary.scoredRows.map((item) => item.id),
    ["alpha-current"],
  );
  assert.deepEqual(view.summary.unscoredRows, []);
  const html = renderNodes([view.section]);
  assert.match(html, /Alpha Labs/);
  assert.match(html, /Quality 0 \/ 10/);
  assert.doesNotMatch(html, /Beta Works: Quality/);
  assert.doesNotMatch(html, /Old provider/);
});

test("reports the selected source unavailable with the current skipped reason and does not carry forward a score", () => {
  const before = results([
    row(
      "shared",
      "Checker",
      "Prior",
      ["alpha", "beta"],
      [{ source: "alpha", label: "Quality", value: 7 }],
    ),
  ]);
  const current = results([row("beta-only", "Checker", "Beta now", ["beta"])], {
    state: "offline",
    skipped: [{ source: "alpha", reason: "offline", message: "offline" }],
  });
  const view = pickerScoreCoverageAfterSourceSplit({
    previousState: before,
    currentState: current,
    source: "alpha",
  });

  assert.equal(view.summary.status, "unavailable");
  assert.equal(view.summary.current.listedRows, 0);
  assert.equal(view.summary.current.scoredRows, 0);
  assert.deepEqual(view.summary.skippedReasons, ["offline"]);
  const html = renderNodes([view.section]);
  assert.match(html, /alpha is unavailable in the current search/);
  assert.match(html, /alpha: Offline/);
  assert.doesNotMatch(html, /Quality 7/);
  assert.match(view.announcement, /offline/);
});

test("counts zero as published and a blank score as missing, then merges source rows again", () => {
  const split = results([
    row(
      "alpha-row",
      "One",
      "Alpha provider",
      ["alpha"],
      [{ source: "alpha", label: "Rank", value: 0 }],
    ),
    row(
      "beta-row",
      "Two",
      "Beta provider",
      ["beta"],
      [{ source: "beta", label: "Rank", value: "   " }],
    ),
  ]);
  const prior = results([]);
  const alpha = pickerScoreCoverageAfterSourceSplit({
    previousState: prior,
    currentState: split,
    source: "alpha",
  });
  const beta = pickerScoreCoverageAfterSourceSplit({
    previousState: prior,
    currentState: split,
    source: "beta",
  });
  assert.equal(alpha.summary.current.scoredRows, 1);
  assert.equal(beta.summary.current.scoredRows, 0);
  assert.equal(beta.summary.current.unscoredRows, 1);
  assert.match(renderNodes([alpha.section]), /Rank 0/);
  assert.doesNotMatch(renderNodes([beta.section]), /Beta provider: Rank/);

  const merged = results([
    row(
      "merged-again",
      "Checker",
      "Merged provider",
      ["alpha", "beta"],
      [{ source: "alpha", label: "Rank", value: 0 }],
    ),
  ]);
  const mergedBeta = pickerScoreCoverageAfterSourceSplit({
    previousState: split,
    currentState: merged,
    source: "beta",
  });
  assert.equal(mergedBeta.summary.current.listedRows, 1);
  assert.equal(mergedBeta.summary.current.scoredRows, 0);
  assert.equal(mergedBeta.summary.current.unscoredRows, 1);
  assert.deepEqual(
    mergedBeta.summary.unscoredRows.map((item) => item.id),
    ["merged-again"],
  );
  assert.match(renderNodes([mergedBeta.section]), /Merged provider/);
  assert.doesNotMatch(renderNodes([mergedBeta.section]), /beta: Rank 0/);
});

test("keeps loading and error states unresolved", () => {
  for (const currentState of [
    { state: "loading", text: "site check" },
    { state: "error", text: "site check", message: "offline" },
  ]) {
    const view = pickerScoreCoverageAfterSourceSplit({
      previousState: results([]),
      currentState,
      source: "alpha",
    });
    assert.equal(view.summary, null);
    assert.match(view.announcement, /unresolved/);
  }
});
