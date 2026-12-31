import assert from "node:assert/strict";
import test from "node:test";
import { openLocalIndex } from "../packages/core/src/local-index.ts";
import { startQueryNarrowingHistory } from "../packages/core/src/query-narrowing-history.ts";

const marked = (value, origin = "stated") => ({ value, origin });

function memoryFile(initial) {
  let text = initial;
  return {
    async read() {
      return text;
    },
    async replace(next) {
      text = next;
    },
  };
}

function makeEntry(overrides) {
  return {
    id: overrides.id,
    name: overrides.name,
    kind: overrides.kind ?? marked("skill"),
    sources: overrides.sources ?? marked(["https://example.test"]),
    private: overrides.private ?? false,
    mayBeSaved: overrides.mayBeSaved ?? true,
    ...(overrides.description === undefined
      ? {}
      : { description: overrides.description }),
    ...(overrides.version === undefined ? {} : { version: overrides.version }),
    ...(overrides.category === undefined
      ? {}
      : { category: overrides.category }),
    ...(overrides.tasks === undefined ? {} : { tasks: overrides.tasks }),
    ...(overrides.useCases === undefined
      ? {}
      : { useCases: overrides.useCases }),
    ...(overrides.sourceTags === undefined
      ? {}
      : { sourceTags: overrides.sourceTags }),
    ...(overrides.sourceCategories === undefined
      ? {}
      : { sourceCategories: overrides.sourceCategories }),
  };
}

test("validates arguments and refuses invalid transitions without side effects", async () => {
  const index = await openLocalIndex(memoryFile());
  await index.add("saved", [
    makeEntry({
      id: "belt:1",
      name: "PDF Helper",
      kind: marked("belt"),
      description: "Extract PDF text.",
    }),
  ]);

  assert.throws(
    () => startQueryNarrowingHistory(null, { text: "pdf" }),
    TypeError,
  );
  assert.throws(
    () => startQueryNarrowingHistory(index, { text: "   " }),
    TypeError,
  );
  assert.throws(
    () => startQueryNarrowingHistory(index, { text: "pdf" }, null),
    TypeError,
  );
  assert.throws(
    () => startQueryNarrowingHistory(index, { text: "pdf" }, { maxEntries: 0 }),
    RangeError,
  );
  assert.throws(
    () =>
      startQueryNarrowingHistory(index, { text: "pdf" }, { maxEntries: 1.5 }),
    RangeError,
  );

  const history = startQueryNarrowingHistory(index, { text: "pdf", limit: 1 });
  assert.equal(history.canGoBack, false);
  assert.equal(history.canGoForward, false);
  assert.equal(history.back(), undefined);
  assert.equal(history.forward(), undefined);
  assert.equal(history.discardForward(), 0);

  // Invalid query after visiting a second entry must not mutate cursor or forward stack.
  const narrowed = history.query({ text: "pdf", filters: { kind: "tool" } });
  assert.equal(narrowed.result.total, 0);
  history.back();
  assert.equal(history.position, 0);
  assert.equal(history.canGoForward, true);
  assert.throws(() => history.query({ filters: {} }), TypeError);
  assert.throws(() => history.page({ offset: -1 }), RangeError);
  assert.throws(() => history.page({ limit: 0 }), RangeError);
  assert.equal(history.position, 0);
  assert.equal(history.size, 2);
  assert.equal(history.canGoForward, true);
});

