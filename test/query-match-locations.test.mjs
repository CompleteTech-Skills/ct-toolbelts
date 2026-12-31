import assert from "node:assert/strict";
import test from "node:test";
import { searchIndex } from "../packages/core/src/index-search.ts";
import { locateQueryMatches } from "../packages/core/src/query-match-locations.ts";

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

test("identifies every task sharing a verb in entry order without attributing unrelated neighbors", () => {
  const entry = makeEntry({
    id: "belt:docs/converter",
    name: "Doc Converter",
    kind: marked("belt", "stated"),
    tasks: marked(
      [
        { verb: "convert", object: "PDF to markdown" },
        { verb: "inspect", object: "file metadata" },
        { verb: "convert", object: "HTML to PDF" },
      ],
      "stated",
    ),
    useCases: marked(["turn PDFs into notes", "archive web pages"], "stated"),
    sourceTags: ["pdf", "markdown", "converter"],
  });

  const result = searchIndex([entry], { text: "convert metadata" });
  assert.equal(result.hits.length, 1);
  const hit = result.hits[0];
  const beforeLine = hit.line;
  const beforeMatched = structuredClone(hit.matched);
  const entrySnapshot = structuredClone(entry);

  const located = locateQueryMatches(hit, entry);
  assert.equal(located.id, entry.id);

  const convertTask = located.matches.find(
    (m) => m.field === "task" && m.word === "convert",
  );
  assert.deepEqual(convertTask, {
    field: "task",
    word: "convert",
    origin: "stated",
    locations: [
      { index: 0, value: "convert PDF to markdown", origin: "stated" },
      { index: 2, value: "convert HTML to PDF", origin: "stated" },
    ],
  });

  const metadataTask = located.matches.find(
    (m) => m.field === "task" && m.word === "metadata",
  );
  assert.deepEqual(metadataTask, {
    field: "task",
    word: "metadata",
    origin: "stated",
    locations: [{ index: 1, value: "inspect file metadata", origin: "stated" }],
  });

  // Inputs and one-line result remain untouched
  assert.equal(hit.line, beforeLine);
  assert.deepEqual(hit.matched, beforeMatched);
  assert.deepEqual(entry, entrySnapshot);
});

test("separates repeated words across name, task, useCase, category, tag, and description", () => {
  const entry = makeEntry({
    id: "tool:pdf/suite",
    name: "PDF Suite",
    description: "Work with PDF files locally.",
    kind: marked("tool", "stated"),
    category: marked("documents-and-files", "stated"),
    tasks: marked(
      [
        { verb: "merge", object: "PDF files" },
        { verb: "compress", object: "images" },
        { verb: "split", object: "PDF pages" },
      ],
      "stated",
    ),
    useCases: marked(
      ["combine monthly invoices", "prepare PDF packets", "resize photos"],
      "worked-out",
    ),
    sourceTags: ["images", "pdf", "documents", "PDF-tools"],
    sourceCategories: ["pdf-utilities"],
  });

  const result = searchIndex([entry], { text: "PDF" });
  const located = locateQueryMatches(result.hits[0], entry);

  assert.deepEqual(
    located.matches.map((m) => m.field),
    ["name", "task", "useCase", "category", "tag", "description"],
  );

  const byField = new Map(located.matches.map((m) => [m.field, m]));

  assert.deepEqual(byField.get("name"), {
    field: "name",
    word: "pdf",
    locations: [{ index: 0, value: "PDF Suite" }],
  });
  assert.deepEqual(byField.get("task"), {
    field: "task",
    word: "pdf",
    origin: "stated",
    locations: [
      { index: 0, value: "merge PDF files", origin: "stated" },
      { index: 2, value: "split PDF pages", origin: "stated" },
    ],
  });
  assert.deepEqual(byField.get("useCase"), {
    field: "useCase",
    word: "pdf",
    origin: "worked-out",
    locations: [
      { index: 1, value: "prepare PDF packets", origin: "worked-out" },
    ],
  });
  assert.deepEqual(byField.get("category"), {
    field: "category",
    word: "pdf",
    locations: [{ index: 0, value: "pdf-utilities" }],
  });
  assert.deepEqual(byField.get("tag"), {
    field: "tag",
    word: "pdf",
    locations: [
      { index: 1, value: "pdf" },
      { index: 3, value: "PDF-tools" },
    ],
  });
  assert.deepEqual(byField.get("description"), {
    field: "description",
    word: "pdf",
    locations: [{ index: 0, value: "Work with PDF files locally." }],
  });
});

