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

function assertSelectionSummary(searchState, expected) {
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
  assert.deepEqual(
    summaryIds,
    expected.map(([id]) => id),
  );
  assert.deepEqual(summaryIds, checkedIds);
  const selectedRows = [
    ...summary.matchAll(/<li data-selected-id="([^"]+)">([\s\S]*?)<\/li>/g),
  ].map(([, id, content]) => [id, content]);
  for (const [index, [id, provider]] of expected.entries()) {
    assert.equal(selectedRows[index]?.[0], id);
    assert.match(selectedRows[index]?.[1] ?? "", new RegExp(provider));
  }
}

function assertInspection(
  searchState,
  expectedRows,
  expectedPageFragments = [],
) {
  const rendered = html(searchMissingScoreInspectionView(searchState));
  for (const fragment of expectedPageFragments)
    assert.ok(rendered.includes(fragment), fragment);
  const rows = [
    ...rendered.matchAll(
      /<li id="missing-metadata-row-(\d+)">([\s\S]*?)(?=<li id="missing-metadata-row-|<\/ol>)/g,
    ),
  ];
  assert.equal(rows.length, expectedRows.length);
  for (const [index, expected] of expectedRows.entries()) {
    const row = rows[index]?.[2] ?? "";
    assert.match(row, new RegExp(expected.provider));
    for (const fragment of expected.includes ?? [])
      assert.ok(row.includes(fragment), `row ${index}: ${fragment}`);
    for (const fragment of expected.excludes ?? [])
      assert.ok(
        !row.includes(fragment),
        `row ${index} unexpectedly includes ${fragment}`,
      );
  }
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
  assertSelectionSummary(partial, [
    ["original", "Original Maintainer"],
    ["comparator", "Tool Maintainer"],
  ]);
  assertInspection(
    partial,
    [
      {
        provider: "Original Maintainer",
        includes: ["catalog-b: Listed this item without a score."],
      },
      {
        provider: "Tool Maintainer",
        includes: ["catalog-b: Listed this item without a score."],
      },
    ],
    ["catalog-a: Timed out"],
  );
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
  assertSelectionSummary(complete, [
    ["original", "Original Maintainer"],
    ["namesake", "Namesake Publisher"],
  ]);
  assertInspection(complete, [
    {
      provider: "Original Maintainer",
      includes: ["catalog-a: Listed this item without a score."],
      excludes: ["Quality 0 / 10"],
    },
    {
      provider: "Namesake Publisher",
      includes: ["Quality 0 / 10"],
      excludes: ["catalog-a: Listed this item without a score."],
    },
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
  assertSelectionSummary(restored, [
    ["original", "Original Maintainer"],
    ["namesake", "Namesake Publisher"],
  ]);
  assertInspection(restored, [
    {
      provider: "Original Maintainer",
      includes: [
        "Quality 8 / 10",
        "catalog-b: Listed this item without a score.",
      ],
      excludes: [
        "catalog-a: Listed this item without a score.",
        "Quality 0 / 10",
      ],
    },
    {
      provider: "Namesake Publisher",
      includes: ["Quality 0 / 10"],
      excludes: ["catalog-a: Listed this item without a score."],
    },
  ]);
});
