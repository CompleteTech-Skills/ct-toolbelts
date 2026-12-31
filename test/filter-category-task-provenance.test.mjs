import assert from "node:assert/strict";
import test from "node:test";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  buildCategoryTaskProvenance,
  categoryTaskProvenanceView,
} from "../packages/picker/src/filter-category-task-provenance.ts";
import {
  applyIndexFilters,
  indexFilterView,
  readIndexFilters,
} from "../packages/picker/src/index-filters.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function makeEntry(id, name, options = {}) {
  return {
    id,
    name,
    kind: options.kind ?? { value: "skill", origin: "stated" },
    ...(options.tasks === undefined ? {} : { tasks: options.tasks }),
    ...(options.category === undefined ? {} : { category: options.category }),
    sources: { value: ["https://example.test"], origin: "stated" },
    private: false,
    mayBeSaved: true,
  };
}

function findElements(nodes, predicate, found = []) {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    if (predicate(node)) found.push(node);
    findElements(node.children, predicate, found);
  }
  return found;
}

function nodeText(node) {
  if (typeof node === "string") return node;
  return node.children.map(nodeText).join("");
}

function formValues(form) {
  const values = {};
  for (const input of findElements(
    form.children,
    (node) => node.tag === "input" && node.attrs.type === "hidden",
  )) {
    const { name, value } = input.attrs;
    if (typeof name === "string" && typeof value === "string") {
      values[name] = [...(values[name] ?? []), value];
    }
  }
  return values;
}

function taskOptions(view) {
  const selects = findElements(
    view.body,
    (node) => node.tag === "select" && node.attrs.name === "task",
  );
  assert.equal(selects.length, 1);
  return findElements(selects[0].children, (node) => node.tag === "option").map(
    (option) => ({
      value: option.attrs.value,
      selected: option.attrs.selected === true,
      label: nodeText(option),
    }),
  );
}

test("leaves view unchanged when not browsing a category", () => {
  const entries = [
    makeEntry("s1", "Secret scan", {
      category: { value: "security", origin: "stated" },
      tasks: {
        value: [{ verb: "find", object: "secrets" }],
        origin: "worked-out",
      },
    }),
  ];
  const filters = { kind: "skill" };

  assert.deepEqual(buildCategoryTaskProvenance(entries, filters), {
    browsingCategory: false,
    category: null,
    kind: "skill",
    activeTask: null,
    activeResultCount: 1,
    options: [],
  });
  assert.deepEqual(
    categoryTaskProvenanceView(entries, filters),
    indexFilterView(entries, filters),
  );
});

test("distinguishes stated tasks under inferred categories from inferred tasks under stated categories", () => {
  const entries = [
    makeEntry("stated-task-inferred-cat", "Key Finder", {
      category: { value: "security", origin: "worked-out" },
      tasks: { value: [{ verb: "find", object: "secrets" }], origin: "stated" },
    }),
    makeEntry("inferred-task-stated-cat", "Audit Helper", {
      category: { value: "security", origin: "stated" },
      tasks: {
        value: [{ verb: "audit", object: "configs" }],
        origin: "worked-out",
      },
    }),
    makeEntry("other-cat", "Docs Writer", {
      category: { value: "writing-and-content", origin: "stated" },
      tasks: { value: [{ verb: "write", object: "docs" }], origin: "stated" },
    }),
  ];
  const filters = { category: "security" };

  const summary = buildCategoryTaskProvenance(entries, filters);
  assert.equal(summary.browsingCategory, true);
  assert.equal(summary.category, "security");
  assert.equal(summary.activeResultCount, 2);
  assert.deepEqual(summary.options, [
    {
      value: "audit configs",
      selected: false,
      total: 1,
      statedTaskCount: 0,
      inferredTaskCount: 1,
      status: "inferred-only",
      breakdown: {
        statedCategoryStatedTask: 0,
        statedCategoryInferredTask: 1,
        inferredCategoryStatedTask: 0,
        inferredCategoryInferredTask: 0,
      },
    },
    {
      value: "find secrets",
      selected: false,
      total: 1,
      statedTaskCount: 1,
      inferredTaskCount: 0,
      status: "stated",
      breakdown: {
        statedCategoryStatedTask: 0,
        statedCategoryInferredTask: 0,
        inferredCategoryStatedTask: 1,
        inferredCategoryInferredTask: 0,
      },
    },
  ]);

  const view = categoryTaskProvenanceView(entries, filters);
  const options = taskOptions(view);
  assert.deepEqual(
    options.map((item) => item.value),
    ["", "audit configs", "find secrets", "write docs"],
  );
  assert.match(options[1].label, /1 entry, inferred task labels only/);
  assert.match(options[2].label, /1 entry, 1 stated, 0 inferred/);
  assert.match(options[3].label, /0 entries/);

  const html = renderNodes(view.body);
  assert.match(html, /at least one stated task label/);
  assert.match(html, /inferred category and stated task: 1/);
  assert.match(html, /inferred task labels only \(worked out by Tool Belts\)/);
  assert.match(html, /stated category and inferred task: 1/);
  assert.doesNotMatch(html, /\bstyle=/i);
  assert.deepEqual(accessibilityProblems(view), []);
});

