import assert from "node:assert/strict";
import test from "node:test";
import {
  buildTaskDirectionComparisons,
  readDirectionComparisonSelection,
  taskDirectionComparisonView,
} from "../packages/picker/src/filter-direction-comparison.ts";
import { applyIndexFilters } from "../packages/picker/src/index-filters.ts";
import {
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";

function entry(id, name, tasks, options = {}) {
  return {
    id,
    name,
    kind: {
      value: options.kind ?? "skill",
      origin: options.kindOrigin ?? "stated",
    },
    tasks: {
      value: tasks,
      origin: options.taskOrigin ?? "stated",
    },
    category: {
      value: options.category ?? "documents-and-files",
      origin: options.categoryOrigin ?? "stated",
    },
    sources: { value: ["synthetic"], origin: "stated" },
    private: false,
    mayBeSaved: true,
  };
}

function pdfToMd(verb = "convert") {
  return { verb, object: "pdf to markdown" };
}

function mdToPdf(verb = "convert") {
  return { verb, object: "markdown to pdf" };
}

function collectNodes(node, predicate, out = []) {
  if (node === null || node === undefined || typeof node === "string") {
    return out;
  }
  if (predicate(node)) out.push(node);
  for (const child of node.children ?? []) {
    collectNodes(child, predicate, out);
  }
  return out;
}

function textOf(node) {
  if (typeof node === "string") return node;
  return (node.children ?? []).map(textOf).join("");
}

function buildScenarioEntries() {
  return [
    entry("pdf-to-md-only", "PDF Exporter", [pdfToMd()], {
      kind: "skill",
      taskOrigin: "stated",
    }),
    entry("md-to-pdf-only", "PDF Builder", [mdToPdf()], {
      kind: "tool",
      taskOrigin: "worked-out",
    }),
    entry("both-directions", "Round Tripper", [pdfToMd(), mdToPdf()], {
      kind: "tool",
      taskOrigin: "stated",
    }),
  ];
}

test("compares opposite conversions in a category including an entry that supports both", () => {
  const entries = buildScenarioEntries();
  const filters = { category: "documents-and-files" };

  const summary = buildTaskDirectionComparisons(entries, filters);

  assert.equal(summary.groups.length, 1);
  const group = summary.groups[0];
  assert.equal(group.options.length, 2);

  const forward = group.options.find(
    (option) => option.value === "convert pdf to markdown",
  );
  const reverse = group.options.find(
    (option) => option.value === "convert markdown to pdf",
  );
  assert.ok(forward);
  assert.ok(reverse);

  assert.equal(forward.count, 2);
  assert.deepEqual(forward.resultIds, ["pdf-to-md-only", "both-directions"]);
  assert.equal(forward.statedCount, 2);
  assert.equal(forward.workedOutCount, 0);
  assert.equal(forward.originSummary, "stated");

  assert.equal(reverse.count, 2);
  assert.deepEqual(reverse.resultIds, ["md-to-pdf-only", "both-directions"]);
  assert.equal(reverse.statedCount, 1);
  assert.equal(reverse.workedOutCount, 1);
  assert.equal(reverse.originSummary, "mixed");

  assert.notEqual(forward.accessibleLabel, reverse.accessibleLabel);
  assert.match(forward.accessibleLabel, /convert pdf to markdown/);
  assert.match(forward.accessibleLabel, /2 results/);
  assert.match(forward.accessibleLabel, /stated by the source/);
  assert.match(reverse.accessibleLabel, /convert markdown to pdf/);
  assert.match(reverse.accessibleLabel, /2 results/);
  assert.match(reverse.accessibleLabel, /1 stated by the source/);
  assert.match(reverse.accessibleLabel, /1 worked out by Tool Belts/);
});

test("keeps both options visible when a type filter empties one option", () => {
  const entries = buildScenarioEntries();
  const filters = { category: "documents-and-files", kind: "skill" };

  const summary = buildTaskDirectionComparisons(entries, filters);
  assert.equal(summary.groups.length, 1);

  const group = summary.groups[0];
  const forward = group.options.find(
    (option) => option.value === "convert pdf to markdown",
  );
  const reverse = group.options.find(
    (option) => option.value === "convert markdown to pdf",
  );
  assert.ok(forward);
  assert.ok(reverse);

  assert.equal(forward.count, 1);
  assert.deepEqual(forward.resultIds, ["pdf-to-md-only"]);
  assert.equal(forward.statedCount, 1);
  assert.equal(forward.workedOutCount, 0);
  assert.equal(forward.originSummary, "stated");

  assert.equal(reverse.count, 0);
  assert.deepEqual(reverse.resultIds, []);
  assert.equal(reverse.statedCount, 0);
  assert.equal(reverse.workedOutCount, 0);
  assert.equal(reverse.originSummary, "none");
  assert.equal(reverse.sourceOriginSummary, "mixed");

  assert.notEqual(forward.accessibleLabel, reverse.accessibleLabel);
  assert.match(reverse.accessibleLabel, /0 results/);
  assert.match(reverse.accessibleLabel, /unavailable under current filters/);
  assert.match(reverse.accessibleLabel, /convert markdown to pdf/);

  const view = taskDirectionComparisonView(entries, filters);
  const html = renderUpdate(view).main;
  assert.match(html, /convert pdf to markdown/);
  assert.match(html, /convert markdown to pdf/);
  assert.match(html, /name="category" value="documents-and-files"/);
  assert.match(html, /name="kind" value="skill"/);
});

test("handles a refreshed list that drops the highlighted task without leaking stale data", () => {
  const initial = buildScenarioEntries();
  const highlighted = "convert markdown to pdf";

  const before = buildTaskDirectionComparisons(
    initial,
    { category: "documents-and-files" },
    { highlightedTask: highlighted },
  );
  assert.equal(before.highlightedTask, highlighted);
  assert.equal(before.highlightedTaskUnavailable, false);

  const refreshed = [
    entry("pdf-to-md-only", "PDF Exporter", [pdfToMd()], {
      kind: "skill",
      taskOrigin: "stated",
    }),
    entry("pdf-to-md-alt", "Markdown Converter", [pdfToMd()], {
      kind: "tool",
      taskOrigin: "worked-out",
    }),
  ];

  const after = buildTaskDirectionComparisons(
    refreshed,
    { category: "documents-and-files", task: highlighted },
    { highlightedTask: highlighted },
  );
  assert.equal(after.highlightedTask, highlighted);
  assert.equal(after.highlightedTaskUnavailable, true);
  assert.equal(after.groups.length, 0);
  assert.match(after.announcement ?? "", /no longer available/i);
  assert.match(after.announcement ?? "", /convert markdown to pdf/);

  const view = taskDirectionComparisonView(
    refreshed,
    { category: "documents-and-files", task: highlighted },
    { highlightedTask: highlighted },
  );
  const rendered = renderPage(view);
  assert.match(rendered, /no longer available/i);
  assert.match(rendered, /convert markdown to pdf/);
  assert.doesNotMatch(rendered, /PDF Builder/);
  assert.doesNotMatch(rendered, /Round Tripper/);

  const returnForms = collectNodes(
    { tag: "root", attrs: {}, children: view.body },
    (node) =>
      node.tag === "form" &&
      collectNodes(
        node,
        (child) => child.tag === "button" && /Return/i.test(textOf(child)),
      ).length > 0,
  );
  assert.equal(returnForms.length, 1);
  const hiddenTask = collectNodes(
    returnForms[0],
    (node) => node.tag === "input" && node.attrs.name === "task",
  );
  assert.equal(hiddenTask.length, 1);
  assert.equal(hiddenTask[0].attrs.value, highlighted);
});

test("renders keyboard-safe radio comparison with distinct labels and exact task values", () => {
  const entries = [
    entry("one", "First", [{ verb: "convert", object: "PDF to Markdown" }], {
      taskOrigin: "stated",
    }),
    entry("two", "Second", [{ verb: "convert", object: "Markdown to PDF" }], {
      taskOrigin: "worked-out",
    }),
  ];
  const filters = {
    category: "documents-and-files",
    task: "convert PDF to Markdown",
  };

  const view = taskDirectionComparisonView(entries, filters);
  const root = { tag: "root", attrs: {}, children: view.body };
  const fieldsets = collectNodes(root, (node) => node.tag === "fieldset");
  assert.equal(fieldsets.length, 1);

  const radios = collectNodes(
    fieldsets[0],
    (node) => node.tag === "input" && node.attrs.type === "radio",
  );
  assert.equal(radios.length, 2);
  assert.deepEqual(
    radios.map((radio) => radio.attrs.value),
    ["convert PDF to Markdown", "convert Markdown to PDF"],
  );
  assert.equal(radios[0].attrs.checked, true);
  assert.equal(radios[1].attrs.checked, undefined);

  const labels = collectNodes(fieldsets[0], (node) => node.tag === "label").map(
    textOf,
  );
  assert.equal(new Set(labels).size, labels.length);
  assert.equal(new Set(radios.map((radio) => radio.attrs.id)).size, 2);

  for (const radio of radios) {
    const label = collectNodes(
      fieldsets[0],
      (node) => node.tag === "label" && node.attrs.for === radio.attrs.id,
    );
    assert.equal(label.length, 1);
  }

  const commitButton = collectNodes(
    root,
    (node) => node.tag === "button" && node.attrs.type === "submit",
  );
  assert.ok(
    commitButton.some((button) => /Apply task filter/i.test(textOf(button))),
  );
  assert.ok(commitButton.some((button) => /Return/i.test(textOf(button))));
});

test("preserves exact task value through selection and rejects malformed requests", () => {
  const entries = buildScenarioEntries();
  const baseFilters = {
    category: "documents-and-files",
    kind: "tool",
    task: "convert pdf to markdown",
  };

  const accepted = readDirectionComparisonSelection(
    {
      action: ["filter-index"],
      category: ["documents-and-files"],
      kind: ["tool"],
      task: ["convert markdown to pdf"],
    },
    baseFilters,
  );
  assert.equal(accepted.ok, true);
  assert.equal(accepted.filters.task, "convert markdown to pdf");
  assert.equal(accepted.filters.category, "documents-and-files");
  assert.equal(accepted.filters.kind, "tool");
  assert.deepEqual(
    applyIndexFilters(entries, accepted.filters).map(({ id }) => id),
    ["md-to-pdf-only", "both-directions"],
  );

  const exactCase = readDirectionComparisonSelection(
    {
      action: ["filter-index"],
      category: ["documents-and-files"],
      task: ["Convert  PDF to Markdown"],
    },
    baseFilters,
  );
  assert.equal(exactCase.ok, true);
  assert.equal(exactCase.filters.task, "Convert  PDF to Markdown");

  const denied = readDirectionComparisonSelection(
    {
      action: ["delete-index"],
      task: ["convert markdown to pdf"],
    },
    baseFilters,
  );
  assert.equal(denied.ok, false);
  assert.equal(baseFilters.task, "convert pdf to markdown");

  const multiTask = readDirectionComparisonSelection(
    {
      action: ["filter-index"],
      task: ["convert pdf to markdown", "convert markdown to pdf"],
    },
    baseFilters,
  );
  assert.equal(multiTask.ok, false);

  const tooLong = readDirectionComparisonSelection(
    {
      action: ["filter-index"],
      task: ["a".repeat(251)],
    },
    baseFilters,
  );
  assert.equal(tooLong.ok, false);
});

test("does not group tasks with the same words in the same order", () => {
  const entries = [
    entry("one", "First", [pdfToMd()]),
    entry("two", "Second", [{ verb: "convert", object: "pdf  to  markdown" }]),
    entry("three", "Third", [{ verb: "convert", object: "PDF TO MARKDOWN" }]),
  ];

  const summary = buildTaskDirectionComparisons(entries, {
    category: "documents-and-files",
  });
  assert.equal(summary.groups.length, 0);
});

test("does not mutate input entries or filters", () => {
  const entries = buildScenarioEntries();
  const entriesCopy = structuredClone(entries);
  const filters = { category: "documents-and-files", kind: "tool" };
  const filtersCopy = structuredClone(filters);

  buildTaskDirectionComparisons(entries, filters, {
    highlightedTask: "convert pdf to markdown",
  });
  taskDirectionComparisonView(entries, filters, {
    highlightedTask: "convert pdf to markdown",
  });

  assert.deepEqual(entries, entriesCopy);
  assert.deepEqual(filters, filtersCopy);
});
