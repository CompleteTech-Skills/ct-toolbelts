import assert from "node:assert/strict";
import test from "node:test";
import { openLocalIndex } from "../packages/core/src/local-index.ts";
import { startLocalQuery } from "../packages/core/src/local-query-pages.ts";

const stated = (value) => ({ value, origin: "stated" });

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
    kind: overrides.kind ?? stated("belt"),
    sources: overrides.sources ?? stated(["https://example.test/index"]),
    private: false,
    mayBeSaved: true,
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

const TARGET_FILTERS = {
  kind: "belt",
  category: "security",
  task: "audit credentials",
  useCase: "release gate",
};

const QUERY_TEXT = "quartz";

function collectAllPages(session) {
  const hits = [...session.result.hits];
  const pages = [session.result];
  let page = session.nextPage();
  while (page !== undefined) {
    pages.push(page);
    hits.push(...page.hits);
    page = session.nextPage(page);
  }
  return { hits, pages };
}

function buildCorpus() {
  return [
    // Four true matches with explicit stated values and varied ranking weights.
    makeEntry({
      id: "match:1-name",
      name: "Quartz One",
      kind: stated("belt"),
      category: stated("security"),
      tasks: stated([{ verb: "audit", object: "credentials" }]),
      useCases: stated(["release gate"]),
      description: "Neutral record A.",
    }),
    makeEntry({
      id: "match:2-tag",
      name: "Beryllium Two",
      kind: stated("belt"),
      category: stated("security"),
      tasks: stated([{ verb: "audit", object: "credentials" }]),
      useCases: stated(["release gate"]),
      sourceTags: ["quartz"],
      description: "Neutral record B.",
    }),
    makeEntry({
      id: "match:3-desc-a",
      name: "Cobalt Three",
      kind: stated("belt"),
      category: stated("security"),
      tasks: stated([{ verb: "audit", object: "credentials" }]),
      useCases: stated(["release gate"]),
      description: "Contains quartz token.",
    }),
    makeEntry({
      id: "match:4-desc-b",
      name: "Nickel Four",
      kind: stated("belt"),
      category: stated("security"),
      tasks: stated([{ verb: "audit", object: "credentials" }]),
      useCases: stated(["release gate"]),
      description: "Another quartz token.",
    }),

    // One single-filter miss for each of the four filters.
    makeEntry({
      id: "miss:kind",
      name: "Quartz Kind Miss",
      kind: stated("skill"),
      category: stated("security"),
      tasks: stated([{ verb: "audit", object: "credentials" }]),
      useCases: stated(["release gate"]),
      description: "Neutral record.",
    }),
    makeEntry({
      id: "miss:category",
      name: "Argon Category Miss",
      kind: stated("belt"),
      category: stated("infrastructure"),
      tasks: stated([{ verb: "audit", object: "credentials" }]),
      useCases: stated(["release gate"]),
      sourceTags: ["quartz"],
      description: "Neutral record.",
    }),
    makeEntry({
      id: "miss:task",
      name: "Boron Task Miss",
      kind: stated("belt"),
      category: stated("security"),
      tasks: stated([{ verb: "rotate", object: "keys" }]),
      useCases: stated(["release gate"]),
      description: "Neutral quartz record.",
    }),
    makeEntry({
      id: "miss:use-case",
      name: "Quartz Use Case Miss",
      kind: stated("belt"),
      category: stated("security"),
      tasks: stated([{ verb: "audit", object: "credentials" }]),
      useCases: stated(["daily triage"]),
      description: "Neutral record.",
    }),

    // Entries missing each optional filter field (neutral text avoids inference).
    makeEntry({
      id: "missing:category",
      name: "Helium No Category",
      kind: stated("belt"),
      tasks: stated([{ verb: "audit", object: "credentials" }]),
      useCases: stated(["release gate"]),
      description: "Neutral quartz entry.",
    }),
    makeEntry({
      id: "missing:task",
      name: "Neon No Task",
      kind: stated("belt"),
      category: stated("security"),
      useCases: stated(["release gate"]),
      description: "Neutral quartz entry.",
    }),
    makeEntry({
      id: "missing:use-case",
      name: "Xenon No Use Case",
      kind: stated("belt"),
      category: stated("security"),
      tasks: stated([{ verb: "audit", object: "credentials" }]),
      description: "Neutral quartz entry.",
    }),

    // Text miss that matches every filter: must never be visible or hidden.
    makeEntry({
      id: "text-miss:all-filters",
      name: "Krypton Quiet Entry",
      kind: stated("belt"),
      category: stated("security"),
      tasks: stated([{ verb: "audit", object: "credentials" }]),
      useCases: stated(["release gate"]),
      description: "Matches every filter but omits the search word.",
    }),
  ];
}

