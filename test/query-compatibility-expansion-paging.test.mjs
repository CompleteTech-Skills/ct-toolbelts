import assert from "node:assert/strict";
import test from "node:test";
import {
  entryDetails,
  explainRankingOrder,
  hasEffectiveQueryText,
  queryTermCoverage,
  searchAllIndexHits,
  searchIndex,
  searchTermKey,
} from "../packages/core/src/index-search.ts";
import { openLocalIndex } from "../packages/core/src/local-index.ts";
import { startLocalQuery } from "../packages/core/src/local-query-pages.ts";

const WORD_RE = /[\p{L}\p{M}\p{N}]+/gu;
const FRACTION_CHAR = "\u00bd"; // ½
const NORMALIZED_FRACTION = FRACTION_CHAR.normalize("NFKC"); // 1⁄2 (U+0031 U+2044 U+0032)

const marked = (value, origin = "stated") => ({ value, origin });

function memoryFile(initial = "") {
  let text = initial;
  return {
    async read() {
      return text;
    },
    async replace(next) {
      text = next;
    },
  };
}

function makeEntry({
  id,
  name,
  description,
  kind = "skill",
  category = "documents-and-files",
  task,
  useCase,
  tags = [],
}) {
  return {
    id,
    name,
    description,
    kind: marked(kind),
    category: marked(category),
    tasks: marked(task ? [task] : []),
    useCases: marked(useCase ? [useCase] : []),
    sourceTags: tags,
    sources: marked(["https://example.test/synthetic"]),
    private: false,
    mayBeSaved: true,
  };
}

function fixtureEntries() {
  return [
    makeEntry({
      id: "belt:measure/half-glyph",
      name: `Measure ${FRACTION_CHAR} cup`,
      description: `Scale batches using ${FRACTION_CHAR} cup steps.`,
      kind: "belt",
      category: "documents-and-files",
      task: { verb: "measure", object: `${FRACTION_CHAR} cup` },
      useCase: `convert ${FRACTION_CHAR} cup notes`,
      tags: ["measure", "cup"],
    }),
    makeEntry({
      id: "skill:measure/half-expanded",
      name: `Measure ${NORMALIZED_FRACTION} cup`,
      description: `Scale batches using ${NORMALIZED_FRACTION} cup steps.`,
      kind: "skill",
      category: "documents-and-files",
      task: { verb: "measure", object: `${NORMALIZED_FRACTION} cup` },
      useCase: `convert ${NORMALIZED_FRACTION} cup notes`,
      tags: ["measure", "cup"],
    }),
    makeEntry({
      id: "skill:measure/one-only",
      name: "Step 1 cup",
      description: "Handle single unit notes only.",
      kind: "skill",
      category: "documents-and-files",
      task: { verb: "scale", object: "1 cup" },
      useCase: "single cup conversion",
      tags: ["cup"],
    }),
    makeEntry({
      id: "tool:measure/two-hidden",
      name: "Step 2 guide",
      description: "Secondary step 2 reference in another category.",
      kind: "tool",
      category: "testing-and-quality",
      task: { verb: "check", object: "2 cup" },
      useCase: "verify step two",
      tags: ["guide"],
    }),
    makeEntry({
      id: "skill:control/archive",
      name: "Archive notes",
      description: "Ordinary control entry unrelated to fractions.",
      kind: "skill",
      category: "documents-and-files",
      task: { verb: "archive", object: "notes" },
      useCase: "store old notes",
      tags: ["archive"],
    }),
  ];
}

function collectPagedResults(entries, query) {
  const pages = [];
  const hits = [];
  let offset = 0;

  while (true) {
    const page = searchIndex(entries, { ...query, limit: 1, offset });
    pages.push(page);
    hits.push(...page.hits);
    if (page.nextOffset === undefined) break;
    assert.ok(page.nextOffset > offset, "nextOffset must advance");
    offset = page.nextOffset;
  }

  return { pages, hits };
}

function collectLocalPagedResults(index, query) {
  const session = startLocalQuery(index, { ...query, limit: 1 });
  const pages = [session.result];
  const hits = [...session.result.hits];

  let next = session.nextPage();
  while (next !== undefined) {
    pages.push(next);
    hits.push(...next.hits);
    next = session.nextPage(next);
  }

  return { session, pages, hits };
}

