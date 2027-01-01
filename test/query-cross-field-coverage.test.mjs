import assert from "node:assert/strict";
import test from "node:test";
import { searchIndex } from "../packages/core/src/index-search.ts";
import { explainCrossFieldCoverage } from "../packages/core/src/query-cross-field-coverage.ts";

const marked = (value) => ({ value, origin: "stated" });
const entry = (id, overrides = {}) => ({
  id,
  name: id,
  kind: marked("skill"),
  sources: marked(["synthetic"]),
  private: false,
  mayBeSaved: true,
  ...overrides,
});

test("finds the smallest coverage when a greedy largest-field choice is worse", () => {
  const result = explainCrossFieldCoverage({
    id: "overlap",
    line: "unchanged compact line",
    matched: [
      ...["a", "b", "c"].map((word) => ({ field: "name", word })),
      ...["a", "d"].map((word) => ({ field: "task", word })),
      ...["b", "e"].map((word) => ({ field: "useCase", word })),
      ...["c", "f"].map((word) => ({ field: "tag", word })),
    ],
  });

  assert.deepEqual(result, {
    id: "overlap",
    words: ["a", "b", "c", "d", "e", "f"],
    fields: [
      { field: "task", words: ["a", "d"] },
      { field: "useCase", words: ["b", "e"] },
      { field: "tag", words: ["c", "f"] },
    ],
    singleField: false,
  });
});

test("preserves original word spelling, deduplicates repeats, and resolves ties by field order", () => {
  const result = explainCrossFieldCoverage({
    id: "ties",
    line: "",
    matched: [
      { field: "description", word: "Logs" },
      { field: "description", word: "logs" },
      { field: "task", word: "Logs" },
      { field: "name", word: "logs" },
      { field: "name", word: "Logs" },
    ],
  });

  assert.deepEqual(result, {
    id: "ties",
    words: ["Logs", "logs"],
    fields: [{ field: "name", words: ["Logs", "logs"] }],
    singleField: true,
  });
});

test("keeps filter-only hits without a text-field coverage explanation", () => {
  const result = searchIndex(
    [
      entry("filter-hit", {
        tasks: marked([{ verb: "audit", object: "logs" }]),
      }),
    ],
    { filters: { kind: "skill" } },
  );
  assert.deepEqual(result.hits[0].matched, [{ field: "kind", word: "skill" }]);
  assert.deepEqual(explainCrossFieldCoverage(result.hits[0]), {
    id: "filter-hit",
    words: ["skill"],
    fields: [{ field: "kind", words: ["skill"] }],
    singleField: true,
  });
});

test("explains each page hit without changing rank, line length, or hidden results", () => {
  const entries = [
    entry("a", {
      name: "Audit Alpha",
      tasks: marked([{ verb: "review", object: "logs" }]),
    }),
    entry("b", {
      name: "Audit Beta",
      tasks: marked([{ verb: "review", object: "logs" }]),
    }),
    entry("hidden", { name: "Audit Hidden", kind: marked("tool") }),
  ];
  const firstPage = searchIndex(entries, {
    text: "audit logs",
    filters: { kind: "skill" },
    limit: 1,
  });
  const secondPage = searchIndex(entries, {
    text: "audit logs",
    filters: { kind: "skill" },
    limit: 1,
    offset: 1,
  });
  const first = explainCrossFieldCoverage(firstPage.hits[0]);
  const second = explainCrossFieldCoverage(secondPage.hits[0]);

  assert.equal(first.id, firstPage.hits[0].id);
  assert.equal(second.id, secondPage.hits[0].id);
  assert.deepEqual([first.id, second.id], ["a", "b"]);
  assert.ok(firstPage.hits[0].line.length <= 160);
  assert.equal(firstPage.total, 2);
  assert.equal(firstPage.hidden.total, 1);
  assert.deepEqual(
    firstPage.hits[0].line,
    searchIndex(entries, {
      text: "audit logs",
      filters: { kind: "skill" },
      limit: 1,
    }).hits[0].line,
  );
});
