import assert from "node:assert/strict";
import test from "node:test";
import { searchIndex } from "../packages/core/src/index-search.ts";
import { inferFields } from "../packages/core/src/infer-fields.ts";
import { startLocalQuery } from "../packages/core/src/local-query-pages.ts";
import { queryHiddenToVisibleRank } from "../packages/core/src/query-hidden-to-visible-rank.ts";
import { resumeQueryAtResult } from "../packages/core/src/query-resume-at-result.ts";

const marked = (value, origin = "stated") => ({ value, origin });

function makeRawEntry(id, overrides = {}) {
  return {
    id,
    name: overrides.name ?? "Release document",
    kind: marked(overrides.kind ?? "belt"),
    sources: marked(["https://example.test/synthetic"]),
    private: false,
    mayBeSaved: true,
    ...(overrides.description === undefined
      ? {}
      : { description: overrides.description }),
    ...(overrides.category === undefined
      ? {}
      : {
          category: marked(
            overrides.category,
            overrides.categoryOrigin ?? "stated",
          ),
        }),
    ...(overrides.tasks === undefined
      ? {}
      : { tasks: marked(overrides.tasks) }),
    ...(overrides.useCases === undefined
      ? {}
      : { useCases: marked(overrides.useCases) }),
  };
}

function makeInferredSnapshot(rawEntries) {
  return rawEntries.map((entry) => inferFields(structuredClone(entry)));
}

function fullOrderedSearch(entries, query) {
  const hits = [];
  let offset = 0;
  let total = 0;
  let hidden = { total: 0, best: [] };
  for (;;) {
    const page = searchIndex(entries, {
      ...query,
      limit: 50,
      offset,
    });
    if (offset === 0) {
      total = page.total;
      hidden = page.hidden;
    }
    hits.push(...page.hits);
    if (page.nextOffset === undefined) break;
    offset = page.nextOffset;
  }
  return { hits, total, hidden };
}

function rotateArray(items, shift) {
  const n = items.length;
  const k = ((shift % n) + n) % n;
  return [...items.slice(k), ...items.slice(0, k)];
}

