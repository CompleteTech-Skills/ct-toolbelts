import assert from "node:assert/strict";
import test from "node:test";
import { CATEGORIES } from "../packages/core/src/index-entry.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  applyIndexFilters,
  indexFilterView,
  readIndexFilters,
} from "../packages/picker/src/index-filters.ts";
import { checkKeyboardReadingOrder } from "../packages/picker/src/picker-keyboard-reading-order.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const stated = "stated by the source";
const worked = "worked out by Tool Belts";
const mixed = "some stated by the source, some worked out by Tool Belts";
const empty = "no matching entries";
const mark = (value, origin = "stated") => ({ value, origin });

function entry(id, kind, fields = {}) {
  return {
    id,
    name: id,
    kind,
    ...fields,
    sources: mark(["synthetic"]),
    private: false,
    mayBeSaved: true,
  };
}

const entries = [
  entry("reader", mark("skill"), {
    category: mark("documents-and-files", "worked-out"),
    tasks: mark([
      { verb: "read", object: "PDFs" },
      { verb: "read", object: "pdfs" },
      { verb: "edit", object: "text" },
    ]),
  }),
  entry("sorter", mark("skill", "worked-out"), {
    category: mark("other"),
    tasks: mark(
      [
        { verb: "read", object: "pdfs" },
        { verb: "sort", object: "files" },
      ],
      "worked-out",
    ),
  }),
  entry("files", mark("belt"), {
    category: mark("documents-and-files"),
  }),
  entry("tests", mark("belt"), {
    category: mark("testing-and-quality", "worked-out"),
  }),
  entry("unclassified", mark("tool", "worked-out")),
];

// Read only the native controls. Result cards also contain origin text.
function options(view, name) {
  const select = view.body[0].children
    .flatMap((node) => node.children)
    .find((node) => node.tag === "select" && node.attrs.name === name);
  assert.ok(select, `expected a native ${name} select`);
  return select.children.map((option) => {
    const { value, selected } = option.attrs;
    const html = renderNodes([option]);
    assert.match(html, /^<option value="[^"]*"( selected)?>[^<]+<\/option>$/);
    return {
      value,
      text: option.children.join(""),
      selected: selected === true,
    };
  });
}

function choice(value, origin, selected = false) {
  return { value, text: `${value} (${origin})`, selected };
}
const any = { value: "", text: "Any", selected: false };

function submit(entries, values, expectedFilters, expectedIds) {
  const parsed = readIndexFilters(values);
  assert.deepEqual(parsed, { ok: true, filters: expectedFilters });
  assert.deepEqual(
    applyIndexFilters(entries, parsed.filters).map(({ id }) => id),
    expectedIds,
  );
  return indexFilterView(entries, parsed.filters);
}

test("native option text distinguishes origins per field before filtering", () => {
  const view = indexFilterView(entries, {});
  assert.deepEqual(accessibilityProblems(view), []);
  const order = checkKeyboardReadingOrder(view);
  assert.ok(order.matchesDocumentOrder);
  assert.deepEqual(
    order.keyboardOrder.slice(0, 4).map(({ tag, label }) => [tag, label]),
    [
      ["select", "Task"],
      ["select", "Category"],
      ["select", "Type"],
      ["button", "Show results"],
    ],
  );

  const tasks = options(view, "task");
  assert.deepEqual(tasks, [
    any,
    choice("edit text", stated),
    choice("read PDFs", mixed),
    choice("sort files", worked),
  ]);
  const categories = options(view, "category");
  const origins = new Map([
    ["testing-and-quality", worked],
    ["documents-and-files", mixed],
    ["other", stated],
  ]);
  assert.deepEqual(categories, [
    any,
    ...CATEGORIES.map((value) => choice(value, origins.get(value) ?? empty)),
  ]);
  const kinds = options(view, "kind");
  assert.deepEqual(kinds, [
    any,
    choice("skill", mixed),
    choice("tool", worked),
    choice("belt", stated),
  ]);

  submit(
    entries,
    {
      action: ["filter-index"],
      task: [tasks[2].value],
      category: [categories[0].value],
      kind: [kinds[1].value],
    },
    { task: "read PDFs", kind: "skill" },
    ["reader", "sorter"],
  );
  submit(
    entries,
    {
      action: ["filter-index"],
      category: [categories.at(-1).value],
    },
    { category: "other" },
    ["sorter"],
  );
});

