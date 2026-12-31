import assert from "node:assert/strict";
import test from "node:test";
import { compareQueryPageMatchContinuity } from "../packages/core/src/query-page-match-continuity.ts";

const marked = (value, origin = "stated") => ({ value, origin });
const snapshot = {};

function page({
  offset,
  hits,
  entries,
  query = { text: "draft tasks" },
  indexSnapshot = snapshot,
}) {
  return { query, snapshot: indexSnapshot, offset, hits, entries };
}

function hit(id, ...matchedFields) {
  return {
    id,
    line: id,
    matched: matchedFields.map((field) => ({ field, word: field })),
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
        category: marked("writing-and-content", "worked-out"),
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
        category: marked("writing-and-content", "stated"),
      }),
    ],
  });

  assert.deepEqual(compareQueryPageMatchContinuity(previous, current), {
    tasks: {
      new: [
        {
          id: "b",
          value: { verb: "edit", object: "articles" },
          origin: "worked-out",
        },
      ],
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
      repeated: [{ id: "b", value: "writing-and-content", origin: "stated" }],
    },
  });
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
