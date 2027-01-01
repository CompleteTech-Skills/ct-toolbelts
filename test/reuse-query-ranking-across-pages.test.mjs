import assert from "node:assert/strict";
import test from "node:test";
import { inferFields } from "../packages/core/src/infer-fields.ts";
import {
  materializeIndexSearchPage,
  prepareIndexSearch,
  searchAllIndexHits,
  searchIndex,
  searchIndexWithEvidence,
} from "../packages/core/src/index-search.ts";
import { openLocalIndex } from "../packages/core/src/local-index.ts";
import { startLocalQuery } from "../packages/core/src/local-query-pages.ts";

const marked = (value, origin = "stated") => ({ value, origin });
const task = (verb, object) => ({ verb, object });

function memoryFile(initial) {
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

function makeEntry(overrides) {
  return {
    id: overrides.id,
    name: overrides.name,
    kind: overrides.kind ?? marked("skill"),
    sources: overrides.sources ?? marked(["https://example.test"]),
    private: overrides.private ?? false,
    mayBeSaved: overrides.mayBeSaved ?? true,
    ...(overrides.description === undefined
      ? {}
      : { description: overrides.description }),
    ...(overrides.version === undefined ? {} : { version: overrides.version }),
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

function buildDataset() {
  return [
    makeEntry({
      id: "belt:pdf-best",
      name: "PDF Extract Kit",
      kind: marked("belt"),
      category: marked("documents-and-files"),
      description: "Extract tables and text from PDF reports.",
      tasks: marked([task("extract", "pdf")]),
      useCases: marked(["report automation"]),
      sourceTags: ["pdf", "documents"],
    }),
    makeEntry({
      id: "skill:tie-b",
      name: "PDF Helper",
      kind: marked("skill"),
      category: marked("documents-and-files"),
      description: "Extract PDF pages for audits.",
      tasks: marked([task("extract", "pdf")]),
      useCases: marked(["audit review"]),
    }),
    makeEntry({
      id: "skill:tie-a",
      name: "PDF Helper",
      kind: marked("skill"),
      category: marked("documents-and-files"),
      description: "Extract PDF pages for audits.",
      tasks: marked([task("extract", "pdf")]),
      useCases: marked(["audit review"]),
    }),
    makeEntry({
      id: "skill:desc-only",
      name: "Archive Utility",
      kind: marked("skill"),
      category: marked("documents-and-files"),
      description: "Supports PDF extract workflows on bundles.",
      tasks: marked([task("archive", "bundles")]),
      useCases: marked(["storage cleanup"]),
    }),
    makeEntry({
      id: "tool:pdf-hidden-category",
      name: "PDF Extract Security Tool",
      kind: marked("tool"),
      category: marked("security"),
      description: "Extract PDF metadata to check signatures.",
      tasks: marked([task("extract", "pdf")]),
      useCases: marked(["signature verification"]),
    }),
    makeEntry({
      id: "belt:pdf-hidden-kind",
      name: "PDF Extract Bundle",
      kind: marked("belt"),
      category: marked("security"),
      description: "Extract PDF notices inside security reviews.",
      tasks: marked([task("extract", "pdf")]),
      useCases: marked(["policy review"]),
    }),
    makeEntry({
      id: "skill:pdf-extra-1",
      name: "PDF Reader One",
      kind: marked("skill"),
      category: marked("documents-and-files"),
      description: "Read PDF notes quickly.",
      tasks: marked([task("read", "pdf")]),
    }),
    makeEntry({
      id: "skill:pdf-extra-2",
      name: "PDF Reader Two",
      kind: marked("skill"),
      category: marked("documents-and-files"),
      description: "Read PDF invoices quickly.",
      tasks: marked([task("read", "pdf")]),
    }),
    makeEntry({
      id: "tool:unrelated",
      name: "Image Resizer",
      kind: marked("tool"),
      category: marked("design-and-media"),
      description: "Resize PNG screenshots.",
      tasks: marked([task("resize", "image")]),
    }),
  ];
}

function instrumentEntry(entry, counters) {
  const copy = structuredClone(entry);
  const tasksValue = copy.tasks;
  const descriptionValue = copy.description;

  Object.defineProperty(copy, "tasks", {
    enumerable: true,
    configurable: true,
    get() {
      counters.tasksReads += 1;
      counters.tasksReadsById.set(
        entry.id,
        (counters.tasksReadsById.get(entry.id) ?? 0) + 1,
      );
      return tasksValue;
    },
  });

  if (descriptionValue !== undefined) {
    Object.defineProperty(copy, "description", {
      enumerable: true,
      configurable: true,
      get() {
        counters.descriptionReads += 1;
        counters.descriptionReadsById.set(
          entry.id,
          (counters.descriptionReadsById.get(entry.id) ?? 0) + 1,
        );
        return descriptionValue;
      },
    });
  }

  return copy;
}

function createCounters() {
  return {
    tasksReads: 0,
    descriptionReads: 0,
    tasksReadsById: new Map(),
    descriptionReadsById: new Map(),
  };
}

for (const search of [searchIndex, searchIndexWithEvidence]) {
  for (const changed of [
    { limit: 2, offset: 0 },
    { limit: 0, offset: 1 },
    { limit: 1, offset: -1 },
  ]) {
    test(`${search.name} keeps the original page when scoring changes pagination to ${JSON.stringify(changed)}`, () => {
      let pagination = { limit: 1, offset: 1 };
      const reads = [];
      const query = {
        get text() {
          reads.push("text");
          return "pdf";
        },
        get limit() {
          reads.push("limit");
          return pagination.limit;
        },
        get offset() {
          reads.push("offset");
          return pagination.offset;
        },
      };
      const entries = ["c", "b", "a"].map((id) => ({
        ...makeEntry({ id }),
        get name() {
          pagination = changed;
          return "PDF";
        },
      }));

      const response = search(entries, query);
      const result = response.result ?? response;
      assert.deepEqual(
        result.hits.map((hit) => hit.id),
        ["b"],
      );
      assert.equal(result.nextOffset, 2);
      assert.deepEqual(reads, ["text", "limit", "offset"]);
      if (search === searchIndexWithEvidence) {
        assert.deepEqual(
          response.evidence.map((hit) => hit.id),
          ["a", "b", "c"],
        );
      }
    });
  }
}

test("a local session snapshots pagination getters once for the first and later pages", () => {
  const entries = ["a", "b", "c"].map((id) => makeEntry({ id, name: "PDF" }));
  let limitReads = 0;
  let offsetReads = 0;
  const session = startLocalQuery(
    { all: () => entries },
    {
      text: "pdf",
      get limit() {
        return ++limitReads;
      },
      get offset() {
        return ++offsetReads;
      },
    },
  );
  assert.deepEqual(
    session.result.hits.map((hit) => hit.id),
    ["b"],
  );
  assert.deepEqual(
    session.nextPage().hits.map((hit) => hit.id),
    ["c"],
  );
  assert.equal(limitReads, 1);
  assert.equal(offsetReads, 1);
});

test("all hits exceed the page cap while ordinary searches stay bounded", () => {
  const entries = Array.from({ length: 51 }, (_, i) =>
    makeEntry({ id: String(i), name: "PDF" }),
  );
  const all = searchAllIndexHits(entries, "pdf", {});
  assert.equal(all.hits.length, 51);
  assert.equal(all.nextOffset, undefined);
  assert.throws(
    () => searchIndex(entries, { text: "pdf", limit: 51 }),
    RangeError,
  );
});

test("first, next, and arbitrary pages match one-shot searchIndex for text, filters, ties, and hidden matches", async () => {
  const entries = buildDataset();
  const index = await openLocalIndex(memoryFile());
  await index.add("saved", entries);
  const snapshot = index
    .all()
    .map((entry) => inferFields(structuredClone(entry)));

  const cases = [
    {
      name: "text only with ties",
      query: { text: "pdf extract", limit: 2 },
      arbitraryOffsets: [0, 1, 3, 5, 10],
    },
    {
      name: "text with filters and hidden matches",
      query: {
        text: "pdf extract",
        filters: { category: "documents-and-files" },
        limit: 2,
      },
      arbitraryOffsets: [0, 2, 3, 8],
    },
    {
      name: "filter only with ties",
      query: {
        filters: { category: "documents-and-files", task: "extract pdf" },
        limit: 1,
      },
      arbitraryOffsets: [0, 1, 2, 3],
    },
    {
      name: "wrongly guessed category hides matching belt",
      query: {
        text: "pdf extract",
        filters: { category: "security" },
        limit: 1,
      },
      arbitraryOffsets: [0, 1, 2, 5],
    },
    {
      name: "non-zero initial offset",
      query: { text: "pdf", limit: 2, offset: 2 },
      arbitraryOffsets: [0, 1, 4, 7],
    },
  ];

  for (const tc of cases) {
    const session = startLocalQuery(index, tc.query);
    assert.deepEqual(
      session.result,
      searchIndex(snapshot, tc.query),
      `${tc.name}: first page mismatch`,
    );

    let current = session.result;
    let next = session.nextPage();
    while (next !== undefined) {
      const expected = searchIndex(snapshot, {
        ...tc.query,
        offset: current.nextOffset,
      });
      assert.deepEqual(
        next,
        expected,
        `${tc.name}: nextPage at offset ${current.nextOffset} mismatch`,
      );
      current = next;
      next = session.nextPage();
    }
    assert.equal(
      current.nextOffset,
      undefined,
      `${tc.name}: should end when nextOffset is undefined`,
    );

    for (const offset of tc.arbitraryOffsets) {
      for (const limit of [1, 2, 4]) {
        const expected = searchIndex(snapshot, {
          ...tc.query,
          limit,
          offset,
        });
        assert.deepEqual(
          session.readPage({ limit, offset }),
          expected,
          `${tc.name}: readPage offset=${offset} limit=${limit} mismatch`,
        );
        assert.deepEqual(
          session.page({ limit, offset }),
          expected,
          `${tc.name}: page offset=${offset} limit=${limit} mismatch`,
        );
      }
    }
  }
});

test("reuses ranking with deterministic operation count and builds compact lines only for requested hits", () => {
  const rawEntries = buildDataset();
  const counters = createCounters();
  const entries = rawEntries.map((entry) => instrumentEntry(entry, counters));

  const query = {
    text: "pdf",
    filters: { category: "documents-and-files" },
    limit: 2,
  };

  const prepared = prepareIndexSearch(entries, query);
  const tasksAfterPrepare = counters.tasksReads;
  assert.equal(
    tasksAfterPrepare,
    entries.length,
    "prepareIndexSearch should read tasks once per entry during ranking",
  );
  assert.equal(prepared.visible.length, 6);
  assert.equal(prepared.hidden.total, 2);
  assert.equal(prepared.hidden.best.length, 2);

  // Page 1: materialize hits [0, 1] only.
  const descBeforePage1 = new Map(counters.descriptionReadsById);
  const p1 = materializeIndexSearchPage(prepared, { limit: 2, offset: 0 });
  assert.equal(
    counters.tasksReads,
    tasksAfterPrepare,
    "page 1 must not re-score entries",
  );
  assert.equal(p1.hits.length, 2);
  assert.equal(p1.nextOffset, 2);
  const p1Ids = new Set(p1.hits.map((hit) => hit.id));
  for (const entry of rawEntries) {
    const delta =
      (counters.descriptionReadsById.get(entry.id) ?? 0) -
      (descBeforePage1.get(entry.id) ?? 0);
    assert.equal(
      delta,
      p1Ids.has(entry.id) ? 2 : 0,
      `page 1 should read description only for ${entry.id} when included`,
    );
  }

  // Page 2: materialize hits [2, 3] only.
  const descBeforePage2 = new Map(counters.descriptionReadsById);
  const p2 = materializeIndexSearchPage(prepared, { limit: 2, offset: 2 });
  assert.equal(
    counters.tasksReads,
    tasksAfterPrepare,
    "page 2 must not re-score entries",
  );
  assert.equal(p2.hits.length, 2);
  assert.equal(p2.nextOffset, 4);
  const p2Ids = new Set(p2.hits.map((hit) => hit.id));
  for (const entry of rawEntries) {
    const delta =
      (counters.descriptionReadsById.get(entry.id) ?? 0) -
      (descBeforePage2.get(entry.id) ?? 0);
    assert.equal(
      delta,
      p2Ids.has(entry.id) ? 2 : 0,
      `page 2 should read description only for ${entry.id} when included`,
    );
  }

  // Arbitrary page: materialize hits [4, 5] only.
  const descBeforePage3 = new Map(counters.descriptionReadsById);
  const p3 = materializeIndexSearchPage(prepared, { limit: 2, offset: 4 });
  assert.equal(
    counters.tasksReads,
    tasksAfterPrepare,
    "arbitrary page must not re-score entries",
  );
  assert.equal(p3.hits.length, 2);
  assert.equal(p3.nextOffset, undefined);
  const p3Ids = new Set(p3.hits.map((hit) => hit.id));
  for (const entry of rawEntries) {
    const delta =
      (counters.descriptionReadsById.get(entry.id) ?? 0) -
      (descBeforePage3.get(entry.id) ?? 0);
    assert.equal(
      delta,
      p3Ids.has(entry.id) ? 2 : 0,
      `page 3 should read description only for ${entry.id} when included`,
    );
  }

  // Out-of-range page: no scoring and no description reads at all.
  const descTotalBeforeEmpty = counters.descriptionReads;
  const empty = materializeIndexSearchPage(prepared, { limit: 2, offset: 20 });
  assert.equal(counters.tasksReads, tasksAfterPrepare);
  assert.equal(counters.descriptionReads, descTotalBeforeEmpty);
  assert.deepEqual(empty.hits, []);
  assert.equal(empty.total, 6);
  assert.equal(empty.nextOffset, undefined);
  assert.equal(empty.hidden.total, 2);

  // Confirm hidden.best lines are preserved across every page without re-reading hidden entries.
  assert.deepEqual(p1.hidden, p2.hidden);
  assert.deepEqual(p2.hidden, p3.hidden);
  assert.deepEqual(p3.hidden, empty.hidden);
});

test("startLocalQuery reads index.all() once and isolates session from page mutations and store refreshes", async () => {
  const index = await openLocalIndex(memoryFile());
  await index.add("saved", buildDataset());

  let allCalls = 0;
  const countingIndex = {
    all() {
      allCalls += 1;
      return index.all();
    },
  };

  const query = {
    text: "pdf extract",
    filters: { category: "documents-and-files" },
    limit: 2,
  };
  const session = startLocalQuery(countingIndex, query);
  assert.equal(allCalls, 1);

  const baselineFirst = structuredClone(session.result);
  const baselineSecond = structuredClone(session.readPage({ offset: 2 }));
  const baselineEvidence = structuredClone(session.rankedEvidence());
  assert.equal(allCalls, 1);

  // Mutate the caller's query object after session creation.
  query.text = "unrelated";
  query.filters.category = "design-and-media";
  query.limit = 1;

  // Mutate the returned first page deeply, including match evidence and hidden summary.
  session.result.hits[0].id = "corrupted";
  session.result.hits[0].line = "corrupted line";
  session.result.hits[0].matched[0].word = "corrupted";
  session.result.hits[0].matched.push({ field: "tag", word: "injected" });
  session.result.hits.push({ id: "extra", line: "extra", matched: [] });
  session.result.hidden.best[0].id = "corrupted-hidden";
  session.result.hidden.best[0].hiddenBy[0] = "kind";
  session.result.hidden.best[0].hiddenBy.push("task");

  // Mutate rankedEvidence() copy.
  const evidenceCopy = session.rankedEvidence();
  evidenceCopy[0].matched[0].field = "description";
  evidenceCopy.pop();

  // Refresh the underlying store with completely different entries.
  await index.refresh("saved", [
    makeEntry({
      id: "belt:fresh-top",
      name: "PDF Extract Fresh Top",
      kind: marked("belt"),
      category: marked("documents-and-files"),
      description: "Fresh replacement entry.",
    }),
  ]);

  // Verify the session remains isolated from all mutations and the refresh.
  assert.deepEqual(session.readPage({ offset: 0, limit: 2 }), baselineFirst);
  assert.deepEqual(session.rankedEvidence(), baselineEvidence);

  const page2 = session.nextPage();
  assert.deepEqual(page2, baselineSecond);
  assert.equal(allCalls, 1);

  // Mutate page2 and re-read it to verify per-page independence.
  page2.hits[0].matched[0].word = "mutated-p2";
  assert.deepEqual(session.readPage({ offset: 2, limit: 2 }), baselineSecond);

  // Details still return snapshot entries (including hidden ones) and reject mutation.
  const detail = session.details("belt:pdf-best");
  assert.ok(detail);
  assert.equal(detail.id, "belt:pdf-best");
  detail.name = "Mutated Detail";
  assert.equal(session.details("belt:pdf-best")?.name, "PDF Extract Kit");
  assert.equal(
    session.details("tool:pdf-hidden-category")?.id,
    "tool:pdf-hidden-category",
  );
  assert.equal(session.details("belt:fresh-top"), undefined);

  // A new session sees the refreshed store.
  const fresh = startLocalQuery(countingIndex, {
    text: "pdf extract",
    filters: { category: "documents-and-files" },
    limit: 5,
  });
  assert.equal(allCalls, 2);
  assert.deepEqual(
    fresh.result.hits.map((hit) => hit.id),
    ["belt:fresh-top"],
  );
  assert.equal(fresh.result.hidden.total, 0);
  assert.equal(fresh.details("belt:pdf-best"), undefined);
});

test("preserves limits, error types, and error order without scoring on invalid pagination", async () => {
  const counters = createCounters();
  const entries = buildDataset().map((entry) =>
    instrumentEntry(entry, counters),
  );
  const index = await openLocalIndex(memoryFile());
  await index.add("saved", buildDataset());

  assert.throws(() => startLocalQuery(null, { text: "pdf" }), TypeError);
  assert.throws(() => startLocalQuery({}, { text: "pdf" }), TypeError);
  assert.throws(() => startLocalQuery(index, {}), TypeError);
  assert.throws(() => startLocalQuery(index, { limit: 0 }), TypeError);
  assert.throws(() => startLocalQuery(index, { text: "   " }), TypeError);
  assert.throws(() => startLocalQuery(index, { filters: {} }), TypeError);
  assert.throws(
    () => startLocalQuery(index, { text: "pdf", limit: 0 }),
    RangeError,
  );
  assert.throws(
    () => startLocalQuery(index, { text: "pdf", limit: 51 }),
    RangeError,
  );
  assert.throws(
    () => startLocalQuery(index, { text: "pdf", limit: 1.5 }),
    RangeError,
  );
  assert.throws(
    () => startLocalQuery(index, { text: "pdf", offset: -1 }),
    RangeError,
  );
  assert.throws(
    () => startLocalQuery(index, { text: "pdf", offset: 1.5 }),
    RangeError,
  );

  // Invalid pagination on prepareIndexSearch throws before scoring entries.
  assert.throws(
    () => prepareIndexSearch(entries, { text: "pdf", limit: 0 }),
    RangeError,
  );
  assert.equal(counters.tasksReads, 0);
  assert.equal(counters.descriptionReads, 0);

  const prepared = prepareIndexSearch(entries, { text: "pdf" });
  assert.throws(
    () => materializeIndexSearchPage(prepared, { limit: 0 }),
    RangeError,
  );
  assert.throws(
    () => materializeIndexSearchPage(prepared, { limit: 51 }),
    RangeError,
  );
  assert.throws(
    () => materializeIndexSearchPage(prepared, { offset: -1 }),
    RangeError,
  );

  // readPage must not advance the session's nextPage cursor.
  const session = startLocalQuery(index, { text: "pdf", limit: 2 });
  const arbitrary = session.readPage({ offset: 4, limit: 2 });
  assert.equal(arbitrary.nextOffset, 6);
  const next = session.nextPage();
  assert.deepEqual(next, session.readPage({ offset: 2, limit: 2 }));
  const afterExplicit = session.nextPage(arbitrary);
  assert.deepEqual(afterExplicit, session.readPage({ offset: 6, limit: 2 }));
  assert.equal(session.nextPage(afterExplicit), undefined);
});