test("confirms NFKC expansion splits one fraction character into two word tokens", () => {
  assert.deepEqual(FRACTION_CHAR.match(WORD_RE), [FRACTION_CHAR]);
  assert.equal(NORMALIZED_FRACTION, "1\u20442");
  assert.deepEqual(NORMALIZED_FRACTION.toLowerCase().match(WORD_RE), [
    "1",
    "2",
  ]);

  assert.equal(hasEffectiveQueryText(FRACTION_CHAR), true);
  assert.equal(hasEffectiveQueryText(NORMALIZED_FRACTION), true);
  assert.equal(
    searchTermKey(FRACTION_CHAR),
    searchTermKey(NORMALIZED_FRACTION),
  );
  assert.equal(searchTermKey(FRACTION_CHAR), searchTermKey("1 2"));
  assert.equal(searchTermKey(`${FRACTION_CHAR} cup`), "1 2 cup");
});

test("matches order, hidden totals, word contributions, and details across one-result pages and unrestricted queries", async () => {
  const entries = fixtureEntries();
  const index = await openLocalIndex(memoryFile());
  await index.add("saved", entries);

  const rawQuery = { text: `${FRACTION_CHAR} cup` };
  const normalizedQuery = { text: `${FRACTION_CHAR} cup`.normalize("NFKC") };
  const spacedQuery = { text: "1 2 cup" };

  const rawAll = searchIndex(entries, { ...rawQuery, limit: 50 });
  const normalizedAll = searchIndex(entries, { ...normalizedQuery, limit: 50 });
  const spacedAll = searchIndex(entries, { ...spacedQuery, limit: 50 });

  assert.deepEqual(rawAll, normalizedAll);
  assert.deepEqual(rawAll, spacedAll);
  assert.deepEqual(
    rawAll.hits.map((hit) => hit.id),
    [
      "belt:measure/half-glyph",
      "skill:measure/half-expanded",
      "skill:measure/one-only",
      "tool:measure/two-hidden",
    ],
  );
  assert.equal(rawAll.total, 4);
  assert.deepEqual(rawAll.hidden, { total: 0, best: [] });

  const rawPaged = collectPagedResults(entries, rawQuery);
  const normalizedPaged = collectPagedResults(entries, normalizedQuery);
  assert.deepEqual(rawPaged, normalizedPaged);
  assert.deepEqual(rawPaged.hits, rawAll.hits);
  assert.equal(rawPaged.pages.length, 4);
  for (const page of rawPaged.pages) {
    assert.equal(page.total, rawAll.total);
    assert.deepEqual(page.hidden, rawAll.hidden);
  }

  const rawLocal = collectLocalPagedResults(index, rawQuery);
  const normalizedLocal = collectLocalPagedResults(index, normalizedQuery);
  assert.deepEqual(rawLocal.pages, normalizedLocal.pages);
  assert.deepEqual(rawLocal.hits, rawAll.hits);

  const pairs = [
    ["belt:measure/half-glyph", "skill:measure/half-expanded"],
    ["skill:measure/half-expanded", "skill:measure/one-only"],
    ["skill:measure/one-only", "tool:measure/two-hidden"],
  ];
  for (const [firstId, secondId] of pairs) {
    const rawExplain = explainRankingOrder(
      entries,
      rawQuery,
      firstId,
      secondId,
    );
    const normalizedExplain = explainRankingOrder(
      entries,
      normalizedQuery,
      firstId,
      secondId,
    );
    assert.ok(rawExplain !== undefined);
    assert.deepEqual(rawExplain, normalizedExplain);
    assert.deepEqual(rawExplain.ordered, [firstId, secondId]);
  }

  const glyphVsExpanded = explainRankingOrder(
    entries,
    rawQuery,
    "belt:measure/half-glyph",
    "skill:measure/half-expanded",
  );
  assert.equal(glyphVsExpanded?.first.distinctWords, 3);
  assert.equal(glyphVsExpanded?.second.distinctWords, 3);
  assert.equal(glyphVsExpanded?.decidedBy, "id");
  assert.deepEqual(
    glyphVsExpanded?.first.wordContributions.map((item) => item.word),
    ["1", "2", "cup"],
  );

  for (const hit of rawAll.hits) {
    assert.deepEqual(
      rawLocal.session.details(hit.id),
      entryDetails(entries, hit.id),
    );
    assert.deepEqual(
      normalizedLocal.session.details(hit.id),
      entryDetails(entries, hit.id),
    );
  }

  // Query coverage uses normalized tokens when NFKC expands a word boundary,
  // while ordinary control words preserve their original casing.
  assert.deepEqual(queryTermCoverage(entries, rawQuery), [
    {
      term: "1",
      status: "visible",
      matched: [
        { field: "name", word: "1" },
        { field: "task", word: "1" },
        { field: "useCase", word: "1" },
        { field: "description", word: "1" },
      ],
    },
    {
      term: "2",
      status: "visible",
      matched: [
        { field: "name", word: "2" },
        { field: "task", word: "2" },
        { field: "useCase", word: "2" },
        { field: "description", word: "2" },
      ],
    },
    {
      term: "cup",
      status: "visible",
      matched: [
        { field: "name", word: "cup" },
        { field: "task", word: "cup" },
        { field: "useCase", word: "cup" },
        { field: "tag", word: "cup" },
        { field: "description", word: "cup" },
      ],
    },
  ]);

  assert.deepEqual(
    queryTermCoverage(entries, { text: "Guide" }).map(({ term, status }) => ({
      term,
      status,
    })),
    [{ term: "Guide", status: "visible" }],
  );
});

