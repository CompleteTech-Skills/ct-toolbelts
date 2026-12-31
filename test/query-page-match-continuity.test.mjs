import assert from "node:assert/strict";
import test from "node:test";
import { compareQueryPageMatchContinuity } from "../packages/core/src/query-page-match-continuity.ts";
import { searchIndex } from "../packages/core/src/index-search.ts";

const marked = (value, origin = "stated") => ({ value, origin });
const snapshot = {};

function page({
  offset,
  hits,
  entries,
  query = { text: "draft security" },
  indexSnapshot = snapshot,
}) {
  return { query, snapshot: indexSnapshot, offset, hits, entries };
}

function hit(id, ...matchedFields) {
  return {
    id,
    line: id,
    matched: matchedFields.map((field) => ({
      field,
      word:
        field === "task" ? "draft" : field === "category" ? "security" : field,
    })),
  };
}

function entry(id, { tasks, category, name = id } = {}) {
  return {
    id,
    name,
    kind: marked("skill"),
    sources: marked(["local"]),
    private: false,
    mayBeSaved: true,
    ...(tasks === undefined ? {} : { tasks }),
    ...(category === undefined ? {} : { category }),
  };
}

test("separates new and repeated task and category values across consecutive pages, preserving origins", () => {
  const previous = page({
    offset: 0,
    hits: [hit("a", "task", "category")],
    entries: [
      entry("a", {
        tasks: marked([{ verb: "draft", object: "reports" }], "stated"),
        category: marked("security", "worked-out"),
      }),
    ],
  });
  const current = page({
    offset: 1,
    hits: [hit("b", "task", "category")],
    entries: [
      entry("b", {
        tasks: marked(
          [
            { verb: "draft", object: "reports" },
            { verb: "edit", object: "articles" },
          ],
          "worked-out",
        ),
        category: marked("security", "stated"),
      }),
    ],
  });

  assert.deepEqual(compareQueryPageMatchContinuity(previous, current), {
    tasks: {
      new: [],
      repeated: [
        {
          id: "b",
          value: { verb: "draft", object: "reports" },
          origin: "worked-out",
        },
      ],
    },
    categories: {
      new: [],
      repeated: [{ id: "b", value: "security", origin: "stated" }],
    },
  });
});

test("retains only task values that individually match the hit evidence", () => {
  const currentEntry = entry("b", {
    tasks: marked([
      { verb: "draft", object: "reports" },
      { verb: "rotate", object: "keys" },
    ]),
  });
  const search = searchIndex([currentEntry], { text: "draft" });
  const previous = page({
    offset: 0,
    hits: [],
    entries: [],
    query: { text: "draft" },
  });
  const current = page({
    offset: 0,
    hits: search.hits,
    entries: [currentEntry],
    query: { text: "draft" },
  });
  assert.deepEqual(
    compareQueryPageMatchContinuity(previous, current).tasks.new,
    [
      {
        id: "b",
        value: { verb: "draft", object: "reports" },
        origin: "stated",
      },
    ],
  );
});

test("task filters exclude sibling task values that do not satisfy the full filter", () => {
  const query = { filters: { task: "draft reports" }, limit: 1 };
  const entries = [
    entry("a1", {
      tasks: marked([{ verb: "draft", object: "reports" }]),
    }),
    entry("b1", {
      tasks: marked([
        { verb: "draft", object: "lists" },
        { verb: "draft", object: "reports" },
      ]),
    }),
  ];
  const firstSearch = searchIndex(entries, { ...query, offset: 0 });
  const secondSearch = searchIndex(entries, { ...query, offset: 1 });
  const firstEntries = firstSearch.hits.map((match) =>
    entries.find((item) => item.id === match.id),
  );
  const secondEntries = secondSearch.hits.map((match) =>
    entries.find((item) => item.id === match.id),
  );
  const previous = page({
    offset: 0,
    hits: firstSearch.hits,
    entries: firstEntries,
    query,
  });
  const current = page({
    offset: 1,
    hits: secondSearch.hits,
    entries: secondEntries,
    query,
  });

  assert.deepEqual(
    compareQueryPageMatchContinuity(previous, current).tasks.new,
    [],
  );
  assert.deepEqual(
    compareQueryPageMatchContinuity(previous, current).tasks.repeated,
    [
      {
        id: "b1",
        value: { verb: "draft", object: "reports" },
        origin: "stated",
      },
    ],
  );
});

test("does not report a stored category when only a source category matched", () => {
  const currentEntry = {
    ...entry("b", { category: marked("security") }),
    sourceCategories: ["testing"],
  };
  const search = searchIndex([currentEntry], { text: "testing" });
  const previous = page({
    offset: 0,
    hits: [],
    entries: [],
    query: { text: "testing" },
  });
  const current = page({
    offset: 0,
    hits: search.hits,
    entries: [currentEntry],
    query: { text: "testing" },
  });
  assert.deepEqual(
    compareQueryPageMatchContinuity(previous, current).categories,
    {
      new: [],
      repeated: [],
    },
  );
});

test("ignores task and category details when the page hit matched only the name", () => {
  const previous = page({
    offset: 0,
    hits: [hit("a", "name")],
    entries: [
      entry("a", {
        tasks: marked([{ verb: "draft", object: "reports" }]),
        category: marked("writing-and-content"),
      }),
    ],
  });
  const current = page({
    offset: 1,
    hits: [hit("b", "name")],
    entries: [
      entry("b", {
        tasks: marked([{ verb: "edit", object: "articles" }]),
        category: marked("design-and-media"),
      }),
    ],
  });
  assert.deepEqual(compareQueryPageMatchContinuity(previous, current), {
    tasks: { new: [], repeated: [] },
    categories: { new: [], repeated: [] },
  });
});

test("returns empty buckets for an empty final page", () => {
  const previous = page({
    offset: 0,
    hits: [hit("a", "task")],
    entries: [
      entry("a", { tasks: marked([{ verb: "draft", object: "reports" }]) }),
    ],
  });
  const current = page({ offset: 1, hits: [], entries: [] });
  assert.deepEqual(compareQueryPageMatchContinuity(previous, current), {
    tasks: { new: [], repeated: [] },
    categories: { new: [], repeated: [] },
  });
});

test("declines unrelated queries, snapshots, and non-consecutive pages", () => {
  const first = page({
    offset: 0,
    hits: [hit("a", "task")],
    entries: [
      entry("a", { tasks: marked([{ verb: "draft", object: "reports" }]) }),
    ],
  });
  const next = page({ offset: 1, hits: [], entries: [] });
  assert.throws(
    () =>
      compareQueryPageMatchContinuity(first, {
        ...next,
        query: { text: "other" },
      }),
    /same query/,
  );
  assert.throws(
    () => compareQueryPageMatchContinuity(first, { ...next, snapshot: {} }),
    /same index snapshot/,
  );
  assert.throws(
    () => compareQueryPageMatchContinuity(first, { ...next, offset: 2 }),
    /consecutive/,
  );
});