test("preserves mixed stated and worked-out origins without fabricating tag origins", () => {
  const entry = makeEntry({
    id: "belt:sec/audit",
    name: "Audit Belt",
    kind: marked("belt", "worked-out"),
    category: marked("security", "worked-out"),
    tasks: marked([{ verb: "scan", object: "packages" }], "stated"),
    useCases: marked(["check supply chain", "review lockfiles"], "worked-out"),
    sourceTags: ["security", "audit", "lockfiles"],
    sourceCategories: ["security-checks"],
  });

  const result = searchIndex([entry], {
    text: "security lockfiles",
    filters: { kind: "belt", category: "security" },
  });
  assert.equal(result.hits.length, 1);

  const located = locateQueryMatches(result.hits[0], entry);

  const kindMatch = located.matches.find((m) => m.field === "kind");
  assert.equal(kindMatch.origin, "worked-out");
  assert.deepEqual(kindMatch.locations, [
    { index: 0, value: "belt", origin: "worked-out" },
  ]);

  // Mixed match across entry.category (worked-out) and sourceCategories (no origin)
  const categoryMatch = located.matches.find(
    (m) => m.field === "category" && m.word === "security",
  );
  assert.equal("origin" in categoryMatch, false);
  assert.deepEqual(categoryMatch.locations, [
    { index: 0, value: "security", origin: "worked-out" },
    { index: 0, value: "security-checks" },
  ]);

  const useCaseMatch = located.matches.find((m) => m.field === "useCase");
  assert.equal(useCaseMatch.origin, "worked-out");
  assert.deepEqual(useCaseMatch.locations, [
    { index: 1, value: "review lockfiles", origin: "worked-out" },
  ]);

  const tagMatch = located.matches.find(
    (m) => m.field === "tag" && m.word === "lockfiles",
  );
  assert.equal("origin" in tagMatch, false);
  assert.deepEqual(tagMatch.locations, [{ index: 2, value: "lockfiles" }]);
});

test("handles partial Unicode matches (CJK, Thai combining marks, NFKC, plural s)", () => {
  const entry = makeEntry({
    id: "tool:i18n/multi",
    name: "Multi Script Tool",
    tasks: marked(
      [
        { verb: "convert", object: "日本語のPDF" },
        { verb: "format", object: "English files" },
        { verb: "check", object: "ที่อยู่" },
      ],
      "stated",
    ),
    useCases: marked(
      ["テキスト抽出と変換", "unrelated workflow", "แสดงที่ตั้ง"],
      "worked-out",
    ),
    sourceTags: ["日本語", "ＰＤＦ", "อื่น", "ที่"],
  });

  const result = searchIndex([entry], {
    text: "変換 テキスト ที่ file ＰＤＦ",
  });
  assert.equal(result.hits.length, 1);

  const located = locateQueryMatches(result.hits[0], entry);

  assert.deepEqual(
    located.matches.find((m) => m.field === "useCase" && m.word === "変換")
      ?.locations,
    [{ index: 0, value: "テキスト抽出と変換", origin: "worked-out" }],
  );
  assert.deepEqual(
    located.matches.find((m) => m.field === "useCase" && m.word === "テキスト")
      ?.locations,
    [{ index: 0, value: "テキスト抽出と変換", origin: "worked-out" }],
  );
  assert.deepEqual(
    located.matches.find((m) => m.field === "task" && m.word === "ที่")
      ?.locations,
    [{ index: 2, value: "check ที่อยู่", origin: "stated" }],
  );
  assert.deepEqual(
    located.matches.find((m) => m.field === "useCase" && m.word === "ที่")
      ?.locations,
    [{ index: 2, value: "แสดงที่ตั้ง", origin: "worked-out" }],
  );
  assert.deepEqual(
    located.matches.find((m) => m.field === "tag" && m.word === "ที่")?.locations,
    [{ index: 3, value: "ที่" }],
  );
  assert.deepEqual(
    located.matches.find((m) => m.field === "task" && m.word === "file")
      ?.locations,
    [{ index: 1, value: "format English files", origin: "stated" }],
  );
  assert.deepEqual(
    located.matches.find((m) => m.field === "tag" && m.word === "pdf")
      ?.locations,
    [{ index: 1, value: "ＰＤＦ" }],
  );
});

