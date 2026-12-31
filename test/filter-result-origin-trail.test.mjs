import assert from "node:assert/strict";
import test from "node:test";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { createFilterResultOriginTrail } from "../packages/picker/src/filter-result-origin-trail.ts";
import {
  handleFilteredNavigation,
  startFilteredNavigation,
} from "../packages/picker/src/filtered-result-navigation.ts";
import { checkDisabledFocusReturn } from "../packages/picker/src/picker-disabled-focus-return.ts";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";

const marked = (value, origin = "stated") => ({ value, origin });
const category = "documents-and-files";
const filters = { task: "CONVERT PDFs", category, kind: "skill" };

function entry(id, fields = {}) {
  return {
    id,
    name: "PDF converter",
    description: "Converts a PDF to text.",
    kind: marked("skill"),
    sources: marked(["Catalog"]),
    private: false,
    mayBeSaved: true,
    ...fields,
  };
}

function page(entries, offset = 0, text = "PDF") {
  const result = handleFilteredNavigation(
    { all: () => entries },
    {
      action: ["filter-index"],
      text: [text],
      task: [filters.task],
      category: [category],
      kind: ["skill"],
      offset: [String(offset)],
    },
    { limit: 2 },
  );
  assert.equal(result.ok, true);
  return result.state;
}

function elements(nodes, tag) {
  return nodes.flatMap((node) =>
    typeof node === "string"
      ? []
      : [...(node.tag === tag ? [node] : []), ...elements(node.children, tag)],
  );
}

// Submit the rendered controls, including their actual focus IDs.
function controls(view) {
  assert.deepEqual(accessibilityProblems(view), []);
  return elements(view.body, "form").flatMap(({ children }) => {
    const [button] = elements(children, "button");
    if (!button?.attrs.id?.startsWith("filter-origin-")) return [];
    assert.equal(button.attrs.type, "submit");
    const values = {};
    for (const { attrs } of elements(children, "input")) {
      assert.equal(attrs.type, "hidden");
      (values[attrs.name] ??= []).push(attrs.value);
    }
    return [
      { id: button.attrs.id, label: renderNodes(button.children), values },
    ];
  });
}

function press(trail, control) {
  const before = trail.view;
  assert.equal(trail.handle(control.values), true);
  assert.deepEqual(
    checkDisabledFocusReturn(before, trail.view, control.id).destination,
    {
      kind: "match",
      id: control.id,
    },
  );
}

test("same-name results have independent origins in ranked order, with actual matching task labels", () => {
  const entries = [
    entry("b", {
      tasks: marked([
        { verb: "print", object: "PDFs" },
        { verb: "convert", object: "PDFs to HTML" },
        { verb: "convert", object: "a PDF to XML" },
      ]),
      kind: marked("skill", "worked-out"),
      category: marked(category),
    }),
    entry("a"),
    entry("0", { name: "Other", description: "Converts a PDF to text." }),
    entry("hidden", { kind: marked("tool") }),
  ];
  const state = page(entries);
  const original = structuredClone(state.view);
  const trail = createFilterResultOriginTrail(state);
  const buttons = controls(trail.view);
  assert.deepEqual(
    buttons.map(({ values }) => values.id[0]),
    ["a", "b"],
  );
  assert.match(buttons[0].label, /result 1.*PDF converter/i);
  assert.match(buttons[1].label, /result 2.*PDF converter/i);
  assert.match(
    trail.view.announcement,
    /Result 1 .*inferred values for multiple filters/,
  );
  assert.match(
    renderNodes(trail.view.body),
    /2 active filters.*inferred.*task and category/i,
  );
  assert.ok(trail.view.announcement.startsWith(original.announcement));
  press(trail, buttons[0]);
  const first = trail.view.announcement;
  assert.match(first, /Result 1.*2 active filters.*inferred/);
  assert.match(
    first,
    /Task “convert a PDF to text” \(inferred by Tool Belts\)/,
  );
  assert.match(
    first,
    /Category “documents-and-files” \(inferred by Tool Belts\)/,
  );
  assert.match(first, /Type “skill” \(stated by the source\)/);
  assert.ok(
    renderPage(trail.view).includes(
      `aria-live="polite" aria-atomic="true">${first}</div>`,
    ),
  );
  const [back] = controls(trail.view);
  assert.match(back.label, /Back to results/);
  press(trail, back);
  press(trail, controls(trail.view)[1]);
  const second = trail.view.announcement;
  assert.match(second, /Result 2.*1 active filter .*inferred/);
  assert.match(
    second,
    /convert PDFs to HTML.*convert a PDF to XML.*stated by the source/,
  );
  assert.doesNotMatch(
    renderPage(trail.view),
    /print PDFs|convert a PDF to text/,
  );
  assert.match(
    second,
    /Category “documents-and-files” \(stated by the source\)/,
  );
  assert.match(second, /Type “skill” \(inferred by Tool Belts\)/);
  assert.deepEqual(state.view, original);
  assert.deepEqual(state.filters, filters);
  assert.deepEqual(
    state.session.nextPage().hits.map(({ id }) => id),
    ["0"],
  );
});