test("resumes a match hidden by an inferred category at the promised rank and page", () => {
  const rawEntries = [
    makeRawEntry("alpha-01", {
      name: "Release document",
      category: "testing-and-quality",
      description: "Validate release output.",
    }),
    makeRawEntry("alpha-02", {
      name: "Release document",
      category: "testing-and-quality",
      description: "Validate release output.",
    }),
    makeRawEntry("target-inferred", {
      name: "Release document",
      description: "Organize markdown files and extract pdf text.",
    }),
    makeRawEntry("alpha-03", {
      name: "Release document",
      category: "testing-and-quality",
      description: "Validate release output.",
    }),
    makeRawEntry("zeta-01", {
      name: "Release",
      category: "testing-and-quality",
      description: "Validate release output.",
    }),
  ];
  const snapshot = makeInferredSnapshot(rawEntries);
  const inferredTarget = snapshot.find(
    (entry) => entry.id === "target-inferred",
  );
  assert.equal(inferredTarget?.category?.origin, "worked-out");
  assert.equal(inferredTarget?.category?.value, "documents-and-files");

  const query = {
    text: "release document",
    filters: { category: "testing-and-quality" },
    limit: 2,
    offset: 0,
  };
  const relaxedFilters = {};
  const beforeQuery = structuredClone(query);
  const beforeSnapshot = structuredClone(snapshot);

  const prediction = queryHiddenToVisibleRank(
    snapshot,
    query,
    "target-inferred",
    "category",
  );
  assert.equal(prediction.status, "visible");
  assert.equal(prediction.relaxedFilter, "category");
  assert.equal(prediction.line.includes("(worked out)"), true);
  assert.deepEqual(prediction.originalPage, searchIndex(snapshot, query));

  const session = startLocalQuery(
    { all: () => structuredClone(rawEntries) },
    {
      text: query.text,
      filters: relaxedFilters,
      limit: query.limit,
      offset: 0,
    },
  );
  const implicitFirstNext = session.result.nextOffset;
  const resumed = resumeQueryAtResult(
    session,
    "target-inferred",
    prediction.pageSize,
  );

  assert.equal(resumed.status, "found");
  assert.equal(resumed.id, "target-inferred");
  assert.equal(resumed.position, prediction.rank);
  assert.equal(resumed.pageNumber, prediction.page);
  assert.equal(resumed.offset, prediction.pageOffset);
  assert.equal(resumed.pageSize, prediction.pageSize);
  assert.equal(resumed.positionInPage, prediction.positionOnPage);
  assert.equal(resumed.total, prediction.total);
  assert.equal(resumed.totalPages, prediction.totalPages);

  const full = fullOrderedSearch(snapshot, {
    text: query.text,
    filters: relaxedFilters,
  });
  assert.equal(full.total, prediction.total);
  const expectedSlice = full.hits.slice(
    prediction.pageOffset,
    prediction.pageOffset + prediction.pageSize,
  );
  assert.deepEqual(resumed.page.hits, expectedSlice);
  assert.deepEqual(resumed.page.hits[resumed.positionInPage - 1], {
    id: prediction.id,
    line: prediction.line,
    matched: prediction.matched,
  });
  assert.deepEqual(
    resumed.page.hits[resumed.positionInPage - 1],
    full.hits[prediction.index],
  );
  assert.equal(resumed.page.hits.length, prediction.itemsOnPage);
  const expectedNextOffset =
    prediction.pageOffset + prediction.pageSize < full.total
      ? prediction.pageOffset + prediction.pageSize
      : undefined;
  assert.equal(resumed.page.nextOffset, expectedNextOffset);

  const implicitNext = session.nextPage();
  assert.equal(implicitNext?.hits[0]?.id, full.hits[implicitFirstNext]?.id);
  assert.deepEqual(query, beforeQuery);
  assert.deepEqual(snapshot, beforeSnapshot);
});

