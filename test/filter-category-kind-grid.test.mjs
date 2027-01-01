import assert from "node:assert/strict";
import test from "node:test";
import { CATEGORIES } from "../packages/core/src/index-entry.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  buildCategoryKindGrid,
  categoryKindGridView,
} from "../packages/picker/src/filter-category-kind-grid.ts";
import { applyIndexFilters } from "../packages/picker/src/index-filters.ts";
import { pickerTableHeaderProblems } from "../packages/picker/src/picker-accessible-table-headers.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const task = "Check files";
const check = { verb: "check", object: "files" };
const write = { verb: "write", object: "notes" };
const kinds = ["skill", "tool", "belt"];

function entry(id, kind, category, origin = "stated") {
  return {
    id,
    name: id,
    kind: { value: kind, origin: "stated" },
    tasks: { value: [check], origin: "stated" },
    ...(category === undefined
      ? {}
      : { category: { value: category, origin } }),
    sources: { value: ["example"], origin: "stated" },
    private: false,
    mayBeSaved: true,
  };
}

const entries = [
  {
    ...entry("multiple", "skill", "security"),
    tasks: {
      value: [write, check, { verb: "CHECK", object: "files" }],
      origin: "worked-out",
    },
  },
  entry("inferred", "skill", "security", "worked-out"),
  entry("bundle", "belt", "security"),
  entry("labelled", "tool", "other"),
  entry("derived", "tool", "other", "worked-out"),
  entry("missing", "tool"),
  {
    ...entry("different", "tool", "security"),
    tasks: { value: [write], origin: "stated" },
  },
  { ...entry("no-task", "belt", "other"), tasks: undefined },
];

function reconcile(snapshot, filters) {
  const grid = buildCategoryKindGrid(snapshot, filters);
  assert.deepEqual(
    grid.rows.map((row) => row.category),
    [...CATEGORIES, null],
  );
  assert.equal(grid.currentCount, applyIndexFilters(snapshot, filters).length);
  let total = 0;
  for (const { category, cells } of grid.rows) {
    for (const kind of kinds) {
      const expected =
        category === null
          ? applyIndexFilters(snapshot, { task: filters.task, kind }).filter(
              (entry) => entry.category === undefined,
            )
          : applyIndexFilters(snapshot, { task: filters.task, kind, category });
      assert.deepEqual(
        cells[kind],
        {
          total: expected.length,
          workedOut: expected.filter(
            (entry) => entry.category?.origin === "worked-out",
          ).length,
        },
        `${category} / ${kind}`,
      );
      total += cells[kind].total;
    }
  }
  assert.equal(
    total,
    applyIndexFilters(snapshot, { task: filters.task }).length,
  );
  assert.equal(grid.taskCount, total);
  return grid;
}

test("only the task limits the grid and each matching entry contributes once", () => {
  const original = structuredClone(entries);
  const filters = Object.freeze({ task, category: "security", kind: "skill" });
  const grid = reconcile(entries, filters);
  assert.equal(grid.taskCount, 6);
  assert.equal(grid.currentCount, 2);
  assert.deepEqual(
    grid.rows.find((row) => row.category === "security").cells.skill,
    { total: 2, workedOut: 1 },
  );
  assert.deepEqual(reconcile(entries, { task }).rows, grid.rows);
  assert.equal(reconcile(entries, { category: "other" }).currentCount, 3);
  assert.equal(reconcile(entries, { kind: "tool" }).currentCount, 4);
  assert.equal(reconcile(entries, { task: "check" }).taskCount, 0);
  assert.deepEqual(entries, original);
});

test("every category and type can contribute a worked-out category", () => {
  const snapshot = [...CATEGORIES, undefined].flatMap((category) =>
    kinds.map((kind) =>
      entry(`${kind}-${category}`, kind, category, "worked-out"),
    ),
  );
  const grid = reconcile(snapshot, { task });
  assert.equal(grid.taskCount, (CATEGORIES.length + 1) * kinds.length);
});