test("handles mixed evidence for identical wording and counts each entry once per option", () => {
  const entries = [
    makeEntry("e-ss", "SS Skill", {
      category: { value: "security", origin: "stated" },
      tasks: {
        value: [
          { verb: "find", object: "secrets" },
          { verb: "find", object: "secrets" },
        ],
        origin: "stated",
      },
    }),
    makeEntry("e-si", "SI Tool", {
      kind: { value: "tool", origin: "stated" },
      category: { value: "security", origin: "stated" },
      tasks: {
        value: [{ verb: "find", object: "Secrets" }],
        origin: "worked-out",
      },
    }),
    makeEntry("e-is", "IS Belt", {
      kind: { value: "belt", origin: "stated" },
      category: { value: "security", origin: "worked-out" },
      tasks: {
        value: [{ verb: "find", object: "secrets" }],
        origin: "stated",
      },
    }),
    makeEntry("e-ii", "II Skill", {
      category: { value: "security", origin: "worked-out" },
      tasks: {
        value: [{ verb: "find", object: "secrets" }],
        origin: "worked-out",
      },
    }),
  ];
  const filters = { category: "security", task: "FIND SECRETS" };

  const summary = buildCategoryTaskProvenance(entries, filters);
  assert.equal(summary.activeResultCount, 4);
  assert.equal(
    summary.activeResultCount,
    applyIndexFilters(entries, filters).length,
  );
  assert.equal(summary.options.length, 1);
  assert.deepEqual(summary.options[0], {
    value: "find Secrets",
    selected: true,
    total: 4,
    statedTaskCount: 2,
    inferredTaskCount: 2,
    status: "stated",
    breakdown: {
      statedCategoryStatedTask: 1,
      statedCategoryInferredTask: 1,
      inferredCategoryStatedTask: 1,
      inferredCategoryInferredTask: 1,
    },
  });

  const view = categoryTaskProvenanceView(entries, filters);
  const options = taskOptions(view);
  assert.deepEqual(
    options.map((option) => option.value),
    ["", "find Secrets"],
  );
  assert.equal(options[1].selected, true);
  assert.match(options[1].label, /4 entries, 2 stated, 2 inferred/);

  const html = renderNodes(view.body);
  assert.equal((html.match(/\(selected\)/g) ?? []).length, 1);
  assert.match(html, /stated category and stated task: 1/);
  assert.match(html, /stated category and inferred task: 1/);
  assert.match(html, /inferred category and stated task: 1/);
  assert.match(html, /inferred category and inferred task: 1/);
  assert.deepEqual(accessibilityProblems(view), []);
});

test("keeps the dropdown spelling when only another case matches the active category", () => {
  const entries = [
    makeEntry("skill", "Scanner", {
      category: { value: "security", origin: "stated" },
      tasks: {
        value: [{ verb: "scan", object: "code" }],
        origin: "worked-out",
      },
    }),
    makeEntry("tool", "Checker", {
      category: { value: "testing-and-quality", origin: "stated" },
      tasks: { value: [{ verb: "scan", object: "CODE" }], origin: "stated" },
    }),
  ];
  const filters = { category: "security", task: "Scan Code" };
  for (const rows of [entries, entries.toReversed()]) {
    const summary = buildCategoryTaskProvenance(rows, filters);
    assert.deepEqual(
      summary.options.map((option) => option.value),
      ["scan CODE"],
    );
    const view = categoryTaskProvenanceView(rows, filters);
    assert.deepEqual(taskOptions(view), [
      { value: "", label: "Any", selected: false },
      {
        value: "scan CODE",
        label: "scan CODE — 1 entry, inferred task labels only",
        selected: true,
      },
    ]);
    assert.match(
      renderNodes(view.body),
      /scan code \(worked out by Tool Belts\)/,
    );
  }
});

test("recomputes provenance and availability when the kind filter changes", () => {
  const entries = [
    makeEntry("skill-stated", "Skill Stated", {
      kind: { value: "skill", origin: "stated" },
      category: { value: "testing-and-quality", origin: "stated" },
      tasks: { value: [{ verb: "run", object: "tests" }], origin: "stated" },
    }),
    makeEntry("tool-inferred", "Tool Inferred", {
      kind: { value: "tool", origin: "stated" },
      category: { value: "testing-and-quality", origin: "stated" },
      tasks: {
        value: [{ verb: "run", object: "tests" }],
        origin: "worked-out",
      },
    }),
    makeEntry("skill-only", "Skill Only", {
      kind: { value: "skill", origin: "stated" },
      category: { value: "testing-and-quality", origin: "worked-out" },
      tasks: { value: [{ verb: "lint", object: "code" }], origin: "stated" },
    }),
  ];

  const allKinds = buildCategoryTaskProvenance(entries, {
    category: "testing-and-quality",
  });
  assert.deepEqual(
    allKinds.options.map((option) => option.value),
    ["lint code", "run tests"],
  );
  assert.equal(allKinds.options[1].status, "stated");
  assert.equal(allKinds.options[1].total, 2);

  const toolsOnly = buildCategoryTaskProvenance(entries, {
    category: "testing-and-quality",
    kind: "tool",
  });
  assert.deepEqual(toolsOnly.options, [
    {
      value: "run tests",
      selected: false,
      total: 1,
      statedTaskCount: 0,
      inferredTaskCount: 1,
      status: "inferred-only",
      breakdown: {
        statedCategoryStatedTask: 0,
        statedCategoryInferredTask: 1,
        inferredCategoryStatedTask: 0,
        inferredCategoryInferredTask: 0,
      },
    },
  ]);

  const beltsOnly = buildCategoryTaskProvenance(entries, {
    category: "testing-and-quality",
    kind: "belt",
  });
  assert.deepEqual(beltsOnly.options, []);
  const emptyView = categoryTaskProvenanceView(entries, {
    category: "testing-and-quality",
    kind: "belt",
  });
  assert.match(
    renderNodes(emptyView.body),
    /No task options match the active category and filters/,
  );
  assert.deepEqual(accessibilityProblems(emptyView), []);
});

