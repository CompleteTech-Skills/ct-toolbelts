import assert from "node:assert/strict";
import test from "node:test";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  applyIndexFilters,
  indexFilterView,
  readIndexFilters,
  suggestRemoval,
} from "../packages/picker/src/index-filters.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function makeEntry(name, options = {}) {
  const entry = {
    id: options.id ?? `id:${name}`,
    name,
    kind: options.kind ?? { value: "skill", origin: "stated" },
    sources: { value: ["https://example.test"], origin: "stated" },
    private: false,
    mayBeSaved: true,
  };
  if (options.category !== undefined) entry.category = options.category;
  if (options.tasks !== undefined) entry.tasks = options.tasks;
  return entry;
}

function findElements(nodes, predicate, found = []) {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    if (predicate(node)) found.push(node);
    findElements(node.children, predicate, found);
  }
  return found;
}

function textOf(node) {
  if (typeof node === "string") return node;
  return node.children.map(textOf).join("");
}

function formValues(form) {
  const values = {};
  for (const input of findElements(
    form.children,
    (node) => node.tag === "input" && node.attrs.type === "hidden",
  )) {
    const name = input.attrs.name;
    const value = input.attrs.value;
    if (typeof name === "string" && typeof value === "string") {
      values[name] = [...(values[name] ?? []), value];
    }
  }
  return values;
}

function findFormsClearingCategory(view, expectedPreserved) {
  return findElements(view.body, (node) => node.tag === "form").filter(
    (form) => {
      const values = formValues(form);
      if (values.action?.[0] !== "filter-index") return false;
      if (Object.hasOwn(values, "category")) return false;
      // Exclude the main filter form (which contains <select> controls).
      if (findElements(form.children, (node) => node.tag === "select").length) {
        return false;
      }
      const parsed = readIndexFilters(values);
      if (!parsed.ok) return false;
      const keys = Object.keys(parsed.filters).sort();
      const expectedKeys = Object.keys(expectedPreserved).sort();
      return (
        keys.length === expectedKeys.length &&
        keys.every((key) => parsed.filters[key] === expectedPreserved[key])
      );
    },
  );
}

function resultNames(view) {
  return findElements(view.body, (node) => node.tag === "h3").map(textOf);
}

const mixedEntries = [
  makeEntry("Missing Category Tool", {
    kind: { value: "tool", origin: "stated" },
    tasks: { value: [{ verb: "control", object: "lights" }], origin: "stated" },
  }),
  makeEntry("Second Missing Tool", {
    kind: { value: "tool", origin: "stated" },
    tasks: { value: [{ verb: "control", object: "lights" }], origin: "stated" },
  }),
  makeEntry("Stated Other Tool", {
    kind: { value: "tool", origin: "stated" },
    category: { value: "other", origin: "stated" },
    tasks: { value: [{ verb: "control", object: "lights" }], origin: "stated" },
  }),
  makeEntry("Inferred Other Tool", {
    kind: { value: "tool", origin: "worked-out" },
    category: { value: "other", origin: "worked-out" },
    tasks: {
      value: [{ verb: "control", object: "lights" }],
      origin: "worked-out",
    },
  }),
  makeEntry("Security Tool", {
    kind: { value: "tool", origin: "stated" },
    category: { value: "security", origin: "stated" },
    tasks: { value: [{ verb: "control", object: "lights" }], origin: "stated" },
  }),
  makeEntry("Unrelated Missing Skill", {
    kind: { value: "skill", origin: "stated" },
    tasks: { value: [{ verb: "read", object: "notes" }], origin: "stated" },
  }),
];

test("explains missing category counts versus other and clears category while preserving task and type", () => {
  const baseFilters = { task: "control lights", kind: "tool" };
  const baseView = indexFilterView(mixedEntries, baseFilters);
  const baseHtml = renderNodes(baseView.body);

  assert.equal(applyIndexFilters(mixedEntries, baseFilters).length, 5);
  assert.match(baseHtml, /other \(2\)/);
  assert.match(baseHtml, /security \(1\)/);
  assert.match(
    baseHtml,
    /2 otherwise matching entries have no category \(Category not known\)\./,
  );
  assert.match(
    baseHtml,
    /Choosing other selects only entries labelled other\./,
  );
  assert.deepEqual(accessibilityProblems(baseView), []);

  // Selecting "other" includes both stated and worked-out other, excluding missing entries.
  const otherFilters = { ...baseFilters, category: "other" };
  const otherView = indexFilterView(mixedEntries, otherFilters);
  const otherHtml = renderNodes(otherView.body);

  assert.deepEqual(resultNames(otherView), [
    "Stated Other Tool",
    "Inferred Other Tool",
  ]);
  assert.match(otherHtml, /other \(stated by the source\)/);
  assert.match(otherHtml, /other \(worked out by Tool Belts\)/);
  assert.match(
    otherHtml,
    /2 otherwise matching entries have no category \(Category not known\)\./,
  );
  assert.match(
    otherHtml,
    /Choosing other selects only entries labelled other\./,
  );

  // Exactly one clear-category control exists, preserving task and kind.
  const clearForms = findFormsClearingCategory(otherView, baseFilters);
  assert.equal(clearForms.length, 1);
  assert.match(textOf(clearForms[0]), /Clear category filter \(5 results\)/);

  const restored = readIndexFilters(formValues(clearForms[0]));
  assert.deepEqual(restored, { ok: true, filters: baseFilters });

  const restoredView = indexFilterView(mixedEntries, restored.filters);
  assert.deepEqual(resultNames(restoredView), [
    "Missing Category Tool",
    "Second Missing Tool",
    "Stated Other Tool",
    "Inferred Other Tool",
    "Security Tool",
  ]);
  assert.deepEqual(accessibilityProblems(otherView), []);
});

