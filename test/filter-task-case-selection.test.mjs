import assert from "node:assert/strict";
import test from "node:test";
import {
  applyIndexFilters,
  indexFilterView,
  readIndexFilters,
} from "../packages/picker/src/index-filters.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function makeEntry(id, name, object, options = {}) {
  return {
    id,
    name,
    kind: {
      value: options.kind ?? "skill",
      origin: options.kindOrigin ?? "stated",
    },
    category: {
      value: options.category ?? "security",
      origin: options.categoryOrigin ?? "stated",
    },
    tasks: {
      value: [{ verb: options.verb ?? "scan", object }],
      origin: options.taskOrigin ?? "stated",
    },
    sources: {
      value: [options.source ?? `https://example.test/${id}`],
      origin: "stated",
    },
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

function textOf(node) {
  if (typeof node === "string") return node;
  return node.children.map(textOf).join("");
}

function selectOptions(view, name) {
  const selects = findElements(
    view.body,
    (node) => node.tag === "select" && node.attrs.name === name,
  );
  assert.equal(selects.length, 1);
  return findElements(selects[0].children, (node) => node.tag === "option").map(
    (option) => ({
      value: option.attrs.value,
      label: textOf(option),
      selected: option.attrs.selected === true,
    }),
  );
}

function taskSelectHtml(view) {
  const html = renderNodes(view.body);
  const match = html.match(/<select name="task">[\s\S]*?<\/select>/);
  assert.ok(match, "rendered HTML includes task select");
  return match[0];
}

const mixedEntries = [
  makeEntry("mixed-case", "Mixed Case Skill", "Code", {
    kind: "skill",
    category: "security",
    taskOrigin: "stated",
    source: "https://source-a.example.test",
  }),
  makeEntry("lower-case", "Lower Case Tool", "code", {
    kind: "tool",
    category: "security",
    taskOrigin: "worked-out",
    source: "https://source-b.example.test",
  }),
  makeEntry("upper-case", "Upper Case Belt", "CODE", {
    kind: "belt",
    category: "testing-and-quality",
    taskOrigin: "stated",
    source: "https://source-c.example.test",
  }),
  makeEntry("other-task", "Other Task Skill", "Logs", {
    kind: "skill",
    category: "security",
    taskOrigin: "worked-out",
    source: "https://source-d.example.test",
  }),
];

test("groups case-equivalent task options across sources and preserves per-result attribution", () => {
  const actualSpellings = new Set(["scan Code", "scan code", "scan CODE"]);
  const activeFilter = { task: "SCAN code" };
  const expectedMatches = applyIndexFilters(mixedEntries, activeFilter);
  assert.deepEqual(
    expectedMatches.map((entry) => entry.id),
    ["mixed-case", "lower-case", "upper-case"],
  );

  const view = indexFilterView(mixedEntries, activeFilter);
  const options = selectOptions(view, "task");
  assert.deepEqual(
    options.map((option) => option.value),
    ["", "scan CODE", "scan Logs"],
  );

  const selected = options.filter((option) => option.selected);
  assert.equal(selected.length, 1);
  assert.equal(selected[0].value, "scan CODE");
  assert.equal(
    selected[0].label,
    "scan CODE (some stated by the source, some worked out by Tool Belts)",
  );
  assert.ok(actualSpellings.has(selected[0].value));

  const selectHtml = taskSelectHtml(view);
  assert.equal((selectHtml.match(/\bselected\b/g) ?? []).length, 1);

  const submitted = readIndexFilters({
    action: ["filter-index"],
    task: [selected[0].value],
  });
  assert.deepEqual(submitted, { ok: true, filters: { task: "scan CODE" } });
  assert.deepEqual(
    applyIndexFilters(mixedEntries, submitted.filters).map((entry) => entry.id),
    expectedMatches.map((entry) => entry.id),
  );

  const html = renderNodes(view.body.slice(1));
  assert.match(html, /scan Code \(stated by the source\)/);
  assert.match(html, /scan code \(worked out by Tool Belts\)/);
  assert.match(html, /scan CODE \(stated by the source\)/);
  assert.doesNotMatch(html, /scan Logs \(worked out by Tool Belts\)/);
});

test("chooses the same displayed task spelling regardless of input order", () => {
  const reversed = [...mixedEntries].reverse();
  const rotated = [
    mixedEntries[1],
    mixedEntries[3],
    mixedEntries[0],
    mixedEntries[2],
  ];

  const baseline = selectOptions(
    indexFilterView(mixedEntries, { task: "scan code" }),
    "task",
  );
  for (const variant of [reversed, rotated]) {
    const options = selectOptions(
      indexFilterView(variant, { task: "scan code" }),
      "task",
    );
    assert.deepEqual(options, baseline);
    const selected = options.filter((option) => option.selected);
    assert.equal(selected.length, 1);
    assert.equal(selected[0].value, "scan CODE");
  }
});

test("combines an active cased task with category and kind filters and keeps submitted results identical", () => {
  const filters = {
    task: "Scan Code",
    category: "security",
    kind: "tool",
  };
  const expectedIds = applyIndexFilters(mixedEntries, filters).map(
    (entry) => entry.id,
  );
  assert.deepEqual(expectedIds, ["lower-case"]);

  const view = indexFilterView(mixedEntries, filters);
  const taskOptions = selectOptions(view, "task");
  const selectedTasks = taskOptions.filter((option) => option.selected);
  assert.equal(selectedTasks.length, 1);
  assert.equal(selectedTasks[0].value, "scan CODE");

  const selectedCategories = selectOptions(view, "category").filter(
    (option) => option.selected,
  );
  assert.deepEqual(
    selectedCategories.map((option) => option.value),
    ["security"],
  );
  const selectedKinds = selectOptions(view, "kind").filter(
    (option) => option.selected,
  );
  assert.deepEqual(
    selectedKinds.map((option) => option.value),
    ["tool"],
  );

  const submitted = readIndexFilters({
    action: ["filter-index"],
    task: [selectedTasks[0].value],
    category: [selectedCategories[0].value],
    kind: [selectedKinds[0].value],
  });
  assert.deepEqual(submitted, {
    ok: true,
    filters: {
      task: "scan CODE",
      category: "security",
      kind: "tool",
    },
  });
  assert.deepEqual(
    applyIndexFilters(mixedEntries, submitted.filters).map((entry) => entry.id),
    expectedIds,
  );

  const html = renderNodes(view.body);
  assert.match(html, /Lower Case Tool/);
  assert.match(html, /scan code \(worked out by Tool Belts\)/);
  assert.doesNotMatch(html, /Mixed Case Skill/);
  assert.doesNotMatch(html, /Upper Case Belt/);
  assert.equal(view.announcement, "1 result");
});

test("clears an active task back to Any without dropping category or kind", () => {
  const cleared = readIndexFilters({
    action: ["filter-index"],
    task: [""],
    category: ["security"],
    kind: ["skill"],
  });
  assert.deepEqual(cleared, {
    ok: true,
    filters: { category: "security", kind: "skill" },
  });

  const view = indexFilterView(mixedEntries, cleared.filters);
  const taskOptions = selectOptions(view, "task");
  assert.equal(taskOptions[0].value, "");
  assert.equal(taskOptions[0].label, "Any");
  assert.equal(taskOptions.filter((option) => option.selected).length, 0);
  assert.equal((taskSelectHtml(view).match(/\bselected\b/g) ?? []).length, 0);

  assert.deepEqual(
    applyIndexFilters(mixedEntries, cleared.filters).map((entry) => entry.id),
    ["mixed-case", "other-task"],
  );
  assert.deepEqual(
    selectOptions(view, "category")
      .filter((option) => option.selected)
      .map((option) => option.value),
    ["security"],
  );
  assert.deepEqual(
    selectOptions(view, "kind")
      .filter((option) => option.selected)
      .map((option) => option.value),
    ["skill"],
  );
});