test("updates provenance when a refresh replaces an inferred label with a stated label", () => {
  const before = [
    makeEntry("entry-1", "Scanner", {
      category: { value: "security", origin: "worked-out" },
      tasks: {
        value: [{ verb: "scan", object: "repos" }],
        origin: "worked-out",
      },
    }),
  ];
  const after = [
    makeEntry("entry-1", "Scanner", {
      category: { value: "security", origin: "stated" },
      tasks: { value: [{ verb: "scan", object: "repos" }], origin: "stated" },
    }),
  ];
  const filters = { category: "security" };

  const first = buildCategoryTaskProvenance(before, filters);
  assert.equal(first.options[0].status, "inferred-only");
  assert.deepEqual(first.options[0].breakdown, {
    statedCategoryStatedTask: 0,
    statedCategoryInferredTask: 0,
    inferredCategoryStatedTask: 0,
    inferredCategoryInferredTask: 1,
  });

  const refreshed = buildCategoryTaskProvenance(after, filters);
  assert.equal(refreshed.options[0].status, "stated");
  assert.deepEqual(refreshed.options[0].breakdown, {
    statedCategoryStatedTask: 1,
    statedCategoryInferredTask: 0,
    inferredCategoryStatedTask: 0,
    inferredCategoryInferredTask: 0,
  });
});

test("preserves submitted values, selected option, announcement, and empty-result recovery", () => {
  const entries = [
    makeEntry("s1", "Lint Skill", {
      kind: { value: "skill", origin: "stated" },
      category: { value: "testing-and-quality", origin: "stated" },
      tasks: { value: [{ verb: "lint", object: "files" }], origin: "stated" },
    }),
    makeEntry("t1", "Format Tool", {
      kind: { value: "tool", origin: "stated" },
      category: { value: "testing-and-quality", origin: "worked-out" },
      tasks: {
        value: [{ verb: "format", object: "files" }],
        origin: "worked-out",
      },
    }),
  ];
  const filters = {
    category: "testing-and-quality",
    task: "format files",
    kind: "skill",
  };

  const baseView = indexFilterView(entries, filters);
  const view = categoryTaskProvenanceView(entries, filters);

  assert.equal(view.title, baseView.title);
  assert.equal(view.announcement, baseView.announcement);

  const options = taskOptions(view);
  const baseOptions = taskOptions(baseView);
  assert.deepEqual(
    options.map((item) => ({ value: item.value, selected: item.selected })),
    baseOptions.map((item) => ({ value: item.value, selected: item.selected })),
  );

  const html = renderNodes(view.body);
  assert.match(html, /No results match these filters/);
  assert.match(html, /Remove the kind filter \(1 results\)/);

  const recoveryForms = findElements(
    view.body,
    (node) => node.tag === "form" && /Remove the /.test(nodeText(node)),
  );
  assert.ok(recoveryForms.length >= 1);
  for (const form of recoveryForms) {
    const parsed = readIndexFilters(formValues(form));
    assert.equal(parsed.ok, true);
    assert.ok(applyIndexFilters(entries, parsed.filters).length > 0);
  }
  assert.deepEqual(accessibilityProblems(view), []);
});

test("escapes hostile task text and does not mutate caller inputs", () => {
  const entries = [
    makeEntry("xss-1", "Safe Name", {
      category: { value: "security", origin: "stated" },
      tasks: {
        value: [{ verb: "check", object: '<img src=x onerror="bad">' }],
        origin: "worked-out",
      },
    }),
  ];
  const filters = { category: "security" };
  const entriesBefore = structuredClone(entries);
  const filtersBefore = structuredClone(filters);

  const view = categoryTaskProvenanceView(entries, filters);
  const html = renderNodes(view.body);
  assert.match(html, /&lt;img src=x onerror=&quot;bad&quot;&gt;/);
  assert.doesNotMatch(html, /<img\b/i);
  assert.deepEqual(entries, entriesBefore);
  assert.deepEqual(filters, filtersBefore);
});
