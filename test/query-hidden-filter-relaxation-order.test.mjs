import assert from "node:assert/strict";
import test from "node:test";
import { searchIndex } from "../packages/core/src/index-search.ts";
import { queryHiddenFilterRelaxationOrder } from "../packages/core/src/query-hidden-filter-relaxation-order.ts";

const marked = (value, origin = "stated") => ({ value, origin });
const category = "testing-and-quality";
const guessed = marked("documents-and-files", "worked-out");

function entry(id, overrides = {}) {
  return {
    id,
    name: "Check links",
    kind: marked("belt"),
    category: marked(category),
    sources: marked(["fixture"]),
    private: false,
    mayBeSaved: true,
    ...overrides,
  };
}

function topFive(entries, text, filters) {
  return searchIndex(entries, { text, filters, limit: 5 }).hits.map(
    (hit) => hit.id,
  );
}

test("removing a wrongly inferred category brings the strongest belt onto the shortlist", () => {
  const entries = [
    ...["a", "b", "c", "d", "e", "f"].map((id) => entry(id)),
    entry("z", { name: "Check broken links", category: guessed }),
    entry("x", {
      name: "Review",
      description: "Check links",
      category: guessed,
    }),
    entry("unrelated", { name: "Resize images", category: guessed }),
  ];
  const query = {
    text: "broken links",
    filters: { category, kind: "belt" },
    limit: 1,
    offset: 5,
  };
  const before = structuredClone({ entries, query });
  const report = queryHiddenFilterRelaxationOrder(entries, query);

  assert.deepEqual(report.shortlist, ["a", "b", "c", "d", "e"]);
  assert.equal(report.hiddenTotal, 2);
  assert.deepEqual(report.relaxations, [
    {
      filter: "kind",
      remainingFilters: { category },
      shortlist: report.shortlist,
      entered: [],
      displaced: [],
      belowCutoff: [],
    },
    {
      filter: "category",
      remainingFilters: { kind: "belt" },
      shortlist: ["z", "a", "b", "c", "d"],
      entered: [{ id: "z", rank: 1 }],
      displaced: [{ id: "e", oldRank: 5, newRank: 6 }],
      belowCutoff: [{ id: "x", rank: 8 }],
    },
  ]);
  assert.deepEqual({ entries, query }, before);
});

test("each relaxation preserves the other three filters and ignores a doubly excluded match", () => {
  const filters = {
    useCase: "site audit",
    task: "crawl pages",
    category,
    kind: "belt",
  };
  const common = {
    tasks: marked([{ verb: "crawl", object: "pages" }]),
    useCases: marked(["site audit"]),
  };
  const entries = [
    entry("both", { ...common, category: guessed, kind: marked("tool") }),
    entry("category", { ...common, category: guessed }),
    entry("kind", { ...common, kind: marked("skill") }),
    entry("task", {
      ...common,
      tasks: marked([{ verb: "crawl", object: "folders" }]),
    }),
    entry("useCase", { ...common, useCases: marked(["site review"]) }),
    entry("no-words", { ...common, name: "Publish" }),
  ];
  const text = "LINKS";
  const report = queryHiddenFilterRelaxationOrder(entries, { text, filters });
  assert.deepEqual(report.shortlist, []);
  assert.equal(report.hiddenTotal, 5);
  assert.deepEqual(
    report.relaxations.map((row) => row.filter),
    ["kind", "category", "task", "useCase"],
  );
  for (const row of report.relaxations) {
    const remaining = { ...filters };
    delete remaining[row.filter];
    assert.deepEqual(row.remainingFilters, remaining);
    assert.deepEqual(row.shortlist, topFive(entries, text, remaining));
    assert.deepEqual(row.entered, [{ id: row.filter, rank: 1 }]);
    assert.deepEqual(row.displaced, []);
    assert.deepEqual(row.belowCutoff, []);
  }
  const reordered = queryHiddenFilterRelaxationOrder(entries.toReversed(), {
    filters: {
      kind: "belt",
      category,
      task: "crawl pages",
      useCase: "site audit",
    },
    text,
  });
  assert.equal(JSON.stringify(reordered), JSON.stringify(report));
});