test("keeps decomposed lowercase Unicode lookup keys for name and tag matches", () => {
  const decomposed = "J\u030C";
  const entry = makeEntry({
    id: "skill:unicode-key",
    name: decomposed,
    sourceTags: [decomposed, "\u01F0"],
  });
  const result = searchIndex([entry], { text: decomposed });
  const located = locateQueryMatches(result.hits[0], entry);

  assert.deepEqual(
    located.matches.find((match) => match.field === "name")?.locations,
    [{ index: 0, value: decomposed }],
  );
  assert.deepEqual(
    located.matches.find((match) => match.field === "tag")?.locations,
    [{ index: 0, value: decomposed }],
  );
});

test("resolves filter matches including hyphenated category slugs", () => {
  const entry = makeEntry({
    id: "belt:docs/archive",
    name: "Archive Belt",
    kind: marked("belt", "stated"),
    category: marked("documents-and-files", "stated"),
    tasks: marked(
      [
        { verb: "archive", object: "PDF files" },
        { verb: "archive", object: "HTML notes" },
      ],
      "stated",
    ),
    useCases: marked(["store tax PDFs", "store meeting notes"], "worked-out"),
  });

  const result = searchIndex([entry], {
    filters: {
      kind: "belt",
      category: "documents-and-files",
      task: "archive pdf",
      useCase: "store pdf",
    },
  });
  assert.equal(result.hits.length, 1);

  const located = locateQueryMatches(result.hits[0], entry, {
    filters: {
      kind: "belt",
      category: "documents-and-files",
      task: "archive pdf",
      useCase: "store pdf",
    },
  });

  assert.deepEqual(
    located.matches.find((m) => m.field === "category"),
    {
      field: "category",
      word: "documents-and-files",
      origin: "stated",
      locations: [{ index: 0, value: "documents-and-files", origin: "stated" }],
    },
  );
  assert.deepEqual(
    located.matches.find((m) => m.field === "task" && m.word === "archive")
      ?.locations,
    [{ index: 0, value: "archive PDF files", origin: "stated" }],
  );
  assert.deepEqual(
    located.matches.find((m) => m.field === "task" && m.word === "pdf")
      ?.locations,
    [{ index: 0, value: "archive PDF files", origin: "stated" }],
  );
  assert.deepEqual(
    located.matches.find((m) => m.field === "useCase" && m.word === "pdf")
      ?.locations,
    [{ index: 0, value: "store tax PDFs", origin: "worked-out" }],
  );
});

test("filter-only task and useCase matches include only values satisfying every filter word", () => {
  const entry = makeEntry({
    id: "belt:review/docs",
    tasks: marked(
      [
        { verb: "write", object: "tests" },
        { verb: "review", object: "tests and reports" },
      ],
      "stated",
    ),
    useCases: marked(["write tests", "review tests and reports"], "worked-out"),
  });

  const taskResult = searchIndex([entry], {
    filters: { task: "review tests" },
  });
  assert.equal(taskResult.hits.length, 1);
  assert.deepEqual(
    taskResult.hits[0].matched.filter((match) => match.field === "task"),
    [
      {
        field: "task",
        word: "review",
      },
      {
        field: "task",
        word: "tests",
      },
    ],
  );
  const taskLocations = locateQueryMatches(taskResult.hits[0], entry, {
    filters: { task: "review tests" },
  });
  assert.deepEqual(
    taskLocations.matches.find(
      (match) => match.field === "task" && match.word === "tests",
    )?.locations,
    [{ index: 1, value: "review tests and reports", origin: "stated" }],
  );

  const mixedTaskResult = searchIndex([entry], {
    text: "review",
    filters: { task: "review tests" },
  });
  const mixedTaskLocations = locateQueryMatches(
    mixedTaskResult.hits[0],
    entry,
    {
      text: "review",
      filters: { task: "review tests" },
    },
  );
  assert.deepEqual(
    mixedTaskLocations.matches.find(
      (match) => match.field === "task" && match.word === "tests",
    )?.locations,
    [{ index: 1, value: "review tests and reports", origin: "stated" }],
  );

  const useCaseResult = searchIndex([entry], {
    filters: { useCase: "review tests" },
  });
  assert.equal(useCaseResult.hits.length, 1);
  const useCaseLocations = locateQueryMatches(useCaseResult.hits[0], entry, {
    filters: { useCase: "review tests" },
  });
  assert.deepEqual(
    useCaseLocations.matches.find(
      (match) => match.field === "useCase" && match.word === "tests",
    )?.locations,
    [{ index: 1, value: "review tests and reports", origin: "worked-out" }],
  );
});

