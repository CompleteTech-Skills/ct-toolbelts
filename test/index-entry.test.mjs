import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import {
  CATEGORIES,
  checkIndexEntry,
  entryFromListing,
  taskText,
} from "../packages/core/src/index-entry.ts";

const minimal = {
  id: "skill:example/repo#skills/demo",
  name: "demo",
  kind: { value: "skill", origin: "stated" },
  sources: { value: ["https://example.test"], origin: "stated" },
  private: false,
  mayBeSaved: true,
};

const marked = (value, origin = "worked-out") => ({ value, origin });

test("accepts each kind and mixed field origins as clean copies", () => {
  for (const kind of ["skill", "tool", "belt"]) {
    const input = {
      ...minimal,
      kind: marked(kind, "stated"),
      tasks: marked([{ verb: "convert", object: "a PDF to text" }]),
      category: marked("documents-and-files", "stated"),
      useCases: marked(["extract searchable text"]),
      provider: marked("Example Org", "stated"),
      sourceTags: ["pdf", "text"],
      sourceCategories: ["documents-and-files"],
    };
    const result = checkIndexEntry(input);
    assert.deepEqual(result, input);
    assert.notEqual(result, input);
    assert.notEqual(result.kind, input.kind);
    assert.notEqual(result.sources.value, input.sources.value);
  }
});

test("checks required fields and returns an independent copy", () => {
  const result = checkIndexEntry(minimal);
  assert.deepEqual(result, minimal);
  assert.notEqual(result, minimal);
  for (const field of [
    "id",
    "name",
    "kind",
    "sources",
    "private",
    "mayBeSaved",
  ]) {
    const missing = { ...minimal };
    delete missing[field];
    assert.throws(() => checkIndexEntry(missing), new RegExp(field));
  }
});

test("refuses unknown keys, invalid strings, shapes, origins, kinds, and categories", () => {
  const cases = [
    [{ ...minimal, extra: true }, /extra/],
    [{ ...minimal, id: "" }, /id/],
    [{ ...minimal, id: "x".repeat(501) }, /id/],
    [{ ...minimal, name: "x".repeat(201) }, /name/],
    [{ ...minimal, description: "x".repeat(2001) }, /description/],
    [{ ...minimal, version: "x".repeat(121) }, /version/],
    [{ ...minimal, kind: marked("unknown") }, /kind/],
    [{ ...minimal, kind: { value: "skill", origin: "guessed" } }, /kind/],
    [
      { ...minimal, kind: { value: "skill", origin: "stated", extra: 1 } },
      /kind/,
    ],
    [{ ...minimal, category: marked("made-up") }, /category/],
    [{ ...minimal, tasks: marked([]) }, /tasks/],
    [
      { ...minimal, tasks: marked([{ verb: "Convert", object: "PDF" }]) },
      /tasks/,
    ],
    [
      { ...minimal, tasks: marked([{ verb: "convert PDF", object: "text" }]) },
      /tasks/,
    ],
    [{ ...minimal, tasks: marked([{ verb: "convert", object: "" }]) }, /tasks/],
    [{ ...minimal, useCases: marked([]) }, /useCases/],
    [{ ...minimal, useCases: marked([""]) }, /useCases/],
    [{ ...minimal, sources: marked([]) }, /sources/],
    [{ ...minimal, sources: marked([""]) }, /sources/],
    [{ ...minimal, sources: marked(["x".repeat(121)]) }, /sources/],
    [{ ...minimal, provider: marked("") }, /provider/],
    [{ ...minimal, sourceTags: [""] }, /sourceTags/],
    [{ ...minimal, private: "false" }, /private/],
    [{ ...minimal, mayBeSaved: 0 }, /mayBeSaved/],
    [{ ...minimal, tasks: { value: [], origin: "stated" } }, /tasks/],
  ];
  for (const [value, field] of cases) {
    assert.throws(() => checkIndexEntry(value), field);
  }
  for (const value of [null, [], "entry"]) {
    assert.throws(() => checkIndexEntry(value), TypeError);
  }
});

