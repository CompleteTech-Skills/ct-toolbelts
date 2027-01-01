import assert from "node:assert/strict";
import test from "node:test";
import { startLocalQuery } from "../packages/core/src/local-query-pages.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  buildCategoryKindBreakdown,
  categoryKindBreakdownView,
} from "../packages/picker/src/filter-category-kind-breakdown.ts";
import { handleFilteredNavigation } from "../packages/picker/src/filtered-result-navigation.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const category = "documents-and-files";
const task = "Read the PDFs";
const text = "Manuals";
const stated = (value) => ({ value, origin: "stated" });

function entry(id, kind, changes = {}) {
  return {
    id,
    name: "Manual",
    kind: stated(kind),
    category: stated(category),
    tasks: stated([{ verb: "read", object: "a PDF" }]),
    sources: stated(["example"]),
    private: false,
    mayBeSaved: true,
    ...changes,
  };
}

function elements(nodes, tag) {
  return nodes.flatMap((node) =>
    typeof node === "string"
      ? []
      : [...(node.tag === tag ? [node] : []), ...elements(node.children, tag)],
  );
}

function formValues(form) {
  const values = {};
  for (const { attrs } of elements([form], "input")) {
    assert.equal(attrs.type, "hidden");
    (values[attrs.name] ??= []).push(attrs.value);
  }
  return values;
}

test("counts the whole category before type selection, using index word and task matching", () => {
  const entries = [
    ...Array.from({ length: 53 }, (_, i) => entry("a" + i, "skill")),
    entry("b", "tool", {
      tasks: stated([
        { verb: "read", object: "PDF" },
        { verb: "read", object: "PDF files" },
      ]),
    }),
    entry("c", "belt"),
    entry("d", "belt", { name: "Notebook" }),
    entry("e", "tool", { category: stated("other") }),
    entry("f", "skill", {
      tasks: stated([
        { verb: "read", object: "a book" },
        { verb: "write", object: "a PDF" },
      ]),
    }),
  ];
  const filters = Object.freeze({ category, task, kind: "skill" });
  const query = startLocalQuery(
    { all: () => entries },
    { text, filters: { category, task }, limit: 25 },
  );
  assert.equal(query.result.total, 55);
  assert.equal(query.readPage({ offset: 50 }).hits.at(-1).id, "c");

  const summary = buildCategoryKindBreakdown(entries, filters, text);
  assert.equal(summary.total, query.result.total);
  assert.deepEqual(summary.kinds, [
    { kind: "skill", total: 53, stated: 53, workedOut: 0, selected: true },
    { kind: "tool", total: 1, stated: 1, workedOut: 0, selected: false },
    { kind: "belt", total: 1, stated: 1, workedOut: 0, selected: false },
  ]);
});

test("category origins follow new snapshots even when the belt's type stays stated", () => {
  const belt = entry("b", "belt", { name: "PDF manual", category: undefined });
  const entries = [entry("a", "belt"), belt];
  const original = structuredClone(entries);
  const inferred = categoryKindBreakdownView([belt], { category });
  assert.match(
    inferred.announcement,
    /1 belt\. Category worked out by Tool Belts/,
  );
  const first = buildCategoryKindBreakdown(entries, { category });
  assert.deepEqual(entries, original);
  belt.category = stated(category);
  const confirmed = buildCategoryKindBreakdown(entries, { category });
  const refreshed = categoryKindBreakdownView(entries, { category });
  assert.match(
    refreshed.announcement,
    /2 belts\. Category stated by the source/,
  );
  assert.doesNotMatch(renderNodes(refreshed.body), /worked out/);
  belt.category = stated("other");
  const moved = buildCategoryKindBreakdown(entries, { category });
  assert.deepEqual(
    [first, confirmed, moved].map(({ kinds }) =>
      kinds.find((row) => row.kind === "belt"),
    ),
    [
      { kind: "belt", total: 2, stated: 1, workedOut: 1, selected: false },
      { kind: "belt", total: 2, stated: 2, workedOut: 0, selected: false },
      { kind: "belt", total: 1, stated: 1, workedOut: 0, selected: false },
    ],
  );
  assert.equal(
    buildCategoryKindBreakdown(entries, { category: "other" }).total,
    1,
  );
});

test("native buttons and announcement give the same counts, origins and selected type", () => {
  const view = categoryKindBreakdownView(
    [
      entry("s", "skill"),
      entry("t", "tool"),
      entry("b", "belt", { name: "PDF manual", category: undefined }),
      entry("c", "belt"),
    ],
    { category, kind: "belt" },
  );
  assert.deepEqual(accessibilityProblems(view), []);
  const buttons = elements(view.body, "button");
  const labels = buttons.map((button) => button.children.join(""));
  assert.match(labels[0], /1 skill\b.*category stated by the source/i);
  assert.match(labels[1], /1 tool\b.*category stated by the source/i);
  assert.match(
    labels[2],
    /2 belts \(selected\).*category stated for 1, worked out by Tool Belts for 1/i,
  );
  assert.equal(buttons[2].attrs["aria-current"], "true");
  const html = renderNodes(view.body);
  for (const button of buttons) {
    assert.equal(button.attrs.type, "submit");
    assert.equal(button.attrs["aria-label"], undefined);
    assert.equal(button.attrs.disabled, undefined);
    const label = button.children.join("");
    assert.ok(html.includes(label));
    assert.ok(view.announcement.includes(label));
  }
});

test("selecting an absent belt type and clearing it preserves words, task and category", () => {
  const entries = [
    entry("a", "skill"),
    entry("b", "skill"),
    entry("c", "belt", { name: "Notes" }),
    entry("d", "tool", { tasks: undefined }),
    entry("e", "belt", { category: stated("other") }),
  ];
  const index = { all: () => entries };
  const view = categoryKindBreakdownView(entries, { category, task }, text);
  const choices = elements(view.body, "form").map(formValues);
  assert.deepEqual(
    choices.map((choice) => choice.kind),
    [["skill"], ["tool"], ["belt"]],
  );
  const selected = handleFilteredNavigation(index, choices[2]);
  assert.equal(selected.ok, true);
  assert.equal(selected.state.result.total, 0);
  const empty = categoryKindBreakdownView(
    entries,
    selected.state.filters,
    selected.state.text,
  );
  assert.deepEqual(
    accessibilityProblems({
      ...selected.view,
      body: [...selected.view.body, ...empty.body],
    }),
    [],
  );
  assert.match(
    empty.announcement,
    /2 skills.*0 tools.*0 belts \(selected\).*Clear type filter to show 2 results/,
  );
  const clear = elements(empty.body, "form")
    .map(formValues)
    .find((values) => !values.kind);
  assert.deepEqual(clear, {
    action: ["filter-index"],
    text: [text],
    category: [category],
    task: [task],
  });
  const restored = handleFilteredNavigation(index, clear, {
    previous: selected.state,
  });
  assert.equal(restored.ok, true);
  assert.deepEqual(restored.state.filters, { category, task });
  assert.equal(restored.state.text, text);
  assert.deepEqual(
    restored.state.result.hits.map((hit) => hit.id),
    ["a", "b"],
  );
});

test("only appears within a category and does not promise recovery when no type matches", () => {
  const entries = [entry("s", "skill")];
  assert.equal(categoryKindBreakdownView(entries, { task }, text), null);
  const view = categoryKindBreakdownView(
    entries,
    { category, kind: "tool" },
    "unknown",
  );
  assert.match(view.announcement, /0 skills.*0 tools \(selected\).*0 belts/);
  assert.doesNotMatch(view.announcement, /Clear type filter to show/);
});
