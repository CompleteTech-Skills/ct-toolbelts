import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import test from "node:test";
import {
  entryDetails,
  searchIndex,
} from "../packages/core/src/index-search.ts";

const marked = (value, origin = "stated") => ({ value, origin });

function makeEntry(overrides) {
  return {
    id: overrides.id ?? "skill:default",
    name: overrides.name ?? "Default Item",
    kind: overrides.kind ?? marked("skill"),
    sources: overrides.sources ?? marked(["https://example.test"]),
    private: overrides.private ?? false,
    mayBeSaved: overrides.mayBeSaved ?? true,
    ...overrides,
  };
}

function fixtureEntries() {
  return [
    makeEntry({
      id: "belt:docs/pdf-kit",
      name: "PDF Toolkit",
      description: "Convert PDF files and extract readable text\nacross pages.",
      kind: marked("belt", "worked-out"),
      category: marked("documents-and-files", "worked-out"),
      tasks: marked([
        { verb: "convert", object: "PDF to text" },
        { verb: "merge", object: "reports" },
      ]),
      useCases: marked(["extract searchable text from PDFs", "batch merge"]),
      sourceTags: ["pdf", "documents"],
      sourceCategories: ["files"],
    }),
    makeEntry({
      id: "skill:dev/pdf-lint",
      name: "PDF Linter",
      description: "Check PDF syntax for build pipelines.",
      kind: marked("skill", "stated"),
      category: marked("testing-and-quality", "stated"),
      tasks: marked([{ verb: "validate", object: "PDF files" }]),
      useCases: marked(["ci pdf validation"]),
      sourceTags: ["lint", "pdf"],
    }),
    makeEntry({
      id: "tool:sec/scanner",
      name: "Dep Scanner",
      description: "Scan packages for known security vulnerabilities.",
      kind: marked("tool", "stated"),
      category: marked("security", "stated"),
      tasks: marked([{ verb: "scan", object: "dependencies" }]),
      useCases: marked(["audit npm packages"]),
      sourceTags: ["security", "audit"],
    }),
    makeEntry({
      id: "skill:docs/markdown-edit",
      name: "Markdown Editor",
      description: "Format and polish markdown notes.",
      kind: marked("skill", "stated"),
      category: marked("writing-and-content", "stated"),
      tasks: marked([{ verb: "format", object: "markdown documents" }]),
      useCases: marked(["clean up docs"]),
      sourceTags: ["markdown"],
    }),
    makeEntry({
      id: "tool:jp/converter",
      name: "日本語PDF変換",
      description: "PDFファイルをテキストに変換します。",
      kind: marked("tool", "stated"),
      category: marked("documents-and-files", "stated"),
      tasks: marked([{ verb: "convert", object: "日本語のPDF" }]),
      useCases: marked(["テキスト抽出"]),
      sourceTags: ["日本語", "pdf"],
    }),
    makeEntry({
      id: "skill:bare/minimal",
      name: "Minimal Helper",
      kind: marked("skill", "stated"),
    }),
  ];
}

test("validates query arguments and throws TypeError or RangeError", () => {
  const entries = fixtureEntries();

  assert.throws(() => searchIndex(entries, {}), TypeError);
  assert.throws(() => searchIndex(entries, { text: "   " }), TypeError);
  assert.throws(() => searchIndex(entries, { text: "!!!" }), TypeError);
  assert.throws(() => searchIndex(entries, { filters: {} }), TypeError);
  assert.throws(
    () => searchIndex(entries, { filters: { task: "   ", useCase: "" } }),
    TypeError,
  );
  assert.throws(() => searchIndex(entries, null), TypeError);

  for (const badLimit of [0, -1, 51, 1.5, Number.NaN, "5"]) {
    assert.throws(
      () => searchIndex(entries, { text: "pdf", limit: badLimit }),
      RangeError,
    );
  }
  for (const badOffset of [-1, 0.5, Number.POSITIVE_INFINITY, "0"]) {
    assert.throws(
      () => searchIndex(entries, { text: "pdf", offset: badOffset }),
      RangeError,
    );
  }
});

test("returns the same ranking regardless of input order", () => {
  const entries = fixtureEntries();
  const shuffled = [
    entries[4],
    entries[2],
    entries[5],
    entries[0],
    entries[3],
    entries[1],
  ];

  const a = searchIndex(entries, { text: "PDF files" });
  const b = searchIndex(shuffled, { text: "PDF files" });
  assert.deepEqual(b, a);
  assert.ok(a.total >= 3);
  assert.equal(a.hits[0].id, "skill:dev/pdf-lint");
  assert.equal(a.hits[1].id, "belt:docs/pdf-kit");
});