test("category browsing uses the other active filters when explaining each choice", () => {
  const view = indexFilterView(entries, { task: "read PDFs", kind: "skill" });
  const form = view.body[1].children.find(
    (node) =>
      node.tag === "form" &&
      node.children.some(
        (child) =>
          child.tag === "button" &&
          child.children[0] === "documents-and-files (1)",
      ),
  );
  assert.ok(form);
  const values = Object.fromEntries(
    form.children
      .filter((node) => node.tag === "input")
      .map(({ attrs }) => [attrs.name, [attrs.value]]),
  );
  const browsed = submit(
    entries,
    values,
    {
      task: "read PDFs",
      category: "documents-and-files",
      kind: "skill",
    },
    ["reader"],
  );
  assert.deepEqual(options(browsed, "task"), [
    any,
    choice("edit text", stated),
    choice("read PDFs", stated, true),
    choice("sort files", empty),
  ]);
  assert.deepEqual(options(browsed, "kind"), [
    any,
    choice("skill", stated, true),
    choice("tool", empty),
    choice("belt", empty),
  ]);
  const categories = options(browsed, "category");
  assert.deepEqual(
    categories.find(({ selected }) => selected),
    choice("documents-and-files", worked, true),
  );
  assert.deepEqual(categories.at(-1), choice("other", stated));
  submit(
    entries,
    { ...values, category: [categories.at(-1).value] },
    { task: "read PDFs", category: "other", kind: "skill" },
    ["sorter"],
  );
});

test("an empty index gives no origins to fixed options or a retired task", () => {
  const filters = { task: "read PDFs", category: "other", kind: "tool" };
  const view = indexFilterView([], filters);
  assert.deepEqual(options(view, "task"), [
    any,
    choice(filters.task, "no longer available", true),
  ]);
  assert.deepEqual(options(view, "category"), [
    any,
    ...CATEGORIES.map((value) =>
      choice(value, empty, value === filters.category),
    ),
  ]);
  assert.deepEqual(options(view, "kind"), [
    any,
    ...["skill", "tool", "belt"].map((value) =>
      choice(value, empty, value === filters.kind),
    ),
  ]);
  assert.deepEqual(accessibilityProblems(view), []);
});

test("provenance-only refreshes update all three labels without changing submissions", () => {
  const filters = {
    task: "read PDFs & notes",
    category: "other",
    kind: "skill",
  };
  for (const [first, second, label] of [
    ["stated", "stated", stated],
    ["worked-out", "stated", mixed],
    ["worked-out", "worked-out", worked],
  ]) {
    const refreshed = [first, second].map((origin, index) =>
      entry(String(index), mark("skill", origin), {
        tasks: mark([{ verb: "read", object: "PDFs & notes" }], origin),
        category: mark("other", origin),
      }),
    );
    const view = indexFilterView(refreshed, filters);
    assert.ok(
      renderNodes([view.body[0]]).includes(
        `<option value="read PDFs &amp; notes" selected>read PDFs &amp; notes (${label})</option>`,
      ),
    );
    const values = { action: ["filter-index"] };
    for (const [name, value] of Object.entries(filters)) {
      const selected = options(view, name).filter((option) => option.selected);
      assert.deepEqual(selected, [choice(value, label, true)]);
      values[name] = [selected[0].value];
    }
    submit(refreshed, values, filters, ["0", "1"]);
  }
});