test("reports filter reason for a hidden contributor and recovers original order when removed", () => {
  const entries = fixtureEntries();
  const baseQuery = { text: `${FRACTION_CHAR} cup` };
  const filteredQuery = {
    text: `${FRACTION_CHAR} cup`,
    filters: { category: "documents-and-files" },
  };
  const normalizedFilteredQuery = {
    text: `${FRACTION_CHAR} cup`.normalize("NFKC"),
    filters: { category: "documents-and-files" },
  };

  const before = searchIndex(entries, { ...baseQuery, limit: 50 });
  const filtered = searchIndex(entries, { ...filteredQuery, limit: 50 });
  const normalizedFiltered = searchIndex(entries, {
    ...normalizedFilteredQuery,
    limit: 50,
  });

  assert.deepEqual(filtered, normalizedFiltered);
  assert.deepEqual(
    filtered.hits.map((hit) => hit.id),
    [
      "belt:measure/half-glyph",
      "skill:measure/half-expanded",
      "skill:measure/one-only",
    ],
  );
  assert.equal(filtered.total, 3);
  assert.equal(filtered.hidden.total, 1);
  assert.deepEqual(
    filtered.hidden.best.map(({ id, hiddenBy }) => ({ id, hiddenBy })),
    [{ id: "tool:measure/two-hidden", hiddenBy: ["category"] }],
  );

  // Confirm unrestricted internal helper agrees on visible hits and hidden count.
  const allFiltered = searchAllIndexHits(
    entries,
    filteredQuery.text,
    filteredQuery.filters,
  );
  assert.deepEqual(allFiltered.hits, filtered.hits);
  assert.deepEqual(allFiltered.hidden, filtered.hidden);

  // Paging under the filter preserves the same hidden total and reason on every page.
  const pagedFiltered = collectPagedResults(entries, filteredQuery);
  assert.deepEqual(pagedFiltered.hits, filtered.hits);
  for (const page of pagedFiltered.pages) {
    assert.equal(page.hidden.total, 1);
    assert.deepEqual(
      page.hidden.best.map(({ id, hiddenBy }) => ({ id, hiddenBy })),
      [{ id: "tool:measure/two-hidden", hiddenBy: ["category"] }],
    );
  }

  // A query term present only in the filtered entry is reported as filtered.
  const hiddenTermCoverage = queryTermCoverage(entries, {
    text: `${FRACTION_CHAR} guide`,
    filters: { category: "documents-and-files" },
  });
  assert.deepEqual(
    hiddenTermCoverage.map(({ term, status }) => ({ term, status })),
    [
      { term: "1", status: "visible" },
      { term: "2", status: "visible" },
      { term: "guide", status: "filtered" },
    ],
  );

  // Removing the filter recovers the original visible order, counts, and hidden summary.
  const recovered = searchIndex(entries, { ...baseQuery, limit: 50 });
  assert.deepEqual(recovered, before);
});

test("preserves original fraction display text in result lines and entry details", () => {
  const entries = fixtureEntries();
  const result = searchIndex(entries, {
    text: `${FRACTION_CHAR} cup`,
    limit: 50,
  });

  const glyphHit = result.hits.find(
    (hit) => hit.id === "belt:measure/half-glyph",
  );
  const expandedHit = result.hits.find(
    (hit) => hit.id === "skill:measure/half-expanded",
  );
  assert.ok(glyphHit !== undefined);
  assert.ok(expandedHit !== undefined);

  assert.ok(glyphHit.line.includes(FRACTION_CHAR));
  assert.ok(!glyphHit.line.includes(NORMALIZED_FRACTION));
  assert.ok(expandedHit.line.includes(NORMALIZED_FRACTION));

  const details = entryDetails(entries, "belt:measure/half-glyph");
  assert.equal(details?.name, `Measure ${FRACTION_CHAR} cup`);
  assert.equal(
    details?.description,
    `Scale batches using ${FRACTION_CHAR} cup steps.`,
  );
});