test("locates text matches in different tasks and use cases from the filters", () => {
  const entry = makeEntry({
    tasks: marked([
      { verb: "deploy", object: "the app" },
      { verb: "review", object: "the code" },
    ]),
    useCases: marked(
      ["summarize the invoice", "review the contract"],
      "worked-out",
    ),
  });
  const query = {
    text: "deploy invoice",
    filters: { task: "review", useCase: "review" },
  };
  const [hit] = searchIndex([entry], query).hits;
  const { matches } = locateQueryMatches(hit, entry, query);

  assert.deepEqual(
    matches.map(({ field, word, locations }) => [field, word, locations]),
    [
      [
        "task",
        "review",
        [{ index: 1, value: "review the code", origin: "stated" }],
      ],
      [
        "useCase",
        "review",
        [{ index: 1, value: "review the contract", origin: "worked-out" }],
      ],
      [
        "task",
        "deploy",
        [{ index: 0, value: "deploy the app", origin: "stated" }],
      ],
      [
        "useCase",
        "invoice",
        [{ index: 0, value: "summarize the invoice", origin: "worked-out" }],
      ],
    ],
  );
});

test("a word shared by text and a filter explains all text matches while filter-only words stay grouped", () => {
  const entry = makeEntry({
    tasks: marked([
      { verb: "review", object: "notes" },
      { verb: "review", object: "tests" },
      { verb: "write", object: "tests" },
    ]),
    useCases: marked(["review notes", "review tests", "write tests"]),
  });
  const query = {
    text: "ＲＥＶＩＥＷ test tests",
    filters: { task: "review tests", useCase: "review tests" },
  };
  const [hit] = searchIndex([entry], query).hits;
  const { matches } = locateQueryMatches(hit, entry, query);

  // Search keeps the first spelling of a stem in text, then merges identical
  // field/word pairs. Only the filter contributes the plural "tests".
  for (const field of ["task", "useCase"]) {
    assert.deepEqual(
      matches
        .filter((match) => match.field === field)
        .map(({ word, locations }) => [
          word,
          locations.map(({ index }) => index),
        ]),
      [
        ["review", [0, 1]],
        ["tests", [1]],
        ["test", [1, 2]],
      ],
    );
  }
});

test("task and useCase filter locations use searchIndex stop-word handling", () => {
  const entry = makeEntry({
    id: "belt:convert/pdf",
    tasks: marked([{ verb: "convert", object: "PDF files" }], "stated"),
    useCases: marked(["convert PDF documents"], "worked-out"),
  });
  const query = {
    filters: {
      task: "convert the PDF",
      useCase: "convert the PDF",
    },
  };

  const result = searchIndex([entry], query);
  assert.equal(result.hits.length, 1);
  assert.deepEqual(
    result.hits[0].matched.filter(
      (match) => match.field === "task" || match.field === "useCase",
    ),
    [
      { field: "task", word: "convert" },
      { field: "task", word: "pdf" },
      { field: "useCase", word: "convert" },
      { field: "useCase", word: "pdf" },
    ],
  );

  const located = locateQueryMatches(result.hits[0], entry, query);
  assert.deepEqual(
    located.matches.find((match) => match.field === "task")?.locations,
    [{ index: 0, value: "convert PDF files", origin: "stated" }],
  );
  assert.deepEqual(
    located.matches.find((match) => match.field === "useCase")?.locations,
    [{ index: 0, value: "convert PDF documents", origin: "worked-out" }],
  );
});

test("does not attribute source categories to a category filter-only match", () => {
  const entry = makeEntry({
    id: "belt:security/audit",
    name: "Audit Belt",
    category: marked("security", "stated"),
    sourceCategories: ["security-checks"],
  });

  const result = searchIndex([entry], { filters: { category: "security" } });
  assert.equal(result.hits.length, 1);
  assert.deepEqual(result.hits[0].matched, [
    { field: "category", word: "security" },
  ]);

  const located = locateQueryMatches(result.hits[0], entry, {
    filters: { category: "security" },
  });
  assert.deepEqual(located.matches, [
    {
      field: "category",
      word: "security",
      origin: "stated",
      locations: [{ index: 0, value: "security", origin: "stated" }],
    },
  ]);
});

