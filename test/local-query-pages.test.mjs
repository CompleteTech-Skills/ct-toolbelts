import assert from "node:assert/strict";
import test from "node:test";
import { openLocalIndex } from "../packages/core/src/local-index.ts";
import { startLocalQuery } from "../packages/core/src/local-query-pages.ts";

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

test("validates index and query arguments", async () => {
  const index = await openLocalIndex(memoryFile());

  assert.throws(() => startLocalQuery(null, { text: "pdf" }), TypeError);
  assert.throws(() => startLocalQuery({}, { text: "pdf" }), TypeError);
  assert.throws(() => startLocalQuery(index, {}), TypeError);
  assert.throws(() => startLocalQuery(index, { text: "   " }), TypeError);
  assert.throws(() => startLocalQuery(index, { filters: {} }), TypeError);
  assert.throws(
    () => startLocalQuery(index, { text: "pdf", limit: 0 }),
    RangeError,
  );
  assert.throws(
    () => startLocalQuery(index, { text: "pdf", offset: -1 }),
    RangeError,
  );
});

test("keeps a consistent snapshot across pages when the index changes mid-session and sees updates on a new query", async () => {
  const index = await openLocalIndex(memoryFile());
  const initialEntries = [
    makeEntry({
      id: "belt:01",
      name: "PDF Converter One",
      kind: marked("belt"),
      description: "Convert PDF files into text.",
    }),
    makeEntry({
      id: "belt:02",
      name: "PDF Converter Two",
      kind: marked("belt"),
      description: "Convert PDF files into markdown.",
    }),
    makeEntry({
      id: "belt:03",
      name: "PDF Converter Three",
      kind: marked("belt"),
      description: "Convert PDF files into HTML.",
    }),
    makeEntry({
      id: "belt:04",
      name: "PDF Converter Four",
      kind: marked("belt"),
      description: "Convert PDF files into JSON.",
    }),
    makeEntry({
      id: "belt:05",
      name: "PDF Converter Five",
      kind: marked("belt"),
      description: "Convert PDF files into CSV.",
    }),
  ];
  await index.add("saved", initialEntries);

  const session = startLocalQuery(index, { text: "pdf convert", limit: 2 });
  assert.equal(session.result.total, 5);
  assert.equal(session.result.hits.length, 2);
  assert.equal(session.result.nextOffset, 2);
  assert.ok(
    session.result.hits[0].matched.some(
      (match) => match.field === "name" && match.word === "pdf",
    ),
  );

  // Mutate the underlying in-memory index between pages: remove an early hit,
  // rename a remaining hit, and add a brand-new high-ranking hit.
  await index.refresh("saved", [
    makeEntry({
      id: "belt:00",
      name: "PDF Convert Priority",
      kind: marked("belt"),
      description: "Convert PDF files first.",
    }),
    makeEntry({
      id: "belt:03",
      name: "Renamed Unrelated Item",
      kind: marked("belt"),
      description: "No matching words here.",
    }),
  ]);

  const seen = session.result.hits.map((hit) => hit.id);
  let page = session.nextPage();
  while (page !== undefined) {
    assert.equal(page.total, 5);
    seen.push(...page.hits.map((hit) => hit.id));
    page = session.nextPage();
  }

  assert.equal(seen.length, 5);
  assert.equal(new Set(seen).size, 5);
  assert.deepEqual(seen, [
    "belt:01",
    "belt:02",
    "belt:03",
    "belt:04",
    "belt:05",
  ]);
  assert.equal(session.nextPage(), undefined);

  // Details from the session still return the snapshot entry with worked-out fields,
  // even though belt:01 was removed from the live index.
  const detail = session.details("belt:01");
  assert.ok(detail);
  assert.equal(detail.name, "PDF Converter One");
  assert.equal(detail.category?.value, "documents-and-files");
  assert.equal(detail.category?.origin, "worked-out");
  assert.ok(detail.tasks?.origin === "worked-out");
  assert.equal(session.details("belt:00"), undefined);

  // Mutating the returned detail object does not affect subsequent lookups.
  detail.name = "Mutated";
  assert.equal(session.details("belt:01")?.name, "PDF Converter One");

  // Stored records were not modified with inferred fields.
  assert.equal(index.get("belt:00")?.category, undefined);
  assert.equal(index.get("belt:03")?.category, undefined);

  // A new query sees the updated index.
  const fresh = startLocalQuery(index, { text: "pdf convert", limit: 5 });
  assert.deepEqual(
    fresh.result.hits.map((hit) => hit.id),
    ["belt:00"],
  );
  assert.equal(fresh.result.total, 1);
  assert.equal(fresh.result.nextOffset, undefined);
  assert.equal(fresh.details("belt:01"), undefined);
});

