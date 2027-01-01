import assert from "node:assert/strict";
import test from "node:test";
import { buildFilterUndoLastChange } from "../packages/picker/src/filter-undo-last-change.ts";
import { readIndexFilters } from "../packages/picker/src/index-filters.ts";

const marked = (value, origin = "stated") => ({ value, origin });

function entry(id, { category, task, kind = "skill", description }) {
  return {
    id,
    name: id,
    kind: marked(kind),
    sources: marked(["https://example.test"]),
    private: false,
    mayBeSaved: true,
    ...(description === undefined ? {} : { description }),
    ...(category === undefined ? {} : { category: marked(category) }),
    ...(task === undefined
      ? {}
      : { tasks: marked([{ verb: "do", object: task }]) }),
  };
}

function formValues(form) {
  const values = {};
  for (const child of form.children) {
    if (child.tag !== "input") continue;
    const key = child.attrs.name;
    values[key] = [child.attrs.value];
  }
  return values;
}

test("category browsing can undo an empty category change and keeps search words", () => {
  const entries = [
    entry("docs", {
      category: "documents-and-files",
      task: "convert PDFs",
    }),
    entry("security", { category: "security", task: "scan packages" }),
  ];
  const undo = buildFilterUndoLastChange(
    entries,
    { category: "documents-and-files" },
    { category: "security" },
    "convert",
  );

  assert.equal(undo.available, true);
  assert.deepEqual(
    undo.restoredEntries.map(({ id }) => id),
    ["docs"],
  );
  assert.match(undo.announcement, /restore 1 result/);
  const values = formValues(undo.control);
  assert.deepEqual(values, {
    action: ["filter-index"],
    text: ["convert"],
    category: ["documents-and-files"],
  });
  const filterValues = Object.fromEntries(
    Object.entries(values).filter(
      ([key]) => key !== "action" && key !== "text",
    ),
  );
  assert.deepEqual(
    readIndexFilters({ action: values.action, ...filterValues }),
    {
      ok: true,
      filters: { category: "documents-and-files" },
    },
  );
});

test("restored count and entries include the submitted search words", () => {
  const entries = [
    entry("pdfs", { category: "documents-and-files", task: "convert PDFs" }),
    entry("archives", {
      category: "documents-and-files",
      task: "archive files",
    }),
  ];
  const undo = buildFilterUndoLastChange(
    entries,
    { category: "documents-and-files" },
    { category: "security" },
    "convert",
  );

  assert.deepEqual(
    undo.restoredEntries.map(({ id }) => id),
    ["pdfs"],
  );
  assert.match(undo.announcement, /restore 1 result/);
});

test("replacing a task restores all previous filters together", () => {
  const entries = [
    entry("one", { category: "security", task: "scan packages", kind: "tool" }),
    entry("two", {
      category: "security",
      task: "review packages",
      kind: "tool",
    }),
  ];
  const undo = buildFilterUndoLastChange(
    entries,
    { task: "do scan packages", category: "security", kind: "tool" },
    { task: "do missing task", category: "security", kind: "tool" },
    "security audit",
  );

  assert.deepEqual(undo.restoredFilters, {
    task: "do scan packages",
    category: "security",
    kind: "tool",
  });
  assert.deepEqual(
    undo.restoredEntries.map(({ id }) => id),
    ["one"],
  );
  assert.deepEqual(formValues(undo.control), {
    action: ["filter-index"],
    text: ["security audit"],
    task: ["do scan packages"],
    category: ["security"],
    kind: ["tool"],
  });
});

test("clearing a kind can be undone with all prior filters restored", () => {
  const unmarked = entry("inferred", {
    category: "security",
    task: "do scan packages",
    kind: "tool",
  });
  const undo = buildFilterUndoLastChange(
    [unmarked],
    { task: "do do scan packages", category: "security", kind: "tool" },
    { task: "do missing task", category: "security" },
    "",
  );

  assert.equal(undo.available, true);
  assert.deepEqual(undo.restoredFilters, {
    task: "do do scan packages",
    category: "security",
    kind: "tool",
  });
});

