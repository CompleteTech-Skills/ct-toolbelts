import assert from "node:assert/strict";
import test from "node:test";
import {
  explainRankingOrder,
  queryTermCoverage,
  rankIndexEntries,
  searchIndex,
  searchIndexWithEvidence,
} from "../packages/core/src/index-search.ts";

const marked = (value, origin = "stated") => ({ value, origin });

function makeEntry(
  id,
  {
    name,
    description,
    kind = "skill",
    category,
    tasks,
    useCases,
    sourceCategories,
    sourceTags,
  } = {},
) {
  return {
    id,
    name: name ?? `Entry ${id}`,
    ...(description !== undefined ? { description } : {}),
    kind: marked(kind),
    ...(category !== undefined ? { category: marked(category) } : {}),
    ...(tasks !== undefined
      ? {
          tasks: marked(
            tasks.map((task) =>
              typeof task === "string" ? { verb: "check", object: task } : task,
            ),
          ),
        }
      : {}),
    ...(useCases !== undefined ? { useCases: marked(useCases) } : {}),
    ...(sourceCategories !== undefined ? { sourceCategories } : {}),
    ...(sourceTags !== undefined ? { sourceTags } : {}),
    sources: marked(["https://example.test"]),
    private: false,
    mayBeSaved: true,
  };
}

function rotate(items, shift) {
  if (items.length === 0) return [];
  const offset = ((shift % items.length) + items.length) % items.length;
  return [...items.slice(offset), ...items.slice(0, offset)];
}

/**
 * Independent reference built from the existing public search functions
 * (filtered search, unfiltered search, and unfiltered lexical lookup).
 */
function referenceCoverageFromSearches(entries, query, expectedTerms) {
  return expectedTerms.map((term) => {
    const unfiltered = searchIndex(entries, { text: term, limit: 1 });
    const filtered = searchIndex(entries, {
      text: term,
      filters: query.filters,
      limit: 1,
    });
    if (filtered.total > 0) {
      const visibleId = filtered.hits[0].id;
      const lexical = rankIndexEntries(entries, { text: term }).visible.find(
        (item) => item.entry.id === visibleId,
      );
      return {
        term,
        status: "visible",
        matched: lexical?.matched.map((match) => ({ ...match })) ?? [],
      };
    }
    if (unfiltered.total > 0 || unfiltered.hidden.total > 0) {
      return {
        term,
        status: "filtered",
        matched:
          unfiltered.hits[0]?.matched.map((match) => ({ ...match })) ?? [],
      };
    }
    return { term, status: "unmatched", matched: [] };
  });
}

function trackEntryVisits(entries) {
  const visitsByIndex = Array.from({ length: entries.length }, () => 0);
  let totalEntryVisits = 0;
  let tasksReads = 0;
  let useCasesReads = 0;

  const instrumented = entries.map((entry) => {
    const copy = structuredClone(entry);
    const tasksValue = copy.tasks;
    const useCasesValue = copy.useCases;
    Object.defineProperty(copy, "tasks", {
      enumerable: true,
      configurable: true,
      get() {
        tasksReads += 1;
        return tasksValue;
      },
    });
    Object.defineProperty(copy, "useCases", {
      enumerable: true,
      configurable: true,
      get() {
        useCasesReads += 1;
        return useCasesValue;
      },
    });
    return copy;
  });

  const trackedEntries = new Array(instrumented.length);
  for (let index = 0; index < instrumented.length; index++) {
    const item = instrumented[index];
    Object.defineProperty(trackedEntries, index, {
      enumerable: true,
      configurable: true,
      get() {
        visitsByIndex[index] += 1;
        totalEntryVisits += 1;
        return item;
      },
    });
  }

  return {
    trackedEntries,
    counters() {
      return {
        totalEntryVisits,
        visitsByIndex: [...visitsByIndex],
        tasksReads,
        useCasesReads,
      };
    },
    reset() {
      visitsByIndex.fill(0);
      totalEntryVisits = 0;
      tasksReads = 0;
      useCasesReads = 0;
    },
  };
}

