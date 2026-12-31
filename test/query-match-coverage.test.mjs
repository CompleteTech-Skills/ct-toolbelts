import assert from "node:assert/strict";
import test from "node:test";
import { searchIndex } from "../packages/core/src/index-search.ts";
import { summarizeQueryMatchCoverage } from "../packages/core/src/query-match-coverage.ts";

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

test("counts a hit once per word for overlapping task and description matches", () => {
  const entries = [
    makeEntry({
      id: "alpha",
      name: "Site Helper",
      tasks: {
        value: [{ verb: "audit", object: "website links" }],
        origin: "stated",
      },
      description: "Runs a full audit of broken links",
    }),
    makeEntry({
      id: "beta",
      name: "Link Watcher",
      description: "Monitors links on schedule",
    }),
  ];

  const page = searchIndex(entries, { text: "audit links", limit: 5 });
  assert.deepEqual(
    page.hits.map((hit) => hit.id),
    ["alpha", "beta"],
  );

  const coverage = summarizeQueryMatchCoverage(page);

  assert.equal(coverage.totalHits, 2);
  assert.equal(coverage.currentPageHitCount, 2);
  assert.equal(coverage.laterPageHitCount, 0);
  assert.equal(coverage.observedHitCount, 2);
  assert.equal(coverage.hasUnseenPages, false);
  assert.equal(coverage.unseenHitCount, 0);
  assert.equal(coverage.unseenPagesMayContainMatches, false);
  assert.deepEqual(coverage.currentPageWords, ["audit", "links"]);
  assert.deepEqual(coverage.laterPageOnlyWords, []);
  assert.deepEqual(coverage.unobservedWords, []);

  assert.deepEqual(coverage.words, [
    {
      word: "audit",
      status: "current-page",
      currentPageCount: 1,
      laterPageCount: 0,
      fields: ["task", "description"],
      currentPageFields: ["task", "description"],
      laterPageFields: [],
      currentPageHits: [
        { id: "alpha", hitIndex: 0, fields: ["task", "description"] },
      ],
      laterPageHits: [],
    },
    {
      word: "links",
      status: "current-page",
      currentPageCount: 2,
      laterPageCount: 0,
      fields: ["task", "description", "name"],
      currentPageFields: ["task", "description", "name"],
      laterPageFields: [],
      currentPageHits: [
        { id: "alpha", hitIndex: 0, fields: ["task", "description"] },
        { id: "beta", hitIndex: 1, fields: ["name", "description"] },
      ],
      laterPageHits: [],
    },
  ]);

  assert.equal(Object.isFrozen(coverage), true);
  assert.equal(Object.isFrozen(coverage.words), true);
  for (const word of coverage.words) {
    assert.equal(Object.isFrozen(word), true);
    assert.equal(Object.isFrozen(word.fields), true);
    assert.equal(Object.isFrozen(word.currentPageHits), true);
  }
});

test("deduplicates a repeated word in queryWords and in hit FieldMatch entries", () => {
  const result = {
    total: 2,
    hits: [
      {
        id: "hit-second",
        line: "hit-second [skill]",
        matched: [
          { field: "task", word: "check" },
          { field: "task", word: "check" },
          { field: "description", word: "check" },
        ],
      },
      {
        id: "hit-first",
        line: "hit-first [skill]",
        matched: [{ field: "name", word: "check" }],
      },
    ],
    hidden: { total: 0, best: [] },
  };

  const coverage = summarizeQueryMatchCoverage(result, {
    queryWords: ["check", "check", "schema", "schema"],
  });

  assert.deepEqual(
    coverage.words.map((entry) => entry.word),
    ["check", "schema"],
  );
  assert.deepEqual(coverage.currentPageWords, ["check"]);
  assert.deepEqual(coverage.laterPageOnlyWords, []);
  assert.deepEqual(coverage.unobservedWords, ["schema"]);

  // Preserves original hit order (hit-second before hit-first) and counts each once.
  assert.deepEqual(coverage.words[0], {
    word: "check",
    status: "current-page",
    currentPageCount: 2,
    laterPageCount: 0,
    fields: ["task", "description", "name"],
    currentPageFields: ["task", "description", "name"],
    laterPageFields: [],
    currentPageHits: [
      { id: "hit-second", hitIndex: 0, fields: ["task", "description"] },
      { id: "hit-first", hitIndex: 1, fields: ["name"] },
    ],
    laterPageHits: [],
  });
  assert.deepEqual(coverage.words[1], {
    word: "schema",
    status: "unobserved",
    currentPageCount: 0,
    laterPageCount: 0,
    fields: [],
    currentPageFields: [],
    laterPageFields: [],
    currentPageHits: [],
    laterPageHits: [],
  });
});