test("ranks by distinct words matched, then best field weight, then id code unit", () => {
  const entries = [
    makeEntry({ id: "z-name", name: "Alpha" }), // 1 word, weight 5
    makeEntry({
      id: "a-name",
      name: "Alpha",
    }), // 1 word, weight 5, smaller id
    makeEntry({
      id: "b-task",
      name: "Other",
      tasks: marked([{ verb: "run", object: "alpha" }]),
    }), // weight 4
    makeEntry({
      id: "c-usecase",
      name: "Other",
      useCases: marked(["alpha"]),
    }), // weight 3
    makeEntry({
      id: "d-tag",
      name: "Other",
      sourceTags: ["alpha"],
    }), // weight 2
    makeEntry({
      id: "e-desc",
      name: "Other",
      description: "Contains alpha in text.",
    }), // weight 1
    makeEntry({
      id: "B-case",
      name: "Alpha",
    }), // uppercase 'B' < lowercase 'a' in code unit order
  ];

  const result = searchIndex(entries, { text: "alpha", limit: 10 });
  assert.deepEqual(
    result.hits.map((h) => h.id),
    ["B-case", "a-name", "z-name", "b-task", "c-usecase", "d-tag", "e-desc"],
  );
});

test("reports hidden belt when a wrongly guessed category hides a text match", () => {
  const entries = fixtureEntries();
  const result = searchIndex(entries, {
    text: "PDF convert",
    filters: { category: "security" },
  });

  assert.equal(result.total, 0);
  assert.deepEqual(result.hits, []);
  assert.equal(result.nextOffset, undefined);
  assert.ok(result.hidden.total >= 2);
  assert.ok(result.hidden.best.length <= 3);

  const hiddenBelt = result.hidden.best.find(
    (item) => item.id === "belt:docs/pdf-kit",
  );
  assert.ok(hiddenBelt, "expected the PDF belt in hidden.best");
  assert.deepEqual(hiddenBelt.hiddenBy, ["category"]);
  assert.match(hiddenBelt.line, /worked out/);
  assert.ok(!hiddenBelt.line.includes("\n"));
  assert.ok(hiddenBelt.line.length <= 160);
});

test("paginates without gaps or duplicates and sets nextOffset only when more remain", () => {
  const entries = Array.from({ length: 12 }, (_, i) =>
    makeEntry({
      id: `item:${String(i).padStart(2, "0")}`,
      name: `Item ${i}`,
      kind: marked("skill"),
    }),
  );

  const seen = [];
  let offset = 0;
  while (true) {
    const page = searchIndex(entries, {
      filters: { kind: "skill" },
      limit: 5,
      offset,
    });
    assert.equal(page.total, 12);
    seen.push(...page.hits.map((h) => h.id));
    if (page.nextOffset === undefined) break;
    assert.equal(page.nextOffset, offset + page.hits.length);
    offset = page.nextOffset;
  }

  assert.equal(seen.length, 12);
  assert.equal(new Set(seen).size, 12);
  assert.deepEqual(
    seen,
    Array.from({ length: 12 }, (_, i) => `item:${String(i).padStart(2, "0")}`),
  );
});

test("defaults limit to 5 and returns empty hidden without text", () => {
  const entries = Array.from({ length: 7 }, (_, i) =>
    makeEntry({
      id: `skill:${i}`,
      name: `Skill ${i}`,
      kind: marked("skill"),
    }),
  );
  const page = searchIndex(entries, { filters: { kind: "skill" } });
  assert.equal(page.hits.length, 5);
  assert.equal(page.total, 7);
  assert.equal(page.nextOffset, 5);
  assert.deepEqual(page.hidden, { total: 0, best: [] });
});

test("combines filters and requires all filter words within one task or useCase value", () => {
  const entries = [
    makeEntry({
      id: "pass-both",
      name: "Combined",
      kind: marked("belt"),
      category: marked("documents-and-files"),
      tasks: marked([{ verb: "convert", object: "PDF to text" }]),
      useCases: marked(["extract searchable text"]),
    }),
    makeEntry({
      id: "split-task",
      name: "Split Task",
      kind: marked("belt"),
      category: marked("documents-and-files"),
      tasks: marked([
        { verb: "convert", object: "HTML" },
        { verb: "read", object: "PDF" },
      ]),
      useCases: marked(["extract searchable text"]),
    }),
    makeEntry({
      id: "missing-usecase",
      name: "No UseCase",
      kind: marked("belt"),
      category: marked("documents-and-files"),
      tasks: marked([{ verb: "convert", object: "PDF to text" }]),
    }),
  ];

  const result = searchIndex(entries, {
    filters: {
      kind: "belt",
      category: "documents-and-files",
      task: "convert pdf",
      useCase: "extract text",
    },
  });

  assert.deepEqual(
    result.hits.map((h) => h.id),
    ["pass-both"],
  );
  const matchedFields = result.hits[0].matched;
  assert.ok(matchedFields.some((m) => m.field === "kind" && m.word === "belt"));
  assert.ok(
    matchedFields.some(
      (m) => m.field === "category" && m.word === "documents-and-files",
    ),
  );
  assert.ok(
    matchedFields.some((m) => m.field === "task" && m.word === "convert"),
  );
  assert.ok(matchedFields.some((m) => m.field === "task" && m.word === "pdf"));
  assert.ok(
    matchedFields.some((m) => m.field === "useCase" && m.word === "extract"),
  );
  assert.ok(
    matchedFields.some((m) => m.field === "useCase" && m.word === "text"),
  );
});