function generateIndex(count = 240) {
  const entries = [];
  for (let i = 0; i < count; i++) {
    const id = `entry:${String(i).padStart(4, "0")}`;
    if (i === 10) {
      // High-ranked hidden hit for "ledger" (name weight 5) that outranks visible hits.
      entries.push(
        makeEntry("hidden:ledger-top", {
          name: "Ledger Prime",
          description: "top hidden ledger",
          kind: "skill",
          category: "documents-and-files",
          tasks: [{ verb: "audit", object: "records" }],
          useCases: ["ci pipeline"],
        }),
      );
      continue;
    }
    if (i === 180) {
      // Visible hit for "ledger" in description only (weight 1).
      entries.push(
        makeEntry("visible:ledger-desc", {
          name: "Security Helper",
          description: "inspects ledger lines",
          kind: "skill",
          category: "security",
          tasks: [{ verb: "audit", object: "records" }],
          useCases: ["ci pipeline"],
        }),
      );
      continue;
    }
    if (i === 200) {
      // Better visible hit for "ledger" in task (weight 4), still below hidden name (5).
      entries.push(
        makeEntry("visible:ledger-task", {
          name: "Audit Runner",
          description: "tracks ledger state",
          kind: "skill",
          category: "security",
          tasks: [{ verb: "audit", object: "ledger records" }],
          useCases: ["ci pipeline"],
        }),
      );
      continue;
    }
    if (i === 90) {
      // Visible hit for "beacon" in tag (weight 2).
      entries.push(
        makeEntry("visible:beacon-tag", {
          name: "Signal Guard",
          description: "plain guard",
          kind: "skill",
          category: "security",
          tasks: [{ verb: "audit", object: "records" }],
          useCases: ["ci pipeline"],
          sourceTags: ["beacons"],
        }),
      );
      continue;
    }
    if (i === 220) {
      // Best hidden hit for "crystal" placed late in the index (name weight 5).
      entries.push(
        makeEntry("hidden:crystal-a", {
          name: "Crystal Scanner",
          description: "crystal check",
          kind: "skill",
          category: "infrastructure",
          tasks: [{ verb: "audit", object: "records" }],
          useCases: ["ci pipeline"],
        }),
      );
      continue;
    }
    if (i === 140) {
      // Lower tie-broken hidden hit for "crystal" (same name weight 5, larger id).
      entries.push(
        makeEntry("hidden:crystal-z", {
          name: "Crystal Monitor",
          description: "plain",
          kind: "skill",
          category: "infrastructure",
          tasks: [{ verb: "audit", object: "records" }],
          useCases: ["ci pipeline"],
        }),
      );
      continue;
    }
    if (i % 15 === 0) {
      // Many additional lower-ranked hidden hits for "crystal" beyond hidden preview size 3.
      entries.push(
        makeEntry(id, {
          name: `Background Item ${i}`,
          description: `mentions crystal item ${i}`,
          kind: "tool",
          category: "other",
          tasks: [{ verb: "scan", object: "artifacts" }],
          useCases: ["local dev"],
        }),
      );
      continue;
    }
    entries.push(
      makeEntry(id, {
        name: `Catalog Item ${i}`,
        description: `routine utility number ${i}`,
        kind: i % 2 === 0 ? "skill" : "tool",
        category: i % 3 === 0 ? "security" : "other",
        tasks: [{ verb: "check", object: `target ${i % 25}` }],
        useCases: [`workflow ${i % 10}`],
        sourceTags: [`group-${i % 12}`],
      }),
    );
  }
  return entries;
}