test("limits lists to twenty and rejects more than twenty", () => {
  const entry = { ...minimal, useCases: marked(Array(20).fill("use")) };
  assert.equal(checkIndexEntry(entry).useCases.value.length, 20);
  assert.throws(
    () =>
      checkIndexEntry({ ...minimal, useCases: marked(Array(21).fill("use")) }),
    /useCases/,
  );
});

test("builds listing IDs, preserves raw labels, and does not infer tasks", () => {
  const base = {
    name: "PDF helper",
    listingUrl: "https://catalog.test/pdf",
    sources: ["catalog-a", "catalog-b"],
    categories: ["documents-and-files"],
    tags: ["pdf", "extract"],
  };
  const entry = entryFromListing(base, { mayBeSaved: true });
  assert.equal(entry.id, `skill:${JSON.stringify(["url", base.listingUrl])}`);
  assert.deepEqual(entry.kind, marked("skill", "stated"));
  assert.deepEqual(entry.category, marked("documents-and-files", "stated"));
  assert.deepEqual(entry.sourceCategories, ["documents-and-files"]);
  assert.deepEqual(entry.sourceTags, ["pdf", "extract"]);
  assert.equal(entry.tasks, undefined);
  assert.equal(entry.useCases, undefined);
  assert.equal(entry.private, false);
  assert.equal(entry.mayBeSaved, true);

  assert.equal(
    entryFromListing(
      { ...base, repo: "org/repo", path: "skills/pdf" },
      { mayBeSaved: false },
    ).id,
    `skill:${JSON.stringify(["repo", "org/repo", "skills/pdf"])}`,
  );
  assert.equal(
    entryFromListing({ ...base, repo: "org/repo" }, { mayBeSaved: true }).id,
    `skill:${JSON.stringify(["url", base.listingUrl])}`,
  );
});

test("only assigns a category for one known non-other category", () => {
  const base = { name: "item", listingUrl: "https://x.test", sources: ["x"] };
  for (const categories of [
    ["other"],
    ["security", "testing-and-quality"],
    ["unknown"],
    [],
  ]) {
    assert.equal(
      entryFromListing({ ...base, categories }, { mayBeSaved: false }).category,
      undefined,
    );
  }
  assert.deepEqual(
    entryFromListing(
      { ...base, categories: ["security"] },
      { mayBeSaved: false },
    ).category,
    marked("security", "stated"),
  );
});

test("shortens listing display text before validation", () => {
  const entry = entryFromListing(
    {
      name: "n".repeat(250),
      listingUrl: "https://x.test/item",
      description: "d".repeat(2200),
      version: "v".repeat(150),
      provider: "p".repeat(150),
      sources: ["catalog"],
    },
    { mayBeSaved: false },
  );
  assert.equal(entry.name.length, 200);
  assert.equal(entry.description.length, 2000);
  assert.equal(entry.version.length, 120);
  assert.equal(entry.provider.value.length, 120);
  assert.ok(entry.id.length <= 500);
});

test("preserves listing labels at the limits and rejects unrepresentable lists", () => {
  const base = { name: "item", listingUrl: "https://x.test", sources: ["x"] };
  for (const [inputField, outputField] of [
    ["sources", "sources"],
    ["tags", "sourceTags"],
    ["categories", "sourceCategories"],
  ]) {
    const labels = Array.from({ length: 20 }, (_, i) =>
      `${i}`.padEnd(120, "x"),
    );
    const entry = entryFromListing(
      { ...base, [inputField]: labels },
      { mayBeSaved: false },
    );
    const actual =
      inputField === "sources" ? entry.sources.value : entry[outputField];
    assert.deepEqual(actual, labels);
    assert.notEqual(actual, labels);
    assert.throws(
      () =>
        entryFromListing(
          { ...base, [inputField]: [...labels, "extra"] },
          { mayBeSaved: false },
        ),
      new RegExp(outputField),
    );
    assert.throws(
      () =>
        entryFromListing(
          { ...base, [inputField]: ["x".repeat(121)] },
          { mayBeSaved: false },
        ),
      new RegExp(outputField),
    );
    assert.throws(
      () =>
        entryFromListing(
          { ...base, [inputField]: Array(1) },
          { mayBeSaved: false },
        ),
      new RegExp(outputField),
    );
  }
});