test("reports matched filter fields for a filter-only query", () => {
  const entries = [
    makeEntry({
      id: "belt-a",
      name: "Release Checker",
      kind: { value: "belt", origin: "stated" },
      category: { value: "testing-and-quality", origin: "stated" },
      tasks: {
        value: [{ verb: "check", object: "a website" }],
        origin: "stated",
      },
    }),
    makeEntry({
      id: "belt-b",
      name: "Deploy Guard",
      kind: { value: "belt", origin: "stated" },
      category: { value: "testing-and-quality", origin: "stated" },
      tasks: {
        value: [{ verb: "check", object: "a website" }],
        origin: "stated",
      },
    }),
  ];

  const page = searchIndex(entries, {
    filters: {
      kind: "belt",
      category: "testing-and-quality",
      task: "check website",
    },
    limit: 5,
  });

  const coverage = summarizeQueryMatchCoverage(page);

  assert.equal(coverage.totalHits, 2);
  assert.equal(coverage.hasUnseenPages, false);
  assert.deepEqual(coverage.currentPageWords, [
    "belt",
    "testing-and-quality",
    "check",
    "website",
  ]);
  assert.deepEqual(coverage.laterPageOnlyWords, []);
  assert.deepEqual(coverage.unobservedWords, []);

  assert.deepEqual(
    coverage.words.map((item) => ({
      word: item.word,
      fields: item.fields,
      currentPageCount: item.currentPageCount,
    })),
    [
      { word: "belt", fields: ["kind"], currentPageCount: 2 },
      {
        word: "testing-and-quality",
        fields: ["category"],
        currentPageCount: 2,
      },
      { word: "check", fields: ["task"], currentPageCount: 2 },
      { word: "website", fields: ["task"], currentPageCount: 2 },
    ],
  );
});

test("distinguishes later-page-only words and never infers unseen pages have no matches", () => {
  const entries = [
    makeEntry({
      id: "item-1",
      name: "Audit Alpha",
      description: "Primary audit tool",
    }),
    makeEntry({
      id: "item-2",
      name: "Audit Beta",
      description: "Secondary audit tool",
    }),
    makeEntry({
      id: "item-3",
      name: "Report Helper",
      description: "Generates report summaries",
    }),
    makeEntry({
      id: "item-4",
      name: "Schema Validator",
      description: "Checks schema rules",
    }),
  ];

  const page1 = searchIndex(entries, {
    text: "audit report schema",
    limit: 2,
    offset: 0,
  });
  const page2 = searchIndex(entries, {
    text: "audit report schema",
    limit: 1,
    offset: 2,
  });

  assert.equal(page1.total, 4);
  assert.equal(page1.nextOffset, 2);
  assert.equal(page2.nextOffset, 3);

  // Partial pagination: page 1 + page 2 provided, page 3 (item-4: "schema") unseen.
  const partial = summarizeQueryMatchCoverage(page1, {
    laterPages: [page2],
    queryWords: ["audit", "report", "schema"],
  });

  assert.equal(partial.totalHits, 4);
  assert.equal(partial.currentPageHitCount, 2);
  assert.equal(partial.laterPageHitCount, 1);
  assert.equal(partial.observedHitCount, 3);
  assert.equal(partial.laterPagesProvided, 1);
  assert.equal(partial.hasUnseenPages, true);
  assert.equal(partial.unseenHitCount, 1);
  assert.equal(partial.unseenPagesMayContainMatches, true);

  assert.deepEqual(partial.currentPageWords, ["audit"]);
  assert.deepEqual(partial.laterPageOnlyWords, ["report"]);
  assert.deepEqual(partial.unobservedWords, ["schema"]);

  const schemaEntry = partial.words.find((item) => item.word === "schema");
  assert.deepEqual(schemaEntry, {
    word: "schema",
    status: "unobserved",
    currentPageCount: 0,
    laterPageCount: 0,
    fields: [],
    currentPageFields: [],
    laterPageFields: [],
    currentPageHits: [],
    laterPageHits: [],
  });

  const reportEntry = partial.words.find((item) => item.word === "report");
  assert.deepEqual(reportEntry, {
    word: "report",
    status: "later-page-only",
    currentPageCount: 0,
    laterPageCount: 1,
    fields: ["name", "description"],
    currentPageFields: [],
    laterPageFields: ["name", "description"],
    currentPageHits: [],
    laterPageHits: [
      {
        id: "item-3",
        pageIndex: 1,
        hitIndex: 0,
        fields: ["name", "description"],
      },
    ],
  });

  // Only page 1 provided while total > page1.hits.length: still flags unseen pages.
  const firstOnly = summarizeQueryMatchCoverage(page1, {
    queryWords: ["audit", "report", "schema"],
  });
  assert.equal(firstOnly.hasUnseenPages, true);
  assert.equal(firstOnly.unseenHitCount, 2);
  assert.equal(firstOnly.unseenPagesMayContainMatches, true);
  assert.deepEqual(firstOnly.currentPageWords, ["audit"]);
  assert.deepEqual(firstOnly.laterPageOnlyWords, []);
  assert.deepEqual(firstOnly.unobservedWords, ["report", "schema"]);
});

