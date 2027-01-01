import assert from "node:assert/strict";
import test from "node:test";
import { formatLine, searchIndex } from "../packages/core/src/index-search.ts";
import { queryHiddenResultPage } from "../packages/core/src/query-hidden-result-paging.ts";

const marked = (value, origin = "stated") => ({ value, origin });

function makeEntry(
  id,
  {
    name,
    description = "cobalt audit",
    kind = "skill",
    category,
    task,
    useCase,
  } = {},
) {
  return {
    id,
    name: name ?? `Needle ${id}`,
    description,
    kind: marked(kind),
    ...(category ? { category: marked(category) } : {}),
    ...(task ? { tasks: marked([{ verb: "scan", object: task }]) } : {}),
    ...(useCase ? { useCases: marked([useCase]) } : {}),
    sources: marked(["https://example.test"]),
    private: false,
    mayBeSaved: true,
  };
}

function collectAllHiddenPages(entries, query) {
  const pages = [];
  let offset = query.offset ?? 0;
  for (;;) {
    const page = queryHiddenResultPage(entries, { ...query, offset });
    pages.push(page);
    if (page.nextOffset === undefined) break;
    assert.ok(page.nextOffset > offset, "nextOffset must advance");
    offset = page.nextOffset;
  }
  return pages;
}

test("pages more than two pages, matches summary, excludes visible hits, and handles short last page", () => {
  const entries = [
    makeEntry("vis-01", {
      name: "Needle cobalt vis-01",
      category: "security",
      task: "secrets",
      useCase: "ci checks",
    }),
    makeEntry("vis-02", {
      name: "Needle cobalt vis-02",
      category: "security",
      task: "secrets",
      useCase: "ci checks",
    }),
    makeEntry("hid-a-tie-02", {
      name: "Needle cobalt tie B",
      category: "documents-and-files",
      task: "secrets",
      useCase: "ci checks",
    }),
    makeEntry("hid-a-tie-01", {
      name: "Needle cobalt tie A",
      category: "documents-and-files",
      task: "secrets",
      useCase: "ci checks",
    }),
    makeEntry("hid-b-multi", {
      name: "Needle cobalt multi",
      kind: "tool",
      category: "documents-and-files",
      task: "other",
      useCase: "local",
    }),
    makeEntry("hid-c-task", {
      name: "Needle task",
      description: "cobalt helper",
      category: "security",
      task: "other",
      useCase: "ci checks",
    }),
    makeEntry("hid-d-usecase", {
      name: "Needle usecase",
      description: "cobalt helper",
      category: "security",
      task: "secrets",
      useCase: "local",
    }),
    makeEntry("hid-e-kind", {
      name: "Needle kind",
      description: "cobalt helper",
      kind: "belt",
      category: "security",
      task: "secrets",
      useCase: "ci checks",
    }),
    makeEntry("hid-f-cat-task", {
      name: "Needle cat task",
      description: "cobalt helper",
      category: "data-and-analysis",
      task: "other",
      useCase: "ci checks",
    }),
    makeEntry("hid-g-all-four", {
      name: "Needle all four",
      description: "cobalt helper",
      kind: "tool",
      category: "data-and-analysis",
      task: "other",
      useCase: "local",
    }),
    makeEntry("no-text-match", {
      name: "Unrelated tool",
      description: "something else",
      kind: "tool",
      category: "data-and-analysis",
      task: "other",
      useCase: "local",
    }),
  ];

  const filters = {
    kind: "skill",
    category: "security",
    task: "scan secrets",
    useCase: "ci checks",
  };
  const baseQuery = { text: "needle cobalt", filters };

  const summary = searchIndex(entries, { ...baseQuery, limit: 5 });
  assert.equal(summary.total, 2);
  assert.equal(summary.hidden.total, 8);
  assert.equal(summary.hidden.best.length, 3);

  const pages = collectAllHiddenPages(entries, { ...baseQuery, limit: 3 });
  assert.equal(pages.length, 3);
  assert.deepEqual(
    pages.map((p) => p.hits.length),
    [3, 3, 2],
  );
  assert.equal(pages[0].nextOffset, 3);
  assert.equal(pages[1].nextOffset, 6);
  assert.equal(pages[2].nextOffset, undefined);

  for (const page of pages) {
    assert.equal(page.total, 8);
  }

  const allHidden = pages.flatMap((p) => p.hits);
  assert.equal(allHidden.length, 8);
  assert.deepEqual(allHidden.slice(0, 3), summary.hidden.best);

  const visibleIds = new Set(summary.hits.map((h) => h.id));
  const hiddenIds = allHidden.map((h) => h.id);
  assert.equal(new Set(hiddenIds).size, 8);
  for (const id of hiddenIds) {
    assert.equal(visibleIds.has(id), false);
    assert.notEqual(id, "no-text-match");
  }

  assert.deepEqual(
    allHidden.map(({ id, hiddenBy }) => ({ id, hiddenBy })),
    [
      { id: "hid-a-tie-01", hiddenBy: ["category"] },
      { id: "hid-a-tie-02", hiddenBy: ["category"] },
      { id: "hid-b-multi", hiddenBy: ["kind", "category", "task", "useCase"] },
      { id: "hid-c-task", hiddenBy: ["task"] },
      { id: "hid-d-usecase", hiddenBy: ["useCase"] },
      { id: "hid-e-kind", hiddenBy: ["kind"] },
      { id: "hid-f-cat-task", hiddenBy: ["category", "task"] },
      {
        id: "hid-g-all-four",
        hiddenBy: ["kind", "category", "task", "useCase"],
      },
    ],
  );

  // Offset at or past total returns empty hits with no continuation
  const pastEnd = queryHiddenResultPage(entries, {
    ...baseQuery,
    limit: 3,
    offset: 8,
  });
  assert.deepEqual(pastEnd, { hits: [], total: 8 });
});

