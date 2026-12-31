import assert from "node:assert/strict";
import test from "node:test";
import { searchIndex } from "../packages/core/src/index-search.ts";
import { queryShortlistDiversity } from "../packages/core/src/query-shortlist-diversity.ts";

function entry(id, kind, name = "Check links") {
  return {
    id,
    name,
    kind: { value: kind, origin: "stated" },
    sources: { value: ["fixture"], origin: "stated" },
    private: false,
    mayBeSaved: true,
  };
}

const absent = {
  firstPageCount: 0,
  visibleCount: 0,
  firstVisibleRank: null,
  filteredOutCount: 0,
};

test("a belt below 55 similar skills is visible beyond the default shortlist", () => {
  const entries = [
    { ...entry("a", "belt", "Site review"), description: "Check links" },
    ...Array.from({ length: 55 }, (_, i) =>
      entry(`s-${i}`, "skill", `Check links ${i}`),
    ),
  ];
  const query = { text: "check links" };
  const original = structuredClone({ entries, query });
  const page = searchIndex(entries, query);
  const report = queryShortlistDiversity(entries, query);

  assert.deepEqual(report.firstPage, page);
  assert.equal(page.nextOffset, 5);
  assert.deepEqual(report.byKind, {
    skill: {
      firstPageCount: 5,
      visibleCount: 55,
      firstVisibleRank: 1,
      filteredOutCount: 0,
    },
    tool: absent,
    belt: {
      firstPageCount: 0,
      visibleCount: 1,
      firstVisibleRank: 56,
      filteredOutCount: 0,
    },
  });
  assert.deepEqual(report.laterOnlyKinds, ["belt"]);
  assert.equal(searchIndex(entries, { ...query, offset: 55 }).hits[0].id, "a");
  assert.deepEqual({ entries, query }, original);
});

test("tied scores follow search ID order across the cutoff, even from a later offset", () => {
  const entries = [
    entry("d", "skill"),
    entry("b", "belt"),
    entry("c", "tool"),
    entry("a", "skill"),
  ];
  const query = { text: "links", limit: 1 };
  const report = queryShortlistDiversity(entries, { ...query, offset: 2 });
  assert.deepEqual(
    report,
    queryShortlistDiversity(entries.toReversed(), query),
  );
  assert.deepEqual(report.firstPage, searchIndex(entries, query));
  assert.deepEqual(report.firstPage.hits, [
    {
      id: "a",
      line: "Check links [skill]",
      matched: [{ field: "name", word: "links" }],
    },
  ]);
  assert.equal(report.byKind.skill.visibleCount, 2);
  assert.equal(report.byKind.belt.firstVisibleRank, 2);
  assert.equal(report.byKind.tool.firstVisibleRank, 3);
  assert.deepEqual(report.laterOnlyKinds, ["belt", "tool"]);
  const wider = queryShortlistDiversity(entries, { ...query, limit: 2 });
  assert.equal(wider.byKind.belt.firstPageCount, 1);
  assert.deepEqual(wider.laterOnlyKinds, ["tool"]);
});

test("an inherited filter gives the same shortlist at offsets zero and one", () => {
  const entries = [entry("0", "skill"), entry("1", "belt"), entry("2", "belt")];
  class Query {
    text = "links";
    limit = 1;
    constructor(offset) {
      this.offset = offset;
    }
    get filters() {
      return { kind: "belt" };
    }
  }
  const first = queryShortlistDiversity(entries, new Query(0));
  assert.deepEqual(first.firstPage, searchIndex(entries, new Query(0)));
  assert.equal(first.firstPage.hits[0].id, "1");
  assert.equal(first.firstPage.total, 2);
  assert.equal(first.byKind.belt.firstPageCount, 1);
  assert.deepEqual(first.byKind.skill, { ...absent, filteredOutCount: 1 });
  assert.deepEqual(queryShortlistDiversity(entries, new Query(1)), first);
});

test("the page, ranking and exclusions use one reading of the query", () => {
  const entries = [entry("0", "skill"), entry("1", "belt"), entry("2", "belt")];
  let textReads = 0;
  let kindReads = 0;
  const report = queryShortlistDiversity(entries, {
    limit: 1,
    get text() {
      return ++textReads === 1 ? "links" : "images";
    },
    filters: {
      get kind() {
        return ++kindReads === 1 ? "belt" : "skill";
      },
    },
  });
  assert.equal(report.byKind.belt.visibleCount, 2);
  assert.deepEqual(report.byKind.skill, { ...absent, filteredOutCount: 1 });
});

