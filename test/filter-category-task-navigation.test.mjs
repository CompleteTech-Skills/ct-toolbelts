import assert from "node:assert/strict";
import test from "node:test";
import { inferFields } from "../packages/core/src/infer-fields.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { categoryTaskNavigationSection } from "../packages/picker/src/filter-category-task-navigation.ts";
import {
  handleFilteredNavigation,
  startFilteredNavigation,
} from "../packages/picker/src/filtered-result-navigation.ts";
import { readIndexFilters } from "../packages/picker/src/index-filters.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const category = "documents-and-files";
const marked = (value, origin = "stated") => ({ value, origin });

function entry(id, kind, objects, origin = "stated") {
  return {
    id,
    name: "Manual " + id,
    kind: marked(kind),
    category: marked(category),
    ...(objects && {
      tasks: marked(
        objects.map((object) => ({ verb: "read", object })),
        origin,
      ),
    }),
    sources: marked(["example"]),
    private: false,
    mayBeSaved: true,
  };
}

function elements(nodes, tag) {
  return nodes.flatMap((node) =>
    typeof node === "string"
      ? []
      : [...(node.tag === tag ? [node] : []), ...elements(node.children, tag)],
  );
}

// Submit the native controls by value, including the defaults the user kept.
function submit(nodes, buttonId, choices = {}) {
  const form = elements(nodes, "form").find((item) =>
    elements([item], "button").some(
      (button) =>
        button.attrs.id === buttonId && button.attrs.type === "submit",
    ),
  );
  assert.ok(form, buttonId);
  const values = {};
  for (const { attrs } of elements([form], "input")) {
    (values[attrs.name] ??= []).push(attrs.value);
  }
  for (const select of elements([form], "select")) {
    const { name } = select.attrs;
    const options = elements([select], "option");
    const selected =
      options.find((option) => option.attrs.selected) ?? options[0];
    const value = choices[name] ?? selected.attrs.value;
    assert.ok(
      options.some((option) => option.attrs.value === value),
      value,
    );
    (values[name] ??= []).push(value);
  }
  return values;
}

function sectionFor(entries, filters, text = "") {
  const section = categoryTaskNavigationSection(entries, filters, text);
  assert.equal(section?.tag, "section");
  assert.deepEqual(
    accessibilityProblems({
      title: "Index",
      body: [section],
      announcement: null,
    }),
    [],
  );
  return section;
}

test("browse a category, narrow by task, switch type and clear only the category", () => {
  const task = "read A & B";
  const entries = [
    entry("atlas", "skill", ["A & B"]),
    entry("charts", "skill", ["charts"]),
    entry("reader", "tool", ["A & B"]),
    { ...entry("outside", "tool", ["A & B"]), category: marked("other") },
    { ...entry("unrelated", "tool", ["notes"]), name: "Notebook" },
  ];
  const index = { all: () => entries };
  const start = startFilteredNavigation(index, { text: "Manual", limit: 1 });
  function advance(previous, values) {
    const outcome = handleFilteredNavigation(index, values, { previous });
    assert.equal(outcome.ok, true, outcome.message);
    assert.equal(outcome.state.text, "Manual");
    return outcome.state;
  }

  const browsing = advance(
    start,
    submit(start.view.body, "browse-category-" + category),
  );
  assert.equal(browsing.result.total, 3);
  const section = sectionFor(entries, browsing.filters, browsing.text);
  assert.deepEqual(
    accessibilityProblems({
      ...browsing.view,
      body: [...browsing.view.body, section],
    }),
    [],
  );
  assert.match(renderNodes([section]), /<p>[^<]*Manual/);
  assert.deepEqual(
    elements([section], "option").map((o) => o.attrs.value),
    ["", task, "read charts"],
  );
  assert.match(renderNodes([section]), /read A &amp; B.*2 items/);

  const narrowed = advance(
    browsing,
    submit([section], "apply-category-task", { task }),
  );
  assert.deepEqual(narrowed.filters, { category, task });
  assert.equal(narrowed.result.total, 2);
  const selected = sectionFor(entries, narrowed.filters, narrowed.text);
  assert.deepEqual(submit([selected], "apply-category-task").task, [task]);
  assert.match(renderNodes([selected]), /read charts/);

  const tools = advance(
    narrowed,
    submit(narrowed.view.body, "filter-submit", { kind: "tool" }),
  );
  assert.deepEqual(tools.filters, { category, task, kind: "tool" });
  assert.equal(tools.result.total, 1);
  const scoped = sectionFor(entries, tools.filters, tools.text);
  assert.doesNotMatch(renderNodes([scoped]), /charts|notes/);
  assert.match(renderNodes([scoped]), /1 item/);
  const cleared = advance(tools, submit([scoped], "clear-task-category"));
  assert.deepEqual(cleared.filters, { task, kind: "tool" });
  assert.equal(cleared.result.total, 2);
  assert.equal(
    categoryTaskNavigationSection(entries, cleared.filters, cleared.text),
    null,
  );
});

