import assert from "node:assert/strict";
import test from "node:test";
import {
  applyFiltersWithFocus,
  removeFilterAndRecover,
} from "../packages/picker/src/filter-recovery-current-page.ts";
import { handleFilteredNavigation } from "../packages/picker/src/filtered-result-navigation.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const marked = (value, origin = "stated") => ({ value, origin });
function entry(id, overrides = {}) {
  return {
    id,
    name: "PDF editor",
    kind: marked("skill"),
    category: marked("documents-and-files"),
    tasks: marked([{ verb: "Edit", object: "a PDF" }]),
    sources: marked(["example"]),
    private: false,
    mayBeSaved: true,
    ...overrides,
  };
}

const focus = {
  focusedId: "skill:wanted",
  selectedIds: ["skill:other", "tool:absent"],
  pageSize: 2,
};

test("returns to the exact namesake in the refreshed order using the new page size", () => {
  const wanted = entry(focus.focusedId);
  const other = entry("skill:other", { kind: marked("tool") });
  const filters = { kind: "tool", task: "EDIT A PDF" };
  const selectedIds = [...focus.selectedIds];
  const applied = applyFiltersWithFocus([wanted, other], filters, {
    ...focus,
    selectedIds,
  });
  assert.deepEqual(applied.entries, [other]);
  assert.equal(applied.rememberedId, wanted.id);
  assert.equal(applied.status, "hidden");
  assert.equal(applied.focusTarget, "filter-kind");
  assert.deepEqual(applied.selectedIds, focus.selectedIds);

  // Caller edits and a new ordering must not alter the saved place.
  filters.task = "print";
  selectedIds.reverse();
  const refreshed = [
    other,
    entry("z"),
    entry("a"),
    entry("b"),
    entry("skip", { tasks: undefined }),
    wanted,
    entry("c"),
  ];
  const restored = removeFilterAndRecover(refreshed, applied, "kind", 3);
  assert.equal(restored.status, "restored");
  assert.equal(restored.total, 6);
  assert.equal(restored.pageNumber, 2);
  assert.equal(restored.offset, 3);
  assert.deepEqual(
    restored.entries.map(({ id }) => id),
    ["b", wanted.id, "c"],
  );
  assert.equal(restored.focusTarget, "select-result-1");
  assert.match(restored.announcement, /result 5 of 6.*page 2/i);
  assert.deepEqual(restored.filters, { task: "EDIT A PDF" });
  assert.deepEqual(restored.selectedIds, focus.selectedIds);
  assert.equal(applied.filters.kind, "tool");
  assert.equal(applied.pageSize, 2);
});

test("remembers focus through two explicit removals, even with no results", () => {
  const entries = [entry("skill:other"), entry(focus.focusedId)];
  const applied = applyFiltersWithFocus(
    entries,
    { task: "print a PDF", kind: "belt" },
    focus,
  );
  assert.equal(applied.total, 0);
  assert.match(applied.announcement, /still hidden.*task and type filters/i);
  assert.equal(applied.offset, 0);
  const first = removeFilterAndRecover(entries, applied, "kind", 1);
  assert.deepEqual(first.filters, { task: "print a PDF" });
  assert.equal(first.status, "hidden");
  assert.match(first.announcement, /still hidden.*task/i);
  assert.equal(first.focusTarget, "filter-task");
  assert.equal(first.rememberedId, focus.focusedId);
  assert.deepEqual(first.selectedIds, focus.selectedIds);

  const second = removeFilterAndRecover(entries, first, "task");
  assert.deepEqual(second.filters, {});
  assert.equal(second.pageNumber, 2);
  assert.equal(second.focusTarget, "select-result-0");
  assert.deepEqual(second.entries, [entries[1]]);
  assert.deepEqual(second.selectedIds, focus.selectedIds);
});

