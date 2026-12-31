import assert from "node:assert/strict";
import test from "node:test";
import { checkIndexEntry } from "../packages/core/src/index-entry.ts";
import { searchIndex } from "../packages/core/src/index-search.ts";
import { explainFilterRelaxation } from "../packages/core/src/query-evidence-after-filter-relaxation.ts";

const marked = (value, origin = "stated") => ({ value, origin });

function cleanEntry(overrides) {
  const entry = {
    id: overrides.id,
    name: overrides.name,
    description: overrides.description ?? "Synthetic audit helper.",
    kind: marked(overrides.kind ?? "belt"),
    sources: marked(["synthetic-catalog"]),
    private: false,
    mayBeSaved: true,
  };
  if (overrides.category !== undefined) {
    entry.category = marked(overrides.category);
  }
  if (overrides.tasks !== undefined) {
    entry.tasks = marked(overrides.tasks);
  }
  if (overrides.useCases !== undefined) {
    entry.useCases = marked(overrides.useCases);
  }
  if (overrides.sourceTags !== undefined) {
    entry.sourceTags = overrides.sourceTags;
  }
  return checkIndexEntry(entry);
}

function reverseCopy(list) {
  return [...list].reverse();
}

function rotateCopy(list, by) {
  const shift = ((by % list.length) + list.length) % list.length;
  return [...list.slice(shift), ...list.slice(0, shift)];
}

test("explains hidden matches revealed by removing one filter and keeps match evidence", () => {
  const entries = [
    cleanEntry({
      id: "belt:sec-1",
      name: "Ledger security check",
      kind: "belt",
      category: "security",
      tasks: [{ verb: "audit", object: "ledger" }],
    }),
    cleanEntry({
      id: "belt:fin-1",
      name: "Ledger finance belt",
      kind: "belt",
      category: "business-and-finance",
      tasks: [{ verb: "reconcile", object: "ledger" }],
      useCases: ["quarterly ledger audit"],
    }),
    cleanEntry({
      id: "skill:fin-2",
      name: "Ledger review skill",
      kind: "skill",
      category: "business-and-finance",
      tasks: [{ verb: "audit", object: "ledger" }],
    }),
  ];

  const query = {
    text: "ledger",
    filters: { kind: "belt", category: "security" },
    limit: 5,
  };
  const snapshot = structuredClone(entries);
  const querySnapshot = structuredClone(query);

  const explanation = explainFilterRelaxation(entries, query, "category");

  assert.equal(explanation.filter, "category");
  assert.equal(explanation.removed, true);
  assert.deepEqual(explanation.remainingFilters, { kind: "belt" });
  assert.equal(explanation.baseline.total, 1);
  assert.equal(explanation.baseline.hiddenTotal, 2);
  assert.equal(explanation.relaxed.total, 2);
  assert.equal(explanation.relaxed.hiddenTotal, 1);
  assert.deepEqual(
    explanation.relaxed.hiddenBest.map((item) => ({
      id: item.id,
      hiddenBy: item.hiddenBy,
    })),
    [{ id: "skill:fin-2", hiddenBy: ["kind"] }],
  );

  assert.equal(explanation.revealed.total, 1);
  assert.equal(explanation.revealed.truncated, false);
  assert.equal(explanation.revealed.examples.length, 1);

  const relaxedPass = searchIndex(entries, {
    text: "ledger",
    filters: { kind: "belt" },
    limit: 5,
  });
  const expectedHit = relaxedPass.hits.find((hit) => hit.id === "belt:fin-1");
  assert.ok(expectedHit);

  assert.deepEqual(explanation.revealed.examples[0], {
    id: expectedHit.id,
    line: expectedHit.line,
    matched: expectedHit.matched,
    relaxedIndex: relaxedPass.hits.findIndex((hit) => hit.id === "belt:fin-1"),
    beyondFirstPage: false,
  });

  // Does not mutate caller inputs.
  assert.deepEqual(entries, snapshot);
  assert.deepEqual(query, querySnapshot);
});

test("recognizes NFKC compatibility text in active filters and query validation", () => {
  const entries = [
    cleanEntry({
      id: "belt:company",
      name: "Ledger",
      useCases: ["株式会社"],
    }),
    cleanEntry({ id: "belt:personal", name: "Ledger", useCases: ["personal"] }),
  ];

  const explanation = explainFilterRelaxation(
    entries,
    { text: "ledger", filters: { useCase: "㍿" } },
    "useCase",
  );
  assert.equal(explanation.removed, true);
  assert.deepEqual(explanation.remainingFilters, {});
  assert.equal(explanation.baseline.total, 1);
  assert.equal(explanation.relaxed.total, 2);
  assert.equal(explanation.revealed.total, 1);
  assert.equal(explanation.revealed.examples[0].id, "belt:personal");

  const compatibilityQuery = explainFilterRelaxation(
    entries,
    { text: "㍿", filters: { useCase: "株式会社" } },
    "useCase",
  );
  assert.equal(compatibilityQuery.removed, true);
});

