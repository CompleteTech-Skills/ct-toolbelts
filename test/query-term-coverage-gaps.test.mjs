import assert from "node:assert/strict";
import test from "node:test";
import {
  queryTermCoverage,
  searchIndex,
} from "../packages/core/src/index-search.ts";

const marked = (value) => ({ value, origin: "stated" });

function entry(id, name, category = "security", description = "") {
  return {
    id,
    name,
    description,
    kind: marked("skill"),
    category: marked(category),
    sources: marked(["synthetic"]),
    private: false,
    mayBeSaved: true,
  };
}

test("reports distinct effective terms with original wording and shared match evidence", () => {
  const entries = [entry("skill:alpha", "Ledger audit")];
  assert.deepEqual(
    queryTermCoverage(entries, { text: "THE Ledgers ledger missing" }),
    [
      {
        term: "Ledgers",
        status: "visible",
        matched: [{ field: "name", word: "ledgers" }],
      },
      { term: "missing", status: "unmatched", matched: [] },
    ],
  );
});

test("finds a visible term after the first page and a filtered term beyond hidden preview", () => {
  const entries = [
    entry("skill:top", "Ledger overview"),
    ...Array.from({ length: 4 }, (_, index) =>
      entry(`tool:hidden-${index}`, `Needle hidden ${index}`, "other"),
    ),
    entry("skill:late", "Rareword skill"),
  ];
  const query = {
    text: "ledger rareword needle",
    filters: { category: "security" },
    limit: 1,
  };
  const shortlist = searchIndex(entries, query);
  assert.equal(shortlist.hits.length, 1);
  assert.equal(shortlist.hidden.best.length, 3);
  assert.deepEqual(
    queryTermCoverage(entries, query).map(({ term, status }) => ({
      term,
      status,
    })),
    [
      { term: "ledger", status: "visible" },
      { term: "rareword", status: "visible" },
      { term: "needle", status: "filtered" },
    ],
  );
});

test("returns no terms for filters-only searches", () => {
  assert.deepEqual(
    queryTermCoverage([entry("skill:alpha", "Ledger audit")], {
      filters: { category: "security" },
    }),
    [],
  );
});