test("a type filter excludes all matching kinds outside it, even beyond hidden.best", () => {
  const entries = [
    ...Array.from({ length: 52 }, (_, i) => entry(`a-${i}`, "skill")),
    entry("b", "belt"),
    entry("c", "tool"),
    entry("d", "tool"),
    entry("e", "belt", "Resize images"),
  ];
  const query = { text: "links", filters: { kind: "tool" }, limit: 1 };
  const report = queryShortlistDiversity(entries, query);
  assert.deepEqual(report.firstPage, searchIndex(entries, query));
  assert.equal(report.firstPage.hidden.best.length, 3);
  assert.deepEqual(report.byKind, {
    skill: { ...absent, filteredOutCount: 52 },
    belt: { ...absent, filteredOutCount: 1 },
    tool: {
      firstPageCount: 1,
      visibleCount: 2,
      firstVisibleRank: 1,
      filteredOutCount: 0,
    },
  });
  assert.deepEqual(report.laterOnlyKinds, []);
});

test("a wrongly inferred category can hide one belt while another ranks on page two", () => {
  const category = { value: "testing-and-quality", origin: "stated" };
  const entries = [
    {
      ...entry("a", "belt"),
      category: { value: "documents-and-files", origin: "worked-out" },
    },
    { ...entry("b", "skill"), category },
    { ...entry("c", "belt"), category },
  ];
  const query = {
    text: "links",
    filters: { category: category.value },
    limit: 1,
  };
  const report = queryShortlistDiversity(entries, query);
  assert.deepEqual(report.firstPage, searchIndex(entries, query));
  assert.deepEqual(report.firstPage.hidden.best[0].hiddenBy, ["category"]);
  assert.match(report.firstPage.hidden.best[0].line, /worked out/);
  assert.deepEqual(report.byKind.belt, {
    firstPageCount: 0,
    visibleCount: 1,
    firstVisibleRank: 2,
    filteredOutCount: 1,
  });
  assert.deepEqual(report.laterOnlyKinds, ["belt"]);
});

test("empty results distinguish no word matches from all matches filtered out", () => {
  const entries = [entry("a", "belt")];
  const empty = queryShortlistDiversity(entries, { text: "images" });
  assert.deepEqual(empty.byKind, { skill: absent, tool: absent, belt: absent });
  assert.deepEqual(empty.laterOnlyKinds, []);
  const hidden = queryShortlistDiversity(entries, {
    text: "links",
    filters: { kind: "skill" },
  });
  assert.equal(hidden.firstPage.total, 0);
  assert.deepEqual(hidden.byKind.belt, { ...absent, filteredOutCount: 1 });
  assert.deepEqual(hidden.laterOnlyKinds, []);
});

test("filter-only queries have no excluded word matches", () => {
  const entries = [entry("a", "skill"), entry("b", "tool")];
  const query = { text: "...", filters: { kind: "tool" } };
  const report = queryShortlistDiversity(entries, query);
  assert.deepEqual(report.firstPage, searchIndex(entries, query));
  assert.deepEqual(report.byKind.skill, absent);
  assert.equal(report.byKind.tool.firstVisibleRank, 1);
  assert.deepEqual(report.laterOnlyKinds, []);
});

test("rejects invalid searches and ambiguous entry IDs", () => {
  assert.throws(() => queryShortlistDiversity([], {}), TypeError);
  const arrayQuery = Object.assign([], { text: "links", offset: 1 });
  assert.throws(() => queryShortlistDiversity([], arrayQuery), TypeError);
  assert.throws(
    () => queryShortlistDiversity([], { text: "links", limit: 51 }),
    RangeError,
  );
  assert.throws(
    () => queryShortlistDiversity([], { text: "links", offset: -1 }),
    RangeError,
  );
  assert.throws(
    () =>
      queryShortlistDiversity([entry("a", "skill"), entry("a", "belt")], {
        text: "links",
      }),
    /duplicate/i,
  );
});