test("distinguishes matches beyond the first page from matches still failing another filter", () => {
  const entries = [];
  // 8 visible belts in security (more than one page of 5).
  for (let i = 1; i <= 8; i++) {
    entries.push(
      cleanEntry({
        id: `belt:visible-${String(i).padStart(2, "0")}`,
        name: "Ledger security belt",
        kind: "belt",
        category: "security",
        tasks: [{ verb: "audit", object: "ledger" }],
      }),
    );
  }
  // 6 hidden belts in business-and-finance (pass kind: "belt" once category is removed).
  // 3 have strong name matches, 3 have only description matches so some fall past page 1.
  for (let i = 1; i <= 3; i++) {
    entries.push(
      cleanEntry({
        id: `belt:hidden-top-${String(i).padStart(2, "0")}`,
        name: "Ledger finance belt",
        kind: "belt",
        category: "business-and-finance",
        tasks: [{ verb: "audit", object: "ledger" }],
      }),
    );
  }
  for (let i = 1; i <= 3; i++) {
    entries.push(
      cleanEntry({
        id: `belt:hidden-tail-${String(i).padStart(2, "0")}`,
        name: "Archive helper",
        description: "Stores old ledger copies.",
        kind: "belt",
        category: "business-and-finance",
      }),
    );
  }
  // 4 skills in business-and-finance (still excluded by kind: "belt" after relaxing category).
  for (let i = 1; i <= 4; i++) {
    entries.push(
      cleanEntry({
        id: `skill:still-hidden-${String(i).padStart(2, "0")}`,
        name: "Ledger skill",
        kind: "skill",
        category: "business-and-finance",
      }),
    );
  }

  const query = {
    text: "ledger",
    filters: { kind: "belt", category: "security" },
    limit: 5,
  };

  const explanation = explainFilterRelaxation(entries, query, "category", {
    maxExamples: 4,
  });

  // Baseline has 8 visible (5 on page 1, 3 beyond page 1) and 10 hidden (> preview of 3).
  assert.equal(explanation.baseline.total, 8);
  assert.equal(explanation.baseline.firstPageCount, 5);
  assert.equal(explanation.baseline.beyondFirstPageTotal, 3);
  assert.equal(explanation.baseline.hiddenTotal, 10);
  assert.equal(explanation.baseline.hiddenPreviewCount, 3);

  // Relaxed has 14 visible and 4 still hidden by kind: "belt".
  assert.equal(explanation.relaxed.total, 14);
  assert.equal(explanation.relaxed.hiddenTotal, 4);
  assert.ok(
    explanation.relaxed.hiddenBest.every((item) =>
      item.id.startsWith("skill:still-hidden-"),
    ),
  );

  // Only the 6 previously hidden belts are revealed; none of the 3 baseline page-2 belts are counted.
  // The 3 top-ranked hidden belts sort ahead of belt:visible-* on page 1; the 3 description-only
  // hidden belts fall beyond page 1.
  assert.equal(explanation.revealed.total, 6);
  assert.equal(explanation.revealed.beyondFirstPageTotal, 3);
  assert.equal(explanation.revealed.truncated, true);
  assert.equal(explanation.revealed.examples.length, 4);
  assert.deepEqual(
    explanation.revealed.examples.map((item) => ({
      id: item.id,
      beyondFirstPage: item.beyondFirstPage,
    })),
    [
      { id: "belt:hidden-top-01", beyondFirstPage: false },
      { id: "belt:hidden-top-02", beyondFirstPage: false },
      { id: "belt:hidden-top-03", beyondFirstPage: false },
      { id: "belt:hidden-tail-01", beyondFirstPage: true },
    ],
  );
  assert.ok(
    explanation.revealed.examples.every(
      (item) => !item.id.startsWith("belt:visible-"),
    ),
  );
});

