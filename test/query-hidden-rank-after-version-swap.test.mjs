import assert from "node:assert/strict";
import test from "node:test";
import { searchIndex } from "../packages/core/src/index-search.ts";
import { queryHiddenToVisibleRank } from "../packages/core/src/query-hidden-to-visible-rank.ts";
import { compareQueryResultVersions } from "../packages/core/src/query-result-version-drift.ts";

const marked = (value, origin = "stated") => ({ value, origin });

function entry(id, overrides = {}) {
  return {
    id,
    name: overrides.name,
    kind: marked(overrides.kind ?? "belt"),
    sources: marked(["synthetic-catalog"]),
    private: false,
    mayBeSaved: true,
    ...(overrides.category === undefined
      ? {}
      : {
          category: marked(
            overrides.category,
            overrides.categoryOrigin ?? "stated",
          ),
        }),
    ...(overrides.description === undefined
      ? {}
      : { description: overrides.description }),
    ...(overrides.tasks === undefined
      ? {}
      : { tasks: marked(overrides.tasks) }),
  };
}

test("recomputes hidden-match rank after an entry version swap", () => {
  const before = [
    entry("belt:alpha", {
      name: "Invoice",
      description: "Synthetic review helper.",
      category: "testing-and-quality",
    }),
    entry("belt:bravo", {
      name: "Invoice",
      description: "Synthetic review helper.",
      category: "testing-and-quality",
    }),
    entry("belt:charlie", {
      name: "Invoice",
      description: "Synthetic review helper.",
      category: "testing-and-quality",
    }),
    entry("belt:target", {
      name: "Invoice",
      category: "documents-and-files",
      categoryOrigin: "worked-out",
    }),
    entry("skill:other-filter", {
      name: "Invoice review",
      kind: "skill",
      category: "documents-and-files",
    }),
  ];
  const after = [
    ...before.slice(0, 3),
    entry("belt:target", {
      name: "Invoice review",
      category: "testing-and-quality",
      description: "Revised synthetic entry version",
      tasks: [{ verb: "review", object: "invoices" }],
    }),
    before[4],
  ];
  const query = {
    text: "invoice review",
    filters: { kind: "belt", category: "testing-and-quality" },
    limit: 3,
    offset: 0,
  };
  const relaxedQuery = {
    text: query.text,
    filters: { kind: "belt" },
    limit: query.limit,
    offset: 0,
  };

  const beforeOriginal = searchIndex(before, query);
  const prediction = queryHiddenToVisibleRank(
    before,
    query,
    "belt:target",
    "category",
  );
  const beforeRelaxed = searchIndex(before, {
    ...relaxedQuery,
    offset: prediction.pageOffset,
  });
  assert.equal(prediction.status, "visible");
  assert.deepEqual(prediction.originalPage, beforeOriginal);
  const predictedHit = beforeRelaxed.hits[prediction.positionOnPage - 1];
  assert.ok(predictedHit);
  assert.deepEqual(
    {
      id: predictedHit.id,
      line: predictedHit.line,
      matched: predictedHit.matched,
      rank: prediction.rank,
      page: prediction.page,
      positionOnPage: prediction.positionOnPage,
    },
    {
      id: "belt:target",
      line: prediction.line,
      matched: prediction.matched,
      rank: 4,
      page: 2,
      positionOnPage: 1,
    },
  );
  assert.deepEqual(
    beforeRelaxed.hits.map((hit) => hit.id),
    ["belt:target"],
  );
  const beforeTarget = searchIndex([before[3]], relaxedQuery);
  assert.equal(beforeTarget.hits[0].id, prediction.id);
  assert.deepEqual(beforeTarget.hits[0].matched, prediction.matched);

  const drift = compareQueryResultVersions(before, after, query);
  const freshBefore = searchIndex(before, query);
  const freshAfter = searchIndex(after, query);
  assert.deepEqual(
    drift.beforeFirstPageIds,
    freshBefore.hits.map((hit) => hit.id),
  );
  assert.deepEqual(
    drift.afterFirstPageIds,
    freshAfter.hits.map((hit) => hit.id),
  );
  assert.equal(drift.beforeTotal, freshBefore.total);
  assert.equal(drift.afterTotal, freshAfter.total);
  assert.equal(drift.beforeHiddenTotal, freshBefore.hidden.total);
  assert.equal(drift.afterHiddenTotal, freshAfter.hidden.total);
  assert.deepEqual(drift.entrants, [
    {
      id: "belt:target",
      name: "Invoice review",
      line: freshAfter.hits.find((hit) => hit.id === "belt:target").line,
      newRank: 1,
      onFirstPage: true,
      reason: "unhidden",
    },
  ]);
  assert.deepEqual(drift.firstPageCrossings.entered, []);
  assert.deepEqual(
    drift.firstPageCrossings.exited.map((item) => item.id),
    ["belt:charlie"],
  );
  assert.equal(drift.firstPageCrossings.exited[0].oldRank, 3);
  assert.equal(drift.firstPageCrossings.exited[0].newRank, 4);
  assert.deepEqual(drift.hiddenDepartures, [
    {
      id: "belt:target",
      name: "Invoice",
      line: prediction.line,
      hiddenBy: ["category"],
      reason: "unhidden",
      newRank: 1,
    },
  ]);
  const currentRelaxed = searchIndex(after, relaxedQuery);
  assert.deepEqual(
    currentRelaxed.hidden.best.map((hit) => ({
      id: hit.id,
      hiddenBy: hit.hiddenBy,
    })),
    [{ id: "skill:other-filter", hiddenBy: ["kind"] }],
  );
  const currentTarget = currentRelaxed.hits.find(
    (hit) => hit.id === "belt:target",
  );
  assert.ok(currentTarget);
  assert.equal(currentTarget.id, "belt:target");
  assert.equal(currentRelaxed.hits[0].id, "belt:target");
  const currentRelaxedSecondPage = searchIndex(after, {
    ...relaxedQuery,
    offset: 3,
  });
  assert.equal(currentRelaxedSecondPage.hits[0].id, "belt:charlie");
  const currentPrediction = queryHiddenToVisibleRank(
    after,
    query,
    "belt:target",
    "category",
  );
  assert.deepEqual(currentPrediction, {
    status: "no-match",
    id: "belt:target",
    relaxedFilter: "category",
    reason: "already-visible",
    originalPage: freshAfter,
  });
  const freshCurrentTarget = searchIndex([after[3]], relaxedQuery).hits[0];
  assert.deepEqual(currentTarget, freshCurrentTarget);
  assert.deepEqual(currentTarget.matched, [
    { field: "kind", word: "belt" },
    { field: "name", word: "invoice" },
    { field: "task", word: "invoice" },
    { field: "name", word: "review" },
    { field: "task", word: "review" },
  ]);
});
