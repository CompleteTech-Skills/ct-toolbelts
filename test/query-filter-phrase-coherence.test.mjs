import assert from "node:assert/strict";
import test from "node:test";
import { startLocalQuery } from "../packages/core/src/local-query-pages.ts";

const marked = (value, origin = "stated") => ({ value, origin });

function entry({ id, tasks, useCases, description }) {
  return {
    id,
    name: id,
    version: "1.0.0",
    kind: marked("skill"),
    sources: marked(["synthetic"]),
    ...(description === undefined ? {} : { description }),
    ...(tasks === undefined ? {} : { tasks: marked(tasks) }),
    ...(useCases === undefined ? {} : { useCases: marked(useCases) }),
    private: false,
    mayBeSaved: true,
  };
}

const entries = [
  entry({
    id: "skill:split-tasks",
    tasks: [
      { verb: "audit", object: "alpha records" },
      { verb: "review", object: "beta reports" },
    ],
  }),
  entry({
    id: "skill:split-use-cases",
    useCases: ["prepare alpha records", "review beta reports"],
  }),
  entry({
    id: "skill:description-only",
    description: "Alpha and beta appear only in this description.",
  }),
  entry({
    id: "skill:whole-a",
    tasks: [{ verb: "compare", object: "alpha and beta records" }],
    useCases: ["compare alpha with beta"],
  }),
  entry({
    id: "skill:whole-b",
    tasks: [{ verb: "compare", object: "alpha and beta records" }],
    useCases: ["compare alpha with beta"],
  }),
];

function localIndex(items) {
  return { all: () => items };
}

function collectPages(session, limit) {
  const pages = [];
  let current = session.page({ limit });
  while (current !== undefined) {
    pages.push(current);
    current = session.nextPage(current);
  }
  return pages;
}

test("plain text stays broad while multiword filters stay within one phrase", () => {
  const query = "alpha beta";
  const broad = startLocalQuery(localIndex(entries), {
    text: query,
    limit: 2,
  });

  assert.equal(broad.result.total, 5);
  assert.deepEqual(
    collectPages(broad, 2).map((page) => page.hits.map((hit) => hit.id)),
    [
      ["skill:split-tasks", "skill:whole-a"],
      ["skill:whole-b", "skill:split-use-cases"],
      ["skill:description-only"],
    ],
  );

  const byTask = startLocalQuery(localIndex(entries), {
    text: query,
    filters: { task: query },
  });
  const taskPages = collectPages(byTask, 1);
  assert.equal(byTask.result.total, 2);
  assert.deepEqual(
    taskPages.map((page) => page.hits.map((hit) => hit.id)),
    [["skill:whole-a"], ["skill:whole-b"]],
  );
  assert.deepEqual(
    taskPages.map((page) => page.nextOffset),
    [1, undefined],
  );
  assert.equal(byTask.result.hidden.total, 3);
  assert.deepEqual(
    byTask.result.hidden.best.map(({ id, hiddenBy }) => [id, hiddenBy]),
    [
      ["skill:split-tasks", ["task"]],
      ["skill:split-use-cases", ["task"]],
      ["skill:description-only", ["task"]],
    ],
  );

  const byUseCase = startLocalQuery(localIndex(entries), {
    text: query,
    filters: { useCase: query },
  });
  assert.equal(byUseCase.result.total, 2);
  assert.deepEqual(
    collectPages(byUseCase, 1).map((page) => page.hits.map((hit) => hit.id)),
    [["skill:whole-a"], ["skill:whole-b"]],
  );
  assert.equal(byUseCase.result.hidden.total, 3);
  assert.deepEqual(
    byUseCase.result.hidden.best.map(({ id, hiddenBy }) => [id, hiddenBy]),
    [
      ["skill:split-tasks", ["useCase"]],
      ["skill:split-use-cases", ["useCase"]],
      ["skill:description-only", ["useCase"]],
    ],
  );

  const combined = startLocalQuery(localIndex(entries), {
    text: query,
    filters: { task: query, useCase: query },
    limit: 1,
  });
  assert.equal(combined.result.total, 2);
  assert.deepEqual(
    collectPages(combined, 1).map((page) => page.hits.map((hit) => hit.id)),
    [["skill:whole-a"], ["skill:whole-b"]],
  );
  assert.equal(combined.result.hidden.total, 3);
  assert.deepEqual(
    combined.result.hidden.best.map(({ id, hiddenBy }) => [id, hiddenBy]),
    [
      ["skill:split-tasks", ["task", "useCase"]],
      ["skill:split-use-cases", ["task", "useCase"]],
      ["skill:description-only", ["task", "useCase"]],
    ],
  );

  assert.deepEqual(byTask.details("skill:whole-a")?.tasks?.value, [
    { verb: "compare", object: "alpha and beta records" },
  ]);
  assert.deepEqual(byTask.details("skill:whole-a")?.useCases?.value, [
    "compare alpha with beta",
  ]);
  assert.deepEqual(byTask.details("skill:split-tasks")?.tasks?.value, [
    { verb: "audit", object: "alpha records" },
    { verb: "review", object: "beta reports" },
  ]);
  assert.deepEqual(
    byUseCase.details("skill:split-use-cases")?.useCases?.value,
    ["prepare alpha records", "review beta reports"],
  );
});

test("tied results and offsets are stable when insertion order changes", () => {
  const expected = ["skill:whole-a", "skill:whole-b"];
  for (const order of [entries, [...entries].reverse()]) {
    const session = startLocalQuery(localIndex(order), {
      text: "alpha beta",
      filters: { task: "alpha beta" },
      limit: 1,
    });
    const pages = collectPages(session, 1);
    assert.deepEqual(
      pages.flatMap((page) => page.hits.map((hit) => hit.id)),
      expected,
    );
    assert.deepEqual(
      pages.map((page) => page.nextOffset),
      [1, undefined],
    );
    assert.equal(pages[0].total, 2);
  }
});