test("handles multiple pages exceeding searchIndex MAX_LIMIT (50) and more hidden items than preview", () => {
  const entries = [];
  // 55 visible entries matching "ledger" (crosses the 50-item internal page boundary).
  for (let i = 1; i <= 55; i++) {
    entries.push(
      cleanEntry({
        id: `belt:vis-${String(i).padStart(3, "0")}`,
        name: "Ledger helper",
        kind: "belt",
        category: "security",
      }),
    );
  }
  // 12 hidden entries revealed by removing category.
  for (let i = 1; i <= 12; i++) {
    entries.push(
      cleanEntry({
        id: `belt:hid-${String(i).padStart(3, "0")}`,
        name: "Ledger archive",
        kind: "belt",
        category: "documents-and-files",
      }),
    );
  }
  // 7 hidden entries still blocked by kind.
  for (let i = 1; i <= 7; i++) {
    entries.push(
      cleanEntry({
        id: `tool:blk-${String(i).padStart(3, "0")}`,
        name: "Ledger export",
        kind: "tool",
        category: "documents-and-files",
      }),
    );
  }

  const explanation = explainFilterRelaxation(
    entries,
    {
      text: "ledger",
      filters: { kind: "belt", category: "security" },
      limit: 5,
    },
    "category",
    { maxExamples: 3 },
  );

  assert.equal(explanation.baseline.total, 55);
  assert.equal(explanation.baseline.firstPageCount, 5);
  assert.equal(explanation.baseline.beyondFirstPageTotal, 50);
  assert.equal(explanation.baseline.hiddenTotal, 19);
  assert.equal(explanation.baseline.hiddenPreviewCount, 3);
  assert.equal(explanation.relaxed.total, 67);
  assert.equal(explanation.relaxed.hiddenTotal, 7);
  assert.equal(explanation.revealed.total, 12);
  assert.equal(explanation.revealed.examples.length, 3);
  assert.equal(explanation.revealed.truncated, true);
  assert.deepEqual(
    explanation.revealed.examples.map((item) => item.id),
    ["belt:hid-001", "belt:hid-002", "belt:hid-003"],
  );
});

test("scans 5,000 entries once per pass even when the first revealed hit is on a later page", () => {
  const entries = Array.from({ length: 5000 }, (_, i) =>
    cleanEntry({
      id: `belt:ledger-${String(i).padStart(4, "0")}`,
      name: "Ledger",
      category: i < 2500 ? "security" : "business-and-finance",
    }),
  ).reverse();
  const query = { text: "ledger", filters: { category: "security" }, limit: 5 };
  const expected = searchIndex(entries, {
    text: query.text,
    offset: 2500,
    limit: 1,
  });
  assert.equal(expected.hits.length, 1);
  assert.equal(expected.nextOffset, 2501);

  // Count visits to the first entry instead of timing the search.
  const first = entries[0];
  let scans = 0;
  Object.defineProperty(entries, 0, {
    get() {
      scans++;
      return first;
    },
  });

  const result = explainFilterRelaxation(entries, query, "category", {
    maxExamples: 1,
  });
  assert.deepEqual(result.baseline, {
    total: 2500,
    firstPageCount: 5,
    beyondFirstPageTotal: 2495,
    hiddenTotal: 2500,
    hiddenPreviewCount: 3,
  });
  assert.deepEqual(result.relaxed, {
    total: 5000,
    hiddenTotal: 0,
    hiddenBest: [],
  });
  assert.deepEqual(result.revealed, {
    total: 2500,
    beyondFirstPageTotal: 2500,
    truncated: true,
    examples: [
      { ...expected.hits[0], relaxedIndex: 2500, beyondFirstPage: true },
    ],
  });
  assert.equal(scans, 2);

  scans = 0;
  const unchanged = explainFilterRelaxation(entries, query, "task");
  assert.equal(unchanged.revealed.total, 0);
  assert.equal(scans, 1);
});

test("handles multiple simultaneous exclusions when removing one filter", () => {
  const entries = [
    cleanEntry({
      id: "belt:exact",
      name: "Ledger audit belt",
      kind: "belt",
      category: "security",
      tasks: [{ verb: "audit", object: "ledger" }],
      useCases: ["monthly close"],
    }),
    cleanEntry({
      id: "belt:wrong-task-only",
      name: "Ledger reconcile belt",
      kind: "belt",
      category: "security",
      tasks: [{ verb: "reconcile", object: "ledger" }],
      useCases: ["monthly close"],
    }),
    cleanEntry({
      id: "belt:wrong-task-and-usecase",
      name: "Ledger backup belt",
      kind: "belt",
      category: "security",
      tasks: [{ verb: "backup", object: "ledger" }],
      useCases: ["disaster recovery"],
    }),
    cleanEntry({
      id: "skill:wrong-kind-and-task",
      name: "Ledger audit skill",
      kind: "skill",
      category: "security",
      tasks: [{ verb: "reconcile", object: "ledger" }],
      useCases: ["monthly close"],
    }),
    cleanEntry({
      id: "belt:wrong-category-task-usecase",
      name: "Ledger export belt",
      kind: "belt",
      category: "data-and-analysis",
      tasks: [{ verb: "export", object: "ledger" }],
      useCases: ["annual report"],
    }),
  ];

  const explanation = explainFilterRelaxation(
    entries,
    {
      text: "ledger",
      filters: {
        kind: "belt",
        category: "security",
        task: "audit",
        useCase: "monthly close",
      },
    },
    "task",
  );

  assert.equal(explanation.removed, true);
  assert.deepEqual(explanation.remainingFilters, {
    kind: "belt",
    category: "security",
    useCase: "monthly close",
  });
  assert.equal(explanation.baseline.total, 1);
  assert.equal(explanation.baseline.hiddenTotal, 4);
  assert.equal(explanation.revealed.total, 1);
  assert.equal(explanation.revealed.examples[0]?.id, "belt:wrong-task-only");
  assert.equal(explanation.relaxed.hiddenTotal, 3);
  assert.deepEqual(
    explanation.relaxed.hiddenBest
      .map((item) => [item.id, item.hiddenBy])
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    [
      ["belt:wrong-category-task-usecase", ["category", "useCase"]],
      ["belt:wrong-task-and-usecase", ["useCase"]],
      ["skill:wrong-kind-and-task", ["kind"]],
    ],
  );
});

