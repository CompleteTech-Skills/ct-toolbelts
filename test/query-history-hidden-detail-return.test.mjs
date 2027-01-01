import assert from "node:assert/strict";
import test from "node:test";
import {
  entryDetails,
  searchIndex,
} from "../packages/core/src/index-search.ts";
import { inferFields } from "../packages/core/src/infer-fields.ts";
import { openLocalIndex } from "../packages/core/src/local-index.ts";
import { startLocalQuery } from "../packages/core/src/local-query-pages.ts";
import { queryHiddenMatchDetail } from "../packages/core/src/query-hidden-match-detail.ts";
import { startQueryNarrowingHistory } from "../packages/core/src/query-narrowing-history.ts";

const marked = (value, origin = "stated") => ({ value, origin });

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
    version: "1.0.0",
    kind: overrides.kind ?? marked("skill"),
    sources: overrides.sources ?? marked(["https://example.test/synthetic"]),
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
  };
}

function makeSyntheticEntries() {
  return [
    makeEntry({
      id: "belt:beacon-alpha",
      name: "Beacon report",
      kind: marked("belt"),
      category: marked("documents-and-files", "stated"),
      tasks: marked([{ verb: "audit", object: "beacon report" }], "stated"),
      useCases: marked(["archive release reports"], "stated"),
      description: "Bundle beacon report documents for release review.",
    }),
    makeEntry({
      // Category omitted intentionally so inferFields works it out as testing-and-quality.
      id: "skill:beacon-beta",
      name: "Beacon report",
      kind: marked("skill"),
      tasks: marked([{ verb: "review", object: "beacon report" }], "stated"),
      useCases: marked(["local verification runs"], "stated"),
      description:
        "Run validation, testing, and coverage checks for beacon report.",
    }),
    makeEntry({
      id: "tool:beacon-gamma",
      name: "Beacon report",
      kind: marked("tool"),
      category: marked("testing-and-quality", "stated"),
      tasks: marked([{ verb: "check", object: "beacon report" }], "stated"),
      useCases: marked(["automated quality gates"], "stated"),
      description: "Verify beacon report assertions.",
    }),
    makeEntry({
      id: "belt:beacon-summary",
      name: "Beacon summary",
      kind: marked("belt"),
      category: marked("security", "stated"),
      tasks: marked([{ verb: "audit", object: "beacon settings" }], "stated"),
      description: "Summarize beacon report permissions and security audits.",
    }),
    makeEntry({
      id: "skill:beacon-docs",
      name: "Beacon notes",
      kind: marked("skill"),
      category: marked("documents-and-files", "stated"),
      description: "Export beacon report markdown documents.",
    }),
    makeEntry({
      id: "tool:beacon-audit",
      name: "Beacon checker",
      kind: marked("tool"),
      category: marked("security", "stated"),
      description: "Check beacon report security settings.",
    }),
    makeEntry({
      id: "tool:unrelated-firewall",
      name: "Firewall monitor",
      kind: marked("tool"),
      category: marked("security", "stated"),
      description: "Inspect firewall rules.",
    }),
  ];
}

function captureSnapshot(entry) {
  return {
    query: structuredClone(entry.query),
    offset: entry.offset,
    result: structuredClone(entry.result),
    visibleIds: entry.result.hits.map((hit) => hit.id),
    detailsById: Object.fromEntries(
      [
        ...entry.result.hits.map((hit) => hit.id),
        ...entry.result.hidden.best.map((hit) => hit.id),
      ].map((id) => [id, entry.details(id)]),
    ),
  };
}

function assertMatchesFreshQuery(entry, fixedSnapshot, freshIndex) {
  const freshResult = searchIndex(fixedSnapshot, entry.query);
  const freshSessionResult = startLocalQuery(freshIndex, entry.query).result;

  assert.deepEqual(entry.result, freshResult);
  assert.deepEqual(entry.result, freshSessionResult);
  assert.deepEqual(
    entry.result.hits.map((hit) => hit.id),
    freshResult.hits.map((hit) => hit.id),
  );
  assert.deepEqual(
    entry.result.hits.map((hit) => hit.matched),
    freshResult.hits.map((hit) => hit.matched),
  );
  assert.deepEqual(entry.result.hidden, freshResult.hidden);

  for (const hit of entry.result.hits) {
    assert.deepEqual(
      entry.details(hit.id),
      entryDetails(fixedSnapshot, hit.id),
    );
  }
  for (const hiddenHit of entry.result.hidden.best) {
    assert.deepEqual(
      entry.details(hiddenHit.id),
      entryDetails(fixedSnapshot, hiddenHit.id),
    );
    const detail = queryHiddenMatchDetail(
      fixedSnapshot,
      hiddenHit.id,
      entry.query,
    );
    assert.equal(detail.status, "available");
    assert.equal(detail.id, hiddenHit.id);
    assert.deepEqual(
      detail.failures.map((failure) => failure.field),
      hiddenHit.hiddenBy,
    );
    const unfiltered = searchIndex(
      [entryDetails(fixedSnapshot, hiddenHit.id)],
      {
        text: entry.query.text,
        limit: 1,
      },
    );
    assert.deepEqual(detail.matched, unfiltered.hits[0].matched);
  }
}