test("matches independent search calls for visible, filtered, absent, high-ranked hidden, and repeated plural terms", () => {
  const entries = [
    // High-ranked hidden hit for "ledger" (name weight 5) vs lower-ranked visible hit (description weight 1).
    makeEntry("hidden:ledger-name", {
      name: "Ledger Master",
      description: "ledger everywhere",
      kind: "skill",
      category: "documents-and-files",
      tasks: [{ verb: "audit", object: "ledger" }],
      useCases: ["ci pipeline"],
    }),
    makeEntry("visible:ledger-desc", {
      name: "Compliance Check",
      description: "verifies ledger entries",
      kind: "skill",
      category: "security",
      tasks: [{ verb: "audit", object: "logs" }],
      useCases: ["ci pipeline"],
    }),
    // Multiple hidden hits for "crystal" with different weights and id tie-breaking.
    makeEntry("hidden:crystal-desc", {
      name: "Other A",
      description: "crystal note",
      kind: "skill",
      category: "other",
      tasks: [{ verb: "audit", object: "logs" }],
      useCases: ["ci pipeline"],
    }),
    makeEntry("hidden:crystal-name-z", {
      name: "Crystal Z",
      description: "plain",
      kind: "skill",
      category: "other",
      tasks: [{ verb: "audit", object: "logs" }],
      useCases: ["ci pipeline"],
    }),
    makeEntry("hidden:crystal-name-a", {
      name: "Crystal A",
      description: "crystal summary",
      kind: "skill",
      category: "other",
      tasks: [{ verb: "audit", object: "logs" }],
      useCases: ["ci pipeline"],
    }),
  ];

  const query = {
    text: "THE Ledgers ledger CRYSTALS crystal missing Missing",
    filters: {
      kind: "skill",
      category: "security",
      task: "audit logs",
      useCase: "ci pipeline",
    },
    limit: 1,
  };
  const expectedTerms = ["Ledgers", "CRYSTALS", "missing"];
  const expected = referenceCoverageFromSearches(entries, query, expectedTerms);

  assert.deepEqual(expected, [
    {
      term: "Ledgers",
      status: "visible",
      matched: [{ field: "description", word: "ledgers" }],
    },
    {
      term: "CRYSTALS",
      status: "filtered",
      matched: [
        { field: "name", word: "crystals" },
        { field: "description", word: "crystals" },
      ],
    },
    {
      term: "missing",
      status: "unmatched",
      matched: [],
    },
  ]);

  for (const ordered of [
    entries,
    [...entries].reverse(),
    rotate(entries, 2),
    rotate(entries, 4),
  ]) {
    assert.deepEqual(queryTermCoverage(ordered, query), expected);
    assert.deepEqual(
      queryTermCoverage(ordered, query),
      referenceCoverageFromSearches(ordered, query, expectedTerms),
    );
  }

  // Reversed plural order keeps the first-seen singular spelling and normalized word.
  const singularFirstQuery = {
    ...query,
    text: "ledger Ledgers crystal Crystals",
  };
  assert.deepEqual(
    queryTermCoverage(entries, singularFirstQuery),
    referenceCoverageFromSearches(entries, singularFirstQuery, [
      "ledger",
      "crystal",
    ]),
  );
});

test("keeps filter evidence out of lexical matches while retaining genuine lexical overlap", () => {
  const entries = [
    makeEntry("skill:overlap", {
      name: "Security Helper",
      description: "inspects security reports",
      kind: "skill",
      category: "security",
      tasks: [{ verb: "inspect", object: "logs" }],
      useCases: ["ci pipeline"],
      sourceTags: ["audit"],
    }),
    makeEntry("tool:hidden-overlap", {
      name: "Hidden Quartz",
      description: "quartz helper",
      kind: "tool",
      category: "security",
      tasks: [{ verb: "inspect", object: "logs" }],
      useCases: ["ci pipeline"],
    }),
  ];

  // Query terms overlapping category/task/useCase filter values must keep exact lexical field order.
  const overlapQuery = {
    text: "security inspect ci quartz",
    filters: {
      kind: "skill",
      category: "security",
      task: "inspect logs",
      useCase: "ci pipeline",
    },
  };
  const expectedOverlap = referenceCoverageFromSearches(entries, overlapQuery, [
    "security",
    "inspect",
    "ci",
    "quartz",
  ]);
  assert.deepEqual(queryTermCoverage(entries, overlapQuery), expectedOverlap);
  // Lexical field order puts "name" before "category" and "description" for "security".
  assert.deepEqual(expectedOverlap[0].matched, [
    { field: "name", word: "security" },
    { field: "category", word: "security" },
    { field: "description", word: "security" },
  ]);
  // Hidden "quartz" must not include partial filter matches (category/task/useCase).
  assert.deepEqual(expectedOverlap[3], {
    term: "quartz",
    status: "filtered",
    matched: [
      { field: "name", word: "quartz" },
      { field: "description", word: "quartz" },
    ],
  });

  // Query term that does not overlap any filter value gets zero filter evidence.
  const nonOverlapQuery = {
    text: "audit",
    filters: {
      kind: "skill",
      category: "security",
      task: "inspect logs",
      useCase: "ci pipeline",
    },
  };
  assert.deepEqual(queryTermCoverage(entries, nonOverlapQuery), [
    {
      term: "audit",
      status: "visible",
      matched: [{ field: "tag", word: "audit" }],
    },
  ]);
});