test("separates a category filter from a distinct text word with the same stem", () => {
  const entry = makeEntry({
    category: marked("other", "worked-out"),
    sourceCategories: ["other-tools"],
  });
  const query = { text: "others", filters: { category: "other" } };
  const [hit] = searchIndex([entry], query).hits;
  const { matches } = locateQueryMatches(hit, entry, query);
  const primary = { index: 0, value: "other", origin: "worked-out" };

  assert.deepEqual(
    matches.map(({ word, locations }) => [word, locations]),
    [
      ["other", [primary]],
      ["others", [primary, { index: 0, value: "other-tools" }]],
    ],
  );
});

test("keeps searchIndex one-line result and ranking unchanged", () => {
  const entries = [
    makeEntry({
      id: "belt:a",
      name: "PDF Converter",
      kind: marked("belt", "stated"),
      tasks: marked([
        { verb: "convert", object: "PDF" },
        { verb: "convert", object: "EPUB" },
      ]),
    }),
    makeEntry({
      id: "skill:b",
      name: "Text Extractor",
      kind: marked("skill", "stated"),
      tasks: marked([{ verb: "extract", object: "PDF" }]),
    }),
  ];

  const before = searchIndex(entries, { text: "convert PDF" });
  const snapshot = structuredClone(before);

  for (const hit of before.hits) {
    const entry = entries.find((e) => e.id === hit.id);
    locateQueryMatches(hit, entry);
  }

  const after = searchIndex(entries, { text: "convert PDF" });
  assert.deepEqual(before, snapshot);
  assert.deepEqual(after, snapshot);
  assert.deepEqual(
    after.hits.map((h) => h.id),
    ["belt:a", "skill:b"],
  );
});

test("rejects mismatched entry IDs and invalid inputs", () => {
  const entryA = makeEntry({
    id: "skill:a",
    name: "Alpha",
    tasks: marked([{ verb: "run", object: "alpha" }]),
  });
  const entryB = makeEntry({
    id: "skill:b",
    name: "Beta",
    tasks: marked([{ verb: "run", object: "beta" }]),
  });

  const hitA = searchIndex([entryA], { text: "alpha" }).hits[0];

  assert.throws(
    () => locateQueryMatches(hitA, entryB),
    (err) =>
      err instanceof RangeError &&
      /skill:a/.test(err.message) &&
      /skill:b/.test(err.message),
  );
  assert.throws(() => locateQueryMatches(null, entryA), TypeError);
  assert.throws(() => locateQueryMatches(hitA, null), TypeError);
  assert.throws(
    () => locateQueryMatches({ id: "", matched: [] }, entryA),
    TypeError,
  );
  assert.throws(
    () => locateQueryMatches({ id: "skill:a", matched: "bad" }, entryA),
    TypeError,
  );
  assert.throws(
    () =>
      locateQueryMatches(
        { id: "skill:a", matched: [{ field: "bogus", word: "alpha" }] },
        entryA,
      ),
    TypeError,
  );
  assert.throws(
    () =>
      locateQueryMatches(
        { id: "skill:a", matched: [{ field: "task", word: 42 }] },
        entryA,
      ),
    TypeError,
  );
});

test("returns empty locations when a hit references a field value not present on the entry", () => {
  const entry = makeEntry({
    id: "skill:minimal",
    name: "Minimal",
  });

  const located = locateQueryMatches(
    {
      id: "skill:minimal",
      line: "Minimal [skill]",
      matched: [
        { field: "task", word: "missing" },
        { field: "useCase", word: "missing" },
        { field: "tag", word: "missing" },
      ],
    },
    entry,
  );

  assert.deepEqual(located.matches, [
    { field: "task", word: "missing", locations: [] },
    { field: "useCase", word: "missing", locations: [] },
    { field: "tag", word: "missing", locations: [] },
  ]);
});

test("filter-only category matches locate only the exact primary category", () => {
  const entry = makeEntry({
    id: "belt:security/audit",
    category: marked("security", "worked-out"),
    sourceCategories: ["security-checks"],
  });
  const result = searchIndex([entry], {
    filters: { category: "security" },
  });
  assert.equal(result.hits.length, 1);

  assert.deepEqual(
    locateQueryMatches(result.hits[0], entry, {
      filters: { category: "security" },
    }).matches,
    [
      {
        field: "category",
        word: "security",
        origin: "worked-out",
        locations: [{ index: 0, value: "security", origin: "worked-out" }],
      },
    ],
  );
});