test("preserves equal-name order, page offsets, match reasons, hidden counts, and details across narrowing and index refresh", async () => {
  const index = await openLocalIndex(memoryFile());
  await index.add("saved", [
    makeEntry({
      id: "belt:gamma",
      name: "PDF Helper",
      kind: marked("belt"),
      description: "Convert PDF files into markdown reports.",
      sourceTags: ["pdf", "documents"],
    }),
    makeEntry({
      id: "belt:alpha",
      name: "PDF Helper",
      kind: marked("belt"),
      description: "Convert PDF files into markdown reports.",
      sourceTags: ["pdf", "documents"],
    }),
    makeEntry({
      id: "belt:beta",
      name: "PDF Helper",
      kind: marked("belt"),
      description: "Convert PDF files into markdown reports.",
      sourceTags: ["pdf", "documents"],
    }),
    makeEntry({
      id: "tool:sec",
      name: "Security Check",
      kind: marked("tool"),
      category: marked("security", "stated"),
      description: "Audit packages for vulnerabilities.",
    }),
  ]);

  const history = startQueryNarrowingHistory(index, {
    text: "pdf convert",
    limit: 2,
  });

  // Page 1: equal names ordered deterministically by ID.
  const page1 = history.current;
  assert.equal(page1.offset, 0);
  assert.equal(page1.result.total, 3);
  assert.equal(page1.result.nextOffset, 2);
  assert.deepEqual(
    page1.result.hits.map((hit) => hit.id),
    ["belt:alpha", "belt:beta"],
  );
  assert.ok(
    page1.result.hits[0].matched.some(
      (match) => match.field === "name" && match.word === "pdf",
    ),
  );
  assert.equal(page1.result.hidden.total, 0);

  // Page 2 from the same snapshot.
  const page2 = history.nextPage();
  assert.ok(page2);
  assert.equal(page2.offset, 2);
  assert.equal(page2.result.total, 3);
  assert.equal(page2.result.nextOffset, undefined);
  assert.deepEqual(
    page2.result.hits.map((hit) => hit.id),
    ["belt:gamma"],
  );
  assert.equal(history.nextPage(), undefined);

  // Narrow with a category that hides every word match.
  const narrowed = history.query({
    text: "pdf convert",
    filters: { category: "security" },
    limit: 2,
  });
  assert.equal(narrowed.offset, 0);
  assert.equal(narrowed.result.total, 0);
  assert.deepEqual(narrowed.result.hits, []);
  assert.equal(narrowed.result.hidden.total, 3);
  assert.deepEqual(narrowed.result.hidden.best[0].hiddenBy, ["category"]);

  // Refresh the underlying index while history holds earlier snapshots.
  await index.refresh("saved", [
    makeEntry({
      id: "belt:fresh",
      name: "PDF Helper Fresh",
      kind: marked("belt"),
      description: "Convert PDF files with fresh indexing.",
      sourceTags: ["pdf", "documents"],
    }),
  ]);

  // Going back to page 2 preserves its original ordering, match reasons, and details.
  const backToPage2 = history.back();
  assert.ok(backToPage2);
  assert.equal(backToPage2.offset, 2);
  assert.deepEqual(
    backToPage2.result.hits.map((hit) => hit.id),
    ["belt:gamma"],
  );
  assert.equal(history.details("belt:gamma")?.name, "PDF Helper");
  assert.equal(history.details("belt:fresh"), undefined);
  assert.deepEqual(
    backToPage2.result.hits[0].matched,
    page2.result.hits[0].matched,
  );

  // Going back to page 1 preserves its original ordering, match reasons, and details.
  const backToPage1 = history.back();
  assert.ok(backToPage1);
  assert.equal(backToPage1.offset, 0);
  assert.deepEqual(
    backToPage1.result.hits.map((hit) => hit.id),
    ["belt:alpha", "belt:beta"],
  );
  assert.equal(history.details("belt:alpha")?.name, "PDF Helper");
  assert.equal(history.details("belt:fresh"), undefined);
  assert.deepEqual(
    backToPage1.result.hits[0].matched,
    page1.result.hits[0].matched,
  );
  assert.equal(history.back(), undefined);

  // Forward still reaches the narrowed snapshot with its hidden count.
  const forwardToPage2 = history.forward();
  assert.deepEqual(
    forwardToPage2?.result.hits.map((hit) => hit.id),
    ["belt:gamma"],
  );
  const forwardToNarrowed = history.forward();
  assert.equal(forwardToNarrowed?.result.hidden.total, 3);
  assert.equal(forwardToNarrowed?.details("belt:alpha")?.id, "belt:alpha");
  assert.equal(forwardToNarrowed?.details("belt:fresh"), undefined);

  // Details held on an earlier snapshot stay tied to that page.
  assert.equal(page1.details("belt:alpha")?.id, "belt:alpha");
  assert.equal(page1.details("belt:fresh"), undefined);

  // A new query after index refresh sees the fresh entries.
  const fresh = history.query({ text: "pdf convert", limit: 2 });
  assert.equal(fresh.result.total, 1);
  assert.deepEqual(
    fresh.result.hits.map((hit) => hit.id),
    ["belt:fresh"],
  );
  assert.equal(history.details("belt:fresh")?.name, "PDF Helper Fresh");
  assert.equal(history.details("belt:alpha"), undefined);

  // Returning to earlier snapshots still keeps their original details intact.
  assert.equal(page1.details("belt:alpha")?.name, "PDF Helper");
  assert.equal(page2.details("belt:gamma")?.name, "PDF Helper");
});

