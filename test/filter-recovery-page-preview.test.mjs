import assert from "node:assert/strict";
import test from "node:test";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { createFilterPickerActionLoop } from "../packages/picker/src/filter-picker-action-loop.ts";
import {
  buildFilterRecoveryPagePreview,
  filterRecoveryPagePreviewView,
} from "../packages/picker/src/filter-recovery-page-preview.ts";
import {
  handleFilteredNavigation,
  startFilteredNavigation,
} from "../packages/picker/src/filtered-result-navigation.ts";
import { findKeyboardActionAmbiguities } from "../packages/picker/src/picker-keyboard-action-equivalence.ts";
import { checkKeyboardReadingOrder } from "../packages/picker/src/picker-keyboard-reading-order.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

const marked = (value, origin = "stated") => ({ value, origin });
const filters = {
  task: "check links",
  category: "testing-and-quality",
  kind: "skill",
};
const query = { text: "  Release notes  ", filters, limit: 3 };
const indexOf = (entries) => ({ all: () => entries });

function entry(id, fields = {}) {
  return {
    id,
    name: "Release notes",
    kind: marked("skill"),
    category: marked(filters.category),
    tasks: marked([{ verb: "check", object: "page links" }]),
    sources: marked(["Sample"]),
    private: false,
    mayBeSaved: true,
    ...fields,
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
  for (const { attrs } of elements(form.children, "input")) {
    assert.equal(attrs.type, "hidden");
    (values[attrs.name] ??= []).push(attrs.value);
  }
  return values;
}

function valuesForButton(view, id) {
  const form = elements(view.body, "form").find((form) =>
    elements(form.children, "button").some((button) => button.attrs.id === id),
  );
  assert.ok(form, id);
  return formValues(form);
}

// Post each keyboard control as rendered. Compare to every eligible ID, even
// those on pages we never visited, without advancing either session's cursor.
function reconcile(index, current, preview) {
  const view = filterRecoveryPagePreviewView(preview);
  assert.deepEqual(accessibilityProblems(view), []);
  assert.deepEqual(findKeyboardActionAmbiguities(view), []);
  const order = checkKeyboardReadingOrder(view);
  assert.ok(order.matchesDocumentOrder);
  assert.equal(order.hasPositiveTabindex, false);
  const forms = elements(view.body, "form");
  assert.equal(order.keyboardOrder.length, preview.suggestions.length);
  assert.equal(forms.length, preview.suggestions.length);
  const before = new Set(current.session.rankedEvidence().map(({ id }) => id));
  assert.equal(preview.currentCount, before.size);
  for (const [i, suggestion] of preview.suggestions.entries()) {
    const form = forms[i];
    const [button] = elements(form.children, "button");
    assert.equal(button.attrs.type, "submit");
    assert.ok(button.attrs["aria-describedby"]);
    const control = order.keyboardOrder[i];
    assert.equal(control.id, button.attrs.id);
    const label = suggestion.filter === "kind" ? "type" : suggestion.filter;
    assert.match(control.label, new RegExp(`Remove the ${label} filter`, "i"));
    const remaining = { ...current.filters };
    delete remaining[suggestion.filter];
    const values = formValues(form);
    assert.deepEqual(values, {
      action: ["filter-index"],
      ...(current.text ? { text: [current.text] } : {}),
      ...Object.fromEntries(
        Object.entries(remaining).map(([key, value]) => [key, [value]]),
      ),
    });
    const next = handleFilteredNavigation(index, values, { previous: current });
    assert.equal(next.ok, true);
    assert.equal(next.kind, "results");
    const { result, session, offset, limit, text, filters } = next.state;
    assert.equal(offset, 0);
    assert.equal(limit, current.limit);
    assert.equal(text, current.text);
    assert.deepEqual(filters, remaining);
    assert.deepEqual(suggestion.remainingFilters, filters);
    assert.equal(suggestion.total, result.total);
    const expected = result.hits.flatMap(({ id }, position) => {
      if (before.has(id)) return [];
      const { name, kind, category, tasks } = session.details(id);
      return [{ id, name, rank: position + 1, kind, category, tasks }];
    });
    assert.deepEqual(suggestion.newOnFirstPage, expected);
    const group = elements(view.body, "section")[i];
    const lists = elements(group.children, "ul");
    assert.equal(lists.length, expected.length ? 1 : 0);
    if (expected.length) {
      assert.ok(button.attrs["aria-details"]);
      assert.equal(button.attrs["aria-details"], lists[0].attrs.id);
    } else {
      assert.equal(button.attrs["aria-details"], undefined);
    }
    assert.deepEqual(
      elements(group.children, "strong").map((node) => node.children.join("")),
      expected.map(({ rank, name }) => `Rank ${rank}. ${name}`),
    );
    const later = session.rankedEvidence().slice(limit);
    assert.equal(suggestion.beyondFirstPage, later.length);
    assert.equal(
      suggestion.newBeyondFirstPage,
      later.filter(({ id }) => !before.has(id)).length,
    );
  }
  return renderPage(view);
}

test("each removal uses page one, even from a later page, and counts only previously hidden IDs as new", () => {
  const entries = [
    // These IDs would put the weaker description matches first in ID order.
    entry("00", {
      name: "Later manual",
      description: "Release",
      category: marked("other"),
    }),
    entry("01", {
      name: "Later tool",
      description: "Release",
      kind: marked("tool"),
    }),
    entry("c", {
      category: marked("other"),
      kind: marked("skill", "worked-out"),
    }),
    entry("b", {
      // The PDF tags lead Tool Belts to guess documents for a link checker.
      category: undefined,
      sourceTags: ["PDF", "documents"],
      tasks: undefined,
      description: "Check links.",
    }),
    entry("aa", {
      name: "Release notes & dates",
      tasks: marked([{ verb: "list", object: "dates" }]),
    }),
    entry("0", {
      name: "Release notes blocked twice",
      kind: marked("tool"),
      category: marked("other"),
    }),
    entry("1", { name: "Unrelated", category: marked("other") }),
    ...["g", "f", "e", "d", "a"].map((id) => entry(id)),
  ];
  const original = structuredClone({ entries, query });
  const index = indexOf(entries);
  const page = handleFilteredNavigation(
    index,
    {
      text: [query.text],
      task: [filters.task],
      kind: [filters.kind],
      category: [filters.category],
      offset: ["3"],
    },
    { limit: query.limit },
  );
  assert.ok(page.ok);
  const current = page.state;
  assert.deepEqual(
    current.result.hits.map(({ id }) => id),
    ["f", "g"],
  );
  const prior = structuredClone(current.result);
  const preview = buildFilterRecoveryPagePreview(index, current);
  const html = reconcile(index, current, preview);
  assert.deepEqual(
    preview.suggestions.map((row) => row.filter),
    ["task", "category", "kind"],
  );
  const [task, category, kind] = preview.suggestions;
  assert.deepEqual(
    task.newOnFirstPage.map((hit) => hit.id),
    ["aa"],
  );
  assert.deepEqual(
    category.newOnFirstPage.map(({ rank, id }) => [rank, id]),
    [
      [2, "b"],
      [3, "c"],
    ],
  );
  assert.equal(category.newBeyondFirstPage, 1);
  assert.equal(category.beyondFirstPage, 5);
  assert.deepEqual(kind.newOnFirstPage, []);
  assert.equal(kind.newBeyondFirstPage, 1);
  assert.match(html, /Release notes &amp; dates/);
  assert.match(html, /Rank 2.*Release notes.*Rank 3.*Release notes/s);
  assert.match(html, /documents-and-files \(worked out by Tool Belts\)/);
  assert.match(html, /check links \(worked out by Tool Belts\)/);
  assert.match(html, /skill \(worked out by Tool Belts\)/);
  assert.match(html, /other \(stated by the source\)/);
  assert.match(html, /5 matches beyond the first page.*1 newly visible/s);
  assert.match(html, /No new matches on the first page/i);
  assert.doesNotMatch(html, /Later manual|Later tool|blocked twice|Unrelated/);
  assert.deepEqual({ entries, query }, original);
  assert.equal(current.text, original.query.text.trim());
  assert.deepEqual(current.filters, original.query.filters);
  assert.deepEqual(current.result, prior);
  assert.equal(current.offset, 3);
  assert.equal(current.selectedEntry, null);
  assert.equal(current.session.nextPage(), undefined);
});

test("one read supplies all suggestions and metadata, including hits outside the three hidden examples", () => {
  const entries = Array.from({ length: 7 }, (_, i) =>
    entry(String(6 - i), {
      name: `Release notes ${6 - i}`,
      category: marked("other"),
    }),
  );
  entries.push(entry("tool", { kind: marked("tool") }));
  const fixed = indexOf(structuredClone(entries));
  const current = startFilteredNavigation(fixed, { ...query, limit: 4 });
  assert.equal(current.result.total, 0);
  assert.equal(current.result.hidden.best.length, 3);
  let reads = 0;
  const preview = buildFilterRecoveryPagePreview(
    {
      all() {
        reads++;
        return reads === 1 ? entries : [];
      },
    },
    current,
  );
  entries[6].name = "Changed";
  entries[6].category.value = filters.category;
  const html = reconcile(fixed, current, preview);
  assert.equal(reads, 1);
  assert.deepEqual(
    preview.suggestions.map(({ filter }) => filter),
    ["category", "kind"],
  );
  assert.match(
    html,
    /Release notes 0.*Release notes 1.*Release notes 2.*Release notes 3/s,
  );
  assert.match(html, /3 matches beyond the first page/);
  assert.doesNotMatch(html, /Changed|Release notes [456]/);
  assert.match(html, /Keep.*Release notes.*check links.*skill/s);
  assert.match(html, /aria-live="polite".*first page/is);
});

test("a single active filter keeps the text and the selected detail and paging cursor stay intact", () => {
  const index = indexOf([
    entry("a"),
    entry("b"),
    entry("c"),
    entry("0", { kind: marked("tool"), name: "Release notes index" }),
  ]);
  const page = startFilteredNavigation(index, {
    text: query.text,
    filters: { kind: "skill" },
    limit: 1,
  });
  const selected = handleFilteredNavigation(
    index,
    { action: ["select-result"], id: ["a"] },
    { previous: page },
  );
  assert.ok(selected.ok);
  const current = selected.state;
  const before = structuredClone({
    entry: current.selectedEntry,
    view: current.view,
  });
  const preview = buildFilterRecoveryPagePreview(index, current);
  const html = reconcile(index, current, preview);
  assert.match(html, /Release notes index/);
  assert.deepEqual(
    { entry: current.selectedEntry, view: current.view },
    before,
  );
  assert.equal(current.session.nextPage().hits[0].id, "b");
});

test("filter-only suggestions follow navigation order and keep the remaining task words", () => {
  const index = indexOf([
    entry("d", { tasks: undefined }),
    entry("b", { category: marked("other") }),
    entry("a", { category: marked("other") }),
    entry("c", { kind: marked("belt") }),
  ]);
  const current = startFilteredNavigation(index, {
    text: " ... ",
    filters,
    limit: 1,
  });
  const preview = buildFilterRecoveryPagePreview(index, current);
  assert.deepEqual(
    preview.suggestions.map(({ filter }) => filter),
    ["category", "task", "kind"],
  );
  const html = reconcile(index, current, preview);
  assert.match(html, /1 match beyond the first page/);
  assert.match(html, /0 matches beyond the first page/);
});

for (const [filter, value] of [
  ["kind", "tool"],
  ["category", "other"],
  ["task", "convert files"],
]) {
  test(`removing the only ${filter} filter after zero matches previews the picker's unfiltered pages`, async () => {
    const entries = [
      entry("b", { name: "Alpha" }),
      entry("a", { name: "Zulu" }),
    ];
    const index = indexOf(entries);
    const limit = 1;
    const loop = createFilterPickerActionLoop({
      index,
      limit,
      skillsById: new Map(),
      beltsById: new Map(),
      resolveItems: assert.fail,
      previewScore: assert.fail,
    });
    const submit = loop.actions["filter-index"];
    const cleared = {
      action: ["filter-index"],
      text: [""],
      task: [""],
      category: [""],
      kind: [""],
    };
    const filtered = { ...cleared, [filter]: [value] };
    await submit(filtered);
    assert.deepEqual(loop.currentSnapshot().rows, []);
    const preview = buildFilterRecoveryPagePreview(index, {
      text: "",
      filters: { [filter]: value },
      limit,
    });
    assert.equal(preview.currentCount, 0);
    assert.equal(preview.suggestions.length, 1);
    const [row] = preview.suggestions;
    assert.equal(row.filter, filter);
    assert.deepEqual(row.remainingFilters, {});
    assert.equal(row.total, 2);
    assert.deepEqual(
      row.newOnFirstPage.map(({ id, rank }) => [id, rank]),
      [["a", 1]],
    );
    assert.equal(row.beyondFirstPage, 1);
    assert.equal(row.newBeyondFirstPage, 1);
    const view = filterRecoveryPagePreviewView(preview);
    assert.deepEqual(accessibilityProblems(view), []);
    const html = renderPage(view);
    assert.match(html, /all indexed items in ID order/i);
    assert.match(html, /Rank 1\. Zulu/);
    assert.doesNotMatch(html, /Alpha/);
    assert.match(
      view.announcement,
      /1 new match on the first page\. 1 match beyond the first page \(1 newly visible\)/,
    );

    const removal = valuesForButton(view, `filter-preview-${filter}`);
    assert.deepEqual(removal, { action: ["filter-index"] });
    assert.deepEqual(
      removal,
      valuesForButton(loop.currentView(), `remove-filter-${filter}`),
    );
    const first = await submit(removal);
    assert.match(first.announcement, /1 of 2 results, page 1/);
    assert.deepEqual(
      loop.currentSnapshot().rows.map(({ id }) => id),
      ["a"],
    );
    const next = await submit(valuesForButton(loop.currentView(), "page-next"));
    assert.match(next.announcement, /1 of 2 results, page 2/);
    assert.deepEqual(
      loop.currentSnapshot().rows.map(({ id }) => id),
      ["b"],
    );

    await submit(filtered);
    const browse = await submit(cleared);
    assert.match(browse.announcement, /Browse by category/);
    assert.equal(loop.currentSnapshot(), null);
  });
}

for (const [filter, value, hiddenFields] of [
  ["kind", "skill", { kind: marked("tool") }],
  ["category", filters.category, { category: marked("other") }],
  [
    "task",
    filters.task,
    { tasks: marked([{ verb: "convert", object: "files" }]) },
  ],
]) {
  test(`a single ${filter} filter previews hidden items when matches already show`, async () => {
    const index = indexOf([entry("a"), entry("b", hiddenFields)]);
    const limit = 1;
    const current = startFilteredNavigation(index, {
      text: "",
      filters: { [filter]: value },
      limit,
    });
    const loop = createFilterPickerActionLoop({
      index,
      limit,
      skillsById: new Map(),
      beltsById: new Map(),
      resolveItems: assert.fail,
      previewScore: assert.fail,
    });
    const submit = loop.actions["filter-index"];
    await submit({
      action: ["filter-index"],
      text: [""],
      task: [filter === "task" ? value : ""],
      category: [filter === "category" ? value : ""],
      kind: [filter === "kind" ? value : ""],
    });
    assert.deepEqual(
      loop.currentSnapshot().rows.map(({ id }) => id),
      ["a"],
    );
    const preview = buildFilterRecoveryPagePreview(index, current);
    assert.equal(preview.currentCount, 1);
    assert.equal(preview.suggestions.length, 1);
    const [row] = preview.suggestions;
    assert.equal(row.filter, filter);
    assert.equal(row.total, 2);
    assert.deepEqual(row.newOnFirstPage, []);
    assert.equal(row.beyondFirstPage, 1);
    assert.equal(row.newBeyondFirstPage, 1);
    const view = filterRecoveryPagePreviewView(preview);
    assert.deepEqual(accessibilityProblems(view), []);
    assert.match(renderPage(view), /1 newly visible/);
    const removal = valuesForButton(view, `filter-preview-${filter}`);
    assert.deepEqual(removal, {
      action: ["filter-index"],
    });
    const updated = await submit(removal);
    assert.match(updated.announcement, /1 of 2 results, page 1/);
    assert.deepEqual(
      loop.currentSnapshot().rows.map(({ id }) => id),
      ["a"],
    );
    await submit(valuesForButton(loop.currentView(), "page-next"));
    assert.deepEqual(
      loop.currentSnapshot().rows.map(({ id }) => id),
      ["b"],
    );
  });
}

test("no ineffective action for a double blocker, unmatched text, empty index, or return to browse", () => {
  const blocked = entry("x", {
    category: marked("other"),
    kind: marked("belt"),
  });
  for (const [entries, options] of [
    [[blocked], query],
    [[entry("y", { kind: marked("tool") })], { ...query, text: "unrelated" }],
    [[], query],
    [[], { filters: { kind: "skill" } }],
    [[blocked], { text: "Release", filters: { task: "---" } }],
  ]) {
    const index = indexOf(entries);
    const current = startFilteredNavigation(index, options);
    const preview = buildFilterRecoveryPagePreview(index, current);
    assert.deepEqual(preview.suggestions, []);
    const view = filterRecoveryPagePreviewView(preview);
    assert.deepEqual(accessibilityProblems(view), []);
    assert.equal(checkKeyboardReadingOrder(view).keyboardOrder.length, 0);
    assert.match(view.announcement, /no single filter|no active filters/i);
    assert.doesNotMatch(renderPage(view), /<form|<button/);
  }
});

test("invalid limits and ambiguous IDs cannot produce a preview", () => {
  const index = indexOf([entry("a"), entry("a", { kind: marked("belt") })]);
  for (const limit of [0, 1.5, 51]) {
    assert.throws(
      () => buildFilterRecoveryPagePreview(index, { ...query, limit }),
      RangeError,
    );
  }
  assert.throws(
    () => buildFilterRecoveryPagePreview(index, query),
    /duplicate/i,
  );
});

test("rejects query values that cannot be submitted before reading the index", () => {
  const index = {
    all() {
      assert.fail("invalid filters must not read the index");
    },
  };
  for (const invalid of [
    { text: "a".repeat(201) },
    { text: "Release\0notes" },
    { filters: { task: "x".repeat(251) } },
    { filters: { task: "review\ud800" } },
    { filters: { category: "unknown" } },
    { filters: { kind: "unknown" } },
    { limit: -1 },
  ]) {
    assert.throws(
      () => buildFilterRecoveryPagePreview(index, { ...query, ...invalid }),
      RangeError,
    );
  }
});
