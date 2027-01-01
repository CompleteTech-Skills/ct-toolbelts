import assert from "node:assert/strict";
import test from "node:test";
import { searchIndex } from "../packages/core/src/index-search.ts";
import { queryHiddenReasonCounts } from "../packages/core/src/query-hidden-reason-counts.ts";

const stated = (value) => ({ value, origin: "stated" });

function entry(id, fields = {}) {
  return {
    id,
    name: "Invoice reader",
    kind: stated("belt"),
    category: stated("documents-and-files"),
    tasks: stated([{ verb: "extract", object: "tables" }]),
    useCases: stated(["monthly reports"]),
    sources: stated(["example"]),
    private: false,
    mayBeSaved: true,
    ...fields,
  };
}

const filters = {
  task: "extract table",
  useCase: "monthly report",
  category: "documents-and-files",
  kind: "belt",
};

function checkCounts(entries, query, groups) {
  const page = searchIndex(entries, query);
  const counts = queryHiddenReasonCounts(entries, query);
  assert.deepEqual(counts, { total: page.hidden.total, groups });
  assert.equal(
    counts.groups.reduce((sum, group) => sum + group.count, 0),
    page.hidden.total,
  );
  assert.deepEqual(searchIndex(entries, query), page);
  return page;
}

test("counts each keyword hit once by its full set of exclusions beyond the three examples", () => {
  const wrongCategory = { category: { value: "other", origin: "worked-out" } };
  const entries = [
    entry("visible-b"),
    entry("visible-a"),
    entry("a", wrongCategory),
    entry("b", { ...wrongCategory, tasks: undefined }),
    entry("c", { kind: stated("tool"), useCases: undefined }),
    entry("d", {
      kind: stated("skill"),
      category: undefined,
      tasks: undefined,
      useCases: undefined,
    }),
    entry("e", {
      ...wrongCategory,
      tasks: stated([{ verb: "edit", object: "tables" }]),
    }),
    entry("f", { ...wrongCategory, name: "Reader", sourceTags: ["invoices"] }),
    entry("miss", { ...wrongCategory, name: "Memo reader" }),
  ];
  const expected = [
    { hiddenBy: ["category"], count: 2 },
    { hiddenBy: ["category", "task"], count: 2 },
    { hiddenBy: ["kind", "useCase"], count: 1 },
    { hiddenBy: ["kind", "category", "task", "useCase"], count: 1 },
  ];
  for (const paging of [
    { limit: 1 },
    { limit: 1, offset: 1 },
    { limit: 50, offset: 9 },
  ]) {
    const page = checkCounts(
      entries,
      { text: "INVOICES invoice", filters, ...paging },
      expected,
    );
    assert.equal(page.total, 2);
    assert.equal(page.hidden.total, 6);
    assert.deepEqual(
      page.hidden.best.map((hit) => hit.id),
      ["a", "b", "c"],
    );
  }
});

test("groups follow the first ranked match and remain independent across calls", () => {
  const entries = [
    entry("a", { name: "Reader", description: "Invoice", tasks: undefined }),
    entry("b", { kind: stated("tool") }),
  ];
  const query = { text: "invoice", filters };
  const first = queryHiddenReasonCounts(entries, query);
  first.groups[0].hiddenBy.push("category");
  first.groups[0].count++;
  const page = checkCounts(entries.toReversed(), query, [
    { hiddenBy: ["kind"], count: 1 },
    { hiddenBy: ["task"], count: 1 },
  ]);
  assert.equal(page.total, 0);
});

test("returns no groups for all-visible matches, missing keywords or filter-only searches", () => {
  const entries = [entry("a"), entry("b")];
  const wrongKind = { kind: "tool" };
  checkCounts(entries, { text: "invoice" }, []);
  checkCounts(entries, { text: "invoice", filters, limit: 1 }, []);
  checkCounts(entries, { text: "receipt", filters: wrongKind }, []);
  checkCounts(entries, { filters: wrongKind }, []);
});

test("rejects empty searches and invalid pagination like searchIndex", () => {
  assert.throws(() => queryHiddenReasonCounts([], {}), TypeError);
  for (const paging of [{ limit: 0 }, { limit: 51 }, { offset: -1 }]) {
    assert.throws(
      () => queryHiddenReasonCounts([], { text: "invoice", ...paging }),
      RangeError,
    );
  }
});
