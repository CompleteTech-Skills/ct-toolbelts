import assert from "node:assert/strict";
import test from "node:test";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  buildTaskCategoryCrossings,
  taskCategoryCrossingsView,
} from "../packages/picker/src/filter-task-category-crossings.ts";
import { applyIndexFilters } from "../packages/picker/src/index-filters.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function entry(id, options = {}) {
  return {
    id,
    name: id,
    kind: options.kind ?? { value: "skill", origin: "stated" },
    tasks: options.tasks ?? {
      value: [{ verb: "find", object: "secrets" }],
      origin: "stated",
    },
    ...(options.category === undefined ? {} : { category: options.category }),
    sources: { value: ["https://example.test"], origin: "stated" },
    private: false,
    mayBeSaved: true,
  };
}

function bodyText(view) {
  return renderNodes(view.body);
}

test("counts each matching entry once and separates category origins and missing", () => {
  const entries = [
    entry("repeat-stated", {
      tasks: {
        value: [
          { verb: "find", object: "secrets" },
          { verb: "find", object: "secrets" },
        ],
      },
      category: { value: "security", origin: "stated" },
    }),
    entry("security-inferred", {
      category: { value: "security", origin: "worked-out" },
    }),
    entry("security-stated-later", {
      category: { value: "security", origin: "stated" },
    }),
    entry("actual-other", { category: { value: "other", origin: "stated" } }),
    entry("missing"),
    entry("wrong-task", {
      tasks: { value: [{ verb: "write", object: "docs" }] },
      category: { value: "writing-and-content", origin: "stated" },
    }),
  ];

  const summary = buildTaskCategoryCrossings(entries, { task: "find secrets" });
  assert.equal(summary.resultCount, 5);
  assert.deepEqual(
    summary.categories.find(({ category }) => category === "security"),
    { category: "security", total: 3, stated: 2, inferred: 1 },
  );
  assert.deepEqual(
    summary.categories.find(({ category }) => category === "other"),
    { category: "other", total: 1, stated: 1, inferred: 0 },
  );
  assert.deepEqual(summary.missing, { total: 1 });
  assert.deepEqual(
    summary.categories.map(({ category }) => category),
    [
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
    ],
  );
});

test("kind narrows the task, and clearing it restores entries across kinds", () => {
  const entries = [
    entry("skill", { category: { value: "security", origin: "stated" } }),
    entry("tool", {
      kind: { value: "tool", origin: "stated" },
      category: { value: "infrastructure", origin: "worked-out" },
    }),
    entry("belt", {
      kind: { value: "belt", origin: "stated" },
      category: { value: "other", origin: "stated" },
    }),
  ];

  const skill = buildTaskCategoryCrossings(entries, {
    task: "find secrets",
    kind: "skill",
  });
  assert.equal(skill.resultCount, 1);
  assert.equal(
    skill.categories.find(({ category }) => category === "security")?.total,
    1,
  );

  const allKinds = buildTaskCategoryCrossings(entries, {
    task: "find secrets",
  });
  assert.equal(allKinds.resultCount, 3);
  assert.equal(
    allKinds.categories.reduce((sum, item) => sum + item.total, 0) +
      allKinds.missing.total,
    3,
  );
});

test("shows no category counts for zero task results", () => {
  const view = taskCategoryCrossingsView([entry("one")], {
    task: "unmatched task",
  });
  const text = bodyText(view);
  assert.match(text, /0 entries match/);
  assert.match(text, /No categories remain for this task/);
});

test("displayed totals match direct category filtering and view is keyboard-readable", () => {
  const entries = [
    entry("a", { category: { value: "security", origin: "stated" } }),
    entry("b", {
      category: { value: "security", origin: "worked-out" },
      kind: { value: "tool", origin: "stated" },
    }),
    entry("c", { category: { value: "other", origin: "stated" } }),
    entry("d"),
  ];
  const filters = { task: "find secrets" };
  const view = taskCategoryCrossingsView(entries, filters);
  const summary = buildTaskCategoryCrossings(entries, filters);

  for (const item of summary.categories) {
    assert.equal(
      item.total,
      applyIndexFilters(entries, { ...filters, category: item.category })
        .length,
    );
  }
  assert.match(bodyText(view), /security.*2 entries.*1 stated.*1 inferred/s);
  assert.match(bodyText(view), /other.*1 entry.*1 stated.*0 inferred/s);
  assert.match(bodyText(view), /Category not known.*1 entry/s);
  assert.deepEqual(accessibilityProblems(view), []);
});
