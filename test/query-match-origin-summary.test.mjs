import assert from "node:assert/strict";
import test from "node:test";
import { searchIndex } from "../packages/core/src/index-search.ts";
import { summarizeQueryMatchOrigins } from "../packages/core/src/query-match-origin-summary.ts";

const marked = (value, origin = "stated") => ({ value, origin });
const entry = (id, overrides = {}) => ({
  id,
  name: id,
  kind: marked("skill"),
  sources: marked(["synthetic"]),
  private: false,
  mayBeSaved: true,
  ...overrides,
});

test("keeps repeated and mixed stated and worked-out word evidence", () => {
  const snapshot = [
    entry("mixed", {
      name: "Evidence item",
      tasks: marked(
        [
          { verb: "review", object: "audit evidence" },
          { verb: "collect", object: "audit records" },
        ],
        "stated",
      ),
      useCases: marked(["audit trails", "audit reports"], "worked-out"),
    }),
  ];
  const query = { text: "audit audit", limit: 1 };
  const result = searchIndex(snapshot, query);
  const summary = summarizeQueryMatchOrigins(snapshot, result, query);

  assert.equal(
    result.hits[0].matched.filter((match) => match.word === "audit").length,
    2,
  );
  assert.deepEqual(summary.counts, {
    displayed: 1,
    statedEvidence: 1,
    workedOutOnly: 0,
    unmarkedEvidence: 0,
    filterOnly: 0,
  });
  assert.deepEqual(summary.results[0].stated, [
    { field: "task", word: "audit" },
  ]);
  assert.deepEqual(summary.results[0].workedOut, [
    { field: "useCase", word: "audit" },
  ]);
});

test("labels missing detail as unmarked and separates filter-only from inferred matches", () => {
  const snapshot = [
    entry("name-match", { name: "Audit item" }),
    entry("inferred-filter", {
      name: "Other item",
      tasks: marked([{ verb: "audit", object: "records" }], "worked-out"),
    }),
    entry("hidden", {
      name: "Audit hidden item",
      kind: marked("tool"),
    }),
  ];
  const query = { text: "audit", filters: { kind: "skill" }, limit: 1 };
  const result = searchIndex(snapshot, query);
  const summary = summarizeQueryMatchOrigins(snapshot, result, query);

  assert.equal(result.hidden.total, 1);
  assert.equal(summary.counts.displayed, 1);
  assert.equal(summary.results[0].id, "name-match");
  assert.equal(summary.results[0].unmarked.length, 1);
  assert.deepEqual(summary.results[0].stated, [
    { field: "kind", word: "skill" },
  ]);
  assert.equal(
    summary.results.some((reference) => reference.id === "hidden"),
    false,
  );

  const filterQuery = { filters: { task: "audit records" } };
  const filterResult = searchIndex(snapshot, filterQuery);
  const filterSummary = summarizeQueryMatchOrigins(
    snapshot,
    filterResult,
    filterQuery,
  );
  assert.deepEqual(filterSummary.counts, {
    displayed: 1,
    statedEvidence: 0,
    workedOutOnly: 1,
    unmarkedEvidence: 0,
    filterOnly: 1,
  });
  assert.equal(filterSummary.results[0].filterOnly, true);
  assert.deepEqual(filterSummary.results[0].workedOut, [
    { field: "task", word: "audit" },
    { field: "task", word: "records" },
  ]);
});

test("uses kind origin and leaves source category labels unmarked", () => {
  const snapshot = [
    entry("stated-kind", {
      name: "Plain tool",
      kind: marked("skill", "stated"),
      category: marked("security", "stated"),
      sourceCategories: ["audit"],
    }),
    entry("worked-out-kind", {
      name: "Plain tool",
      kind: marked("skill", "worked-out"),
    }),
  ];
  const kindQuery = { filters: { kind: "skill" } };
  const kindResult = searchIndex(snapshot, kindQuery);
  const kindSummary = summarizeQueryMatchOrigins(
    snapshot,
    kindResult,
    kindQuery,
  );

  assert.deepEqual(kindSummary.counts, {
    displayed: 2,
    statedEvidence: 1,
    workedOutOnly: 1,
    unmarkedEvidence: 0,
    filterOnly: 2,
  });
  assert.deepEqual(kindSummary.results[0].stated, [
    { field: "kind", word: "skill" },
  ]);
  assert.deepEqual(kindSummary.results[1].workedOut, [
    { field: "kind", word: "skill" },
  ]);

  const categoryQuery = { text: "audit" };
  const categoryResult = searchIndex(snapshot.slice(0, 1), categoryQuery);
  const categorySummary = summarizeQueryMatchOrigins(
    snapshot.slice(0, 1),
    categoryResult,
    categoryQuery,
  );
  assert.deepEqual(categorySummary.counts, {
    displayed: 1,
    statedEvidence: 0,
    workedOutOnly: 0,
    unmarkedEvidence: 1,
    filterOnly: 0,
  });
  assert.deepEqual(categorySummary.results[0].unmarked, [
    { field: "category", word: "audit" },
  ]);
});