test("applies inferFields without mutating stored records and preserves deterministic ordering", async () => {
  const index = await openLocalIndex(memoryFile());
  await index.add("saved", [
    makeEntry({
      id: "skill:beta",
      name: "PDF Helper",
      description:
        "Extract PDF documents and summarize reports. Use this skill when cleaning archives.",
      sourceTags: ["pdf", "documents"],
    }),
    makeEntry({
      id: "skill:alpha",
      name: "PDF Helper",
      description:
        "Extract PDF documents and summarize reports. Use this skill when cleaning archives.",
      sourceTags: ["pdf", "documents"],
    }),
  ]);

  const first = startLocalQuery(index, {
    filters: { category: "documents-and-files", task: "extract pdf" },
  });
  const second = startLocalQuery(index, {
    filters: { category: "documents-and-files", task: "extract pdf" },
  });

  assert.deepEqual(second.result, first.result);
  assert.deepEqual(
    first.result.hits.map((hit) => hit.id),
    ["skill:alpha", "skill:beta"],
  );
  assert.match(first.result.hits[0].line, /worked out/);
  assert.ok(
    first.result.hits[0].matched.some(
      (match) =>
        match.field === "category" && match.word === "documents-and-files",
    ),
  );
  assert.ok(
    first.result.hits[0].matched.some(
      (match) => match.field === "task" && match.word === "extract",
    ),
  );

  // Stored records remain untouched.
  const stored = index.get("skill:alpha");
  assert.equal(stored?.category, undefined);
  assert.equal(stored?.tasks, undefined);
  assert.equal(stored?.useCases, undefined);

  // Session details include inferred fields with worked-out origin.
  const detail = first.details("skill:alpha");
  assert.equal(detail?.category?.value, "documents-and-files");
  assert.equal(detail?.category?.origin, "worked-out");
  assert.equal(detail?.tasks?.origin, "worked-out");
  assert.equal(detail?.useCases?.origin, "worked-out");
});

test("reports hidden belt when a wrongly guessed category hides a text match", async () => {
  const index = await openLocalIndex(memoryFile());
  await index.add("saved", [
    makeEntry({
      id: "belt:pdf-kit",
      name: "PDF Toolkit",
      kind: marked("belt"),
      description: "Convert PDF files and extract text.",
      sourceTags: ["pdf", "documents"],
    }),
    makeEntry({
      id: "tool:security-scan",
      name: "Security Scanner",
      kind: marked("tool"),
      category: marked("security", "stated"),
      description: "Scan packages for vulnerabilities.",
    }),
  ]);

  const session = startLocalQuery(index, {
    text: "PDF convert",
    filters: { category: "security" },
  });

  assert.equal(session.result.total, 0);
  assert.deepEqual(session.result.hits, []);
  assert.equal(session.result.nextOffset, undefined);
  assert.equal(session.result.hidden.total, 1);
  assert.equal(session.result.hidden.best[0].id, "belt:pdf-kit");
  assert.deepEqual(session.result.hidden.best[0].hiddenBy, ["category"]);
  assert.match(
    session.result.hidden.best[0].line,
    /documents-and-files \(worked out\)/,
  );
  assert.ok(!/[\r\n]/.test(session.result.hidden.best[0].line));

  // Caller can still retrieve full details of the hidden belt from the same session.
  const detail = session.details("belt:pdf-kit");
  assert.equal(detail?.id, "belt:pdf-kit");
  assert.equal(detail?.category?.value, "documents-and-files");
  assert.equal(detail?.category?.origin, "worked-out");
});

test("supports explicit page offsets, nextPage(page), and resists caller mutation of query filters", async () => {
  const index = await openLocalIndex(memoryFile());
  await index.add("saved", [
    makeEntry({ id: "item:1", name: "Alpha 1", kind: marked("skill") }),
    makeEntry({ id: "item:2", name: "Alpha 2", kind: marked("skill") }),
    makeEntry({ id: "item:3", name: "Alpha 3", kind: marked("skill") }),
    makeEntry({ id: "item:4", name: "Alpha 4", kind: marked("tool") }),
  ]);

  const query = { text: "alpha", filters: { kind: "skill" }, limit: 1 };
  const session = startLocalQuery(index, query);

  // Mutating the original query object must not affect subsequent pages.
  query.filters.kind = "tool";
  query.limit = 5;

  const p1 = session.page({ offset: 0, limit: 1 });
  const p2 = session.nextPage(p1);
  const p3 = session.nextPage(p2);
  const p4 = session.nextPage(p3);

  assert.deepEqual(
    [p1.hits[0].id, p2?.hits[0].id, p3?.hits[0].id],
    ["item:1", "item:2", "item:3"],
  );
  assert.equal(p4, undefined);

  assert.throws(() => session.page({ offset: -1 }), RangeError);
  assert.throws(() => session.page({ limit: 0 }), RangeError);
});
