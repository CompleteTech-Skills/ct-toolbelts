import assert from "node:assert/strict";
import test from "node:test";
import { inferFields } from "../packages/core/src/infer-fields.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  buildTaskKindAvailability,
  taskKindAvailabilityView,
} from "../packages/picker/src/filter-task-kind-availability.ts";
import {
  handleFilteredNavigation,
  startFilteredNavigation,
} from "../packages/picker/src/filtered-result-navigation.ts";
import { checkKeyboardReadingOrder } from "../packages/picker/src/picker-keyboard-reading-order.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const category = "documents-and-files";
const marked = (value, origin = "stated") => ({ value, origin });

function entry(id, kind, ...objects) {
  return {
    id,
    name: "Manual",
    category: marked(category),
    kind: marked(kind),
    tasks: marked(objects.map((object) => ({ verb: "read", object }))),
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

function taskOptions(view) {
  const selects = elements(view.body, "select").filter(
    (node) => node.attrs.name === "task",
  );
  assert.equal(selects.length, 1);
  assert.equal(selects[0].attrs.id, "filter-task");
  assert.equal(selects[0].attrs.disabled, undefined);
  return elements(selects, "option");
}

// Submit the filter form with the native defaults for unchanged fields.
function submit(index, view, changes = {}) {
  const form = elements(view.body, "form").find((form) =>
    elements([form], "button").some(
      (button) => button.attrs.id === "filter-submit",
    ),
  );
  const values = {};
  for (const { attrs } of elements([form], "input")) {
    values[attrs.name] = [attrs.value];
  }
  for (const select of elements([form], "select")) {
    const { name } = select.attrs;
    const options = elements([select], "option");
    const selected = options.filter((option) => option.attrs.selected);
    assert.ok(selected.length <= 1);
    const value = changes[name] ?? (selected[0] ?? options[0]).attrs.value;
    assert.ok(
      options.some(
        (option) => option.attrs.value === value && !option.attrs.disabled,
      ),
    );
    values[name] = [value];
  }
  const outcome = handleFilteredNavigation(index, values);
  assert.equal(outcome.ok, true, outcome.message);
  return outcome.state;
}

test("counts distinct IDs per task across types before applying the current task or type", () => {
  const many = entry("one", "skill", "PDF", "pdf", "PDF", "notes");
  const entries = [
    many,
    structuredClone(many),
    entry("two", "tool", "PDF", "PDF files"),
    entry("three", "belt", "PDF"),
    entry("four", "skill", "notes"),
    { ...entry("outside", "belt", "PDF", "maps"), category: marked("other") },
    { ...entry("unrelated", "tool", "PDF", "charts"), name: "Notebook" },
  ];
  const before = structuredClone(entries);
  const filters = Object.freeze({ category, kind: "tool", task: "read Pdf" });
  const choices = buildTaskKindAvailability(entries, filters, "Manuals");
  assert.deepEqual(
    choices.map(({ value, counts, selected }) => [value, counts, selected]),
    [
      ["read notes", { skill: 2, tool: 0, belt: 0 }, false],
      ["read Pdf", { skill: 1, tool: 1, belt: 1 }, true],
      ["read PDF files", { skill: 0, tool: 1, belt: 0 }, false],
    ],
  );
  assert.match(choices[1].description, /1 skill, 1 tool \(selected\), 1 belt/);
  assert.match(choices[0].description, /0 tools \(selected\)/);
  assert.deepEqual(
    buildTaskKindAvailability(entries.toReversed(), filters, "Manuals"),
    choices,
  );
  assert.deepEqual(entries, before);
});

test("uses all text matches and requires task words in one label, just like navigation", () => {
  const entries = [
    ...Array.from({ length: 51 }, (_, i) =>
      entry(String(i), "skill", "PDF files"),
    ),
    entry("tool", "tool", "PDF", "files"),
    entry("belt", "belt", "PDF files", "PDF guides"),
    {
      ...entry("inferred", "tool"),
      tasks: undefined,
      description: "Check and read the PDFs.",
    },
  ];
  const index = { all: () => entries };
  const state = startFilteredNavigation(index, {
    text: "Manual",
    filters: { category },
    limit: 1,
  });
  const view = taskKindAvailabilityView(entries, state);
  assert.deepEqual(accessibilityProblems(view), []);
  assert.equal(view.announcement, state.view.announcement);
  assert.deepEqual(
    checkKeyboardReadingOrder(view),
    checkKeyboardReadingOrder(state.view),
  );
  assert.deepEqual(view.body.slice(1), state.view.body.slice(1));
  const options = taskOptions(view);
  const label = (value) =>
    options.find((o) => o.attrs.value === value).children.join("");
  assert.match(label("read PDF"), /51 skills, 2 tools, 1 belt/);
  assert.match(label("read PDF"), /stated and inferred/i);
  assert.match(
    label("check and read the PDFs"),
    /inferred only by Tool Belts/i,
  );
  assert.match(label("read PDF files"), /51 skills, 0 tools, 1 belt/);
  for (const option of buildTaskKindAvailability(
    entries.map(inferFields),
    state.filters,
    state.text,
  )) {
    for (const [kind, count] of Object.entries(option.counts)) {
      const next = submit(index, view, { task: option.value, kind });
      assert.equal(next.result.total, count);
    }
  }
});

test("a vanished type stays selected with zero matches and can be cleared independently", () => {
  const entries = [
    entry("one", "skill", "A & B"),
    entry("two", "tool", "A & B"),
  ];
  const index = { all: () => entries };
  const filters = { category, task: "READ A & B", kind: "tool" };
  const text = "Manual";
  const browse = () =>
    taskKindAvailabilityView(
      entries,
      startFilteredNavigation(index, { text, filters }),
    );
  const before = browse();
  entries.pop();
  const after = browse();
  assert.deepEqual(accessibilityProblems(after), []);
  assert.match(renderNodes(before.body), /1 tool \(selected\)/);
  assert.match(renderNodes(after.body), /READ A &amp; B.*0 tools \(selected\)/);
  assert.match(after.announcement, /clear the type filter/i);
  assert.deepEqual(submit(index, after).filters, filters);
  const recovered = submit(index, after, { kind: "" });
  assert.equal(recovered.text, text);
  assert.deepEqual(recovered.filters, { category, task: filters.task });
  assert.equal(recovered.result.total, 1);
});

test("a missing task remains clearable without losing the text, type or category", () => {
  const entries = [entry("only", "belt", "maps")];
  const index = { all: () => entries };
  const filters = { category, kind: "belt", task: "read <notes>" };
  const state = startFilteredNavigation(index, { text: "Manual", filters });
  const view = taskKindAvailabilityView(entries, state);
  const options = taskOptions(view);
  assert.equal(options[0].attrs.value, "");
  const selected = options.find((option) => option.attrs.selected);
  assert.equal(selected.attrs.value, filters.task);
  assert.match(selected.children.join(""), /unavailable/i);
  assert.doesNotMatch(selected.children.join(""), /inferred/i);
  assert.doesNotMatch(renderNodes(view.body), /<notes>/);
  assert.deepEqual(submit(index, view).filters, filters);
  const cleared = submit(index, view, { task: "" });
  assert.deepEqual(cleared.filters, { category, kind: "belt" });
  assert.equal(cleared.text, state.text);
  assert.equal(cleared.result.total, 1);
});

test("leaves browsing outside a category alone and keeps Any for an empty category", () => {
  const entries = [entry("one", "skill", "maps")];
  const index = { all: () => entries };
  const start = startFilteredNavigation(index);
  assert.equal(taskKindAvailabilityView(entries, start), start.view);
  const empty = startFilteredNavigation(index, {
    filters: { category: "other" },
  });
  const view = taskKindAvailabilityView(entries, empty);
  assert.deepEqual(
    taskOptions(view).map((option) => option.attrs.value),
    [""],
  );
  assert.deepEqual(accessibilityProblems(view), []);
  assert.equal(view.announcement, empty.view.announcement);
});

test("keeps marked task evidence separate from category and kind origins", () => {
  const skill = entry("one", "skill", "notes");
  skill.kind.origin = "worked-out";
  skill.category.origin = "worked-out";
  const tool = entry("two", "tool", "notes");
  tool.tasks.origin = "worked-out";
  const filters = { category, kind: "tool" };
  const [mixed] = buildTaskKindAvailability([skill, tool], filters);
  const [inferred] = buildTaskKindAvailability([tool], filters);
  assert.equal(mixed.inferredOnly, false);
  assert.equal(inferred.inferredOnly, true);
  assert.match(inferred.description, /1 tool \(selected\).*inferred only/i);
  assert.doesNotMatch(mixed.description, /inferred only/i);
});