test("keeps tied entries stable across page boundaries under permutations and page sizes", () => {
  const rawEntries = [
    makeRawEntry("tie-01", {
      name: "Release document",
      category: "testing-and-quality",
    }),
    makeRawEntry("tie-02", {
      name: "Release document",
      category: "testing-and-quality",
    }),
    makeRawEntry("tie-03", {
      name: "Release document",
      category: "testing-and-quality",
    }),
    makeRawEntry("tie-04", {
      name: "Release document",
      description: "Organize markdown files and extract pdf text.",
    }),
    makeRawEntry("tie-05", {
      name: "Release document",
      category: "testing-and-quality",
    }),
    makeRawEntry("tie-06", {
      name: "Release document",
      category: "testing-and-quality",
    }),
    makeRawEntry("tie-07", {
      name: "Release document",
      category: "testing-and-quality",
    }),
  ];

  const baselineSnapshot = makeInferredSnapshot(rawEntries);
  const baselineFull = fullOrderedSearch(baselineSnapshot, {
    text: "release document",
  });
  assert.deepEqual(
    baselineFull.hits.map((hit) => hit.id),
    ["tie-01", "tie-02", "tie-03", "tie-04", "tie-05", "tie-06", "tie-07"],
  );
  const targetIndex = baselineFull.hits.findIndex((hit) => hit.id === "tie-04");
  assert.equal(targetIndex, 3);

  const permutations = [
    rawEntries,
    [...rawEntries].reverse(),
    rotateArray(rawEntries, 3),
    [
      rawEntries[6],
      rawEntries[2],
      rawEntries[5],
      rawEntries[0],
      rawEntries[4],
      rawEntries[1],
      rawEntries[3],
    ],
  ];
  const pageSizes = [1, 2, 3, 4, 5];

  for (const permutedRaw of permutations) {
    const snapshot = makeInferredSnapshot(permutedRaw);
    const ordered = fullOrderedSearch(snapshot, { text: "release document" });
    assert.deepEqual(ordered.hits, baselineFull.hits);

    for (const pageSize of pageSizes) {
      const query = {
        text: "release document",
        filters: { category: "testing-and-quality" },
        limit: pageSize,
        offset: 0,
      };
      const prediction = queryHiddenToVisibleRank(
        snapshot,
        query,
        "tie-04",
        "category",
      );
      assert.equal(prediction.status, "visible");
      assert.equal(prediction.index, 3);
      assert.equal(prediction.rank, 4);
      assert.equal(prediction.total, 7);
      assert.equal(prediction.page, Math.floor(3 / pageSize) + 1);
      assert.equal(prediction.pageOffset, Math.floor(3 / pageSize) * pageSize);
      assert.equal(prediction.positionOnPage, (3 % pageSize) + 1);
      assert.equal(prediction.totalPages, Math.ceil(7 / pageSize));

      const session = startLocalQuery(
        { all: () => structuredClone(permutedRaw) },
        { text: query.text, limit: pageSize, offset: 0 },
      );
      const resumed = resumeQueryAtResult(session, "tie-04", pageSize);
      assert.equal(resumed.status, "found");
      assert.equal(resumed.position, prediction.rank);
      assert.equal(resumed.pageNumber, prediction.page);
      assert.equal(resumed.offset, prediction.pageOffset);
      assert.equal(resumed.positionInPage, prediction.positionOnPage);
      assert.equal(resumed.totalPages, prediction.totalPages);

      const expectedPageHits = ordered.hits.slice(
        prediction.pageOffset,
        prediction.pageOffset + pageSize,
      );
      assert.deepEqual(resumed.page.hits, expectedPageHits);
      assert.deepEqual(resumed.page.hits[resumed.positionInPage - 1], {
        id: prediction.id,
        line: prediction.line,
        matched: prediction.matched,
      });

      const prevRow = ordered.hits[targetIndex - 1];
      const nextRow = ordered.hits[targetIndex + 1];
      if (resumed.positionInPage > 1) {
        assert.deepEqual(
          resumed.page.hits[resumed.positionInPage - 2],
          prevRow,
        );
      } else if (resumed.offset > 0) {
        const previousPage = session.readPage({
          offset: Math.max(0, resumed.offset - pageSize),
          limit: pageSize,
        });
        assert.deepEqual(previousPage.hits.at(-1), prevRow);
      }
      if (resumed.positionInPage < resumed.page.hits.length) {
        assert.deepEqual(resumed.page.hits[resumed.positionInPage], nextRow);
      } else if (resumed.page.nextOffset !== undefined) {
        const nextPage = session.readPage({
          offset: resumed.page.nextOffset,
          limit: pageSize,
        });
        assert.deepEqual(nextPage.hits[0], nextRow);
      }
    }
  }
});

test("reports still-hidden and not-visible when a second filter continues to hide the target", () => {
  const rawEntries = [
    makeRawEntry("visible-belt", {
      name: "Release document",
      kind: "belt",
      category: "testing-and-quality",
    }),
    makeRawEntry("target-skill", {
      name: "Release document",
      kind: "skill",
      description: "Organize markdown files and extract pdf text.",
    }),
  ];
  const snapshot = makeInferredSnapshot(rawEntries);
  const query = {
    text: "release document",
    filters: { kind: "belt", category: "testing-and-quality" },
    limit: 5,
    offset: 0,
  };

  const prediction = queryHiddenToVisibleRank(
    snapshot,
    query,
    "target-skill",
    "category",
  );
  assert.equal(prediction.status, "still-hidden");
  assert.equal(prediction.id, "target-skill");
  assert.equal(prediction.relaxedFilter, "category");
  assert.deepEqual(prediction.remainingHiddenBy, ["kind"]);
  assert.equal(prediction.line.includes("(worked out)"), true);
  assert.deepEqual(prediction.originalPage, searchIndex(snapshot, query));

  const relaxedSession = startLocalQuery(
    { all: () => structuredClone(rawEntries) },
    { text: query.text, filters: { kind: "belt" }, limit: 5, offset: 0 },
  );
  const resumed = resumeQueryAtResult(relaxedSession, "target-skill", 5);
  assert.equal(resumed.status, "not-visible");
  assert.equal(resumed.id, "target-skill");
  assert.equal(resumed.total, 1);
  assert.equal(resumed.totalPages, 1);
  assert.deepEqual(resumed.hidden.best, [
    {
      id: "target-skill",
      line: prediction.line,
      hiddenBy: ["kind"],
    },
  ]);
});