test("preserves stop-word fallback, NFKC tokens, CJK/Thai substrings, -ss words, and empty inputs", () => {
  const entries = [
    makeEntry("skill:the", {
      name: "The Helper",
      category: "security",
    }),
    makeEntry("skill:of-hidden", {
      name: "List of checks",
      category: "other",
    }),
    makeEntry("skill:access", {
      name: "Access Guard",
      category: "security",
    }),
    makeEntry("tool:jp", {
      name: "日本語テキスト変換",
      category: "other",
    }),
    makeEntry("skill:thai", {
      name: "ที่ทดสอบ",
      category: "security",
    }),
    makeEntry("skill:one", { name: "1", category: "security" }),
    makeEntry("skill:two", { name: "2", category: "other" }),
  ];

  // Stop-word fallback with visible, filtered, and unmatched stop words.
  const stopWordQuery = {
    text: "THE of the with",
    filters: { category: "security" },
  };
  assert.deepEqual(
    queryTermCoverage(entries, stopWordQuery),
    referenceCoverageFromSearches(entries, stopWordQuery, [
      "THE",
      "of",
      "with",
    ]),
  );

  // Stop words are dropped once an effective term is present.
  const mixedStopQuery = {
    text: "the access of",
    filters: { category: "security" },
  };
  assert.deepEqual(
    queryTermCoverage(entries, mixedStopQuery),
    referenceCoverageFromSearches(entries, mixedStopQuery, ["access"]),
  );

  // NFKC boundary split ("½" -> "1", "2"), CJK, and Thai substring terms.
  const unicodeQuery = {
    text: "½ テキスト ที่",
    filters: { category: "security" },
  };
  assert.deepEqual(
    queryTermCoverage(entries, unicodeQuery),
    referenceCoverageFromSearches(entries, unicodeQuery, [
      "1",
      "2",
      "テキスト",
      "ที่",
    ]),
  );

  // Empty index yields unmatched for every distinct term.
  assert.deepEqual(queryTermCoverage([], { text: "Ledgers ledger missing" }), [
    { term: "Ledgers", status: "unmatched", matched: [] },
    { term: "missing", status: "unmatched", matched: [] },
  ]);

  // Filter-only, blank, punctuation-only, and empty queries visit zero entries.
  const tracker = trackEntryVisits(entries);
  for (const emptyQuery of [
    {},
    { filters: { category: "security" } },
    { text: "" },
    { text: "   " },
    { text: "!!!" },
  ]) {
    tracker.reset();
    assert.deepEqual(queryTermCoverage(tracker.trackedEntries, emptyQuery), []);
    assert.equal(tracker.counters().totalEntryVisits, 0);
  }

  // Null query throws TypeError without touching entries.
  tracker.reset();
  assert.throws(
    () => queryTermCoverage(tracker.trackedEntries, null),
    TypeError,
  );
  assert.equal(tracker.counters().totalEntryVisits, 0);
});