test("discards forward history explicitly or when changing query after returning", async () => {
  const index = await openLocalIndex(memoryFile());
  await index.add("saved", [
    makeEntry({
      id: "belt:1",
      name: "PDF Tool One",
      kind: marked("belt"),
      description: "Convert PDF files.",
    }),
    makeEntry({
      id: "belt:2",
      name: "PDF Tool Two",
      kind: marked("belt"),
      description: "Extract PDF text.",
    }),
    makeEntry({
      id: "skill:3",
      name: "PDF Skill Three",
      kind: marked("skill"),
      description: "Summarize PDF documents.",
    }),
  ]);

  const history = startQueryNarrowingHistory(index, { text: "pdf", limit: 1 });
  history.nextPage();
  history.query({ text: "pdf", filters: { kind: "belt" }, limit: 2 });

  assert.equal(history.size, 3);
  assert.equal(history.position, 2);

  // Go back to entry 0 and discard forward history explicitly.
  history.back();
  history.back();
  assert.equal(history.position, 0);
  assert.equal(history.canGoForward, true);

  assert.equal(history.discardForward(), 2);
  assert.equal(history.size, 1);
  assert.equal(history.canGoForward, false);
  assert.equal(history.forward(), undefined);

  // Rebuild forward history, go back to page 1, then run a new query to replace it.
  history.nextPage();
  history.query({ text: "pdf", filters: { kind: "skill" }, limit: 2 });
  assert.equal(history.size, 3);

  history.back();
  history.back();
  assert.equal(history.position, 0);
  assert.equal(history.canGoForward, true);

  const branch = history.query({ text: "extract", limit: 2 });
  assert.deepEqual(
    branch.result.hits.map((hit) => hit.id),
    ["belt:2"],
  );
  assert.equal(history.size, 2);
  assert.equal(history.position, 1);
  assert.equal(history.canGoForward, false);
  assert.equal(history.forward(), undefined);
  assert.deepEqual(
    history.entries().map((entry) => entry.query.text),
    ["pdf", "extract"],
  );
});

test("uses the current snapshot cursor for nextPage after back and resists caller mutations", async () => {
  const index = await openLocalIndex(memoryFile());
  await index.add("saved", [
    makeEntry({ id: "item:1", name: "Alpha 1" }),
    makeEntry({ id: "item:2", name: "Alpha 2" }),
    makeEntry({ id: "item:3", name: "Alpha 3" }),
  ]);

  const initialQuery = { text: "alpha", limit: 1 };
  const history = startQueryNarrowingHistory(index, initialQuery);

  // Mutating the original query object must not affect history.
  initialQuery.text = "changed";
  initialQuery.limit = 5;

  const p1 = history.current;
  p1.result.hits[0].id = "mutated";
  p1.query.text = "mutated";

  assert.equal(history.current.result.hits[0].id, "item:1");
  assert.equal(history.current.query.text, "alpha");

  const p2 = history.nextPage();
  assert.equal(p2?.result.hits[0].id, "item:2");
  const p3 = history.nextPage();
  assert.equal(p3?.result.hits[0].id, "item:3");

  // Back to page 1, then nextPage() should advance to page 2 (offset 1), not undefined.
  history.back();
  history.back();
  assert.equal(history.current.offset, 0);
  const p2Again = history.nextPage();
  assert.equal(p2Again?.offset, 1);
  assert.equal(p2Again?.result.hits[0].id, "item:2");
  assert.equal(history.size, 2);
  assert.equal(history.canGoForward, false);
});

test("offset-only pages retain the query session's starting limit", async () => {
  const index = await openLocalIndex(memoryFile());
  await index.add(
    "saved",
    Array.from({ length: 8 }, (_, index) =>
      makeEntry({ id: `item:${index + 1}`, name: `Alpha ${index + 1}` }),
    ),
  );

  const history = startQueryNarrowingHistory(index, {
    text: "alpha",
    limit: 1,
  });
  const widened = history.page({ limit: 2 });
  assert.deepEqual(
    widened.result.hits.map((hit) => hit.id),
    ["item:1", "item:2"],
  );

  const offsetOnly = history.page({ offset: 4 });
  assert.equal(offsetOnly.query.limit, 1);
  assert.deepEqual(
    offsetOnly.result.hits.map((hit) => hit.id),
    ["item:5"],
  );

  const next = history.nextPage();
  assert.equal(next?.offset, 5);
  assert.equal(next?.query.limit, 1);
  assert.deepEqual(
    next?.result.hits.map((hit) => hit.id),
    ["item:6"],
  );
});

test("bounds history length when maxEntries is configured", async () => {
  const index = await openLocalIndex(memoryFile());
  await index.add("saved", [
    makeEntry({ id: "item:1", name: "Alpha 1" }),
    makeEntry({ id: "item:2", name: "Alpha 2" }),
    makeEntry({ id: "item:3", name: "Alpha 3" }),
    makeEntry({ id: "item:4", name: "Alpha 4" }),
  ]);

  const history = startQueryNarrowingHistory(
    index,
    { text: "alpha", limit: 1 },
    { maxEntries: 2 },
  );
  history.nextPage(); // offset 1
  history.nextPage(); // offset 2 (drops offset 0)

  assert.equal(history.size, 2);
  assert.equal(history.position, 1);
  assert.deepEqual(
    history.entries().map((entry) => entry.offset),
    [1, 2],
  );
  assert.equal(history.back()?.offset, 1);
  assert.equal(history.back(), undefined);
});