test("reports missing-id and not-visible after the target entry is deleted", () => {
  const visible = makeRawEntry("keep-01", {
    name: "Release document",
    category: "testing-and-quality",
  });
  const target = makeRawEntry("deleted-target", {
    name: "Release document",
    description: "Organize markdown files and extract pdf text.",
  });
  const beforeEntries = [visible, target];
  const afterEntries = [visible];
  const beforeSnapshot = makeInferredSnapshot(beforeEntries);
  const afterSnapshot = makeInferredSnapshot(afterEntries);

  const query = {
    text: "release document",
    filters: { category: "testing-and-quality" },
    limit: 5,
    offset: 0,
  };

  const beforePrediction = queryHiddenToVisibleRank(
    beforeSnapshot,
    query,
    "deleted-target",
    "category",
  );
  assert.equal(beforePrediction.status, "visible");

  const afterPrediction = queryHiddenToVisibleRank(
    afterSnapshot,
    query,
    "deleted-target",
    "category",
  );
  assert.equal(afterPrediction.status, "no-match");
  assert.equal(afterPrediction.reason, "missing-id");
  assert.deepEqual(
    afterPrediction.originalPage,
    searchIndex(afterSnapshot, query),
  );

  const session = startLocalQuery(
    { all: () => structuredClone(afterEntries) },
    { text: query.text, limit: 5, offset: 0 },
  );
  const resumed = resumeQueryAtResult(session, "deleted-target", 5);
  assert.equal(resumed.status, "not-visible");
  assert.equal(resumed.id, "deleted-target");
  assert.equal(resumed.total, 1);
  assert.equal(resumed.totalPages, 1);
  assert.equal(resumed.hidden.total, 0);
});

test("reports no-effective-text for filter-only and punctuation-only queries", () => {
  const rawEntries = [
    makeRawEntry("target-inferred", {
      name: "Release document",
      kind: "belt",
      description: "Organize markdown files and extract pdf text.",
    }),
    makeRawEntry("visible-item", {
      name: "Release document",
      kind: "belt",
      category: "testing-and-quality",
    }),
  ];
  const snapshot = makeInferredSnapshot(rawEntries);

  const queries = [
    { filters: { category: "testing-and-quality" }, limit: 5 },
    {
      text: "   --- !!!   ",
      filters: { kind: "belt", category: "testing-and-quality" },
      limit: 5,
    },
  ];

  for (const query of queries) {
    const prediction = queryHiddenToVisibleRank(
      snapshot,
      query,
      "target-inferred",
      "category",
    );
    assert.equal(prediction.status, "no-match");
    assert.equal(prediction.id, "target-inferred");
    assert.equal(prediction.relaxedFilter, "category");
    assert.equal(prediction.reason, "no-effective-text");
    assert.deepEqual(prediction.originalPage, searchIndex(snapshot, query));
  }

  assert.throws(
    () =>
      startLocalQuery(
        { all: () => structuredClone(rawEntries) },
        { text: "   --- !!!   ", limit: 5 },
      ),
    TypeError,
  );

  const filterOnlyRelaxed = startLocalQuery(
    { all: () => structuredClone(rawEntries) },
    { text: "   --- !!!   ", filters: { kind: "belt" }, limit: 5 },
  );
  const resumed = resumeQueryAtResult(filterOnlyRelaxed, "target-inferred", 5);
  assert.equal(resumed.status, "found");
  assert.deepEqual(
    resumed.page.hits,
    fullOrderedSearch(snapshot, { filters: { kind: "belt" } }).hits,
  );
});