test("demonstrates single-pass entry visits on a generated index with deterministic counters", () => {
  const entries = generateIndex(240);
  const snapshot = structuredClone(entries);
  const query = {
    text: "THE Ledgers ledger Beacons beacon CRYSTALS crystal nonexistent",
    filters: {
      kind: "skill",
      category: "security",
      task: "audit records",
      useCase: "ci pipeline",
    },
    limit: 1,
    offset: 99,
  };
  const expectedTerms = ["Ledgers", "Beacons", "CRYSTALS", "nonexistent"];

  const tracker = trackEntryVisits(entries);
  const baseline = referenceCoverageFromSearches(
    tracker.trackedEntries,
    query,
    expectedTerms,
  );
  const baselineCounters = tracker.counters();

  // Independent search calls scan the index 3 times per visible term (2 visible)
  // and 2 times per filtered/unmatched term (1 filtered + 1 unmatched) = 10x index length.
  assert.equal(baselineCounters.totalEntryVisits, entries.length * 10);

  tracker.reset();
  const actual = queryTermCoverage(tracker.trackedEntries, query);
  const singlePassCounters = tracker.counters();

  assert.deepEqual(actual, baseline);
  assert.deepEqual(actual, [
    {
      term: "Ledgers",
      status: "visible",
      matched: [
        { field: "task", word: "ledgers" },
        { field: "description", word: "ledgers" },
      ],
    },
    {
      term: "Beacons",
      status: "visible",
      matched: [{ field: "tag", word: "beacons" }],
    },
    {
      term: "CRYSTALS",
      status: "filtered",
      matched: [
        { field: "name", word: "crystals" },
        { field: "description", word: "crystals" },
      ],
    },
    {
      term: "nonexistent",
      status: "unmatched",
      matched: [],
    },
  ]);

  // Every entry is visited exactly once in a single pass across all distinct terms.
  assert.equal(singlePassCounters.totalEntryVisits, entries.length);
  assert.deepEqual(
    singlePassCounters.visitsByIndex,
    Array(entries.length).fill(1),
  );
  assert.ok(
    singlePassCounters.totalEntryVisits < baselineCounters.totalEntryVisits,
  );
  assert.ok(singlePassCounters.tasksReads <= entries.length);
  assert.ok(singlePassCounters.useCasesReads <= entries.length);
  assert.ok(singlePassCounters.tasksReads < baselineCounters.tasksReads);
  assert.ok(singlePassCounters.useCasesReads < baselineCounters.useCasesReads);

  // Input entries remain untouched, and mutating returned match arrays is isolated.
  assert.deepEqual(entries, snapshot);
  actual[0].matched.push({ field: "kind", word: "mutated" });
  assert.deepEqual(queryTermCoverage(entries, query), baseline);
});

test("keeps public search results, hidden summaries, and scoring weights unchanged", () => {
  const entries = [
    makeEntry("w-name", { name: "Cobalt", category: "security" }),
    makeEntry("w-task", {
      name: "Item",
      tasks: [{ verb: "run", object: "cobalt" }],
      category: "security",
    }),
    makeEntry("w-usecase", {
      name: "Item",
      useCases: ["cobalt"],
      category: "security",
    }),
    makeEntry("w-category", {
      name: "Item",
      sourceCategories: ["cobalt"],
      category: "security",
    }),
    makeEntry("w-tag", {
      name: "Item",
      sourceTags: ["cobalt"],
      category: "security",
    }),
    makeEntry("w-desc", {
      name: "Item",
      description: "cobalt note",
      category: "security",
    }),
    makeEntry("w-hidden", {
      name: "Cobalt Hidden",
      category: "other",
    }),
  ];

  const query = {
    text: "cobalt",
    filters: { category: "security" },
    limit: 10,
  };
  const result = searchIndex(entries, query);
  assert.deepEqual(
    result.hits.map((hit) => hit.id),
    ["w-name", "w-task", "w-usecase", "w-category", "w-tag", "w-desc"],
  );
  assert.equal(result.hidden.total, 1);
  assert.equal(result.hidden.best[0].id, "w-hidden");
  assert.deepEqual(result.hidden.best[0].hiddenBy, ["category"]);

  const withEvidence = searchIndexWithEvidence(entries, query);
  assert.deepEqual(withEvidence.result, result);

  const ranked = rankIndexEntries(entries, query);
  assert.deepEqual(
    ranked.visible.map((item) => ({
      id: item.entry.id,
      weightSum: item.weightSum,
    })),
    [
      { id: "w-name", weightSum: 5 },
      { id: "w-task", weightSum: 4 },
      { id: "w-usecase", weightSum: 3 },
      { id: "w-category", weightSum: 2 },
      { id: "w-tag", weightSum: 2 },
      { id: "w-desc", weightSum: 1 },
    ],
  );

  const comparison = explainRankingOrder(entries, query, "w-name", "w-task");
  assert.ok(comparison);
  assert.equal(comparison.decidedBy, "weightSum");
  assert.deepEqual(comparison.ordered, ["w-name", "w-task"]);
});