function matchesByHand(entry, filters) {
  if (filters.kind !== undefined && entry.kind.value !== filters.kind) {
    return false;
  }
  if (
    filters.category !== undefined &&
    entry.category?.value !== filters.category
  ) {
    return false;
  }
  if (filters.task !== undefined) {
    const targetWords = filters.task.toLowerCase().split(/\s+/);
    const hasTask = (entry.tasks?.value ?? []).some((task) => {
      const text = `${task.verb} ${task.object}`.toLowerCase();
      return targetWords.every((word) => text.includes(word));
    });
    if (!hasTask) return false;
  }
  if (filters.useCase !== undefined) {
    const targetWords = filters.useCase.toLowerCase().split(/\s+/);
    const hasUseCase = (entry.useCases?.value ?? []).some((useCase) => {
      const text = useCase.toLowerCase();
      return targetWords.every((word) => text.includes(word));
    });
    if (!hasUseCase) return false;
  }
  return true;
}

function withoutFilter(filters, key) {
  const next = { ...filters };
  delete next[key];
  return next;
}

test("combined filters narrow ranked matches identically to manual intersection across pages", async () => {
  const index = await openLocalIndex(memoryFile());
  const corpus = buildCorpus();
  await index.add("saved", corpus);

  const unfiltered = startLocalQuery(index, { text: QUERY_TEXT, limit: 20 });
  const unfilteredIds = unfiltered.result.hits.map((hit) => hit.id);

  // Confirm the text miss is excluded from unfiltered text search,
  // even though it matches every filter when no text is supplied.
  assert.ok(!unfilteredIds.includes("text-miss:all-filters"));
  const filterOnly = startLocalQuery(index, {
    filters: TARGET_FILTERS,
    limit: 20,
  });
  assert.ok(
    filterOnly.result.hits.some((hit) => hit.id === "text-miss:all-filters"),
  );
  assert.equal(filterOnly.result.hidden.total, 0);

  // Manual intersection preserving the unfiltered ranking order.
  const byId = new Map(corpus.map((entry) => [entry.id, entry]));
  const expectedIds = unfilteredIds.filter((id) =>
    matchesByHand(byId.get(id), TARGET_FILTERS),
  );
  assert.deepEqual(expectedIds, [
    "match:1-name",
    "match:2-tag",
    "match:3-desc-a",
    "match:4-desc-b",
  ]);

  const combined = startLocalQuery(index, {
    text: QUERY_TEXT,
    filters: TARGET_FILTERS,
    limit: 2,
  });
  const { hits, pages } = collectAllPages(combined);

  assert.equal(pages.length, 2);
  assert.equal(pages[0].nextOffset, 2);
  assert.equal(pages[1].nextOffset, undefined);
  assert.equal(combined.result.total, 4);
  assert.deepEqual(
    hits.map((hit) => hit.id),
    expectedIds,
  );

  // Check hidden match count and top-ranked explanations.
  // 4 single-filter misses + 3 missing-field entries = 7 hidden; text miss excluded.
  assert.equal(combined.result.hidden.total, 7);
  assert.deepEqual(
    combined.result.hidden.best.map((hit) => ({
      id: hit.id,
      hiddenBy: hit.hiddenBy,
    })),
    [
      { id: "miss:kind", hiddenBy: ["kind"] },
      { id: "miss:use-case", hiddenBy: ["useCase"] },
      { id: "miss:category", hiddenBy: ["category"] },
    ],
  );
  assert.ok(
    combined.result.hidden.best.every(
      (hit) => hit.id !== "text-miss:all-filters",
    ),
  );

  // Check detailed records for visible hits and missing-field entries.
  for (const id of expectedIds) {
    const detail = combined.details(id);
    assert.ok(detail);
    assert.equal(detail.kind.value, "belt");
    assert.equal(detail.kind.origin, "stated");
    assert.equal(detail.category?.value, "security");
    assert.equal(detail.category?.origin, "stated");
    assert.deepEqual(
      detail.tasks,
      stated([{ verb: "audit", object: "credentials" }]),
    );
    assert.deepEqual(detail.useCases, stated(["release gate"]));
  }
  assert.equal(index.get("missing:category")?.category, undefined);
  assert.deepEqual(combined.details("missing:category")?.category, {
    value: "other",
    origin: "worked-out",
  });
  assert.equal(combined.details("missing:task")?.tasks, undefined);
  assert.equal(combined.details("missing:use-case")?.useCases, undefined);

  // Check relative ranking and visible/hidden sets with each filter removed in turn.
  const cases = [
    {
      removed: "kind",
      expectedVisible: [
        "match:1-name",
        "miss:kind",
        "match:2-tag",
        "match:3-desc-a",
        "match:4-desc-b",
      ],
      expectedHiddenTotal: 6,
      expectedTopHidden: [
        { id: "miss:use-case", hiddenBy: ["useCase"] },
        { id: "miss:category", hiddenBy: ["category"] },
        { id: "miss:task", hiddenBy: ["task"] },
      ],
    },
    {
      removed: "category",
      expectedVisible: [
        "match:1-name",
        "match:2-tag",
        "miss:category",
        "match:3-desc-a",
        "match:4-desc-b",
        "missing:category",
      ],
      expectedHiddenTotal: 5,
      expectedTopHidden: [
        { id: "miss:kind", hiddenBy: ["kind"] },
        { id: "miss:use-case", hiddenBy: ["useCase"] },
        { id: "miss:task", hiddenBy: ["task"] },
      ],
    },
    {
      removed: "task",
      expectedVisible: [
        "match:1-name",
        "match:2-tag",
        "match:3-desc-a",
        "match:4-desc-b",
        "miss:task",
        "missing:task",
      ],
      expectedHiddenTotal: 5,
      expectedTopHidden: [
        { id: "miss:kind", hiddenBy: ["kind"] },
        { id: "miss:use-case", hiddenBy: ["useCase"] },
        { id: "miss:category", hiddenBy: ["category"] },
      ],
    },
    {
      removed: "useCase",
      expectedVisible: [
        "match:1-name",
        "miss:use-case",
        "match:2-tag",
        "match:3-desc-a",
        "match:4-desc-b",
        "missing:use-case",
      ],
      expectedHiddenTotal: 5,
      expectedTopHidden: [
        { id: "miss:kind", hiddenBy: ["kind"] },
        { id: "miss:category", hiddenBy: ["category"] },
        { id: "miss:task", hiddenBy: ["task"] },
      ],
    },
  ];

  for (const {
    removed,
    expectedVisible,
    expectedHiddenTotal,
    expectedTopHidden,
  } of cases) {
    const relaxedFilters = withoutFilter(TARGET_FILTERS, removed);
    const relaxed = startLocalQuery(index, {
      text: QUERY_TEXT,
      filters: relaxedFilters,
      limit: 20,
    });
    const visibleIds = relaxed.result.hits.map((hit) => hit.id);

    assert.deepEqual(
      visibleIds,
      expectedVisible,
      `removing ${removed} should match hand intersection and preserve ranking weights`,
    );
    assert.deepEqual(
      visibleIds,
      unfilteredIds.filter((id) => matchesByHand(byId.get(id), relaxedFilters)),
    );
    assert.ok(!visibleIds.includes("text-miss:all-filters"));
    assert.equal(relaxed.result.hidden.total, expectedHiddenTotal);
    assert.deepEqual(
      relaxed.result.hidden.best.map((hit) => ({
        id: hit.id,
        hiddenBy: hit.hiddenBy,
      })),
      expectedTopHidden,
    );
  }
});

test("reports missing optional fields as hidden with the exact missing filter name", async () => {
  const index = await openLocalIndex(memoryFile());
  const missingOnly = buildCorpus().filter(
    (entry) =>
      entry.id.startsWith("missing:") || entry.id === "text-miss:all-filters",
  );
  await index.add("saved", missingOnly);

  const session = startLocalQuery(index, {
    text: QUERY_TEXT,
    filters: TARGET_FILTERS,
    limit: 5,
  });

  assert.equal(session.result.total, 0);
  assert.deepEqual(session.result.hits, []);
  assert.equal(session.result.hidden.total, 3);
  assert.deepEqual(
    session.result.hidden.best.map((hit) => ({
      id: hit.id,
      hiddenBy: hit.hiddenBy,
    })),
    [
      { id: "missing:category", hiddenBy: ["category"] },
      { id: "missing:task", hiddenBy: ["task"] },
      { id: "missing:use-case", hiddenBy: ["useCase"] },
    ],
  );
});