test("a named native table has scoped headings, visible selections and no actions", () => {
  const filters = { task, category: "other", kind: "tool" };
  const grid = reconcile(entries, filters);
  const view = categoryKindGridView(entries, filters);
  assert.deepEqual(accessibilityProblems(view), []);
  assert.deepEqual(pickerTableHeaderProblems(view.body), []);
  const html = renderNodes(view.body);
  assert.match(html, /Check files/);
  assert.doesNotMatch(
    html,
    /<(?:form|button|input|select|a)\b|tabindex|role="grid"|Remove the/,
  );
  assert.equal((html.match(/<table\b/g) ?? []).length, 1);
  const table = view.body.find((node) => node.tag === "table");
  assert.match(table.attrs["aria-label"], /categor/i);
  const [head, body] = table.children;
  assert.equal(head.tag, "thead");
  const headers = head.children[0].children;
  assert.equal(headers.length, 4);
  for (const header of headers) {
    assert.equal(header.tag, "th");
    assert.equal(header.attrs.scope, "col");
  }
  assert.deepEqual(
    headers.map((header) => renderNodes(header.children)),
    ["Category", "Skills", "Tools (current type)", "Belts"],
  );
  assert.equal(body.tag, "tbody");
  assert.equal(body.children.length, grid.rows.length);
  for (const [index, row] of body.children.entries()) {
    const { category, cells } = grid.rows[index];
    const [heading, ...data] = row.children;
    assert.equal(row.tag, "tr");
    assert.equal(heading.tag, "th");
    assert.equal(heading.attrs.scope, "row");
    assert.equal(
      renderNodes(heading.children),
      category === "other"
        ? "other (current category)"
        : (category ?? "Uncategorized"),
    );
    assert.equal(data.length, 3);
    for (const [column, cell] of data.entries()) {
      const { total, workedOut } = cells[kinds[column]];
      assert.equal(cell.tag, "td");
      assert.equal(
        renderNodes(cell.children),
        category === null
          ? String(total)
          : `${total} (${workedOut} worked out)`,
      );
    }
  }
  assert.match(html, /worked out by Tool Belts/i);
  assert.match(html, /Uncategorized.*no category.*other/);
  assert.match(view.announcement, /2 results/);
});

test("an empty intersection points only to populated cells on the two axes", () => {
  const filters = { task, category: "security", kind: "tool" };
  const view = categoryKindGridView(entries, filters);
  assert.equal(reconcile(entries, filters).currentCount, 0);
  assert.match(view.announcement, /No tools in security/);
  assert.match(view.announcement, /Remove the type filter.*2 skills, 1 belt/);
  assert.match(
    view.announcement,
    /Remove the category filter.*2 in other, 1 uncategorized/,
  );
  assert.ok(renderNodes(view.body).includes(view.announcement));
  assert.doesNotMatch(view.announcement, /infrastructure|0 in|0 belts/);
  const rowOnly = categoryKindGridView([entries[0]], filters);
  assert.match(rowOnly.announcement, /Remove the type filter.*1 skill/);
  assert.doesNotMatch(rowOnly.announcement, /Remove the category/);
  const columnOnly = categoryKindGridView(
    [entry("unlabelled", "tool")],
    filters,
  );
  assert.match(
    columnOnly.announcement,
    /Remove the category filter.*1 uncategorized/,
  );
  assert.doesNotMatch(columnOnly.announcement, /Remove the type|other/);
  const neither = categoryKindGridView(
    [entry("elsewhere", "belt", "other")],
    filters,
  );
  assert.match(neither.announcement, /Remove both/);
  assert.doesNotMatch(neither.announcement, /Remove the (type|category)/);
});

test("a single empty filter suggests clearing only that filter", () => {
  const one = [entry("one", "belt", "other")];
  assert.match(
    categoryKindGridView(one, { task, category: "security" }).announcement,
    /Remove the category filter to see 1 result\./,
  );
  assert.match(
    categoryKindGridView(one, { task, kind: "tool" }).announcement,
    /Remove the type filter to see 1 result\./,
  );
  assert.match(categoryKindGridView([], {}).announcement, /No entries/);
});

test("empty input and an absent task give zero cells without unproductive suggestions", () => {
  for (const snapshot of [[], entries]) {
    const filters = {
      task: "Read <notes> & files",
      category: "security",
      kind: "tool",
    };
    assert.equal(reconcile(snapshot, filters).taskCount, 0);
    const view = categoryKindGridView(snapshot, filters);
    const html = renderNodes(view.body);
    assert.match(html, /Read &lt;notes&gt; &amp; files/);
    assert.match(html, /No (entries|results)/);
    assert.doesNotMatch(html, /Remove|<notes>/);
    assert.equal(
      (html.match(/<td>/g) ?? []).length,
      (CATEGORIES.length + 1) * 3,
    );
    assert.deepEqual(accessibilityProblems(view), []);
  }
  const any = renderNodes(categoryKindGridView(entries, {}).body);
  assert.match(any, /Any task/);
  assert.doesNotMatch(any, /current (type|category)/);
});

test("refresh moves the same result and recomputes provenance and recovery", () => {
  const filters = { task, category: "other", kind: "tool" };
  const snapshot = [entry("moving", "tool", "other", "worked-out")];
  const before = reconcile(snapshot, filters);
  const previous = categoryKindGridView(snapshot, filters);
  snapshot[0].category = { value: "security", origin: "stated" };
  const after = reconcile(snapshot, filters);
  assert.equal(before.currentCount, 1);
  assert.equal(after.currentCount, 0);
  assert.deepEqual(
    before.rows.find((row) => row.category === "other").cells.tool,
    { total: 1, workedOut: 1 },
  );
  assert.match(previous.announcement, /1 result/);
  assert.match(
    categoryKindGridView(snapshot, filters).announcement,
    /Remove the category filter.*1 in security/,
  );
});
