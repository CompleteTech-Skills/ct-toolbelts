import assert from "node:assert/strict";
import test from "node:test";
import { searchIndex } from "../packages/core/src/index-search.ts";
import { queryHiddenToVisibleRank } from "../packages/core/src/query-hidden-to-visible-rank.ts";

const marked = (value, origin = "stated") => ({ value, origin });

function makeEntry(id, overrides = {}) {
  return {
    id,
    name: overrides.name ?? "Release checklist",
    kind: overrides.kind ?? marked("skill"),
    sources: overrides.sources ?? marked(["https://example.test/item"]),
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
  };
}

test("explains rank and page when a wrongly inferred category hides a match", () => {
  const entries = [
    makeEntry("alpha-belt", {
      name: "Release checklist",
      kind: marked("belt"),
      category: marked("testing-and-quality", "stated"),
    }),
    makeEntry("inferred-target", {
      name: "Release checklist",
      kind: marked("belt"),
      category: marked("documents-and-files", "worked-out"),
    }),
  ];
  const query = {
    text: "release checklist",
    filters: { category: "testing-and-quality" },
    limit: 5,
    offset: 0,
  };
  const originalSnapshot = searchIndex(entries, query);

  const result = queryHiddenToVisibleRank(
    entries,
    query,
    "inferred-target",
    "category",
  );

  assert.equal(result.status, "visible");
  assert.equal(result.id, "inferred-target");
  assert.equal(result.relaxedFilter, "category");
  assert.equal(result.index, 1);
  assert.equal(result.rank, 2);
  assert.equal(result.total, 2);
  assert.equal(result.page, 1);
  assert.equal(result.pageOffset, 0);
  assert.equal(result.pageSize, 5);
  assert.equal(result.positionOnPage, 2);
  assert.equal(result.itemsOnPage, 2);
  assert.equal(result.totalPages, 1);
  assert.equal(result.line.includes("(worked out)"), true);
  assert.deepEqual(result.originalPage, originalSnapshot);

  const relaxedPage = searchIndex(entries, {
    text: query.text,
    limit: result.pageSize,
    offset: result.pageOffset,
  });
  assert.equal(relaxedPage.hits[result.positionOnPage - 1].id, result.id);
});

test("preserves normal search tie-breaking order for tied names", () => {
  const entries = [
    makeEntry("item-c", {
      name: "Release checklist",
      category: marked("testing-and-quality"),
    }),
    makeEntry("item-a", {
      name: "Release checklist",
      category: marked("testing-and-quality"),
    }),
    makeEntry("item-b", {
      name: "Release checklist",
      category: marked("documents-and-files", "worked-out"),
    }),
  ];
  const query = {
    text: "release checklist",
    filters: { category: "testing-and-quality" },
  };

  const result = queryHiddenToVisibleRank(entries, query, "item-b", "category");

  assert.equal(result.status, "visible");
  assert.equal(result.rank, 2);
  assert.equal(result.index, 1);
  assert.equal(result.page, 1);
  assert.equal(result.positionOnPage, 2);

  const relaxed = searchIndex(entries, { text: query.text, limit: 5 });
  assert.deepEqual(
    relaxed.hits.map((hit) => hit.id),
    ["item-a", "item-b", "item-c"],
  );
  assert.equal(relaxed.hits[result.positionOnPage - 1].id, "item-b");
});

