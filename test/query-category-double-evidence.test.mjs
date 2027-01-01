import assert from "node:assert/strict";
import test from "node:test";
import { searchIndex } from "../packages/core/src/index-search.ts";
import { contrastQueryMatches } from "../packages/core/src/query-match-field-contrast.ts";
import { summarizeQueryMatchOrigins } from "../packages/core/src/query-match-origin-summary.ts";

const marked = (value, origin = "stated") => ({ value, origin });

function entry(id, overrides = {}) {
  return {
    id,
    name: id,
    kind: marked("skill"),
    sources: marked(["synthetic"]),
    private: false,
    mayBeSaved: true,
    ...overrides,
  };
}

test("category text keeps canonical and raw evidence distinct on the shortlist", () => {
  const snapshot = [
    entry("a-canonical-and-raw", {
      category: marked("security", "worked-out"),
      sourceCategories: ["security", "security"],
    }),
    entry("b-canonical-only", {
      category: marked("security", "worked-out"),
    }),
    entry("c-raw-only", { sourceCategories: ["security", "security"] }),
  ];
  const originalSnapshot = structuredClone(snapshot);
  const textQuery = { text: "security security", limit: 3 };
  const originalTextQuery = structuredClone(textQuery);

  const textResult = searchIndex(snapshot, textQuery);
  const textSummary = summarizeQueryMatchOrigins(
    snapshot,
    textResult,
    textQuery,
  );
  const [first, second, third] = textResult.hits;

  assert.deepEqual(
    textResult.hits.map((hit) => hit.id),
    ["a-canonical-and-raw", "b-canonical-only", "c-raw-only"],
  );
  assert.equal(textResult.total, 3);
  assert.deepEqual(
    textResult.hits.map((hit) => hit.matched),
    [
      [{ field: "category", word: "security" }],
      [{ field: "category", word: "security" }],
      [{ field: "category", word: "security" }],
    ],
  );

  assert.deepEqual(contrastQueryMatches(textResult.hits, first.id, second.id), {
    firstId: first.id,
    secondId: second.id,
    commonMatches: [{ field: "category", word: "security" }],
    firstOnlyFields: [],
    secondOnlyFields: [],
    firstOnlyWords: [],
    secondOnlyWords: [],
  });
  assert.deepEqual(textSummary.counts, {
    displayed: 3,
    statedEvidence: 0,
    workedOutOnly: 1,
    unmarkedEvidence: 2,
    filterOnly: 0,
  });
  assert.deepEqual(textSummary.results, [
    {
      id: first.id,
      hitIndex: 0,
      filterOnly: false,
      stated: [],
      workedOut: [{ field: "category", word: "security" }],
      unmarked: [{ field: "category", word: "security" }],
    },
    {
      id: second.id,
      hitIndex: 1,
      filterOnly: false,
      stated: [],
      workedOut: [{ field: "category", word: "security" }],
      unmarked: [],
    },
    {
      id: third.id,
      hitIndex: 2,
      filterOnly: false,
      stated: [],
      workedOut: [],
      unmarked: [{ field: "category", word: "security" }],
    },
  ]);

  const categoryQuery = { filters: { category: "security" } };
  const originalCategoryQuery = structuredClone(categoryQuery);
  const categoryResult = searchIndex(snapshot, categoryQuery);
  const categorySummary = summarizeQueryMatchOrigins(
    snapshot,
    categoryResult,
    categoryQuery,
  );
  assert.deepEqual(
    categoryResult.hits.map((hit) => hit.id),
    ["a-canonical-and-raw", "b-canonical-only"],
  );
  assert.equal(categoryResult.total, 2);
  assert.deepEqual(categorySummary.counts, {
    displayed: 2,
    statedEvidence: 0,
    workedOutOnly: 2,
    unmarkedEvidence: 0,
    filterOnly: 2,
  });

  const combinedQuery = {
    text: "security",
    filters: { category: "security" },
  };
  const originalCombinedQuery = structuredClone(combinedQuery);
  const combinedResult = searchIndex(snapshot, combinedQuery);
  const combinedSummary = summarizeQueryMatchOrigins(
    snapshot,
    combinedResult,
    combinedQuery,
  );
  assert.deepEqual(
    combinedResult.hits.map((hit) => hit.id),
    ["a-canonical-and-raw", "b-canonical-only"],
  );
  assert.equal(combinedResult.total, 2);
  assert.deepEqual(combinedSummary.counts, {
    displayed: 2,
    statedEvidence: 0,
    workedOutOnly: 1,
    unmarkedEvidence: 1,
    filterOnly: 0,
  });
  assert.deepEqual(combinedSummary.results[0].workedOut, [
    { field: "category", word: "security" },
  ]);
  assert.deepEqual(combinedSummary.results[0].unmarked, [
    { field: "category", word: "security" },
  ]);

  assert.deepEqual(snapshot, originalSnapshot);
  assert.deepEqual(textQuery, originalTextQuery);
  assert.deepEqual(categoryQuery, originalCategoryQuery);
  assert.deepEqual(combinedQuery, originalCombinedQuery);
  assert.deepEqual(
    searchIndex(snapshot, textQuery).hits.map((hit) => hit.id),
    textResult.hits.map((hit) => hit.id),
  );
  assert.deepEqual(
    searchIndex([...snapshot].reverse(), textQuery).hits.map((hit) => hit.id),
    textResult.hits.map((hit) => hit.id),
  );
});
