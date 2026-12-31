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

/** @type {import("../packages/core/src/index-search.ts").IndexFilters} */
const coreFilters = { kind: "tool", useCase: "calendar" };

test("capture ignores core-only filters when finding results and suggesting removals", () => {
  const entries = [entry("skill:pdf")];
  const options = { ...focus, focusedId: null, text: "PDF", pageSize: 1 };
  const applied = applyFiltersWithFocus(entries, coreFilters, options);
  assert.equal(applied.focusTarget, "filter-kind");
  assert.deepEqual(applied.filters, { kind: "tool" });

  const visible = applyFiltersWithFocus(
    entries,
    { ...coreFilters, kind: "skill" },
    {
      ...options,
      focusedId: entries[0].id,
    },
  );
  assert.deepEqual(visible.entries, entries);
  assert.equal(visible.focusTarget, "filter-submit");
});

test("removing kind from wider saved filters restores the remembered native button", () => {
  const entries = [entry("skill:pdf")];
  const applied = applyFiltersWithFocus(entries, coreFilters, {
    ...focus,
    focusedId: entries[0].id,
    text: "PDF",
    pageSize: 1,
  });
  // A caller can also supply core filters directly in FilterRecoveryState.
  for (const previous of [applied, { ...applied, filters: coreFilters }]) {
    const restored = removeFilterAndRecover(entries, previous, "kind");
    assert.equal(restored.focusTarget, "select-result-0");
    assertNativeResult(entries, restored, entries[0].id);
    assert.deepEqual(restored.filters, {});
  }
});