test("a source-stated category replaces an inferred one before recovery", () => {
  const original = entry(focus.focusedId, {
    category: marked("documents-and-files", "worked-out"),
  });
  const applied = applyFiltersWithFocus(
    [original],
    { category: "documents-and-files", kind: "tool" },
    focus,
  );
  assert.equal(applied.focusTarget, "filter-kind");
  const refreshed = entry(original.id, {
    category: marked("design-and-media"),
  });
  const visible = entry("skill:other");
  const current = [visible, refreshed];
  const partial = removeFilterAndRecover(current, applied, "kind");
  assert.equal(partial.status, "hidden");
  assert.deepEqual(partial.entries, [visible]);
  assert.match(partial.announcement, /still hidden.*category/i);
  assert.equal(partial.focusTarget, "filter-category");

  const restored = removeFilterAndRecover(current, partial, "category");
  assert.equal(restored.status, "restored");
  assert.equal(restored.focusTarget, "select-result-1");
  assert.deepEqual(restored.entries[1].category, marked("design-and-media"));
  assert.equal(original.category.origin, "worked-out");
});

test("a missing entry never transfers focus or selection to its namesake", () => {
  const applied = applyFiltersWithFocus(
    [entry(focus.focusedId)],
    { kind: "tool" },
    {
      ...focus,
      selectedIds: [focus.focusedId],
    },
  );
  for (const entries of [[], [entry("skill:other")]]) {
    const missing = removeFilterAndRecover(entries, applied, "kind");
    assert.equal(missing.status, "missing");
    assert.match(missing.announcement, /no longer.*results/i);
    assert.equal(missing.focusTarget, "filter-text");
    assert.equal(missing.offset, 0);
    assert.deepEqual(missing.selectedIds, [focus.focusedId]);
  }
});

test("only explicit removal of an active filter can request a jump", () => {
  const entries = [entry("a"), entry("b"), entry(focus.focusedId)];
  const applied = applyFiltersWithFocus(entries, { kind: "skill" }, focus);
  assert.equal(applied.offset, 0);
  assert.equal(applied.focusTarget, "filter-submit");
  const before = structuredClone(applied);
  for (const key of ["task", "unknown", "load"]) {
    assert.throws(
      () => removeFilterAndRecover(entries, applied, key),
      /active filter/i,
    );
  }
  for (const size of [0, -1, 1.5, NaN, 51]) {
    assert.throws(
      () => removeFilterAndRecover(entries, applied, "kind", size),
      RangeError,
    );
  }
  assert.deepEqual(applied, before);
  const noFocus = applyFiltersWithFocus(
    entries,
    { kind: "skill" },
    { ...focus, focusedId: null },
  );
  const removed = removeFilterAndRecover(entries, noFocus, "kind");
  assert.equal(removed.focusTarget, "filter-submit");
  assert.equal(removed.offset, 0);
  assert.deepEqual(removed.selectedIds, focus.selectedIds);
});

test("without prior focus an empty page suggests a productive filter removal", () => {
  const entries = [entry("a")];
  const applied = applyFiltersWithFocus(
    entries,
    { kind: "belt", task: "edit a PDF" },
    { ...focus, focusedId: null },
  );
  assert.equal(applied.focusTarget, "filter-kind");
  assert.match(applied.announcement, /remove the type filter/i);
  const cleared = removeFilterAndRecover(entries, applied, "kind");
  assert.equal(cleared.status, "browsing");
  assert.equal(cleared.rememberedId, null);
  assert.equal(cleared.announcement, "1 result.");
});

test("page and control IDs match the native picker without selecting or loading", () => {
  const entries = Array.from({ length: 65 }, (_, i) =>
    entry(`skill:${String(i).padStart(2, "0")}`),
  );
  const applied = applyFiltersWithFocus(
    entries,
    { kind: "tool", category: "documents-and-files" },
    {
      ...focus,
      focusedId: "skill:63",
    },
  );
  const restored = removeFilterAndRecover(entries, applied, "kind", 5);
  const outcome = handleFilteredNavigation(
    { all: () => entries },
    {
      action: ["filter-index"],
      category: [restored.filters.category],
      offset: [String(restored.offset)],
    },
    { limit: restored.pageSize },
  );
  assert.equal(outcome.kind, "results");
  assert.equal(outcome.state.selectedEntry, null);
  assert.equal(restored.pageNumber, 13);
  assert.deepEqual(
    outcome.state.result.hits.map((hit) => hit.id),
    restored.entries.map((row) => row.id),
  );
  const html = renderNodes(outcome.view.body);
  assert.match(html, new RegExp(`<select id="${applied.focusTarget}"`));
  assert.match(
    html,
    new RegExp(
      `name="id" value="skill:63"><button type="submit" id="${restored.focusTarget}"`,
    ),
  );
  assert.doesNotMatch(html, /name="action" value="load/);
});
