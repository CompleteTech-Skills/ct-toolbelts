import assert from "node:assert/strict";
import test from "node:test";
import { searchIndex } from "../packages/core/src/index-search.ts";
import { locateKeywordEvidence } from "../packages/core/src/query-page-evidence-keywords.ts";

function makeEntry(overrides) {
  return {
    id: overrides.id,
    name: overrides.name,
    kind: overrides.kind ?? { value: "skill", origin: "stated" },
    sources: overrides.sources ?? { value: ["local"], origin: "stated" },
    private: overrides.private ?? false,
    mayBeSaved: overrides.mayBeSaved ?? true,
    ...(overrides.description === undefined
      ? {}
      : { description: overrides.description }),
    ...(overrides.category === undefined
      ? {}
      : { category: overrides.category }),
    ...(overrides.tasks === undefined ? {} : { tasks: overrides.tasks }),
    ...(overrides.useCases === undefined
      ? {}
      : { useCases: overrides.useCases }),
    ...(overrides.sourceTags === undefined
      ? {}
      : { sourceTags: overrides.sourceTags }),
    ...(overrides.sourceCategories === undefined
      ? {}
      : { sourceCategories: overrides.sourceCategories }),
  };
}

test("locates first hit across page boundaries and distinguishes later-page and missing words", () => {
  const hits = [
    {
      id: "entry-1",
      line: "entry-1 [skill]",
      matched: [{ field: "name", word: "audit" }],
    },
    {
      id: "entry-2",
      line: "entry-2 [skill]",
      matched: [{ field: "task", word: "report" }],
    },
    {
      id: "entry-3",
      line: "entry-3 [skill]",
      matched: [
        { field: "description", word: "schema" },
        { field: "name", word: "audit" },
      ],
    },
    {
      id: "entry-4",
      line: "entry-4 [skill]",
      matched: [{ field: "tag", word: "schema" }],
    },
  ];

  const evidence = locateKeywordEvidence(
    hits,
    ["audit", "report", "schema", "absent"],
    2,
  );

  assert.equal(evidence.pageSize, 2);
  assert.equal(evidence.totalHits, 4);
  assert.equal(evidence.totalPages, 2);
  assert.deepEqual(evidence.firstPageWords, ["audit", "report"]);
  assert.deepEqual(evidence.laterPageWords, ["schema"]);
  assert.deepEqual(evidence.missingWords, ["absent"]);

  assert.deepEqual(evidence.words, [
    {
      word: "audit",
      status: "first-page",
      id: "entry-1",
      field: "name",
      rank: 1,
      page: 1,
    },
    {
      word: "report",
      status: "first-page",
      id: "entry-2",
      field: "task",
      rank: 2,
      page: 1,
    },
    {
      word: "schema",
      status: "later-page",
      id: "entry-3",
      field: "description",
      rank: 3,
      page: 2,
    },
    {
      word: "absent",
      status: "no-visible-evidence",
      id: null,
      field: null,
      rank: null,
      page: null,
    },
  ]);

  assert.equal(Object.isFrozen(evidence), true);
  assert.equal(Object.isFrozen(evidence.words), true);
  assert.equal(Object.isFrozen(evidence.firstPageWords), true);
  assert.equal(Object.isFrozen(evidence.laterPageWords), true);
  assert.equal(Object.isFrozen(evidence.missingWords), true);
  for (const word of evidence.words) {
    assert.equal(Object.isFrozen(word), true);
  }
});

test("deduplicates repeated query words in first-seen order and keeps first matching field", () => {
  const hits = [
    {
      id: "entry-a",
      line: "entry-a [skill]",
      matched: [
        { field: "name", word: "link" },
        { field: "description", word: "link" },
        { field: "task", word: "check" },
      ],
    },
    {
      id: "entry-b",
      line: "entry-b [skill]",
      matched: [{ field: "category", word: "check" }],
    },
  ];

  const evidence = locateKeywordEvidence(
    hits,
    ["check", "link", "check", "missing", "link", "missing"],
    1,
  );

  assert.deepEqual(
    evidence.words.map((entry) => entry.word),
    ["check", "link", "missing"],
  );
  assert.deepEqual(evidence.words[0], {
    word: "check",
    status: "first-page",
    id: "entry-a",
    field: "task",
    rank: 1,
    page: 1,
  });
  assert.deepEqual(evidence.words[1], {
    word: "link",
    status: "first-page",
    id: "entry-a",
    field: "name",
    rank: 1,
    page: 1,
  });
  assert.deepEqual(evidence.words[2], {
    word: "missing",
    status: "no-visible-evidence",
    id: null,
    field: null,
    rank: null,
    page: null,
  });
  assert.deepEqual(evidence.firstPageWords, ["check", "link"]);
  assert.deepEqual(evidence.laterPageWords, []);
  assert.deepEqual(evidence.missingWords, ["missing"]);
});

