import assert from "node:assert/strict";
import test from "node:test";
import { startLocalQuery } from "../packages/core/src/local-query-pages.ts";
import { startQueryNarrowingHistory } from "../packages/core/src/query-narrowing-history.ts";

const stated = (value) => ({ value, origin: "stated" });

function skill(id, verb, category, tag, description) {
  return {
    id,
    name: "Atlas Report",
    kind: stated("skill"),
    tasks: stated([{ verb, object: "records" }]),
    category: stated(category),
    sourceTags: [tag],
    description,
    sources: stated(["synthetic"]),
    private: false,
    mayBeSaved: true,
  };
}

// Both words score highest in the shared name. Extra matches distinguish
// the explanations without changing rank, even across page boundaries.
const data = "data-and-analysis";
const files = "documents-and-files";
const snapshot = [
  skill("g", "store", data, "atlas", "Monthly report"),
  skill("c", "review", data, "report", "Atlas summary"),
  skill("f", "review", data, "report", "Final report"),
  skill("b", "store", data, "atlas", "Daily summary"),
  skill("e", "store", data, "report", "Annual summary"),
  skill("a", "review", files, "archive", "Atlas report"),
  skill("d", "review", files, "archive", "Draft report"),
];
const index = { all: () => structuredClone(snapshot) };

function checkPage(entry, query, history) {
  assert.ok(entry);
  const fresh = startLocalQuery(index, query);
  assert.deepEqual(entry.query, query);
  assert.equal(entry.offset, query.offset ?? 0);
  assert.deepEqual(entry.result, fresh.result);
  // Compare against the full ranking as well as the fresh page.
  assert.deepEqual(
    entry.result.hits.map(({ id, matched }) => ({ id, matched })),
    fresh.rankedEvidence().slice(entry.offset, entry.offset + query.limit),
  );
  const { hits, hidden } = fresh.result;
  for (const { id } of [...hits, ...hidden.best]) {
    const expected = fresh.details(id);
    assert.equal(expected.id, id);
    assert.deepEqual(entry.details(id), expected);
    if (history) assert.deepEqual(history.details(id), expected);
  }
  return entry;
}

// Walk the exact expected sequence in both directions, including both stops.
function checkHistory(history, queries) {
  assert.equal(history.size, queries.length);
  const entries = history.entries();
  assert.equal(entries.length, queries.length);
  entries.forEach((entry, i) => checkPage(entry, queries[i]));

  function checkPosition(i) {
    assert.equal(history.position, i);
    assert.equal(history.canGoBack, i > 0);
    assert.equal(history.canGoForward, i < queries.length - 1);
    checkPage(history.current, queries[i], history);
  }

  checkPosition(queries.length - 1);
  assert.equal(history.forward(), undefined);
  for (let i = queries.length - 2; i >= 0; i--) {
    checkPage(history.back(), queries[i]);
    checkPosition(i);
  }
  assert.equal(history.back(), undefined);
  checkPosition(0);
  for (let i = 1; i < queries.length; i++) {
    checkPage(history.forward(), queries[i]);
    checkPosition(i);
  }
  assert.equal(history.forward(), undefined);
  checkPosition(queries.length - 1);
}

test("branching and eviction keep tied results, explanations and details on their original pages", () => {
  const broad = { text: "atlas report", limit: 2 };
  const task = { ...broad, filters: { task: "review" } };
  const category = { ...broad, filters: { category: data } };
  const empty = { ...broad, filters: { category: "security" } };
  const history = startQueryNarrowingHistory(index, broad, { maxEntries: 4 });

  const second = { ...broad, offset: 2 };
  const third = { ...broad, offset: 4 };
  const last = { ...broad, offset: 6 };
  const firstPage = checkPage(history.current, broad);
  const broadPages = [
    firstPage,
    checkPage(history.nextPage(), second),
    checkPage(history.nextPage(), third),
    checkPage(history.nextPage(), last),
  ];
  assert.deepEqual(
    broadPages.flatMap(({ result }) => result.hits.map(({ id }) => id)),
    ["a", "b", "c", "d", "e", "f", "g"],
  );
  assert.equal(history.nextPage(), undefined);
  checkHistory(history, [broad, second, third, last]);

  const taskSecond = { ...task, offset: 2 };
  const taskPage = checkPage(history.query(task), task);
  checkHistory(history, [second, third, last, task]);
  const taskNext = checkPage(history.nextPage(), taskSecond);
  checkHistory(history, [third, last, task, taskSecond]);

  // Replace both task pages while the history is full.
  checkPage(history.back(), task);
  checkPage(history.back(), last);
  const categoryPage = checkPage(history.query(category), category);
  checkHistory(history, [third, last, category]);

  // The same hit has a different predecessor and filter explanation on each branch.
  for (const [page, field, word, previous] of [
    [taskPage, "task", "review", "a"],
    [categoryPage, "category", data, "b"],
  ]) {
    const hit = page.result.hits[1];
    assert.equal(hit.id, "c");
    assert.ok(hit.matched.some((m) => m.field === field && m.word === word));
    const neighbor = page.detailNeighbors.move("c", "previous");
    assert.equal(neighbor.ref, previous);
    assert.deepEqual(neighbor.details, page.details(previous));
    assert.deepEqual(neighbor.matched, page.result.hits[0].matched);
  }

  const categorySecond = { ...category, offset: 2 };
  const categoryLast = { ...category, offset: 4 };
  checkPage(history.nextPage(), categorySecond);
  const categoryEnd = checkPage(history.nextPage(), categoryLast);
  checkHistory(history, [last, category, categorySecond, categoryLast]);

  checkPage(history.back(), categorySecond);
  const noHits = checkPage(history.query(empty), empty);
  assert.deepEqual(noHits.result.hits, []);
  assert.equal(noHits.result.hidden.total, snapshot.length);
  assert.equal(history.nextPage(), undefined);
  checkHistory(history, [last, category, categorySecond, empty]);

  const restored = checkPage(history.query(broad), broad);
  assert.deepEqual(restored.result, firstPage.result);
  checkHistory(history, [category, categorySecond, empty, broad]);
  checkPage(history.nextPage(), second);
  checkHistory(history, [categorySecond, empty, broad, second]);

  // Previously returned views outlive both eviction and branch replacement.
  checkPage(firstPage, broad);
  checkPage(taskPage, task);
  checkPage(taskNext, taskSecond);
  checkPage(categoryPage, category);
  checkPage(categoryEnd, categoryLast);
});
