import assert from "node:assert/strict";
import test from "node:test";
import { buildFilterTextOnlyRecovery } from "../packages/picker/src/filter-text-only-recovery.ts";
import {
  handleFilteredNavigation,
  startFilteredNavigation,
} from "../packages/picker/src/filtered-result-navigation.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const marked = (value, origin = "stated") => ({ value, origin });

function entry(
  id,
  { name = id, category, task, kind = "skill", description } = {},
) {
  return {
    id,
    name,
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

function makeIndex(entries) {
  return {
    all() {
      return entries.map((item) => structuredClone(item));
    },
  };
}

function formValues(form) {
  const values = {};
  for (const child of form.children) {
    if (child.tag !== "input") continue;
    values[child.attrs.name] = [child.attrs.value];
  }
  return values;
}

test("offers a keyboard-accessible clear-text action retaining stated task, category, and kind", () => {
  const entries = [
    entry("pdf-tool", {
      name: "PDF Tool",
      category: "documents-and-files",
      task: "convert PDFs",
      kind: "tool",
      description: "Convert PDF files locally.",
    }),
    entry("pdf-skill", {
      name: "PDF Skill",
      category: "documents-and-files",
      task: "convert PDFs",
      kind: "skill",
      description: "Skill for PDF files.",
    }),
    entry("sec-tool", {
      name: "Security Tool",
      category: "security",
      task: "scan packages",
      kind: "tool",
      description: "Scan packages for vulnerabilities.",
    }),
  ];
  const filters = {
    task: "do convert PDFs",
    category: "documents-and-files",
    kind: "tool",
  };
  const recovery = buildFilterTextOnlyRecovery(entries, "nonexistent", filters);

  assert.equal(recovery.available, true);
  assert.equal(recovery.restoredCount, 1);
  assert.deepEqual(recovery.retainedFilters, filters);
  assert.equal(recovery.label, "Clear search text (1 result)");
  assert.match(recovery.announcement, /nonexistent/);
  assert.match(recovery.announcement, /restore 1 result\./);

  const values = formValues(recovery.control);
  assert.deepEqual(values, {
    action: ["filter-index"],
    task: ["do convert PDFs"],
    category: ["documents-and-files"],
    kind: ["tool"],
  });

  const html = renderNodes([recovery.control]);
  assert.match(html, /<form method="post" action="\/action">/);
  assert.match(
    html,
    /<button type="submit" id="clear-search-text">Clear search text \(1 result\)<\/button>/,
  );
  assert.doesNotMatch(html, /name="text"/);
  assert.doesNotMatch(html, /name="offset"/);

  const index = makeIndex(entries);
  const previous = startFilteredNavigation(index, {
    text: "nonexistent",
    filters,
  });
  const outcome = handleFilteredNavigation(index, values, { previous });

  assert.equal(outcome.ok, true);
  assert.equal(outcome.kind, "results");
  assert.equal(outcome.state.text, "");
  assert.deepEqual(outcome.state.filters, filters);
  assert.equal(outcome.state.offset, 0);
  assert.equal(outcome.state.result?.total, 1);
  assert.deepEqual(
    outcome.state.result?.hits.map((hit) => hit.id),
    ["pdf-tool"],
  );
});

test("retains the same task and restores the same count as filtered navigation", () => {
  const entries = [
    entry("first", { task: "review tm" }),
    entry("second", { task: "review pdf" }),
  ];
  const index = makeIndex(entries);
  for (const [task, count] of [
    ["™", 2],
    ["tm", 1],
  ]) {
    const filters = { task, kind: "skill" };
    const previous = startFilteredNavigation(index, { text: "zzzz", filters });
    const recovery = buildFilterTextOnlyRecovery(entries, "zzzz", filters);
    assert.equal(recovery.available, true);
    const values = formValues(recovery.control);
    const outcome = handleFilteredNavigation(index, values, { previous });

    assert.equal(outcome.ok, true);
    assert.equal(outcome.state.result.total, count);
    assert.equal(recovery.restoredCount, outcome.state.result.total);
    assert.deepEqual(recovery.retainedFilters, previous.filters);
    assert.deepEqual(recovery.retainedFilters, outcome.state.filters);
    assert.deepEqual(values.task, task === "™" ? undefined : [task]);
  }

  const taskOnly = buildFilterTextOnlyRecovery(entries, "zzzz", { task: "™" });
  assert.equal(taskOnly.available, false);
  assert.deepEqual(taskOnly.retainedFilters, {});
});

test("ignores symbol-only search text that normalizes to letters", () => {
  const entries = [entry("document", { task: "review pdf" })];
  const filters = { kind: "skill" };
  const text = " ™ ";
  const current = startFilteredNavigation(makeIndex(entries), {
    text,
    filters,
  });
  assert.equal(current.text, "");
  assert.equal(current.result.total, 1);

  const recovery = buildFilterTextOnlyRecovery(entries, text, filters);
  assert.equal(recovery.available, false);
  assert.equal(recovery.control, null);
});

test("uses inferred fields without mutating caller entries and restores through navigation", () => {
  const unlabelled = entry("scan-packages", {
    name: "Package Scanner",
    kind: "tool",
    description:
      "Scan packages for security vulnerabilities and audit credentials.",
  });
  const filters = { category: "security", kind: "tool" };
  const recovery = buildFilterTextOnlyRecovery(
    [unlabelled],
    "zzzznomatch",
    filters,
  );

  assert.equal(unlabelled.category, undefined);
  assert.equal(unlabelled.tasks, undefined);
  assert.equal(recovery.available, true);
  assert.equal(recovery.restoredCount, 1);
  assert.equal(recovery.label, "Clear search text (1 result)");

  const index = makeIndex([unlabelled]);
  const previous = startFilteredNavigation(index, {
    text: "zzzznomatch",
    filters,
  });
  const outcome = handleFilteredNavigation(
    index,
    formValues(recovery.control),
    {
      previous,
    },
  );

  assert.equal(outcome.ok, true);
  assert.equal(outcome.kind, "results");
  assert.equal(outcome.state.text, "");
  assert.deepEqual(outcome.state.filters, filters);
  assert.equal(outcome.state.result?.total, 1);
  assert.deepEqual(
    outcome.state.result?.hits.map((hit) => hit.id),
    ["scan-packages"],
  );
});

test("resets to the first page when submitted from a later page", () => {
  const entries = [
    entry("doc-1", {
      name: "Doc 1",
      category: "documents-and-files",
      description: "First document helper.",
    }),
    entry("doc-2", {
      name: "Doc 2",
      category: "documents-and-files",
      description: "Second document helper.",
    }),
    entry("doc-3", {
      name: "Doc 3",
      category: "documents-and-files",
      description: "Third document helper.",
    }),
  ];
  const filters = { category: "documents-and-files" };
  const index = makeIndex(entries);

  const pageTwo = handleFilteredNavigation(
    index,
    {
      action: ["filter-index"],
      category: ["documents-and-files"],
      offset: ["2"],
    },
    { limit: 2 },
  );
  assert.equal(pageTwo.ok, true);
  assert.equal(pageTwo.state.offset, 2);

  const recovery = buildFilterTextOnlyRecovery(entries, "missingword", filters);
  assert.equal(recovery.available, true);
  assert.equal(recovery.restoredCount, 3);
  assert.equal(recovery.label, "Clear search text (3 results)");

  const outcome = handleFilteredNavigation(
    index,
    formValues(recovery.control),
    {
      previous: pageTwo.state,
      limit: 2,
    },
  );
  assert.equal(outcome.ok, true);
  assert.equal(outcome.kind, "results");
  assert.equal(outcome.state.text, "");
  assert.deepEqual(outcome.state.filters, filters);
  assert.equal(outcome.state.offset, 0);
  assert.equal(outcome.state.result?.total, 3);
  assert.equal(outcome.state.result?.hits.length, 2);
  assert.equal(outcome.state.result?.nextOffset, 2);
});

test("suppresses suggestion when matches are already hidden by filters", () => {
  const entries = [
    entry("sec-tool", {
      name: "Security Scanner",
      category: "security",
      kind: "tool",
      description: "Scan dependencies for vulnerabilities.",
    }),
    entry("doc-skill", {
      name: "Doc Helper",
      category: "documents-and-files",
      kind: "skill",
      description: "Format markdown documents.",
    }),
  ];
  const filters = { category: "documents-and-files" };
  const recovery = buildFilterTextOnlyRecovery(entries, "Scanner", filters);

  assert.equal(recovery.available, false);
  assert.equal(recovery.restoredCount, 0);
  assert.equal(recovery.control, null);
  assert.equal(recovery.announcement, null);

  const index = makeIndex(entries);
  const previous = startFilteredNavigation(index, {
    text: "Scanner",
    filters,
  });
  assert.equal(previous.result?.total, 0);
  assert.equal(previous.result?.hidden.total, 1);
});

test("suppresses suggestion for empty filters, non-searchable text, or incompatible filters", () => {
  const entries = [
    entry("doc-skill", {
      name: "Doc Helper",
      category: "documents-and-files",
      task: "convert PDFs",
      kind: "skill",
    }),
  ];

  // Empty filters
  const emptyFilters = buildFilterTextOnlyRecovery(entries, "missing", {});
  assert.equal(emptyFilters.available, false);
  assert.equal(emptyFilters.control, null);

  // Non-searchable task filter alone counts as empty
  const punctuationTask = buildFilterTextOnlyRecovery(entries, "missing", {
    task: "...",
  });
  assert.equal(punctuationTask.available, false);
  assert.deepEqual(punctuationTask.retainedFilters, {});

  // Empty or punctuation-only search text
  for (const text of ["", "   ", "..."]) {
    const noText = buildFilterTextOnlyRecovery(entries, text, {
      category: "documents-and-files",
    });
    assert.equal(noText.available, false);
    assert.equal(noText.control, null);
  }

  // Filters are still incompatible even after dropping text
  const incompatible = buildFilterTextOnlyRecovery(entries, "missing", {
    category: "security",
    kind: "tool",
  });
  assert.equal(incompatible.available, false);
  assert.equal(incompatible.restoredCount, 0);
  assert.equal(incompatible.control, null);

  // Current query already has visible results
  const alreadyMatching = buildFilterTextOnlyRecovery(entries, "Helper", {
    category: "documents-and-files",
  });
  assert.equal(alreadyMatching.available, false);
  assert.equal(alreadyMatching.control, null);

  // Empty index
  const emptyIndex = buildFilterTextOnlyRecovery([], "missing", {
    category: "documents-and-files",
  });
  assert.equal(emptyIndex.available, false);
  assert.equal(emptyIndex.control, null);
});