test("returns identical ordering and evidence across input permutations", () => {
  const entries = [
    cleanEntry({
      id: "belt:a",
      name: "Ledger alpha",
      kind: "belt",
      category: "security",
    }),
    cleanEntry({
      id: "belt:b",
      name: "Ledger beta",
      kind: "belt",
      category: "business-and-finance",
    }),
    cleanEntry({
      id: "belt:c",
      name: "Ledger gamma",
      kind: "belt",
      category: "business-and-finance",
      tasks: [{ verb: "audit", object: "ledger" }],
    }),
    cleanEntry({
      id: "belt:d",
      name: "Helper",
      description: "Works with ledger files.",
      kind: "belt",
      category: "documents-and-files",
    }),
    cleanEntry({
      id: "skill:e",
      name: "Ledger epsilon",
      kind: "skill",
      category: "documents-and-files",
    }),
    cleanEntry({
      id: "belt:f",
      name: "Ledger zeta",
      kind: "belt",
      category: "other",
      tasks: [{ verb: "audit", object: "ledger" }],
    }),
  ];

  const query = {
    text: "ledger",
    filters: { kind: "belt", category: "security" },
    limit: 2,
  };

  const first = explainFilterRelaxation(entries, query, "category", {
    maxExamples: 10,
  });
  const reversed = explainFilterRelaxation(
    reverseCopy(entries),
    query,
    "category",
    { maxExamples: 10 },
  );
  const rotated = explainFilterRelaxation(
    rotateCopy(entries, 3),
    query,
    "category",
    { maxExamples: 10 },
  );

  assert.deepEqual(reversed, first);
  assert.deepEqual(rotated, first);
});

test("removing an inactive filter reports zero newly visible matches", () => {
  const entries = [
    cleanEntry({
      id: "belt:1",
      name: "Ledger belt",
      kind: "belt",
      category: "security",
    }),
    cleanEntry({
      id: "skill:2",
      name: "Ledger skill",
      kind: "skill",
      category: "security",
    }),
  ];

  const explanation = explainFilterRelaxation(
    entries,
    { text: "ledger", filters: { kind: "belt" } },
    "category",
  );

  assert.equal(explanation.removed, false);
  assert.deepEqual(explanation.remainingFilters, { kind: "belt" });
  assert.equal(explanation.revealed.total, 0);
  assert.deepEqual(explanation.revealed.examples, []);
  assert.equal(
    explanation.relaxed.hiddenTotal,
    explanation.baseline.hiddenTotal,
  );
});

test("validates query text, filter name, and maxExamples boundaries", () => {
  const entries = [
    cleanEntry({
      id: "belt:1",
      name: "Ledger belt",
      kind: "belt",
      category: "security",
    }),
  ];

  assert.throws(
    () => explainFilterRelaxation(entries, null, "category"),
    TypeError,
  );
  assert.throws(
    () =>
      explainFilterRelaxation(
        entries,
        { filters: { category: "security" } },
        "category",
      ),
    TypeError,
  );
  assert.throws(
    () =>
      explainFilterRelaxation(
        entries,
        { text: "   ", filters: { category: "security" } },
        "category",
      ),
    TypeError,
  );
  assert.throws(
    () =>
      explainFilterRelaxation(
        entries,
        { text: "ledger", filters: { category: "security" } },
        "provider",
      ),
    TypeError,
  );
  assert.throws(
    () =>
      explainFilterRelaxation(
        entries,
        { text: "ledger", filters: { category: "security" } },
        "category",
        { maxExamples: 0 },
      ),
    RangeError,
  );
  assert.throws(
    () =>
      explainFilterRelaxation(
        entries,
        { text: "ledger", filters: { category: "security" } },
        "category",
        { maxExamples: 51 },
      ),
    RangeError,
  );
});