test("uses page-inferred categories when checking undo results", () => {
  const scannedPackages = entry("scan-packages", {
    description: "Scan packages for known vulnerabilities before release.",
  });
  const undo = buildFilterUndoLastChange(
    [scannedPackages],
    { category: "other" },
    { category: "documents-and-files" },
    "",
  );

  assert.equal(undo.available, true);
  assert.deepEqual(
    undo.restoredEntries.map(({ id }) => id),
    ["scan-packages"],
  );
  assert.match(undo.announcement, /restore 1 result/);
  assert.equal(scannedPackages.category, undefined);
});

test("reports when a refreshed index has lost the previous matches", () => {
  const undo = buildFilterUndoLastChange(
    [entry("new", { category: "security", task: "new work" })],
    { category: "documents-and-files" },
    { category: "missing" },
    "convert",
  );

  assert.equal(undo.available, true);
  assert.deepEqual(undo.restoredEntries, []);
  assert.match(
    undo.announcement,
    /previous filters no longer match the current index/,
  );
  assert.deepEqual(formValues(undo.control), {
    action: ["filter-index"],
    text: ["convert"],
    category: ["documents-and-files"],
  });
});

test("consecutive empty changes undo only the most recent change", () => {
  const entries = [
    entry("docs", { category: "documents-and-files", task: "PDFs" }),
  ];
  const firstEmpty = buildFilterUndoLastChange(
    entries,
    { category: "documents-and-files" },
    { category: "missing-one" },
    "convert",
  );
  const nextEmpty = buildFilterUndoLastChange(
    entries,
    { category: "missing-one" },
    { category: "missing-two" },
    "convert",
  );

  assert.equal(firstEmpty.available, true);
  assert.equal(nextEmpty.available, true);
  assert.deepEqual(nextEmpty.restoredFilters, { category: "missing-one" });
  assert.deepEqual(nextEmpty.restoredEntries, []);
  assert.match(nextEmpty.announcement, /previous filters no longer match/);
});

test("leaves the ordinary empty-result recovery when no prior filter exists", () => {
  const undo = buildFilterUndoLastChange(
    [entry("docs", { category: "documents-and-files", task: "PDFs" })],
    {},
    { category: "security" },
    "convert",
  );

  assert.equal(undo.available, false);
  assert.equal(undo.control, null);
  assert.equal(undo.announcement, null);
});

test("treats whitespace and punctuation only searches as empty", () => {
  const entries = [
    entry("docs", { category: "documents-and-files", task: "convert PDFs" }),
  ];

  for (const searchText of ["   ", "..."]) {
    const undo = buildFilterUndoLastChange(
      entries,
      { category: "documents-and-files" },
      {},
      searchText,
    );

    assert.equal(undo.available, false);
    assert.equal(undo.control, null);
    assert.equal(undo.announcement, null);
  }
});

test("uses page task matching to decide whether the current filters are empty", () => {
  const undo = buildFilterUndoLastChange(
    [entry("security", { category: "security", task: "scan packages" })],
    { category: "documents-and-files" },
    { task: "scan", category: "security" },
    "",
  );

  assert.equal(undo.available, false);
  assert.equal(undo.control, null);
  assert.equal(undo.announcement, null);
});

test("ignores non-searchable task filters in both filter states", () => {
  const entries = [
    entry("docs", { category: "documents-and-files", task: "convert PDFs" }),
    entry("security", { category: "security", task: "scan packages" }),
  ];

  const emptyPrevious = buildFilterUndoLastChange(
    entries,
    { task: "..." },
    { category: "missing" },
    "",
  );
  assert.equal(emptyPrevious.available, false);
  assert.equal(emptyPrevious.control, null);

  const nonSearchableCurrent = buildFilterUndoLastChange(
    entries,
    { category: "documents-and-files" },
    { task: "   ", category: "security" },
    "",
  );
  assert.equal(nonSearchableCurrent.available, false);
  assert.equal(nonSearchableCurrent.control, null);

  const retainedPreviousFilter = buildFilterUndoLastChange(
    entries,
    { task: "...", category: "documents-and-files" },
    { category: "missing" },
    "",
  );
  assert.equal(retainedPreviousFilter.available, true);
  assert.deepEqual(
    retainedPreviousFilter.restoredEntries.map(({ id }) => id),
    ["docs"],
  );
});