test("filters hiding early matches exclude hidden hits from visible evidence", () => {
  const entries = [
    makeEntry({
      id: "belt-hidden",
      name: "Security Site Audit",
      category: { value: "security", origin: "stated" },
      description: "Checks links and certificates",
    }),
    makeEntry({
      id: "belt-visible-1",
      name: "Site Overview",
      category: { value: "testing-and-quality", origin: "stated" },
      description: "Runs site checks",
    }),
    makeEntry({
      id: "belt-visible-2",
      name: "Link Checker",
      category: { value: "testing-and-quality", origin: "stated" },
      description: "Verifies site links",
    }),
  ];

  const searchResult = searchIndex(entries, {
    text: "site links audit",
    filters: { category: "testing-and-quality" },
    limit: 10,
  });

  assert.equal(searchResult.hidden.total, 1);
  assert.equal(searchResult.hidden.best[0]?.id, "belt-hidden");
  assert.deepEqual(
    searchResult.hits.map((hit) => hit.id),
    ["belt-visible-2", "belt-visible-1"],
  );

  const evidence = locateKeywordEvidence(
    searchResult.hits,
    ["links", "site", "audit"],
    1,
  );

  assert.deepEqual(evidence.words, [
    {
      word: "links",
      status: "first-page",
      id: "belt-visible-2",
      field: "name",
      rank: 1,
      page: 1,
    },
    {
      word: "site",
      status: "first-page",
      id: "belt-visible-2",
      field: "description",
      rank: 1,
      page: 1,
    },
    {
      word: "audit",
      status: "no-visible-evidence",
      id: null,
      field: null,
      rank: null,
      page: null,
    },
  ]);

  assert.deepEqual(evidence.firstPageWords, ["links", "site"]);
  assert.deepEqual(evidence.laterPageWords, []);
  assert.deepEqual(evidence.missingWords, ["audit"]);
});

test("preserves searchIndex tie ordering deterministically", () => {
  const entries = [
    makeEntry({
      id: "item-b",
      name: "Alpha Tool",
      description: "Runs alpha checks",
    }),
    makeEntry({
      id: "item-a",
      name: "Alpha Tool",
      description: "Runs alpha checks",
    }),
  ];

  const searchResult = searchIndex(entries, {
    text: "alpha checks",
    limit: 10,
  });

  assert.deepEqual(
    searchResult.hits.map((hit) => hit.id),
    ["item-a", "item-b"],
  );

  const evidence = locateKeywordEvidence(
    searchResult.hits,
    ["alpha", "checks"],
    1,
  );

  assert.deepEqual(evidence.words, [
    {
      word: "alpha",
      status: "first-page",
      id: "item-a",
      field: "name",
      rank: 1,
      page: 1,
    },
    {
      word: "checks",
      status: "first-page",
      id: "item-a",
      field: "description",
      rank: 1,
      page: 1,
    },
  ]);
});

test("handles an empty result set without fabricating matches", () => {
  const evidence = locateKeywordEvidence([], ["alpha", "beta"], 5);

  assert.equal(evidence.pageSize, 5);
  assert.equal(evidence.totalHits, 0);
  assert.equal(evidence.totalPages, 0);
  assert.deepEqual(evidence.firstPageWords, []);
  assert.deepEqual(evidence.laterPageWords, []);
  assert.deepEqual(evidence.missingWords, ["alpha", "beta"]);
  assert.deepEqual(evidence.words, [
    {
      word: "alpha",
      status: "no-visible-evidence",
      id: null,
      field: null,
      rank: null,
      page: null,
    },
    {
      word: "beta",
      status: "no-visible-evidence",
      id: null,
      field: null,
      rank: null,
      page: null,
    },
  ]);
});

test("preserves search module spelling verbatim without a second matching algorithm", () => {
  const entries = [
    makeEntry({
      id: "links-tool",
      name: "Link Checker",
      description: "Validates outbound links",
    }),
  ];

  const searchResult = searchIndex(entries, {
    text: "Links",
    limit: 5,
  });

  assert.deepEqual(searchResult.hits[0]?.matched, [
    { field: "name", word: "links" },
    { field: "description", word: "links" },
  ]);

  const evidence = locateKeywordEvidence(
    searchResult.hits,
    ["links", "Links", "link"],
    5,
  );

  assert.deepEqual(evidence.words, [
    {
      word: "links",
      status: "first-page",
      id: "links-tool",
      field: "name",
      rank: 1,
      page: 1,
    },
    {
      word: "Links",
      status: "no-visible-evidence",
      id: null,
      field: null,
      rank: null,
      page: null,
    },
    {
      word: "link",
      status: "no-visible-evidence",
      id: null,
      field: null,
      rank: null,
      page: null,
    },
  ]);
});

test("rejects invalid inputs without mutating supplied arrays", () => {
  const hits = [
    {
      id: "entry-1",
      line: "entry-1 [skill]",
      matched: [{ field: "name", word: "alpha" }],
    },
  ];
  const words = ["alpha", "beta"];

  assert.throws(() => locateKeywordEvidence(null, words, 1), TypeError);
  assert.throws(() => locateKeywordEvidence(hits, null, 1), TypeError);
  assert.throws(() => locateKeywordEvidence(hits, [123], 1), TypeError);
  assert.throws(() => locateKeywordEvidence(hits, words, 0), RangeError);
  assert.throws(() => locateKeywordEvidence(hits, words, -2), RangeError);
  assert.throws(() => locateKeywordEvidence(hits, words, 1.5), RangeError);
  assert.throws(
    () => locateKeywordEvidence(hits, words, Number.NaN),
    RangeError,
  );
  assert.throws(
    () => locateKeywordEvidence(hits, words, Number.POSITIVE_INFINITY),
    RangeError,
  );
  assert.throws(
    () => locateKeywordEvidence([{ id: "", line: "", matched: [] }], words, 1),
    TypeError,
  );
  assert.throws(
    () =>
      locateKeywordEvidence(
        [{ id: "x", line: "", matched: [{ field: "unknown", word: "alpha" }] }],
        words,
        1,
      ),
    TypeError,
  );

  // Inputs remain untouched after valid calls
  locateKeywordEvidence(hits, words, 1);
  assert.deepEqual(hits, [
    {
      id: "entry-1",
      line: "entry-1 [skill]",
      matched: [{ field: "name", word: "alpha" }],
    },
  ]);
  assert.deepEqual(words, ["alpha", "beta"]);
});