test("hidden hits beyond the summary use the shared formatLine export", () => {
  const fourth = {
    ...makeEntry("d", { name: "Needle\n audit", description: "Check\tfiles" }),
    category: marked("security", "worked-out"),
  };
  const entries = [makeEntry("a"), makeEntry("b"), makeEntry("c"), fourth];
  const page = queryHiddenResultPage(entries, {
    text: "needle",
    filters: { kind: "tool" },
    offset: 3,
  });

  assert.equal(page.hits[0].id, fourth.id);
  assert.equal(page.hits[0].line, formatLine(fourth));
  assert.equal(
    page.hits[0].line,
    "Needle audit [skill; security (worked out)] - Check files",
  );
});

test("returns empty hidden set when nothing is filtered out or query has no text", () => {
  const entries = [
    makeEntry("belt-01", {
      name: "Release check belt",
      kind: "belt",
      category: "testing-and-quality",
      task: "website",
      useCase: "release",
    }),
  ];

  // All text matches pass the filters
  const noneHidden = queryHiddenResultPage(entries, {
    text: "release",
    filters: { kind: "belt", category: "testing-and-quality" },
    limit: 5,
  });
  assert.deepEqual(noneHidden, { hits: [], total: 0 });

  // No text matches at all
  const noTextMatches = queryHiddenResultPage(entries, {
    text: "nonexistent",
    filters: { category: "security" },
    limit: 5,
  });
  assert.deepEqual(noTextMatches, { hits: [], total: 0 });

  // Filter-only query produces no hidden text matches
  const filterOnly = queryHiddenResultPage(entries, {
    filters: { category: "security" },
    limit: 5,
  });
  assert.deepEqual(filterOnly, { hits: [], total: 0 });

  // Wrongly guessed category hides the right belt
  const wrongCategory = queryHiddenResultPage(entries, {
    text: "release check",
    filters: { category: "security" },
    limit: 5,
  });
  assert.equal(wrongCategory.total, 1);
  assert.equal(wrongCategory.hits[0].id, "belt-01");
  assert.deepEqual(wrongCategory.hits[0].hiddenBy, ["category"]);
  assert.equal(wrongCategory.nextOffset, undefined);
});

test("uses the search default limit for hidden result pages", () => {
  const entries = Array.from({ length: 6 }, (_, i) =>
    makeEntry(`hidden-${i}`, {
      name: `Needle ${i}`,
      category: "documents-and-files",
    }),
  );

  const page = queryHiddenResultPage(entries, {
    text: "needle",
    filters: { category: "security" },
  });

  assert.equal(page.total, 6);
  assert.equal(page.hits.length, 5);
  assert.equal(page.nextOffset, 5);
});

test("breaks ties deterministically and leaves returned arrays isolated", () => {
  const entries = [
    makeEntry("tie-z", {
      name: "Alpha",
      description: "beta",
      category: "documents-and-files",
    }),
    makeEntry("tie-a", {
      name: "Alpha",
      description: "beta",
      category: "documents-and-files",
    }),
    makeEntry("tie-m", {
      name: "Alpha",
      description: "beta",
      category: "documents-and-files",
    }),
  ];

  const query = { text: "alpha", filters: { category: "security" }, limit: 2 };
  const first = queryHiddenResultPage(entries, query);
  assert.deepEqual(
    first.hits.map((h) => h.id),
    ["tie-a", "tie-m"],
  );
  assert.equal(first.nextOffset, 2);

  first.hits[0].hiddenBy.push("kind");

  const second = queryHiddenResultPage(entries, query);
  assert.deepEqual(second.hits[0].hiddenBy, ["category"]);

  const tail = queryHiddenResultPage(entries, { ...query, offset: 2 });
  assert.deepEqual(
    tail.hits.map((h) => h.id),
    ["tie-z"],
  );
  assert.equal(tail.nextOffset, undefined);
});

test("validates query, pagination, and requires text or filter", () => {
  const entries = [];
  assert.throws(() => queryHiddenResultPage(entries, null), TypeError);
  assert.throws(() => queryHiddenResultPage(entries, {}), TypeError);
  assert.throws(
    () => queryHiddenResultPage(entries, { text: "x", limit: 0 }),
    RangeError,
  );
  assert.throws(
    () => queryHiddenResultPage(entries, { text: "x", limit: 51 }),
    RangeError,
  );
  assert.throws(
    () => queryHiddenResultPage(entries, { text: "x", offset: -1 }),
    RangeError,
  );
});
