import assert from "node:assert/strict";
import test from "node:test";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { pickerSourceScoreCoverageView } from "../packages/picker/src/picker-source-score-coverage.ts";
import { searchMissingScoreInspectionView } from "../packages/picker/src/search-missing-score-inspection.ts";
import { searchView } from "../packages/picker/src/search-view.ts";

const original = {
  id: "original",
  kind: "skill",
  name: "Format helper",
  description: "Formats project files.",
  provider: "Original Maintainer",
  sources: ["catalog-b"],
  trust: "Trust not known",
  scores: [],
};

const comparator = {
  id: "comparator",
  kind: "tool",
  name: "Formatter tool",
  description: "Formats text.",
  provider: "Tool Maintainer",
  sources: ["catalog-b"],
  trust: "Trust not known",
  scores: [],
};

function state(rows, skipped, selectedIds = ["original", "comparator"]) {
  return {
    state: "results",
    text: "format files",
    rows,
    skipped,
    selectedIds,
  };
}

function html(view) {
  return renderNodes(view.body);
}

function assertSelectionSummary(searchState, expectedIds, expectedProviders) {
  const view = searchView(searchState);
  const rendered = html(view);
  const summary = rendered.match(
    /<section id="selection-summary">([\s\S]*?)<\/section>/,
  )?.[1];
  assert.ok(summary, "selection summary is rendered");
  const summaryIds = [...summary.matchAll(/data-selected-id="([^"]+)"/g)].map(
    (match) => match[1],
  );
  const checkedIds = [
    ...rendered.matchAll(
      /<input\b[^>]*name="item"[^>]*value="([^"]*)"[^>]*checked\b[^>]*>/g,
    ),
  ].map((match) => match[1]);
  assert.deepEqual(summaryIds, expectedIds);
  assert.deepEqual(summaryIds, checkedIds);
  for (const provider of expectedProviders)
    assert.match(summary, new RegExp(provider));
}

function assertInspection(searchState, expected) {
  const rendered = html(searchMissingScoreInspectionView(searchState));
  for (const fragment of expected)
    assert.ok(rendered.includes(fragment), fragment);
  assert.match(rendered, /Published score coverage/);
  assert.match(rendered, /Missing metadata/);
}

test("keeps source-specific missing scores distinct from a namesake zero through recovery", () => {
  const partial = state(
    [original, comparator],
    [
      {
        source: "catalog-a",
        reason: "timeout",
        message: "private timeout detail",
      },
    ],
  );
  const partialCoverage = html(pickerSourceScoreCoverageView(partial));
  assert.match(partialCoverage, /catalog-a: Timed out/);
  assert.match(partialCoverage, /Source/);
  assert.match(partialCoverage, /catalog-b/);
  assert.match(partialCoverage, /Listed with no score/);
  assertSelectionSummary(
    partial,
    ["original", "comparator"],
    ["Original Maintainer", "Tool Maintainer"],
  );
  assertInspection(partial, [
    "catalog-a: Timed out",
    "catalog-b: Listed this item without a score",
    "Original Maintainer",
  ]);
  assert.doesNotMatch(partialCoverage, /private timeout detail/);

  const loading = { state: "loading", text: "format files" };
  assert.match(
    html(pickerSourceScoreCoverageView(loading)),
    /Searching for format files/,
  );

  const namesake = {
    id: "namesake",
    kind: "skill",
    name: "Format helper",
    description: "A different helper with the same display name.",
    provider: "Namesake Publisher",
    sources: ["catalog-a"],
    trust: "Trust not known",
    scores: [{ source: "catalog-a", label: "Quality", value: 0, max: 10 }],
  };
  const complete = state(
    [{ ...original, sources: ["catalog-a", "catalog-b"] }, namesake],
    [],
    ["original", "namesake"],
  );
  const completeCoverage = html(pickerSourceScoreCoverageView(complete));
  assert.match(completeCoverage, /catalog-a/);
  assert.match(completeCoverage, /Listed with no score/);
  assert.match(completeCoverage, /result with published score from catalog-a/);
  assert.match(completeCoverage, /1 with at least one published score/);
  assert.match(completeCoverage, /1 with no published score/);
  assertSelectionSummary(
    complete,
    ["original", "namesake"],
    ["Original Maintainer", "Namesake Publisher"],
  );
  assertInspection(complete, [
    "catalog-a: Listed this item without a score",
    "Quality 0 / 10",
    "Original Maintainer",
    "Namesake Publisher",
  ]);

  const restored = state(
    [
      {
        ...original,
        sources: ["catalog-a", "catalog-b"],
        scores: [{ source: "catalog-a", label: "Quality", value: 8, max: 10 }],
      },
      namesake,
    ],
    [],
    ["original", "namesake"],
  );
  const restoredCoverage = html(pickerSourceScoreCoverageView(restored));
  assert.match(
    restoredCoverage,
    /2 results with published score from catalog-a/,
  );
  assert.doesNotMatch(
    restoredCoverage,
    /catalog-a: Listed this item without a score/,
  );
  assertSelectionSummary(
    restored,
    ["original", "namesake"],
    ["Original Maintainer", "Namesake Publisher"],
  );
  assertInspection(restored, [
    "Quality 8 / 10",
    "Quality 0 / 10",
    "Original Maintainer",
    "Namesake Publisher",
  ]);
});
