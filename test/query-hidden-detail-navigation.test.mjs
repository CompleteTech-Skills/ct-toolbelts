import assert from "node:assert/strict";
import test from "node:test";
import { searchIndex } from "../packages/core/src/index-search.ts";
import {
  createHiddenDetailNavigation,
  queryHiddenDetailPage,
} from "../packages/core/src/query-hidden-detail-navigation.ts";

const marked = (value, origin = "stated") => ({ value, origin });

function makeEntry(id, overrides = {}) {
  return {
    id,
    name: overrides.name ?? "Release checklist",
    kind: overrides.kind ?? marked("skill"),
    sources: marked(["https://example.test/item"]),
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
  };
}

function collectAllPages(navigation, limit) {
  const seen = [];
  const pages = [];
  let offset = 0;

  for (;;) {
    const page = navigation.readPage({ offset, limit });
    assert.ok(page.hits.length <= limit);
    assert.equal(page.offset, offset);
    assert.equal(page.limit, limit);
    pages.push(page);
    seen.push(...page.hits);
    if (page.nextOffset === undefined) break;
    assert.ok(page.nextOffset > offset);
    offset = page.nextOffset;
  }

  return { pages, seen };
}

test("pages through more than three hidden results with exact blocking fields and unchanged visible ranking", () => {
  const entries = [
    makeEntry("vis-2", {
      name: "Notes",
      description: "release checklist overview",
      kind: marked("belt"),
      category: marked("testing-and-quality"),
    }),
    makeEntry("vis-1", {
      name: "Release checklist",
      kind: marked("belt"),
      category: marked("testing-and-quality"),
    }),
    makeEntry("hid-1", {
      name: "Release checklist alpha",
      kind: marked("skill"),
      category: marked("testing-and-quality"),
    }),
    makeEntry("hid-2", {
      name: "Release checklist beta",
      kind: marked("belt"),
      category: marked("documents-and-files"),
    }),
    makeEntry("hid-3", {
      name: "Release checklist gamma",
      kind: marked("tool"),
      category: marked("security"),
    }),
    makeEntry("hid-4", {
      name: "Release checklist delta",
      kind: marked("skill"),
      category: marked("infrastructure"),
    }),
    makeEntry("hid-5", {
      name: "Release checklist epsilon",
      kind: marked("tool"),
      category: marked("other"),
    }),
    makeEntry("hid-6", {
      name: "Release checklist zeta",
      kind: marked("skill"),
      category: marked("testing-and-quality"),
    }),
    makeEntry("hid-7", {
      name: "Release checklist eta",
      kind: marked("belt"),
      category: marked("research-and-search"),
    }),
  ];
  const query = {
    text: "release checklist",
    filters: {
      kind: "belt",
      category: "testing-and-quality",
    },
    limit: 5,
    offset: 0,
  };

  const baseline = searchIndex(entries, query);
  assert.equal(baseline.hidden.best.length, 3);
  assert.equal(baseline.hidden.total, 7);
  assert.deepEqual(
    baseline.hits.map((hit) => hit.id),
    ["vis-1", "vis-2"],
  );

  const navigation = createHiddenDetailNavigation(entries, query);
  assert.deepEqual(navigation.originalSearch, baseline);
  assert.equal(navigation.total, 7);
  assert.equal(navigation.visibleTotal, 2);
  assert.deepEqual(navigation.hiddenBest, baseline.hidden.best);

  const { pages, seen } = collectAllPages(navigation, 2);
  assert.deepEqual(
    pages.map((page) => page.hits.length),
    [2, 2, 2, 1],
  );
  assert.equal(seen.length, baseline.hidden.total);

  const ids = seen.map((item) => item.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(
    new Set(ids),
    new Set(["hid-1", "hid-2", "hid-3", "hid-4", "hid-5", "hid-6", "hid-7"]),
  );

  assert.deepEqual(
    seen.map((item) => item.position),
    [1, 2, 3, 4, 5, 6, 7],
  );

  for (let index = 0; index < baseline.hidden.best.length; index++) {
    const best = baseline.hidden.best[index];
    assert.equal(seen[index].id, best.id);
    assert.equal(seen[index].line, best.line);
    assert.deepEqual(seen[index].hiddenBy, best.hiddenBy);
    assert.equal(seen[index].inHiddenBest, true);
  }
  for (let index = baseline.hidden.best.length; index < seen.length; index++) {
    assert.equal(seen[index].inHiddenBest, false);
  }

  for (const item of seen) {
    const entry = entries.find((candidate) => candidate.id === item.id);
    const single = searchIndex([entry], {
      text: query.text,
      filters: query.filters,
      limit: 1,
    });
    assert.deepEqual(item.hiddenBy, single.hidden.best[0].hiddenBy);
    assert.ok(item.matched.length > 0);
  }
});

test("reports exact blocking fields for entries excluded by several filters", () => {
  const entries = [
    makeEntry("blocked-all-four", {
      name: "Release checklist",
      kind: marked("skill"),
      category: marked("documents-and-files"),
      tasks: marked([{ verb: "review", object: "draft" }]),
      useCases: marked(["prepare a release"]),
    }),
    makeEntry("blocked-three", {
      name: "Release checklist",
      kind: marked("belt"),
      category: marked("security"),
    }),
    makeEntry("blocked-two", {
      name: "Release checklist",
      kind: marked("belt"),
      category: marked("testing-and-quality"),
    }),
    makeEntry("blocked-one", {
      name: "Release checklist",
      kind: marked("belt"),
      category: marked("testing-and-quality"),
      tasks: marked([{ verb: "publish", object: "package" }]),
    }),
    makeEntry("visible-exact", {
      name: "Release checklist",
      kind: marked("belt"),
      category: marked("testing-and-quality"),
      tasks: marked([{ verb: "publish", object: "package" }]),
      useCases: marked(["audit dependency"]),
    }),
  ];
  const query = {
    text: "release checklist",
    filters: {
      kind: "belt",
      category: "testing-and-quality",
      task: "publish package",
      useCase: "audit dependency",
    },
  };

  const baseline = searchIndex(entries, query);
  const navigation = createHiddenDetailNavigation(entries, query);
  const { seen } = collectAllPages(navigation, 2);

  assert.equal(baseline.total, 1);
  assert.equal(seen.length, 4);
  assert.equal(seen.length, baseline.hidden.total);

  const byId = new Map(seen.map((item) => [item.id, item]));
  assert.deepEqual(byId.get("blocked-all-four").hiddenBy, [
    "kind",
    "category",
    "task",
    "useCase",
  ]);
  assert.deepEqual(byId.get("blocked-three").hiddenBy, [
    "category",
    "task",
    "useCase",
  ]);
  assert.deepEqual(byId.get("blocked-two").hiddenBy, ["task", "useCase"]);
  assert.deepEqual(byId.get("blocked-one").hiddenBy, ["useCase"]);
  assert.equal(byId.has("visible-exact"), false);
});

for (const categories of [
  ["security", "other"],
  ["other", "security"],
]) {
  test(`rejects duplicate entry IDs with ${categories[0]} first`, () => {
    const entries = categories.map((category) =>
      makeEntry("x", { name: "Release", category: marked(category) }),
    );
    const query = { text: "release", filters: { category: "other" } };
    const baseline = searchIndex(entries, query);
    assert.equal(baseline.total, 1);
    assert.equal(baseline.hidden.total, 1);

    for (const navigate of [
      createHiddenDetailNavigation,
      queryHiddenDetailPage,
    ]) {
      assert.throws(() => navigate(entries, query), {
        name: "TypeError",
        message: /duplicate entry id/i,
      });
    }
  });
}

test("rejects duplicate IDs even without a text scan", () => {
  const entries = [makeEntry("x"), makeEntry("x")];
  assert.throws(
    () => createHiddenDetailNavigation(entries, { filters: { kind: "skill" } }),
    /duplicate entry id/i,
  );
});

test("snapshots inherited filter getters for the baseline and hidden page", () => {
  class Filters {
    get kind() {
      return "belt";
    }
    get category() {
      return "other";
    }
    get task() {
      return "publish package";
    }
    get useCase() {
      return "audit dependency";
    }
  }
  const entries = [makeEntry("x", { category: marked("security") })];
  const query = { text: "release", filters: new Filters() };
  const baseline = searchIndex(entries, query);
  assert.equal(baseline.total, 0);
  assert.equal(baseline.hidden.total, 1);
  assert.deepEqual(baseline.hidden.best[0].hiddenBy, [
    "kind",
    "category",
    "task",
    "useCase",
  ]);

  const navigation = createHiddenDetailNavigation(entries, query);
  assert.deepEqual(navigation.originalSearch, baseline);
  const page = navigation.readPage();
  assert.equal(page.visibleTotal, baseline.total);
  assert.equal(page.total, baseline.hidden.total);
  assert.deepEqual(page.hits, [
    {
      ...baseline.hidden.best[0],
      matched: [{ field: "name", word: "release" }],
      inHiddenBest: true,
      position: 1,
    },
  ]);
  assert.deepEqual(queryHiddenDetailPage(entries, query), page);
});

test("preserves non-enumerable entry IDs and category values used by search", () => {
  const entry = makeEntry("x", { category: marked("security") });
  Object.defineProperty(entry, "id", { enumerable: false });
  Object.defineProperty(entry.category, "value", { enumerable: false });
  const query = { text: "release", filters: { category: "other" } };
  const baseline = searchIndex([entry], query);
  const navigation = createHiddenDetailNavigation([entry], query);
  assert.deepEqual(navigation.originalSearch, baseline);
  assert.equal(navigation.readPage().hits[0].id, "x");
});

test("keeps tied labels deterministic and unique across pages", () => {
  const entries = ["tie-d", "tie-b", "tie-a", "tie-c", "tie-e"].map((id) =>
    makeEntry(id, {
      name: "Same label",
      description: "identical description for tie check",
      kind: marked("skill"),
      category: marked("documents-and-files"),
    }),
  );
  const query = {
    text: "same label",
    filters: { category: "testing-and-quality" },
  };

  const baseline = searchIndex(entries, query);
  const navigation = createHiddenDetailNavigation(entries, query);
  const { pages, seen } = collectAllPages(navigation, 2);

  assert.deepEqual(
    pages.map((page) => page.hits.length),
    [2, 2, 1],
  );
  assert.equal(seen.length, 5);
  assert.equal(seen.length, baseline.hidden.total);
  assert.deepEqual(
    seen.map((item) => item.id),
    ["tie-a", "tie-b", "tie-c", "tie-d", "tie-e"],
  );
  assert.equal(new Set(seen.map((item) => item.line)).size, 1);
  assert.deepEqual(
    seen.slice(0, 3).map((item) => item.id),
    baseline.hidden.best.map((hit) => hit.id),
  );
});

test("handles the last short page and out-of-range offsets", () => {
  const entries = Array.from({ length: 7 }, (_, index) =>
    makeEntry(`h-${index}`, {
      name: `Release checklist ${index}`,
      kind: marked("skill"),
    }),
  );
  const query = {
    text: "release checklist",
    filters: { kind: "belt" },
    limit: 3,
    offset: 6,
  };

  const lastPage = queryHiddenDetailPage(entries, query);
  assert.equal(lastPage.total, 7);
  assert.equal(lastPage.hits.length, 1);
  assert.equal(lastPage.hits[0].position, 7);
  assert.equal(lastPage.hits[0].inHiddenBest, false);
  assert.equal(lastPage.nextOffset, undefined);

  const pastEnd = queryHiddenDetailPage(entries, { ...query, offset: 7 });
  assert.deepEqual(pastEnd, {
    hits: [],
    total: 7,
    offset: 7,
    limit: 3,
    visibleTotal: 0,
    hiddenBestCount: 3,
  });
});

test("returns empty hidden pages when there are no text matches or no effective text", () => {
  const entries = [
    makeEntry("a", {
      name: "Release checklist",
      kind: marked("skill"),
      category: marked("testing-and-quality"),
    }),
  ];

  const unmatched = queryHiddenDetailPage(entries, {
    text: "nonexistent keyword",
    filters: { kind: "belt" },
    limit: 2,
  });
  assert.deepEqual(unmatched, {
    hits: [],
    total: 0,
    offset: 0,
    limit: 2,
    visibleTotal: 0,
    hiddenBestCount: 0,
  });

  const filterOnly = queryHiddenDetailPage(entries, {
    filters: { kind: "skill" },
    limit: 2,
  });
  assert.deepEqual(filterOnly, {
    hits: [],
    total: 0,
    offset: 0,
    limit: 2,
    visibleTotal: 1,
    hiddenBestCount: 0,
  });

  const blankText = queryHiddenDetailPage(entries, {
    text: "   ",
    filters: { kind: "belt" },
    limit: 2,
  });
  assert.deepEqual(blankText, {
    hits: [],
    total: 0,
    offset: 0,
    limit: 2,
    visibleTotal: 0,
    hiddenBestCount: 0,
  });
});

test("uses a stable read-only snapshot immune to caller mutations", () => {
  const entries = Array.from({ length: 5 }, (_, index) =>
    makeEntry(`snap-${index}`, {
      name: "Release checklist",
      kind: marked("skill"),
      category: marked("documents-and-files"),
    }),
  );
  const filters = { kind: "belt" };
  const query = { text: "release checklist", filters };

  const navigation = createHiddenDetailNavigation(entries, query);
  const firstPage = navigation.readPage({ offset: 0, limit: 2 });

  // Mutate original inputs and returned objects between page reads.
  entries.push(makeEntry("snap-extra", { name: "Release checklist" }));
  entries[0].name = "Changed name";
  filters.kind = "skill";
  firstPage.hits[0].hiddenBy.push("category");
  firstPage.hits[0].matched.push({ field: "tag", word: "tampered" });
  const leakedOriginal = navigation.originalSearch;
  leakedOriginal.hidden.best[0].hiddenBy.push("task");

  const rereadFirst = navigation.readPage({ offset: 0, limit: 2 });
  const secondPage = navigation.readPage({ offset: 2, limit: 2 });
  assert.deepEqual(rereadFirst.hits[0].hiddenBy, ["kind"]);
  assert.equal(rereadFirst.total, 5);
  assert.equal(secondPage.total, 5);
  assert.deepEqual(
    secondPage.hits.map((item) => item.id),
    ["snap-2", "snap-3"],
  );
  assert.deepEqual(navigation.originalSearch.hidden.best[0].hiddenBy, ["kind"]);
});

test("scans across multiple searchIndex pages when more than 50 text matches exist", () => {
  const entries = [
    ...Array.from({ length: 2 }, (_, index) =>
      makeEntry(`v-${String(index).padStart(2, "0")}`, {
        name: "Release checklist",
        kind: marked("belt"),
      }),
    ),
    ...Array.from({ length: 55 }, (_, index) =>
      makeEntry(`h-${String(index).padStart(2, "0")}`, {
        name: "Release checklist",
        kind: marked("skill"),
      }),
    ),
  ];
  const query = {
    text: "release checklist",
    filters: { kind: "belt" },
  };

  const baseline = searchIndex(entries, query);
  const navigation = createHiddenDetailNavigation(entries, query);
  const { seen } = collectAllPages(navigation, 10);

  assert.equal(baseline.total, 2);
  assert.equal(baseline.hidden.total, 55);
  assert.equal(navigation.total, 55);
  assert.equal(seen.length, 55);
  assert.equal(new Set(seen.map((item) => item.id)).size, 55);
});

test("rejects invalid inputs without side effects", () => {
  const entries = [makeEntry("only")];

  assert.throws(() => createHiddenDetailNavigation("nope", {}), TypeError);
  assert.throws(() => createHiddenDetailNavigation(entries, null), TypeError);
  assert.throws(() => createHiddenDetailNavigation(entries, []), TypeError);
  assert.throws(() => createHiddenDetailNavigation(entries, {}), TypeError);
  assert.throws(() => queryHiddenDetailPage(entries, null), TypeError);

  const navigation = createHiddenDetailNavigation(entries, {
    text: "release checklist",
    filters: { kind: "belt" },
  });
  assert.throws(() => navigation.readPage(null), TypeError);
  assert.throws(() => navigation.readPage([]), TypeError);
  assert.throws(() => navigation.readPage({ limit: 0 }), RangeError);
  assert.throws(() => navigation.readPage({ limit: 51 }), RangeError);
  assert.throws(() => navigation.readPage({ offset: -1 }), RangeError);
  assert.throws(() => navigation.readPage({ offset: 0.5 }), RangeError);

  assert.equal(navigation.readPage({ limit: 5, offset: 0 }).total, 1);
});