test("returns from hidden match detail to an earlier page after branching query history", async () => {
  const rawEntries = makeSyntheticEntries();
  const index = await openLocalIndex(memoryFile());
  await index.add("saved", rawEntries);

  const freshIndex = await openLocalIndex(memoryFile());
  await freshIndex.add("saved", structuredClone(rawEntries));

  const fixedSnapshot = rawEntries.map((entry) =>
    inferFields(structuredClone(entry)),
  );

  // Confirm the omitted category was inferred on the fixed snapshot.
  const inferredEntry = entryDetails(fixedSnapshot, "skill:beacon-beta");
  assert.deepEqual(inferredEntry?.category, {
    value: "testing-and-quality",
    origin: "worked-out",
  });

  // Start with a word search whose top matches include similarly named belt, skill, and tool.
  const history = startQueryNarrowingHistory(index, {
    text: "beacon report",
    limit: 2,
  });

  const page1 = history.current;
  assert.equal(page1.offset, 0);
  assert.equal(page1.result.total, 6);
  assert.equal(page1.result.nextOffset, 2);
  assert.deepEqual(
    page1.result.hits.map((hit) => hit.id),
    ["belt:beacon-alpha", "skill:beacon-beta"],
  );
  assert.match(page1.result.hits[1].line, /\(worked out\)/);
  assert.deepEqual(
    page1.result.hits.map((hit) => page1.details(hit.id)?.kind.value),
    ["belt", "skill"],
  );

  // Page 2 begins with tool:beacon-gamma, which ties in score with skill:beacon-beta on page 1.
  const page2 = history.nextPage();
  assert.ok(page2);
  assert.equal(page2.offset, 2);
  assert.equal(page2.result.nextOffset, 4);
  assert.deepEqual(
    page2.result.hits.map((hit) => hit.id),
    ["tool:beacon-gamma", "tool:beacon-audit"],
  );
  assert.equal(page2.details("tool:beacon-gamma")?.kind.value, "tool");

  // Confirm the three similarly named items tie on text score across the page 1 / page 2 boundary.
  const tiedPair = ["skill:beacon-beta", "tool:beacon-gamma"].map(
    (id) =>
      searchIndex([entryDetails(fixedSnapshot, id)], {
        text: "beacon report",
        limit: 1,
      }).hits[0],
  );
  assert.deepEqual(
    tiedPair[0].matched.filter((m) => m.field === "name"),
    tiedPair[1].matched.filter((m) => m.field === "name"),
  );
  assert.deepEqual(
    tiedPair[0].matched.map((m) => `${m.field}:${m.word}`),
    [
      "name:beacon",
      "task:beacon",
      "description:beacon",
      "name:report",
      "task:report",
      "description:report",
    ],
  );
  assert.deepEqual(
    tiedPair[1].matched.map((m) => `${m.field}:${m.word}`),
    [
      "name:beacon",
      "task:beacon",
      "description:beacon",
      "name:report",
      "task:report",
      "description:report",
    ],
  );

  // Narrow by category so previously visible rows (including the inferred-category skill) become hidden.
  const categoryQuery = {
    text: "beacon report",
    filters: { category: "documents-and-files" },
    limit: 2,
  };
  const narrowedByCategory = history.query(categoryQuery);
  assert.equal(history.size, 3);
  assert.equal(history.position, 2);
  assert.equal(narrowedByCategory.result.total, 2);
  assert.deepEqual(
    narrowedByCategory.result.hits.map((hit) => hit.id),
    ["belt:beacon-alpha", "skill:beacon-docs"],
  );
  assert.equal(narrowedByCategory.result.hidden.total, 4);
  assert.deepEqual(
    narrowedByCategory.result.hidden.best.map((hit) => hit.id),
    ["skill:beacon-beta", "tool:beacon-gamma", "tool:beacon-audit"],
  );
  assertMatchesFreshQuery(narrowedByCategory, fixedSnapshot, freshIndex);

  // Inspect why the inferred-category skill and stated-category tool became hidden.
  const betaHiddenDetail = queryHiddenMatchDetail(
    fixedSnapshot,
    "skill:beacon-beta",
    categoryQuery,
  );
  assert.deepEqual(betaHiddenDetail, {
    status: "available",
    id: "skill:beacon-beta",
    matched: [
      { field: "name", word: "beacon" },
      { field: "task", word: "beacon" },
      { field: "description", word: "beacon" },
      { field: "name", word: "report" },
      { field: "task", word: "report" },
      { field: "description", word: "report" },
    ],
    failures: [
      {
        field: "category",
        requested: "documents-and-files",
        stored: { status: "inferred", value: "testing-and-quality" },
      },
    ],
  });

  const gammaHiddenDetail = queryHiddenMatchDetail(
    fixedSnapshot,
    "tool:beacon-gamma",
    categoryQuery,
  );
  assert.deepEqual(gammaHiddenDetail, {
    status: "available",
    id: "tool:beacon-gamma",
    matched: [
      { field: "name", word: "beacon" },
      { field: "task", word: "beacon" },
      { field: "description", word: "beacon" },
      { field: "name", word: "report" },
      { field: "task", word: "report" },
      { field: "description", word: "report" },
    ],
    failures: [
      {
        field: "category",
        requested: "documents-and-files",
        stored: { status: "stated", value: "testing-and-quality" },
      },
    ],
  });

  // Visible rows and unknown IDs are refused as unavailable hidden details without side effects.
  assert.deepEqual(
    queryHiddenMatchDetail(fixedSnapshot, "belt:beacon-alpha", categoryQuery),
    {
      status: "unavailable",
      reason: "not-hidden-match",
      id: "belt:beacon-alpha",
    },
  );
  assert.deepEqual(
    queryHiddenMatchDetail(fixedSnapshot, "missing:entry", categoryQuery),
    {
      status: "unavailable",
      reason: "missing-id",
      id: "missing:entry",
    },
  );

  // Return to page 2, then branch by changing the type filter instead.
  const backToPage2 = history.back();
  assert.ok(backToPage2);
  assert.equal(history.position, 1);
  assert.equal(history.canGoForward, true);
  assertMatchesFreshQuery(backToPage2, fixedSnapshot, freshIndex);

  const kindBranchQuery = {
    text: "beacon report",
    filters: { kind: "belt" },
    limit: 2,
  };
  const branchedByKind = history.query(kindBranchQuery);
  assert.equal(history.size, 3);
  assert.equal(history.position, 2);
  assert.equal(history.canGoForward, false);
  assert.equal(history.forward(), undefined);
  assert.deepEqual(
    branchedByKind.result.hits.map((hit) => hit.id),
    ["belt:beacon-alpha", "belt:beacon-summary"],
  );
  assert.equal(branchedByKind.result.hidden.total, 4);
  assert.deepEqual(
    branchedByKind.result.hidden.best.map((hit) => hit.id),
    ["skill:beacon-beta", "tool:beacon-gamma", "tool:beacon-audit"],
  );
  assert.deepEqual(
    branchedByKind.result.hidden.best.map((hit) => hit.hiddenBy),
    [["kind"], ["kind"], ["kind"]],
  );

  // Inspect hidden detail on the branched entry for the previously visible inferred-category skill.
  assert.deepEqual(
    queryHiddenMatchDetail(fixedSnapshot, "skill:beacon-beta", kindBranchQuery),
    {
      status: "available",
      id: "skill:beacon-beta",
      matched: [
        { field: "name", word: "beacon" },
        { field: "task", word: "beacon" },
        { field: "description", word: "beacon" },
        { field: "name", word: "report" },
        { field: "task", word: "report" },
        { field: "description", word: "report" },
      ],
      failures: [
        {
          field: "kind",
          requested: "belt",
          stored: { status: "stated", value: "skill" },
        },
      ],
    },
  );

  // Every history entry on the branched timeline matches an independent fresh query.
  const entries = history.entries();
  assert.equal(entries.length, 3);
  assert.deepEqual(
    entries.map((entry) => entry.query),
    [
      { text: "beacon report", limit: 2 },
      { text: "beacon report", limit: 2, offset: 2 },
      kindBranchQuery,
    ],
  );
  for (const entry of entries) {
    assertMatchesFreshQuery(entry, fixedSnapshot, freshIndex);
  }

  // Repeated back/forward navigation returns identical results, details, matched terms, and hidden reasons.
  const expectedSnapshots = entries.map(captureSnapshot);
  for (let round = 0; round < 3; round += 1) {
    const stepBackToPage2 = history.back();
    assert.ok(stepBackToPage2);
    assert.deepEqual(captureSnapshot(stepBackToPage2), expectedSnapshots[1]);

    const stepBackToPage1 = history.back();
    assert.ok(stepBackToPage1);
    assert.deepEqual(captureSnapshot(stepBackToPage1), expectedSnapshots[0]);
    assert.equal(history.back(), undefined);

    const stepForwardToPage2 = history.forward();
    assert.ok(stepForwardToPage2);
    assert.deepEqual(captureSnapshot(stepForwardToPage2), expectedSnapshots[1]);

    const stepForwardToBranch = history.forward();
    assert.ok(stepForwardToBranch);
    assert.deepEqual(
      captureSnapshot(stepForwardToBranch),
      expectedSnapshots[2],
    );
    assert.equal(history.forward(), undefined);
  }

  // Caller mutations to returned snapshots do not affect subsequent navigation.
  const mutableView = history.current;
  mutableView.result.hits[0].id = "mutated";
  mutableView.query.filters.kind = "tool";
  assert.deepEqual(captureSnapshot(history.current), expectedSnapshots[2]);

  // Original index snapshot remains fixed and unchanged.
  const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  assert.deepEqual(
    index
      .all()
      .map((entry) => inferFields(structuredClone(entry)))
      .sort(byId),
    [...fixedSnapshot].sort(byId),
  );
});