test("matches Japanese words as substrings and handles NFKC and plural s", () => {
  const entries = fixtureEntries();

  const jp = searchIndex(entries, { text: "テキスト" });
  assert.ok(jp.hits.some((h) => h.id === "tool:jp/converter"));

  const jpKanji = searchIndex(entries, { text: "変換" });
  assert.ok(jpKanji.hits.some((h) => h.id === "tool:jp/converter"));

  const nfkcAndPlural = searchIndex(entries, { text: "ＰＤＦ file" });
  assert.ok(nfkcAndPlural.hits.some((h) => h.id === "belt:docs/pdf-kit"));
});

test("preserves Thai combining marks in search and filters", () => {
  const entries = [
    makeEntry({
      id: "thai:matching",
      name: "ที่",
      tasks: marked([{ verb: "ที่", object: "ที่" }]),
      useCases: marked(["ที่"]),
    }),
    makeEntry({
      id: "thai:unrelated",
      name: "ทดสอบ",
      tasks: marked([{ verb: "ทดสอบ", object: "ทดสอบ" }]),
      useCases: marked(["ทดสอบ"]),
    }),
  ];

  assert.deepEqual(
    searchIndex(entries, { text: "ที่" }).hits.map((hit) => hit.id),
    ["thai:matching"],
  );
  assert.deepEqual(
    searchIndex(entries, { filters: { task: "ที่" } }).hits.map((hit) => hit.id),
    ["thai:matching"],
  );
  assert.deepEqual(
    searchIndex(entries, { filters: { useCase: "ที่" } }).hits.map(
      (hit) => hit.id,
    ),
    ["thai:matching"],
  );
});

test("formats line as a single line of at most 160 characters", () => {
  const entry = makeEntry({
    id: "long:1",
    name: "Line\r\nBreak Name",
    kind: marked("tool", "stated"),
    category: marked("documents-and-files", "worked-out"),
    description: `${"word ".repeat(60)}\nsecond line`,
  });

  const result = searchIndex([entry], { text: "word" });
  assert.equal(result.hits.length, 1);
  const { line } = result.hits[0];
  assert.ok(line.length <= 160);
  assert.ok(!/[\r\n]/.test(line));
  assert.match(line, /worked out/);
  assert.match(line, /tool/);
  assert.match(line, /documents-and-files/);
});

test("does not mutate input entries and entryDetails returns a deep copy with origins", () => {
  const entries = fixtureEntries();
  const snapshot = structuredClone(entries);

  searchIndex(entries, {
    text: "pdf",
    filters: { kind: "belt" },
  });
  assert.deepEqual(entries, snapshot);

  const detail = entryDetails(entries, "belt:docs/pdf-kit");
  assert.ok(detail);
  assert.deepEqual(detail, entries[0]);
  assert.equal(detail.kind.origin, "worked-out");
  assert.equal(detail.category.origin, "worked-out");
  assert.notEqual(detail, entries[0]);
  assert.notEqual(detail.tasks.value, entries[0].tasks.value);

  detail.name = "Mutated";
  detail.tasks.value.push({ verb: "delete", object: "everything" });
  assert.deepEqual(entries, snapshot);

  assert.equal(entryDetails(entries, "missing:id"), undefined);
});

test("keeps stop words when nothing else remains", () => {
  const entries = [
    makeEntry({
      id: "has-the",
      name: "The Helper",
    }),
    makeEntry({
      id: "no-the",
      name: "Helper",
    }),
  ];

  const result = searchIndex(entries, { text: "the" });
  assert.deepEqual(
    result.hits.map((h) => h.id),
    ["has-the"],
  );
});

test("searches 10,000 entries and reports timing via diagnostic", (t) => {
  const entries = Array.from({ length: 10_000 }, (_, i) =>
    makeEntry({
      id: `entry:${String(i).padStart(5, "0")}`,
      name: i % 10 === 0 ? `PDF Utility ${i}` : `General Tool ${i}`,
      description: `Helper for processing item number ${i}.`,
      kind: marked(i % 3 === 0 ? "belt" : i % 2 === 0 ? "tool" : "skill"),
      category: marked(i % 5 === 0 ? "documents-and-files" : "other"),
      tasks: marked([{ verb: "process", object: `file ${i % 100}` }]),
      useCases: marked([`automate workflow ${i % 50}`]),
      sourceTags: i % 10 === 0 ? ["pdf", "files"] : ["general"],
    }),
  );

  const start = performance.now();
  const result = searchIndex(entries, {
    text: "PDF utility file",
    filters: { kind: "belt" },
    limit: 5,
  });
  const elapsedMs = performance.now() - start;

  t.diagnostic(`10,000-entry search took ${elapsedMs.toFixed(2)} ms`);
  assert.ok(result.total > 0);
  assert.equal(result.hits.length, 5);
  assert.equal(result.hidden.best.length, 3);
});
