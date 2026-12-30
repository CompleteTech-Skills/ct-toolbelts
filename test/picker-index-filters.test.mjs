import test from "node:test";
import assert from "node:assert/strict";
import {
  applyIndexFilters,
  indexFilterView,
  readIndexFilters,
  suggestRemoval,
} from "../packages/picker/src/index-filters.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { CATEGORIES } from "../packages/core/src/index-entry.ts";

function entry(name, options = {}) {
  return {
    id: name,
    name,
    kind: options.kind ?? { value: "skill", origin: "stated" },
    tasks: options.tasks,
    category: options.category,
    sources: { value: ["https://example.com"], origin: "stated" },
    private: false,
    mayBeSaved: true,
  };
}

const entries = [
  entry("First", {
    kind: { value: "tool", origin: "worked-out" },
    category: { value: "security", origin: "stated" },
    tasks: {
      value: [{ verb: "find", object: "secrets" }],
      origin: "worked-out",
    },
  }),
  entry("Second", {
    kind: { value: "skill", origin: "stated" },
    category: { value: "testing-and-quality", origin: "worked-out" },
    tasks: {
      value: [{ verb: "test", object: "software" }],
      origin: "stated",
    },
  }),
  entry("No category", {
    tasks: { value: [{ verb: "find", object: "secrets" }], origin: "stated" },
  }),
];

test("applies all filters, case-insensitive full tasks, and keeps entry order", () => {
  assert.deepEqual(
    applyIndexFilters(entries, {
      task: "FIND secrets",
      category: "security",
      kind: "tool",
    }).map(({ name }) => name),
    ["First"],
  );
  assert.deepEqual(
    applyIndexFilters(entries, { category: "security" }).map(
      ({ name }) => name,
    ),
    ["First"],
  );
  assert.deepEqual(applyIndexFilters(entries, { category: "other" }), []);
});

test("reads only known, single values and treats empty values as absent", () => {
  assert.deepEqual(
    readIndexFilters({ task: [""], category: [""], kind: [""] }),
    {
      ok: true,
      filters: {},
    },
  );
  assert.deepEqual(
    readIndexFilters({
      task: ["find secrets"],
      category: ["security"],
      kind: ["tool"],
    }),
    {
      ok: true,
      filters: { task: "find secrets", category: "security", kind: "tool" },
    },
  );
  for (const values of [
    { unknown: ["x"] },
    { kind: ["other"] },
    { category: ["unknown"] },
    { task: ["one", "two"] },
    { task: ["x".repeat(251)] },
  ]) {
    assert.equal(readIndexFilters(values).ok, false);
  }
});

test("suggests helpful removals by descending result count and stable tie order", () => {
  assert.deepEqual(
    suggestRemoval(entries, {
      task: "find secrets",
      category: "security",
      kind: "belt",
    }),
    [{ filter: "kind", found: 1 }],
  );
  assert.deepEqual(
    suggestRemoval(entries, { category: "other", kind: "belt" }),
    [],
  );
});

test("shows native labelled controls, origins, category counts, and removal forms", () => {
  const view = indexFilterView(entries, {});
  const html = renderNodes(view.body);
  assert.match(html, /<form/);
  assert.equal((html.match(/<select\b/g) ?? []).length, 3);
  for (const name of ["task", "category", "kind"]) {
    assert.match(
      html,
      new RegExp(`<label[^>]*>[\\s\\S]*?<select[^>]*name="${name}"`),
    );
  }
  assert.match(html, /Browse by category/);
  assert.match(html, /worked out by Tool Belts/);
  assert.match(html, /stated by the source/);
  assert.match(html, /Category not known/);
  assert.match(html, /find secrets/);
  assert.match(html, /security \(1\)/);

  const noResults = renderNodes(
    indexFilterView(entries, { category: "other" }).body,
  );
  assert.match(noResults, /Remove the category filter \(3 results\)/);
  assert.match(noResults, /name="action" value="filter-index"/);
  const noHelpfulSingleRemoval = renderNodes(
    indexFilterView(entries, { category: "other", kind: "belt" }).body,
  );
  assert.match(noHelpfulSingleRemoval, /Remove all filters/);
});

test("category browse counts match results with the active task and type filters", () => {
  const filteredEntries = [
    entry("A", {
      kind: { value: "tool", origin: "stated" },
      category: { value: "security", origin: "stated" },
      tasks: { value: [{ verb: "find", object: "secrets" }], origin: "stated" },
    }),
    entry("B", {
      kind: { value: "skill", origin: "stated" },
      category: { value: "security", origin: "stated" },
      tasks: { value: [{ verb: "find", object: "secrets" }], origin: "stated" },
    }),
    entry("C", {
      kind: { value: "skill", origin: "stated" },
      category: { value: "security", origin: "stated" },
      tasks: {
        value: [{ verb: "test", object: "software" }],
        origin: "stated",
      },
    }),
    entry("D", {
      kind: { value: "tool", origin: "stated" },
      category: { value: "infrastructure", origin: "stated" },
      tasks: { value: [{ verb: "find", object: "secrets" }], origin: "stated" },
    }),
  ];
  const filters = { task: "find secrets", kind: "tool" };
  const browse = indexFilterView(filteredEntries, filters).body[1];

  assert.equal(browse.tag, "section");
  const forms = browse.children.slice(1);
  assert.equal(forms.length, 2);
  for (const form of forms) {
    assert.equal(form.tag, "form");
    const submitted = Object.fromEntries(
      form.children
        .filter(
          (child) => child.tag === "input" && child.attrs.name !== "action",
        )
        .map((child) => [child.attrs.name, child.attrs.value]),
    );
    const category = submitted.category;
    const button = form.children[form.children.length - 1];
    const count = Number(button.children[0].match(/\((\d+)\)/)[1]);

    assert.equal(
      count,
      applyIndexFilters(filteredEntries, { ...filters, category }).length,
    );
    assert.equal(count, 1);
  }
});

test("removal suggestions preserve other filters and announce the first suggestion", () => {
  const view = indexFilterView(entries, {
    task: "find secrets",
    category: "other",
  });
  const html = renderNodes(view.body);
  assert.match(html, /Remove the category filter \(2 results\)/);
  assert.match(html, /name="task" value="find secrets"/);
  assert.doesNotMatch(html, /name="category" value="other"/);
  assert.match(
    view.announcement ?? "",
    /0 results; remove the category filter \(2 results\)/i,
  );
});

test("renders hostile entry and task text as escaped text", () => {
  const hostile = entry('<img src=x onerror="bad">', {
    tasks: {
      value: [{ verb: "find", object: "<script>bad</script>" }],
      origin: "stated",
    },
  });
  const html = renderNodes(indexFilterView([hostile], {}).body);
  assert.match(html, /&lt;img src=x onerror=&quot;bad&quot;&gt;/);
  assert.match(html, /&lt;script&gt;bad&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<img|<script>/);
});