test("places a hidden match beyond the first five on the correct page and preserves original page", () => {
  const visibleEntries = Array.from({ length: 6 }, (_, i) =>
    makeEntry(`vis-${String(i).padStart(2, "0")}`, {
      name: "Release checklist",
      category: marked("testing-and-quality"),
    }),
  );
  const target = makeEntry("vis-99-hidden", {
    name: "Release",
    category: marked("documents-and-files", "worked-out"),
  });
  const entries = [...visibleEntries, target];
  const query = {
    text: "release checklist",
    filters: { category: "testing-and-quality" },
    offset: 0,
  };
  const expectedOriginal = searchIndex(entries, query);

  const result = queryHiddenToVisibleRank(
    entries,
    query,
    "vis-99-hidden",
    "category",
  );

  assert.equal(expectedOriginal.hits.length, 5);
  assert.equal(expectedOriginal.total, 6);
  assert.equal(expectedOriginal.nextOffset, 5);

  assert.equal(result.status, "visible");
  assert.equal(result.index, 6);
  assert.equal(result.rank, 7);
  assert.equal(result.total, 7);
  assert.equal(result.page, 2);
  assert.equal(result.pageOffset, 5);
  assert.equal(result.pageSize, 5);
  assert.equal(result.positionOnPage, 2);
  assert.equal(result.itemsOnPage, 2);
  assert.equal(result.totalPages, 2);
  assert.deepEqual(result.originalPage, expectedOriginal);

  const pageTwo = searchIndex(entries, {
    text: query.text,
    limit: result.pageSize,
    offset: result.pageOffset,
  });
  assert.equal(pageTwo.hits.length, 2);
  assert.equal(pageTwo.hits[result.positionOnPage - 1].id, "vis-99-hidden");
});

test("names remaining constraints when multiple filters hide the match", () => {
  const target = makeEntry("multi-hidden", {
    name: "Release checklist",
    kind: marked("skill"),
    category: marked("documents-and-files", "worked-out"),
    tasks: marked([{ verb: "review", object: "release checklist" }]),
    useCases: marked(["prepare a release checklist"]),
  });
  const decoy = makeEntry("visible-decoy", {
    name: "Release checklist",
    kind: marked("belt"),
    category: marked("testing-and-quality"),
    tasks: marked([{ verb: "publish", object: "package" }]),
    useCases: marked(["audit dependency"]),
  });
  const entries = [decoy, target];
  const query = {
    text: "release checklist",
    filters: {
      kind: "belt",
      category: "testing-and-quality",
      task: "publish package",
      useCase: "audit dependency",
    },
  };

  const result = queryHiddenToVisibleRank(
    entries,
    query,
    "multi-hidden",
    "category",
  );

  assert.equal(result.status, "still-hidden");
  assert.equal(result.id, "multi-hidden");
  assert.equal(result.relaxedFilter, "category");
  assert.deepEqual(result.remainingHiddenBy, ["kind", "task", "useCase"]);
  assert.deepEqual(result.originalPage, searchIndex(entries, query));
});

test("reports a final partial page accurately when relaxing reveals the match on the last page", () => {
  const entries = [
    ...Array.from({ length: 6 }, (_, i) =>
      makeEntry(`a-${i}`, {
        name: "Release checklist",
        category: marked("testing-and-quality"),
      }),
    ),
    makeEntry("z-last", {
      name: "Release",
      category: marked("other"),
    }),
  ];
  const query = {
    text: "release checklist",
    filters: { category: "testing-and-quality" },
    limit: 3,
    offset: 0,
  };

  const result = queryHiddenToVisibleRank(entries, query, "z-last", "category");

  assert.equal(result.status, "visible");
  assert.equal(result.rank, 7);
  assert.equal(result.total, 7);
  assert.equal(result.page, 3);
  assert.equal(result.pageOffset, 6);
  assert.equal(result.pageSize, 3);
  assert.equal(result.positionOnPage, 1);
  assert.equal(result.itemsOnPage, 1);
  assert.equal(result.totalPages, 3);

  const lastPage = searchIndex(entries, {
    text: query.text,
    limit: result.pageSize,
    offset: result.pageOffset,
  });
  assert.equal(lastPage.hits.length, 1);
  assert.equal(lastPage.nextOffset, undefined);
  assert.equal(lastPage.hits[0].id, "z-last");
});

