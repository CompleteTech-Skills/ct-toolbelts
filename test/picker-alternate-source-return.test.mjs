import test from "node:test";
import assert from "node:assert/strict";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  compareSelectionsAcrossQueries,
  readCurrentQueryPicks,
} from "../packages/picker/src/picker-selection-across-queries.ts";
import {
  progressSearchState,
  searchWithProgress,
} from "../packages/picker/src/search-progress-selection.ts";
import {
  compareSelectionSourceCoverage,
  pickerSelectionSourceCoverageView,
} from "../packages/picker/src/picker-selection-source-coverage.ts";
import { searchView } from "../packages/picker/src/search-view.ts";

function row(id, name, sources, provider = "fixture") {
  return {
    id,
    kind: "skill",
    name,
    provider,
    sources,
    trust: "Trust not known",
    scores: [],
  };
}

function checkedIds(html) {
  return [...html.matchAll(/<input\b[^>]*>/g)]
    .filter(
      ([tag]) =>
        /\btype="checkbox"/.test(tag) &&
        /\bname="item"/.test(tag) &&
        /\bchecked/.test(tag),
    )
    .map(([tag]) => tag.match(/\bvalue="([^"]+)"/)?.[1])
    .filter((id) => id !== undefined);
}

test("selection survives through an alternate source and returns without moving to a namesake", async () => {
  const merged = row("skill:merged", "Deploy helper", ["site-a", "site-b"]);
  const onlyA = row("skill:only-a", "Deploy helper", ["site-a"]);
  const namesake = row("skill:namesake", "Deploy helper", ["site-c"], "other");
  assert.notEqual(merged.id, onlyA.id);
  assert.equal(merged.name, onlyA.name);

  const runSearch = (text, selectedIds, answers) =>
    searchWithProgress({
      text,
      input: text,
      timeLimitMs: 100,
      selectedIds,
      sources: Object.entries(answers).map(([source, answer]) => ({
        source,
        search: async () => answer,
      })),
      rowFromResult: (result, source) =>
        row(result.id, result.name, [source], result.provider),
    });
  const completeProgress = await runSearch("format", [merged.id, onlyA.id], {
    "site-a": {
      ok: true,
      results: [
        { id: merged.id, name: merged.name },
        { id: onlyA.id, name: onlyA.name },
      ],
    },
    "site-b": { ok: true, results: [{ id: merged.id, name: merged.name }] },
  });
  const complete = progressSearchState(completeProgress).state;
  assert.deepEqual(checkedIds(renderNodes(completeProgress.view.body)), [
    merged.id,
    onlyA.id,
  ]);

  const partialProgress = await runSearch(
    "format",
    completeProgress.selectedIds,
    {
      "site-a": { ok: false, kind: "offline", message: "ignored" },
      "site-b": { ok: true, results: [{ id: merged.id, name: merged.name }] },
      "site-c": { ok: false, kind: "offline", message: "ignored" },
    },
  );
  const partial = progressSearchState(partialProgress).state;
  assert.deepEqual(partialProgress.selectedIds, completeProgress.selectedIds);
  assert.deepEqual(checkedIds(renderNodes(partialProgress.view.body)), [
    merged.id,
  ]);
  const retryComparison = compareSelectionsAcrossQueries({
    previous: complete,
    current: partial,
  });
  assert.deepEqual(
    retryComparison.stillVisible.map(({ id }) => id),
    [merged.id],
  );
  assert.deepEqual(
    retryComparison.sourceSkipped.map(({ id }) => id),
    [onlyA.id],
  );
  assert.deepEqual(retryComparison.absent, []);
  assert.deepEqual(retryComparison.confirmedDeletions, []);
  assert.equal(
    retryComparison.sourceSkipped[0].skippedSources[0].reason,
    "offline",
  );
  assert.equal(retryComparison.sourceSkipped[0].deletionConfirmed, false);
  assert.deepEqual(checkedIds(renderNodes(retryComparison.view.body)), [
    merged.id,
  ]);

  const partialCoverage = compareSelectionSourceCoverage({
    previousText: complete.text,
    previousSelection: [
      {
        id: merged.id,
        name: merged.name,
        kind: "skill",
        sources: merged.sources,
      },
      { id: onlyA.id, name: onlyA.name, kind: "skill", sources: onlyA.sources },
    ],
    currentState: partial,
  });
  assert.deepEqual(partialCoverage.safeSelectedIds, [merged.id]);
  assert.deepEqual(
    partialCoverage.items.map(({ id, status, foundElsewhere }) => ({
      id,
      status,
      foundElsewhere,
    })),
    [
      { id: merged.id, status: "still-found", foundElsewhere: true },
      { id: onlyA.id, status: "missing-source-skipped", foundElsewhere: false },
    ],
  );
  assert.deepEqual(partialCoverage.items[0].previousSources, [
    "site-a",
    "site-b",
  ]);
  assert.deepEqual(partialCoverage.items[0].currentSources, ["site-b"]);
  assert.deepEqual(partialCoverage.items[0].skippedPreviousSources, [
    { source: "site-a", reason: "offline" },
  ]);
  assert.deepEqual(partialCoverage.items[1].skippedPreviousSources, [
    { source: "site-a", reason: "offline" },
  ]);
  const partialCoverageHtml = renderNodes([
    pickerSelectionSourceCoverageView({
      previousText: complete.text,
      previousSelection: [
        {
          id: merged.id,
          name: merged.name,
          kind: "skill",
          sources: merged.sources,
        },
        {
          id: onlyA.id,
          name: onlyA.name,
          kind: "skill",
          sources: onlyA.sources,
        },
      ],
      currentState: partial,
    }).section,
  ]);
  assert.match(partialCoverageHtml, /Still found elsewhere/);
  assert.match(
    partialCoverageHtml,
    /Availability unresolved \(earlier source skipped\)/,
  );
  assert.match(partialCoverageHtml, /site-a: Offline/);
  assert.doesNotMatch(partialCoverageHtml, /timeout detail|offline detail/);

  const specificRow = row("skill:specific", "TypeScript formatter", ["site-b"]);
  const specificProgress = await runSearch(
    "format typescript",
    partialProgress.selectedIds,
    {
      "site-b": {
        ok: true,
        results: [{ id: specificRow.id, name: specificRow.name }],
      },
      "site-c": {
        ok: true,
        results: [{ id: namesake.id, name: namesake.name, provider: "other" }],
      },
    },
  );
  const specific = progressSearchState(specificProgress).state;
  assert.deepEqual(specificProgress.selectedIds, partialProgress.selectedIds);
  assert.deepEqual(checkedIds(renderNodes(specificProgress.view.body)), []);
  const specificComparison = compareSelectionsAcrossQueries({
    previous: partial,
    current: specific,
  });
  assert.equal(specificComparison.queryChanged, true);
  assert.deepEqual(specificComparison.stillVisible, []);
  assert.deepEqual(
    specificComparison.absent.map(({ id }) => id),
    [merged.id],
  );
  assert.deepEqual(specificComparison.sourceSkipped, []);
  assert.deepEqual(specificComparison.confirmedDeletions, []);
  assert.deepEqual(checkedIds(renderNodes(specificComparison.view.body)), []);
  assert.deepEqual(readCurrentQueryPicks({ item: [namesake.id] }, specific), {
    ok: true,
    ids: [namesake.id],
  });
  assert.deepEqual(readCurrentQueryPicks({ item: [onlyA.id] }, specific), {
    ok: false,
    message: `Unknown item: ${onlyA.id}.`,
  });

  const specificCoverage = compareSelectionSourceCoverage({
    previousText: partial.text,
    previousSelection: [
      { id: merged.id, name: merged.name, kind: "skill", sources: ["site-b"] },
    ],
    currentState: specific,
  });
  assert.equal(specificCoverage.queryChanged, true);
  assert.deepEqual(specificCoverage.safeSelectedIds, []);
  assert.deepEqual(specificCoverage.sanitizedState.selectedIds, []);
  assert.equal(specificCoverage.items[0].status, "query-changed");
  assert.equal(specificCoverage.items[0].availability, "unresolved");
  assert.equal(specificCoverage.items[0].selectedForLoading, false);

  const returnedMerged = row(merged.id, merged.name, ["site-a"]);
  const returnedNamesake = row(namesake.id, namesake.name, ["site-c"], "other");
  const returnedProgress = await runSearch(
    "format",
    specificProgress.selectedIds,
    {
      "site-a": {
        ok: true,
        results: [{ id: returnedMerged.id, name: returnedMerged.name }],
      },
      "site-b": { ok: false, kind: "limit-reached", message: "ignored" },
      "site-c": {
        ok: true,
        results: [
          {
            id: returnedNamesake.id,
            name: returnedNamesake.name,
            provider: "other",
          },
        ],
      },
    },
  );
  const returned = progressSearchState(returnedProgress).state;
  assert.deepEqual(returnedProgress.selectedIds, specificProgress.selectedIds);
  assert.deepEqual(checkedIds(renderNodes(returnedProgress.view.body)), [
    merged.id,
  ]);
  const returnComparison = compareSelectionsAcrossQueries({
    previous: complete,
    current: returned,
  });
  assert.equal(returnComparison.previousQuery, "format");
  assert.equal(returnComparison.currentQuery, "format");
  assert.deepEqual(
    returnComparison.absent.map(({ id }) => id),
    [onlyA.id],
  );
  assert.deepEqual(returnComparison.sourceSkipped, []);
  assert.deepEqual(returnComparison.confirmedDeletions, []);
  assert.deepEqual(checkedIds(renderNodes(returnComparison.view.body)), [
    merged.id,
  ]);

  const returnHtml = renderNodes(returnComparison.view.body);
  assert.doesNotMatch(
    returnHtml,
    new RegExp(`value="${namesake.id}"[^>]*checked`),
  );
  assert.deepEqual(readCurrentQueryPicks({ item: [merged.id] }, returned), {
    ok: true,
    ids: [merged.id],
  });
  assert.deepEqual(readCurrentQueryPicks({ item: [namesake.id] }, returned), {
    ok: true,
    ids: [namesake.id],
  });
  assert.deepEqual(readCurrentQueryPicks({ item: [onlyA.id] }, returned), {
    ok: false,
    message: `Unknown item: ${onlyA.id}.`,
  });
});