test("counts only active filters, once per field even with multiple task words", () => {
  const index = {
    all: () => [
      entry("a", {
        category: marked(category),
        kind: marked("skill", "worked-out"),
      }),
    ],
  };
  const state = startFilteredNavigation(index, {
    filters: { task: filters.task, category },
  });
  const trail = createFilterResultOriginTrail(state);
  assert.match(
    trail.view.announcement,
    /No result .*inferred values for multiple filters/,
  );
  press(trail, controls(trail.view)[0]);
  assert.match(trail.view.announcement, /1 active filter .*inferred.*task/i);
  assert.match(
    trail.view.announcement,
    /Type .*inferred by Tool Belts.*inactive/i,
  );
  const stated = startFilteredNavigation(
    { all: () => [entry("a", { category: marked(category) })] },
    { filters: { category, kind: "skill" } },
  );
  trail.refresh(stated);
  press(trail, controls(trail.view)[0]);
  assert.match(
    trail.view.announcement,
    /All active filter values were stated by the source/,
  );
  assert.match(
    trail.view.announcement,
    /Task .*inferred by Tool Belts.*inactive/i,
  );
});

test("Back returns to the same page and follows the ID when a correction moves a namesake", () => {
  const entries = ["a", "b", "c", "d", "e"].map((id) => entry(id));
  const state = page(entries, 2);
  const trail = createFilterResultOriginTrail(state);
  const open = controls(trail.view)[1];
  press(trail, open);
  assert.match(trail.view.announcement, /Result 4.*2 active filters/);
  const stale = controls(trail.view)[0];
  entries[3].category = marked(category);
  entries[2].category = marked("other");
  const refreshed = page(entries, 2);
  trail.refresh(refreshed);
  assert.equal(trail.handle(stale.values), false);
  assert.match(
    trail.view.announcement,
    /Result 3.*1 active filter .*Category “documents-and-files” \(stated by the source\)/,
  );
  const [back] = controls(trail.view);
  assert.equal(back.id, open.id);
  press(trail, back);
  assert.match(
    trail.view.announcement,
    /page 2.*Result 4 .*inferred values for multiple filters/,
  );
  const current = controls(trail.view);
  assert.deepEqual(
    current.map(({ values }) => values.id[0]),
    ["d", "e"],
  );
  assert.equal(current[0].id, open.id);
  assert.deepEqual(
    refreshed.result.hits.map(({ id }) => id),
    ["d", "e"],
  );
  assert.deepEqual(
    elements(trail.view.body, "select"),
    elements(state.view.body, "select"),
  );
});

test("a missing focused result falls back to the nearest row on the clamped page or the empty view", () => {
  const entries = ["a", "b", "c", "d"].map((id) => entry(id));
  const trail = createFilterResultOriginTrail(page(entries, 2));
  const open = controls(trail.view)[1];
  press(trail, open);
  const previous = trail.view;
  trail.refresh(page(entries.slice(0, 1), 2));
  assert.match(trail.view.announcement, /no longer.*page 1/i);
  const [fallback] = controls(trail.view);
  assert.equal(fallback.values.id[0], "a");
  assert.equal(fallback.id, open.id);
  assert.equal(
    checkDisabledFocusReturn(previous, trail.view, open.id).after,
    "focusable",
  );
  press(trail, fallback);
  const detail = trail.view;
  const empty = page([entry("a", { category: marked("other") })], 2);
  trail.refresh(empty);
  assert.deepEqual(trail.view, empty.view);
  assert.equal(
    checkDisabledFocusReturn(detail, trail.view, fallback.id).destination.kind,
    "heading",
  );
  assert.match(trail.view.announcement, /Clear the category filter/);
});