test("formats a task in plain language and exports the fixed categories", () => {
  assert.equal(
    taskText({ verb: "convert", object: "a PDF to text" }),
    "convert a PDF to text",
  );
  assert.deepEqual(CATEGORIES, [
    "software-development",
    "testing-and-quality",
    "security",
    "infrastructure",
    "data-and-analysis",
    "documents-and-files",
    "design-and-media",
    "writing-and-content",
    "research-and-search",
    "communication",
    "business-and-finance",
    "other",
  ]);
});

test("documents every fixed category and its sorting boundary", () => {
  const docs = readFileSync(
    new URL("../docs/index-entry.md", import.meta.url),
    "utf8",
  );
  for (const category of CATEGORIES)
    assert.ok(docs.includes(`\`${category}\``), category);
});

test("rejects listing identities that exceed the ID limit without truncating", () => {
  const base = {
    name: "item",
    listingUrl: "https://example.test/",
    sources: ["catalog"],
  };
  const prefix = "https://example.test/" + "a".repeat(500);
  for (const suffix of ["x", "y"]) {
    assert.throws(
      () =>
        entryFromListing(
          { ...base, listingUrl: prefix + suffix },
          { mayBeSaved: true },
        ),
      /id/,
    );
    assert.throws(
      () =>
        entryFromListing(
          { ...base, repo: "r".repeat(500), path: suffix },
          { mayBeSaved: true },
        ),
      /id/,
    );
  }
  const exact = "u".repeat(500 - `skill:${JSON.stringify(["url", ""])}`.length);
  assert.equal(
    entryFromListing({ ...base, listingUrl: exact }, { mayBeSaved: true }).id,
    `skill:${JSON.stringify(["url", exact])}`,
  );
});

test("rejects holes in every list field", () => {
  const sparse = ["valid", , "valid"];
  const tasks = [
    { verb: "read", object: "text" },
    ,
    { verb: "write", object: "text" },
  ];
  for (const [field, value] of [
    ["sources", marked(sparse)],
    ["useCases", marked(sparse)],
    ["sourceTags", sparse],
    ["sourceCategories", sparse],
    ["tasks", marked(tasks)],
  ]) {
    assert.throws(
      () => checkIndexEntry({ ...minimal, [field]: value }),
      new RegExp(field),
    );
  }
  assert.throws(
    () => checkIndexEntry({ ...minimal, sources: marked(Array(1)) }),
    /sources/,
  );
  assert.throws(
    () => checkIndexEntry({ ...minimal, tasks: marked(Array(1)) }),
    /tasks/,
  );
});

test("rejects non-enumerable unknown keys at every object level", () => {
  const hidden = (value) =>
    Object.defineProperty(value, "extra", { value: true });
  for (const entry of [
    hidden({ ...minimal }),
    { ...minimal, kind: hidden(marked("skill")) },
    { ...minimal, tasks: marked([hidden({ verb: "read", object: "text" })]) },
  ]) {
    assert.throws(() => checkIndexEntry(entry), /extra/);
  }
});

test("listing identity forms and component boundaries cannot collide", () => {
  const base = { name: "item", sources: ["catalog"] };
  const id = (listing) =>
    entryFromListing({ ...base, ...listing }, { mayBeSaved: true }).id;
  const repo = "https://github.com/acme/skills";
  assert.notEqual(
    id({ repo, path: "skills/pdf", listingUrl: "unused" }),
    id({ listingUrl: `${repo}#skills/pdf` }),
  );
  assert.notEqual(
    id({ repo: "a#b", path: "c", listingUrl: "unused" }),
    id({ repo: "a", path: "b#c", listingUrl: "unused" }),
  );
  assert.notEqual(
    id({ repo: 'a", "b', path: "c", listingUrl: "unused" }),
    id({ repo: "a", path: 'b", "c', listingUrl: "unused" }),
  );
  assert.equal(
    id({ repo, path: "skills/pdf", listingUrl: "first" }),
    id({ repo, path: "skills/pdf", listingUrl: "second" }),
  );
});