test("tied names and scores at fifth place use stable IDs, even beyond the hidden preview", () => {
  const entries = [
    ...["a", "b", "c", "d", "f", "h"].map((id) => entry(id)),
    ...["e", "g", "i", "j"].map((id) => entry(id, { category: guessed })),
  ];
  const query = { text: "check links", filters: { category } };
  const report = queryHiddenFilterRelaxationOrder(entries, query);
  assert.deepEqual(
    report,
    queryHiddenFilterRelaxationOrder(entries.toReversed(), query),
  );
  assert.deepEqual(report.shortlist, ["a", "b", "c", "d", "f"]);
  const [row] = report.relaxations;
  assert.deepEqual(row.shortlist, ["a", "b", "c", "d", "e"]);
  assert.deepEqual(row.entered, [{ id: "e", rank: 5 }]);
  assert.deepEqual(row.displaced, [{ id: "f", oldRank: 5, newRank: 6 }]);
  assert.deepEqual(row.belowCutoff, [
    { id: "g", rank: 7 },
    { id: "i", rank: 9 },
    { id: "j", rank: 10 },
  ]);
});

test("a short list can fill and lose entries in the same relaxation, including gains past rank 50", () => {
  const hidden = Array.from({ length: 51 }, (_, i) =>
    entry(String(i).padStart(2, "0"), { kind: marked("tool") }),
  );
  const entries = [...hidden, entry("z"), entry("y")];
  const [row] = queryHiddenFilterRelaxationOrder(entries, {
    text: "links",
    filters: { kind: "belt" },
  }).relaxations;
  assert.deepEqual(
    row.entered,
    hidden.slice(0, 5).map(({ id }, i) => ({ id, rank: i + 1 })),
  );
  assert.deepEqual(
    row.belowCutoff,
    hidden.slice(5).map(({ id }, i) => ({ id, rank: i + 6 })),
  );
  assert.deepEqual(row.displaced, [
    { id: "y", oldRank: 1, newRank: 52 },
    { id: "z", oldRank: 2, newRank: 53 },
  ]);
});

test("a newly eligible match can leave the entire shortlist unchanged", () => {
  const entries = ["a", "b", "c", "d", "e"].map((id) => entry(id));
  entries.push(entry("f", { category: guessed }));
  const filters = Object.create({ kind: "belt", category });
  const report = queryHiddenFilterRelaxationOrder(entries, {
    text: "links",
    filters,
  });
  const row = report.relaxations[1];
  assert.deepEqual(row.remainingFilters, { kind: "belt" });
  assert.deepEqual(row.shortlist, report.shortlist);
  assert.deepEqual(row.entered, []);
  assert.deepEqual(row.displaced, []);
  assert.deepEqual(row.belowCutoff, [{ id: "f", rank: 6 }]);
});

test("only effective filters on word searches have relaxations", () => {
  const entries = [entry("one"), entry("two", { kind: marked("tool") })];
  for (const query of [
    { text: "links" },
    { text: "links", filters: { task: "...", useCase: " " } },
    { text: "...", filters: { kind: "belt" } },
  ]) {
    assert.deepEqual(queryHiddenFilterRelaxationOrder(entries, query), {
      shortlist: topFive(entries, query.text, query.filters),
      hiddenTotal: 0,
      relaxations: [],
    });
  }
  const report = queryHiddenFilterRelaxationOrder(entries, {
    text: "missing",
    filters: { task: "™", useCase: "!" },
  });
  assert.deepEqual(report.shortlist, []);
  assert.equal(report.hiddenTotal, 0);
  assert.deepEqual(
    report.relaxations.map((row) => row.filter),
    ["task"],
  );
  assert.deepEqual(report.relaxations[0].entered, []);
});

test("rejects invalid queries, pagination and ambiguous identities", () => {
  for (const query of [null, [], {}, { text: "..." }]) {
    assert.throws(() => queryHiddenFilterRelaxationOrder([], query), TypeError);
  }
  for (const page of [{ limit: 51 }, { offset: -1 }]) {
    assert.throws(
      () => queryHiddenFilterRelaxationOrder([], { text: "links", ...page }),
      RangeError,
    );
  }
  assert.throws(
    () =>
      queryHiddenFilterRelaxationOrder(
        [entry("same"), entry("same", { category: guessed })],
        { text: "links", filters: { category } },
      ),
    /duplicate/i,
  );
});