test("reports when the identity no longer matches, is missing, is already visible, or query has no text", () => {
  const entries = [
    makeEntry("visible-item", {
      name: "Release checklist",
      category: marked("testing-and-quality"),
    }),
    makeEntry("unrelated-item", {
      name: "Database backup",
      category: marked("other"),
    }),
  ];
  const query = {
    text: "release checklist",
    filters: { category: "testing-and-quality" },
  };

  const missing = queryHiddenToVisibleRank(
    entries,
    query,
    "gone-id",
    "category",
  );
  assert.equal(missing.status, "no-match");
  assert.equal(missing.reason, "missing-id");
  assert.deepEqual(missing.originalPage, searchIndex(entries, query));

  const nonMatch = queryHiddenToVisibleRank(
    entries,
    query,
    "unrelated-item",
    "category",
  );
  assert.equal(nonMatch.status, "no-match");
  assert.equal(nonMatch.reason, "not-hidden-match");

  const alreadyVisible = queryHiddenToVisibleRank(
    entries,
    query,
    "visible-item",
    "category",
  );
  assert.equal(alreadyVisible.status, "no-match");
  assert.equal(alreadyVisible.reason, "already-visible");

  const filterOnlyQuery = { filters: { category: "testing-and-quality" } };
  const noText = queryHiddenToVisibleRank(
    entries,
    filterOnlyQuery,
    "unrelated-item",
    "category",
  );
  assert.equal(noText.status, "no-match");
  assert.equal(noText.reason, "no-effective-text");
});

test("does not expose private entry fields and does not mutate inputs", () => {
  const target = makeEntry("private-match", {
    name: "Release checklist",
    category: marked("documents-and-files", "worked-out"),
    private: true,
    mayBeSaved: false,
    sources: marked(["https://internal.example.test/secret-path"]),
  });
  const entries = [target];
  const query = {
    text: "release checklist",
    filters: { category: "testing-and-quality" },
    limit: 5,
    offset: 0,
  };
  const beforeEntries = structuredClone(entries);
  const beforeQuery = structuredClone(query);

  const result = queryHiddenToVisibleRank(
    entries,
    query,
    "private-match",
    "category",
  );

  assert.equal(result.status, "visible");
  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes("secret-path"), false);
  assert.equal(serialized.includes('"private"'), false);
  assert.equal(serialized.includes("mayBeSaved"), false);
  assert.deepEqual(entries, beforeEntries);
  assert.deepEqual(query, beforeQuery);
});

test("finds exact position across more than 50 relaxed matches", () => {
  const entries = [
    ...Array.from({ length: 55 }, (_, i) =>
      makeEntry(`m-${String(i).padStart(2, "0")}`, {
        name: "Release checklist",
        category: marked("testing-and-quality"),
      }),
    ),
    makeEntry("m-99-hidden", {
      name: "Release",
      category: marked("other"),
    }),
  ];
  const query = {
    text: "release checklist",
    filters: { category: "testing-and-quality" },
    limit: 5,
    offset: 0,
  };

  const result = queryHiddenToVisibleRank(
    entries,
    query,
    "m-99-hidden",
    "category",
  );

  assert.equal(result.status, "visible");
  assert.equal(result.index, 55);
  assert.equal(result.rank, 56);
  assert.equal(result.total, 56);
  assert.equal(result.page, 12);
  assert.equal(result.pageOffset, 55);
  assert.equal(result.positionOnPage, 1);
  assert.equal(result.itemsOnPage, 1);
  assert.equal(result.totalPages, 12);
});

test("validates filter name and id type", () => {
  const entries = [makeEntry("a")];
  const query = { text: "release", filters: { kind: "skill" } };

  assert.throws(
    () => queryHiddenToVisibleRank(entries, query, "a", "bogus"),
    TypeError,
  );
  assert.throws(
    () => queryHiddenToVisibleRank(entries, query, 123, "kind"),
    TypeError,
  );
});