test("uses singular grammar for a single missing-category entry", () => {
  const entries = [
    makeEntry("Only Missing", {
      kind: { value: "skill", origin: "stated" },
      tasks: { value: [{ verb: "read", object: "notes" }], origin: "stated" },
    }),
    makeEntry("Stated Other", {
      kind: { value: "skill", origin: "stated" },
      category: { value: "other", origin: "stated" },
      tasks: { value: [{ verb: "read", object: "notes" }], origin: "stated" },
    }),
  ];
  const html = renderNodes(indexFilterView(entries, {}).body);
  assert.match(
    html,
    /1 otherwise matching entry has no category \(Category not known\)\./,
  );
});

test("omits missing-category note when all otherwise matching entries have a category", () => {
  const entries = [
    makeEntry("Stated Other", {
      kind: { value: "tool", origin: "stated" },
      category: { value: "other", origin: "stated" },
    }),
    makeEntry("Missing Skill", {
      kind: { value: "skill", origin: "stated" },
    }),
  ];
  const view = indexFilterView(entries, { kind: "tool" });
  assert.doesNotMatch(
    renderNodes(view.body),
    /have no category|has no category/,
  );
});

test("avoids duplicate clear-category controls on empty category results with an equivalent recovery action", () => {
  const emptyCategoryFilters = {
    task: "control lights",
    kind: "tool",
    category: "communication",
  };
  assert.deepEqual(applyIndexFilters(mixedEntries, emptyCategoryFilters), []);
  assert.deepEqual(suggestRemoval(mixedEntries, emptyCategoryFilters), [
    { filter: "category", found: 5 },
  ]);

  const emptyView = indexFilterView(mixedEntries, emptyCategoryFilters);
  const emptyHtml = renderNodes(emptyView.body);
  assert.match(
    emptyHtml,
    /2 otherwise matching entries have no category \(Category not known\)\./,
  );
  assert.match(emptyHtml, /Remove the category filter \(5 results\)/);
  assert.doesNotMatch(emptyHtml, /Clear category filter/);

  const recoveryForms = findFormsClearingCategory(emptyView, {
    task: "control lights",
    kind: "tool",
  });
  assert.equal(recoveryForms.length, 1);

  const restored = readIndexFilters(formValues(recoveryForms[0]));
  assert.deepEqual(restored, {
    ok: true,
    filters: { task: "control lights", kind: "tool" },
  });
  assert.equal(applyIndexFilters(mixedEntries, restored.filters).length, 5);
  assert.deepEqual(accessibilityProblems(emptyView), []);
});

test("an empty index keeps the selected category without offering to clear it", () => {
  const view = indexFilterView([], { category: "other" });
  const html = renderNodes(view.body);
  assert.match(
    html,
    /<option value="other" selected>other \(no matching entries\)<\/option>/,
  );
  assert.match(
    html,
    /Removing filters will not show results until items are indexed\./,
  );
  assert.doesNotMatch(html, /Remove all filters|Clear category filter/);
  assert.equal(findFormsClearingCategory(view, {}).length, 0);
});

test("keeps clear-category control when empty result offers only remove-all-filters alongside other active filters", () => {
  const view = indexFilterView(mixedEntries, {
    task: "control lights",
    kind: "belt",
    category: "communication",
  });
  const html = renderNodes(view.body);
  assert.match(html, /Remove all filters/);
  assert.match(html, /Clear category filter \(0 results\)/);

  const clearForms = findFormsClearingCategory(view, {
    task: "control lights",
    kind: "belt",
  });
  assert.equal(clearForms.length, 1);
  assert.deepEqual(readIndexFilters(formValues(clearForms[0])), {
    ok: true,
    filters: { task: "control lights", kind: "belt" },
  });
});