test("preserves primary and source category origins for a mixed text match", () => {
  const snapshot = [
    entry("mixed-category", {
      name: "Category match",
      category: marked("software-development", "worked-out"),
      sourceCategories: ["development-tools"],
    }),
  ];
  const query = { text: "development" };
  const result = searchIndex(snapshot, query);
  const summary = summarizeQueryMatchOrigins(snapshot, result, query);

  assert.deepEqual(summary.counts, {
    displayed: 1,
    statedEvidence: 0,
    workedOutOnly: 0,
    unmarkedEvidence: 1,
    filterOnly: 0,
  });
  assert.deepEqual(summary.results[0].workedOut, [
    { field: "category", word: "development" },
  ]);
  assert.deepEqual(summary.results[0].unmarked, [
    { field: "category", word: "development" },
  ]);
});

test("preserves primary category origin for full-value category filters", () => {
  const snapshot = [
    entry("stated-category", {
      name: "Stated category",
      category: marked("software-development", "stated"),
    }),
    entry("worked-out-category", {
      name: "Worked out category",
      category: marked("software-development", "worked-out"),
    }),
  ];
  const query = { filters: { category: "software-development" } };
  const result = searchIndex(snapshot, query);
  const summary = summarizeQueryMatchOrigins(snapshot, result, query);

  assert.deepEqual(summary.counts, {
    displayed: 2,
    statedEvidence: 1,
    workedOutOnly: 1,
    unmarkedEvidence: 0,
    filterOnly: 2,
  });
  assert.deepEqual(summary.results[0].stated, [
    { field: "category", word: "software-development" },
  ]);
  assert.deepEqual(summary.results[1].workedOut, [
    { field: "category", word: "software-development" },
  ]);
});

test("does not attribute filter-only category hits to source categories", () => {
  const snapshot = [
    entry("worked-out-security", {
      name: "Security item",
      category: marked("security", "worked-out"),
      sourceCategories: ["security"],
    }),
    entry("stated-infrastructure", {
      name: "Infrastructure item",
      category: marked("infrastructure", "stated"),
      sourceCategories: ["infrastructure"],
    }),
  ];
  const query = { filters: { category: "security" } };
  const result = searchIndex(snapshot, query);
  const summary = summarizeQueryMatchOrigins(snapshot, result, query);

  assert.deepEqual(summary.counts, {
    displayed: 1,
    statedEvidence: 0,
    workedOutOnly: 1,
    unmarkedEvidence: 0,
    filterOnly: 1,
  });
  assert.deepEqual(summary.results[0].workedOut, [
    { field: "category", word: "security" },
  ]);
  assert.deepEqual(summary.results[0].unmarked, []);
});

test("uses NFKC when deciding whether a result is filter-only", () => {
  const snapshot = [entry("compatibility", { name: "株式会社" })];
  const query = { text: "㍿" };
  const result = searchIndex(snapshot, query);
  const summary = summarizeQueryMatchOrigins(snapshot, result, query);

  assert.equal(result.hits.length, 1);
  assert.equal(summary.results[0].filterOnly, false);
  assert.equal(summary.counts.filterOnly, 0);
});

test("summarizes only each displayed page and rejects a mismatched snapshot", () => {
  const snapshot = [
    entry("a", { name: "Audit alpha" }),
    entry("b", { name: "Audit beta" }),
    entry("c", { name: "Audit gamma" }),
  ];
  const firstQuery = { text: "audit", limit: 1 };
  const first = searchIndex(snapshot, firstQuery);
  const firstSummary = summarizeQueryMatchOrigins(snapshot, first, firstQuery);
  const nextQuery = { ...firstQuery, offset: first.nextOffset };
  const next = searchIndex(snapshot, nextQuery);
  const nextSummary = summarizeQueryMatchOrigins(snapshot, next, nextQuery);

  assert.equal(firstSummary.counts.displayed, 1);
  assert.equal(firstSummary.results[0].id, "a");
  assert.equal(firstSummary.results[0].hitIndex, 0);
  assert.equal(nextSummary.results[0].id, "b");
  assert.equal(nextSummary.results[0].hitIndex, 0);
  assert.throws(
    () => summarizeQueryMatchOrigins(snapshot.slice(1), first, firstQuery),
    /missing from snapshot/,
  );
});