test("counts distinct item IDs once per task and preserves the active spelling and spacing", () => {
  const first = entry("one", "belt", ["PDF", "PDF", "pdf", "two  pages"]);
  first.category = marked(category, "worked-out");
  const entries = [
    first,
    structuredClone(first),
    entry("two", "belt", ["pdf", "tables"], "worked-out"),
    entry("three", "skill", ["PDF"]),
    { ...entry("four", "belt", ["tables"]), category: marked("other") },
  ];
  const original = structuredClone(entries);
  const filters = Object.freeze({ category, kind: "belt", task: "read Pdf" });
  const section = sectionFor(entries, filters);
  const options = elements([section], "option");
  assert.deepEqual(
    options.map((o) => o.attrs.value),
    ["", "read Pdf", "read two  pages", "read tables"],
  );
  assert.equal(options[1].attrs.selected, true);
  assert.match(options[1].children.join(""), /2 items.*1 stated.*1 inferred/);
  assert.match(options[2].children.join(""), /1 item.*stated/);
  assert.match(options[3].children.join(""), /1 item.*inferred/);
  const values = submit([section], "apply-category-task", {
    task: "read two  pages",
  });
  assert.deepEqual(readIndexFilters(values), {
    ok: true,
    filters: { ...filters, task: "read two  pages" },
  });
  assert.equal(
    readIndexFilters({ ...values, task: [...values.task, "read PDF"] }).ok,
    false,
  );
  assert.deepEqual(entries, original);
});

test("task counts match navigation across overlapping labels and origins", () => {
  const entries = [
    entry("exact", "skill", ["PDF", "files"]),
    entry("longer", "skill", ["PDF files", "PDF guides"]),
    inferFields({
      ...entry("plural", "skill"),
      description: "Check and read the PDFs.",
    }),
  ];
  const section = sectionFor(entries, { category });
  const options = elements([section], "option");
  for (const [task, expectedIds, origins] of [
    [
      "read PDF",
      ["exact", "longer", "plural"],
      "2 stated by the source, 1 inferred by Tool Belts",
    ],
    ["read PDF files", ["longer"], "1 stated by the source"],
    ["check and read the PDFs", ["plural"], "1 inferred by Tool Belts"],
  ]) {
    const outcome = handleFilteredNavigation(
      { all: () => entries },
      submit([section], "apply-category-task", { task }),
    );
    assert.equal(outcome.ok, true, outcome.message);
    const { hits, total } = outcome.state.result;
    assert.deepEqual(
      hits.map((hit) => hit.id),
      expectedIds,
    );
    const option = options.find((option) => option.attrs.value === task);
    assert.equal(
      option.children.join(""),
      `${task} (${total} ${total === 1 ? "item" : "items"}, ${origins})`,
    );
  }
});

test("an active task stays available when only a longer label matches", () => {
  const entries = [entry("longer", "skill", ["PDF files"])];
  const task = "read PDF";
  const section = sectionFor(entries, { category, task });
  const values = submit([section], "apply-category-task");
  assert.deepEqual(values.task, [task]);
  const outcome = handleFilteredNavigation({ all: () => entries }, values);
  assert.equal(outcome.ok, true, outcome.message);
  assert.equal(outcome.state.result.total, 1);
  const selected = elements([section], "option").find((o) => o.attrs.selected);
  assert.equal(
    selected.children.join(""),
    "read PDF (1 item, 1 stated by the source)",
  );
  assert.doesNotMatch(renderNodes([section]), /unavailable|Choose Any task/);
});

test("a category without task labels still offers a way back", () => {
  const entries = [entry("one", "skill"), entry("two", "tool", ["charts"])];
  const filters = { category, kind: "skill" };
  const section = sectionFor(entries, filters);
  assert.match(renderNodes([section]), /No tasks are listed/);
  assert.equal(elements([section], "select").length, 0);
  assert.deepEqual(readIndexFilters(submit([section], "clear-task-category")), {
    ok: true,
    filters: { kind: "skill" },
  });
  const empty = sectionFor(entries, { category, kind: "belt" });
  assert.match(renderNodes([empty]), /No items match/);
});

test("a type change leaves an unavailable task visible and allows removing it", () => {
  const filters = { category, kind: "tool", task: "read <notes>" };
  const entries = [
    entry("a", "skill", ["<notes>"]),
    entry("b", "tool", ["maps"]),
  ];
  const section = sectionFor(entries, filters, "Manual & <guide>");
  const html = renderNodes([section]);
  assert.match(html, /Manual &amp; &lt;guide&gt;/);
  assert.match(html, /read &lt;notes&gt;.*unavailable/i);
  assert.doesNotMatch(html, /<notes>|<guide>/);
  const values = submit([section], "apply-category-task", { task: "" });
  assert.deepEqual(values, {
    action: ["filter-index"],
    category: [category],
    kind: ["tool"],
    task: [""],
    text: ["Manual & <guide>"],
  });
  const recovered = handleFilteredNavigation({ all: () => entries }, values);
  assert.equal(recovered.ok, true);
  assert.deepEqual(recovered.state.filters, { category, kind: "tool" });
  assert.deepEqual(
    recovered.state.result.hits.map((hit) => hit.id),
    ["b"],
  );
});
