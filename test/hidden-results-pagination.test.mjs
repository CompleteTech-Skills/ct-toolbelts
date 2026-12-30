import assert from "node:assert/strict";
import test from "node:test";
import { searchIndex } from "../packages/core/src/index-search.ts";

const marked = (value, origin = "stated") => ({ value, origin });

function entry(
  id,
  { kind = "skill", category, task, useCase, rankByName = false } = {},
) {
  return {
    id,
    name: `${rankByName ? "Needle cobalt" : "Needle"} ${id}`,
    description: "cobalt",
    kind: marked(kind),
    ...(category ? { category: marked(category) } : {}),
    ...(task ? { tasks: marked([{ verb: "scan", object: task }]) } : {}),
    ...(useCase ? { useCases: marked([useCase]) } : {}),
    sources: marked(["https://example.test"]),
    private: false,
    mayBeSaved: true,
  };
}

test("hidden summary covers the full ranked search across visible pages", () => {
  const entries = [
    ...Array.from({ length: 5 }, (_, index) =>
      entry(`visible-${String(index + 1).padStart(2, "0")}`, {
        category: "security",
        task: "needle",
        useCase: "needle",
        rankByName: true,
      }),
    ),
    entry("hidden-01", {
      category: "documents-and-files",
      task: "other",
      rankByName: true,
    }),
    entry("hidden-02", {
      category: "documents-and-files",
      task: "other",
      rankByName: true,
    }),
    entry("hidden-03", { category: "documents-and-files", task: "needle" }),
    entry("hidden-04", { category: "documents-and-files", task: "needle" }),
    entry("hidden-05", { kind: "tool", category: "security", task: "needle" }),
    entry("hidden-06", { category: "security", task: "other" }),
    entry("hidden-07", { category: "documents-and-files", task: "other" }),
    entry("hidden-08", {
      kind: "tool",
      category: "documents-and-files",
      task: "other",
    }),
  ];
  const filters = { kind: "skill", category: "security", task: "scan needle" };
  const first = searchIndex(entries, {
    text: "needle cobalt",
    filters,
    limit: 2,
  });

  assert.equal(first.total, 5);
  assert.equal(first.hidden.total, 8);
  assert.deepEqual(
    first.hidden.best.map(({ id, hiddenBy }) => ({ id, hiddenBy })),
    [
      { id: "hidden-01", hiddenBy: ["category", "task"] },
      { id: "hidden-02", hiddenBy: ["category", "task"] },
      { id: "hidden-03", hiddenBy: ["category"] },
    ],
  );

  const pages = [first];
  while (pages.at(-1).nextOffset !== undefined) {
    pages.push(
      searchIndex(entries, {
        text: "needle cobalt",
        filters,
        limit: 2,
        offset: pages.at(-1).nextOffset,
      }),
    );
  }
  const visibleIds = pages.flatMap((page) => page.hits.map((hit) => hit.id));
  assert.deepEqual(visibleIds, [
    "visible-01",
    "visible-02",
    "visible-03",
    "visible-04",
    "visible-05",
  ]);
  assert.equal(new Set(visibleIds).size, 5);
  for (const page of pages) assert.deepEqual(page.hidden, first.hidden);

  const beyondLast = searchIndex(entries, {
    text: "needle cobalt",
    filters,
    limit: 2,
    offset: first.total,
  });
  assert.deepEqual(beyondLast.hits, []);
  assert.equal(beyondLast.nextOffset, undefined);
  assert.deepEqual(beyondLast.hidden, first.hidden);

  const withoutCategory = searchIndex(entries, {
    text: "needle cobalt",
    filters: { kind: "skill", task: "scan needle" },
    limit: 2,
  });
  assert.equal(withoutCategory.total, 7);
  assert.equal(withoutCategory.hidden.total, 6);
  assert.deepEqual(
    withoutCategory.hidden.best.map(({ id, hiddenBy }) => ({ id, hiddenBy })),
    [
      { id: "hidden-01", hiddenBy: ["task"] },
      { id: "hidden-02", hiddenBy: ["task"] },
      { id: "hidden-05", hiddenBy: ["kind"] },
    ],
  );
});