test("empty intersections keep removal suggestions, and browsing, single filters and selections stay unchanged", () => {
  const entries = [
    entry("a", { category: marked("other") }),
    entry("b", { kind: marked("tool") }),
  ];
  const empty = page(entries, 0, "");
  assert.match(empty.view.announcement, /remove the category filter/i);
  const index = { all: () => entries };
  const visible = page([entry("v")]);
  const selected = handleFilteredNavigation(
    index,
    { action: ["select-result"], id: ["v"] },
    { previous: visible },
  );
  assert.equal(selected.ok, true);
  for (const state of [
    empty,
    startFilteredNavigation(index),
    startFilteredNavigation(index, { text: "PDF", filters: { kind: "skill" } }),
    selected.state,
  ]) {
    const trail = createFilterResultOriginTrail(state);
    assert.deepEqual(trail.view, state.view);
    assert.deepEqual(controls(trail.view), []);
  }
});

test("only current visible controls can change the view", () => {
  const trail = createFilterResultOriginTrail(
    page([
      entry("a"),
      entry("b"),
      entry("c"),
      entry("hidden", { kind: marked("tool") }),
    ]),
  );
  const [open] = controls(trail.view);
  const before = structuredClone(trail.view);
  for (const values of [
    {},
    { ...open.values, id: ["hidden"] },
    { ...open.values, id: ["c"] },
    { ...open.values, id: ["a", "b"] },
    { ...open.values, offset: ["2"] },
    { ...open.values, action: ["select-result"] },
    { ...open.values, action: "filter-result-origins" },
    { ...open.values, version: ["old"] },
  ]) {
    assert.equal(trail.handle(values), false);
    assert.deepEqual(trail.view, before);
  }
  press(trail, open);
  const detail = structuredClone(trail.view);
  assert.equal(trail.handle(open.values), false);
  const [back] = controls(trail.view);
  assert.equal(trail.handle({ ...back.values, id: ["b"] }), false);
  assert.deepEqual(trail.view, detail);
  press(trail, back);
  assert.equal(trail.handle(back.values), false);
  assert.equal(trail.handle(open.values), false);
});

test("announces every affected rank and distinguishes three inferred filters from two", () => {
  const trail = createFilterResultOriginTrail(
    page([
      entry("a", { kind: marked("skill", "worked-out") }),
      entry("b", {
        tasks: marked([{ verb: "convert", object: "PDFs" }]),
        kind: marked("skill", "worked-out"),
      }),
    ]),
  );
  assert.match(
    trail.view.announcement,
    /Results 1 and 2 on this page rely on inferred values for multiple filters/,
  );
  press(trail, controls(trail.view)[0]);
  assert.match(
    trail.view.announcement,
    /3 active filters.*task, category, and type/,
  );
  press(trail, controls(trail.view)[0]);
  press(trail, controls(trail.view)[1]);
  assert.match(trail.view.announcement, /2 active filters.*category and type/);
  assert.match(
    trail.view.announcement,
    /Task “convert PDFs” \(stated by the source\)/,
  );
});

test("a list refresh after Back keeps focus by ID and shows a changed category without counting it", () => {
  const entries = [entry("a"), entry("b")];
  const results = () =>
    startFilteredNavigation(
      { all: () => entries },
      { filters: { task: filters.task, kind: filters.kind } },
    );
  const trail = createFilterResultOriginTrail(results());
  const open = controls(trail.view)[1];
  press(trail, open);
  assert.match(
    trail.view.announcement,
    /Category “documents-and-files” \(inferred by Tool Belts\) \(filter inactive\)/,
  );
  press(trail, controls(trail.view)[0]);
  entries.shift();
  entries[0].category = marked("other");
  trail.refresh(results());
  const [updated] = controls(trail.view);
  assert.equal(updated.id, open.id);
  assert.equal(trail.handle(open.values), false);
  press(trail, updated);
  assert.match(
    trail.view.announcement,
    /1 active filter .*task.*Category “other” \(stated by the source\) \(filter inactive\)/,
  );
  assert.doesNotMatch(renderPage(trail.view), /documents-and-files/);
});