test("counts overlapping later-page hits only once", () => {
  const hit = (id) => ({
    id,
    line: `${id} [skill]`,
    matched: [{ field: "name", word: "check" }],
  });
  const page = (hits, nextOffset) => ({
    total: 4,
    hits,
    hidden: { total: 0, best: [] },
    ...(nextOffset === undefined ? {} : { nextOffset }),
  });

  const coverage = summarizeQueryMatchCoverage(page([hit("a")], 1), {
    laterPages: [page([hit("b"), hit("c")], 3), page([hit("c"), hit("d")])],
  });

  assert.equal(coverage.totalHits, 4);
  assert.equal(coverage.currentPageHitCount, 1);
  assert.equal(coverage.laterPageHitCount, 3);
  assert.equal(coverage.observedHitCount, 4);
  assert.equal(coverage.words[0].laterPageCount, 3);
});

test("rejects malformed inputs without mutating caller data", () => {
  const valid = {
    total: 1,
    hits: [
      {
        id: "one",
        line: "one [skill]",
        matched: [{ field: "name", word: "audit" }],
      },
    ],
    hidden: { total: 0, best: [] },
  };
  const snapshot = structuredClone(valid);

  assert.throws(() => summarizeQueryMatchCoverage(null), TypeError);
  assert.throws(
    () => summarizeQueryMatchCoverage({ total: 0, hits: "bad" }),
    TypeError,
  );
  assert.throws(
    () => summarizeQueryMatchCoverage({ total: -1, hits: [] }),
    RangeError,
  );
  assert.throws(
    () => summarizeQueryMatchCoverage({ total: 0, hits: [], nextOffset: -1 }),
    RangeError,
  );
  assert.throws(
    () =>
      summarizeQueryMatchCoverage({
        total: 1,
        hits: [
          {
            id: "one",
            line: "one",
            matched: [{ field: "invalid", word: "audit" }],
          },
        ],
      }),
    TypeError,
  );
  assert.throws(
    () => summarizeQueryMatchCoverage(valid, { laterPages: "nope" }),
    TypeError,
  );
  assert.throws(
    () => summarizeQueryMatchCoverage(valid, { queryWords: [42] }),
    TypeError,
  );
  assert.throws(
    () => summarizeQueryMatchCoverage(valid, { hasUnseenPages: "yes" }),
    TypeError,
  );

  summarizeQueryMatchCoverage(valid);
  assert.deepEqual(valid, snapshot);
});