test("remembers focus through two explicit removals, even with no results", () => {
  const entries = [entry("skill:other"), entry(focus.focusedId)];
  const applied = applyFiltersWithFocus(
    entries,
    { task: "print a PDF", kind: "belt" },
    { ...focus, text: "PDF" },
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
    { ...focus, text: "PDF" },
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
  assert.equal(removed.focusTarget, "filter-text");
  assert.equal(removed.offset, 0);
  assert.deepEqual(removed.selectedIds, focus.selectedIds);
});

test("without prior focus an empty page suggests a productive filter removal", () => {
  const entries = [entry("a")];
  const applied = applyFiltersWithFocus(
    entries,
    { kind: "belt", task: "edit PDFs" },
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
  assert.equal(restored.pageNumber, 13);
  const html = assertNativeResult(entries, restored, "skill:63");
  assert.match(html, new RegExp(`<select id="${applied.focusTarget}"`));
});

function nativePage(entries, page) {
  const values = {
    action: ["filter-index"],
    offset: [String(page.offset)],
    text: [page.text ?? ""],
  };
  for (const [name, value] of Object.entries(page.filters)) {
    values[name] = [value];
  }
  const outcome = handleFilteredNavigation({ all: () => entries }, values, {
    limit: page.pageSize,
  });
  assert.equal(outcome.ok, true, outcome.message);
  assert.equal(outcome.state.selectedEntry, null);
  const html = renderNodes(outcome.view.body);
  assert.doesNotMatch(html, /name="action" value="load/);
  return { ...outcome, html };
}

function assertNativeResult(entries, page, expectedId) {
  const { kind, state, html } = nativePage(entries, page);
  assert.equal(kind, "results");
  assert.ok(
    html.includes(
      `name="id" value="${expectedId}"><button type="submit" id="${page.focusTarget}"`,
    ),
    `${page.focusTarget} must point to ${expectedId} on page ${page.pageNumber}`,
  );
  assert.equal(page.status, "restored");
  assert.equal(page.total, state.result.total);
  assert.deepEqual(
    page.entries.map((row) => row.id),
    state.result.hits.map((hit) => hit.id),
  );
  return html;
}

const converters = [
  entry("skill:a", { tasks: marked([{ verb: "convert", object: "PDFs" }]) }),
  entry("skill:b", { tasks: marked([{ verb: "convert", object: "PDF" }]) }),
];

for (const [index, { id }] of converters.entries()) {
  test(`normalized task matching restores ${id} on native page ${index + 1}`, () => {
    const applied = applyFiltersWithFocus(
      converters,
      { kind: "tool", task: "convert PDF" },
      { ...focus, focusedId: id, pageSize: 1 },
    );
    const restored = removeFilterAndRecover(converters, applied, "kind");
    assertNativeResult(converters, restored, id);
    assert.equal(restored.pageNumber, index + 1);
    assert.match(restored.announcement, new RegExp(`result ${index + 1} of 2`));
    assert.equal(applied.focusTarget, "filter-kind");
    assert.doesNotMatch(applied.announcement, /task/i);
  });
}

test("an ineffective saved task cannot trigger a jump to the remembered result", () => {
  const previous = {
    rememberedId: "skill:b",
    selectedIds: [],
    text: "PDF",
    pageSize: 1,
    offset: 0,
  };
  for (const task of [undefined, "...", "", "  "]) {
    const filters =
      task === undefined ? { kind: "skill" } : { kind: "skill", task };
    const saved = { ...previous, filters };
    const { state } = nativePage(converters, saved);
    assert.deepEqual(state.filters, { kind: "skill" });
    assert.throws(() => removeFilterAndRecover(converters, saved, "task"), {
      name: "RangeError",
      message: "Choose an active filter to remove",
    });
  }
});

test("clearing the last filter without searchable text focuses the browse input", () => {
  for (const [text, filters] of [
    [undefined, { kind: "tool" }],
    ["?!", { kind: "tool" }],
    ["  ", { kind: "tool" }],
    ["?!", { kind: "tool", task: "..." }],
  ]) {
    const applied = applyFiltersWithFocus(converters, filters, {
      ...focus,
      focusedId: "skill:b",
      pageSize: 1,
      text,
    });
    const page = removeFilterAndRecover(converters, applied, "kind");
    const saved = { ...applied, text: text ?? "", filters };
    assert.deepEqual(removeFilterAndRecover(converters, saved, "kind"), page);
    const { kind, state, html } = nativePage(converters, page);
    assert.equal(kind, "browse");
    assert.equal(page.status, "browsing");
    assert.equal(page.text, "");
    assert.equal(page.offset, 0);
    assert.equal(page.offset, state.offset);
    assert.equal(page.total, 0);
    assert.deepEqual(page.entries, []);
    assert.deepEqual(page.selectedIds, focus.selectedIds);
    assert.match(page.announcement, /browse/i);
    assert.equal(page.focusTarget, "filter-text");
    assert.match(html, new RegExp(`<input id="${page.focusTarget}"`));
    assert.doesNotMatch(html, /id="select-result-/);
  }
});

test("remaining search text determines which rows count after the last removal", () => {
  const entries = [
    entry("skill:0", { name: "Calendar", tasks: undefined }),
    ...converters,
  ];
  const applied = applyFiltersWithFocus(
    entries,
    { kind: "tool" },
    { ...focus, focusedId: "skill:b", pageSize: 1, text: " PDF " },
  );
  const page = removeFilterAndRecover(entries, applied, "kind");
  const saved = { ...applied, text: " PDF " };
  assert.deepEqual(removeFilterAndRecover(entries, saved, "kind"), page);
  assert.equal(page.text, "PDF");
  assert.equal(page.offset, 1);
  assertNativeResult(entries, page, "skill:b");
});

test("a search text mismatch cannot be repaired by removing filters", () => {
  const options = { ...focus, text: "calendar" };
  const filters = { kind: "tool", task: "convert PDF" };
  const empty = applyFiltersWithFocus(converters, filters, {
    ...options,
    focusedId: null,
  });
  assert.doesNotMatch(empty.announcement, /remove/i);
  const applied = applyFiltersWithFocus(converters, filters, {
    ...options,
    focusedId: "skill:b",
  });
  const page = removeFilterAndRecover(converters, applied, "kind");
  assert.equal(page.total, 0);
  assert.equal(page.focusTarget, "filter-text");
  assert.match(page.announcement, /search text/i);
  assert.match(nativePage(converters, page).html, /<input id="filter-text"/);
});
