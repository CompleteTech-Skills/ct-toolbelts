import assert from "node:assert/strict";
import test from "node:test";
import { searchIndex } from "../packages/core/src/index-search.ts";
import { contrastQueryMatches } from "../packages/core/src/query-match-field-contrast.ts";

const marked = (value) => ({ value, origin: "stated" });

function entry(id, overrides = {}) {
  return {
    id,
    name: `${id} item`,
    kind: marked("skill"),
    sources: marked(["example"]),
    private: false,
    mayBeSaved: true,
    ...overrides,
  };
}

function contrast(entries, query, firstId, secondId) {
  const page = searchIndex(entries, query).hits;
  return contrastQueryMatches(page, firstId, secondId);
}

test("contrasts shared query words matched in task and description fields", () => {
  const result = contrast(
    [
      entry("task", {
        tasks: marked([{ verb: "convert", object: "PDF files" }]),
      }),
      entry("description", { description: "Convert PDF files quickly." }),
    ],
    { text: "convert pdf" },
    "task",
    "description",
  );

  assert.deepEqual(result, {
    firstId: "task",
    secondId: "description",
    commonMatches: [],
    firstOnlyFields: ["task"],
    secondOnlyFields: ["description"],
    firstOnlyWords: [],
    secondOnlyWords: [],
  });
});

test("keeps category and use-case evidence distinct for mixed queries", () => {
  const result = contrast(
    [
      entry("first", {
        category: marked("documents-and-files"),
        useCases: marked(["prepare reports"]),
      }),
      entry("second", {
        category: marked("documents-and-files"),
        useCases: marked(["prepare dashboards"]),
      }),
    ],
    { text: "documents prepare reports dashboards" },
    "first",
    "second",
  );

  assert.deepEqual(result.commonMatches, [
    { field: "category", word: "documents" },
    { field: "useCase", word: "prepare" },
  ]);
  assert.deepEqual(result.firstOnlyWords, ["reports"]);
  assert.deepEqual(result.secondOnlyWords, ["dashboards"]);
});

test("compares filter-only hits using the filter words returned by search", () => {
  const result = contrast(
    [
      entry("first", {
        tasks: marked([{ verb: "convert", object: "PDF files" }]),
      }),
      entry("second", {
        tasks: marked([{ verb: "convert", object: "PDF files" }]),
      }),
    ],
    { filters: { task: "convert pdf" } },
    "first",
    "second",
  );

  assert.deepEqual(result.commonMatches, [
    { field: "task", word: "convert" },
    { field: "task", word: "pdf" },
  ]);
  assert.deepEqual(result.firstOnlyFields, []);
  assert.deepEqual(result.secondOnlyWords, []);
});

test("deduplicates repeated pairs but retains a word matched in multiple fields", () => {
  const result = contrastQueryMatches(
    [
      {
        id: "first",
        line: "first",
        matched: [
          { field: "task", word: "PDF" },
          { field: "task", word: "PDF" },
          { field: "description", word: "PDF" },
          { field: "name", word: "reports" },
        ],
      },
      {
        id: "second",
        line: "second",
        matched: [
          { field: "task", word: "PDF" },
          { field: "description", word: "PDF" },
          { field: "category", word: "safety" },
        ],
      },
    ],
    "first",
    "second",
  );

  assert.deepEqual(result.commonMatches, [
    { field: "task", word: "PDF" },
    { field: "description", word: "PDF" },
  ]);
  assert.deepEqual(result.firstOnlyFields, ["name"]);
  assert.deepEqual(result.secondOnlyFields, ["category"]);
  assert.deepEqual(result.firstOnlyWords, ["reports"]);
  assert.deepEqual(result.secondOnlyWords, ["safety"]);
});

test("returns empty differences for identical evidence and undefined outside the page", () => {
  const hit = {
    id: "same",
    line: "same",
    matched: [{ field: "task", word: "convert" }],
  };
  const result = contrastQueryMatches(
    [hit, { ...hit, id: "copy" }],
    "same",
    "copy",
  );
  assert.deepEqual(result.commonMatches, [{ field: "task", word: "convert" }]);
  assert.deepEqual(result.firstOnlyFields, []);
  assert.deepEqual(result.secondOnlyFields, []);
  assert.deepEqual(result.firstOnlyWords, []);
  assert.deepEqual(result.secondOnlyWords, []);
  assert.equal(contrastQueryMatches([hit], "same", "outside"), undefined);
});
