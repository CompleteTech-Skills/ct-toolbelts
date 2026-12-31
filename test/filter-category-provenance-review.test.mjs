import assert from "node:assert/strict";
import test from "node:test";
import { checkIndexEntry } from "../packages/core/src/index-entry.ts";
import { formatLine } from "../packages/core/src/index-search.ts";
import { startLocalQuery } from "../packages/core/src/local-query-pages.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { filterCategoryProvenanceReviewView } from "../packages/picker/src/filter-category-provenance-review.ts";
import {
  handleFilteredNavigation,
  startFilteredNavigation,
} from "../packages/picker/src/filtered-result-navigation.ts";
import { readIndexFilters } from "../packages/picker/src/index-filters.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const category = "documents-and-files";
const stated = (value) => ({ value, origin: "stated" });

function entry(id, changes = {}) {
  return {
    id,
    name: "PDF reader",
    kind: stated("skill"),
    tasks: stated([{ verb: "read", object: "a PDF" }]),
    sources: stated(["Catalog"]),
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

function clearValues(view) {
  const forms = elements(view.body, "form");
  assert.equal(forms.length, 1);
  const buttons = elements(forms, "button");
  assert.equal(buttons.length, 1);
  const [button] = buttons;
  assert.equal(button.attrs.type, "submit");
  assert.equal(button.attrs.disabled, undefined);
  assert.equal(button.attrs.tabindex, undefined);
  assert.equal(renderNodes(button.children), "Clear category filter");
  const values = {};
  for (const { attrs } of elements(forms, "input")) {
    assert.equal(attrs.type, "hidden");
    (values[attrs.name] ??= []).push(attrs.value);
  }
  return values;
}

test("groups only the current page by category origin and keeps original ranks for namesakes", () => {
  const index = {
    all: () => [
      entry("f", { name: "Later PDF" }),
      entry("e", { name: "PDF & notes", kind: stated("belt") }),
      entry("d", { category: stated(category) }),
      entry("c"),
      entry("b"),
      entry("a"),
    ],
  };
  const page = handleFilteredNavigation(
    index,
    { action: ["filter-index"], category: [category], offset: ["2"] },
    { limit: 3 },
  );
  assert.equal(page.ok, true);
  const { state } = page;
  assert.deepEqual(
    state.result.hits.map((hit) => hit.id),
    ["c", "d", "e"],
  );
  const before = structuredClone(state.result);
  const lookedUp = [];
  const view = filterCategoryProvenanceReviewView({
    ...state,
    session: {
      ...state.session,
      details(id) {
        lookedUp.push(id);
        return state.session.details(id);
      },
    },
  });
  assert.deepEqual(lookedUp, ["c", "d", "e"]);
  assert.deepEqual(state.result, before);
  assert.deepEqual(accessibilityProblems(view), []);
  assert.deepEqual(
    accessibilityProblems({
      ...state.view,
      body: [...state.view.body, ...view.body],
    }),
    [],
  );
  const [section] = view.body;
  assert.equal(section.tag, "section");
  const [heading] = elements(view.body, "h2");
  assert.ok(heading.attrs.id);
  assert.equal(section.attrs["aria-labelledby"], heading.attrs.id);
  assert.equal(
    renderNodes(heading.children),
    "Category origins for documents-and-files on this page",
  );
  assert.deepEqual(
    elements(view.body, "h3").map((node) => renderNodes(node.children)),
    [
      "Category stated by the source (1)",
      "Category worked out by Tool Belts (2)",
    ],
  );
  assert.deepEqual(
    elements(view.body, "ul").map((list) =>
      elements([list], "li").map((item) => renderNodes(item.children)),
    ),
    [
      ["Result 4. PDF reader (skill)"],
      ["Result 3. PDF reader (skill)", "Result 5. PDF &amp; notes (belt)"],
    ],
  );
  assert.equal(
    view.announcement,
    "Category origins for documents-and-files on this page. 1 stated by the source, 2 worked out by Tool Belts. Clear category filter.",
  );
});

test("a shrinking last page counts the stated result at its corrected rank", () => {
  const index = {
    all: () =>
      ["a", "b", "c"].map((id) =>
        entry(id, { name: `Clock ${id}`, category: stated("other") }),
      ),
  };
  const page = handleFilteredNavigation(
    index,
    { action: ["filter-index"], category: ["other"], offset: ["4"] },
    { limit: 2 },
  );
  assert.equal(page.ok, true);
  const { state } = page;
  assert.equal(state.offset, 2);

  // Navigation can reuse the session whose original page was empty.
  const session = startLocalQuery(index, {
    filters: state.filters,
    offset: 4,
    limit: state.limit,
  });
  assert.deepEqual(session.result.hits, []);
  const result = session.page({ offset: state.offset });
  assert.deepEqual(result, state.result);
  for (const current of [state, { ...state, session, result }]) {
    const view = filterCategoryProvenanceReviewView(current);
    assert.deepEqual(
      elements(view.body, "h3").map((heading) => heading.children),
      [["Category stated by the source (1)"]],
    );
    assert.deepEqual(
      elements(view.body, "li").map((row) => row.children),
      [["Result 3. Clock c (skill)"]],
    );
    assert.equal(
      view.announcement,
      "Category origins for other on this page. 1 stated by the source, 0 worked out by Tool Belts. Clear category filter.",
    );
  }
});

test("a different page cannot supply details even if the initial result is unchanged", () => {
  const state = startFilteredNavigation(
    { all: () => [entry("a"), entry("b")] },
    { text: "reader", filters: { category } },
  );
  const { hits } = state.result;
  const [first, second] = hits;
  for (const changed of [
    [second, first],
    [first, { ...second, line: "Changed" }],
    [first, { ...second, matched: [] }],
    [first],
    [...hits, { ...second, id: "c" }],
  ]) {
    const view = filterCategoryProvenanceReviewView({
      ...state,
      session: {
        ...state.session,
        readPage: () => ({ ...state.result, hits: changed }),
        details: () => assert.fail("Looked up details on a different page"),
      },
    });
    assert.match(
      view.announcement,
      /0 stated by the source, 0 worked out by Tool Belts, 2 unavailable/,
    );
  }
});

test("explicit other and worked-out other stay distinct, and clearing the only filter returns to browse", () => {
  const index = {
    all: () => [
      entry("a", { category: stated("other"), kind: stated("tool") }),
      entry("b", { name: "Clock" }),
      entry("c"),
    ],
  };
  const state = startFilteredNavigation(index, {
    filters: { category: "other" },
  });
  const view = filterCategoryProvenanceReviewView(state);
  const html = renderNodes(view.body);
  assert.match(html, /Category origins for other on this page/);
  assert.match(
    html,
    /stated by the source \(1\).*Result 1\. PDF reader \(tool\).*worked out by Tool Belts \(1\).*Result 2\. Clock \(skill\)/,
  );
  const values = clearValues(view);
  assert.deepEqual(values, { action: ["filter-index"] });
  assert.deepEqual(readIndexFilters(values), { ok: true, filters: {} });
  const next = handleFilteredNavigation(index, values);
  assert.equal(next.kind, "browse");
  assert.equal(filterCategoryProvenanceReviewView(next.state), null);
});

test("an empty page offers to clear just category and preserves task spelling and kind", () => {
  const index = {
    all: () => [entry("a"), entry("b", { kind: stated("tool") })],
  };
  const kept = { task: "Read the PDFs", kind: "tool" };
  const state = startFilteredNavigation(index, {
    filters: { ...kept, category: "other" },
  });
  const view = filterCategoryProvenanceReviewView(state);
  assert.deepEqual(accessibilityProblems(view), []);
  assert.match(renderNodes(view.body), /No results on this page/);
  assert.equal(elements(view.body, "li").length, 0);
  assert.equal(
    view.announcement,
    "Category origins for other on this page. No results on this page. Clear category filter.",
  );
  const values = clearValues(view);
  assert.deepEqual(values, {
    action: ["filter-index"],
    task: [kept.task],
    kind: [kept.kind],
  });
  assert.deepEqual(readIndexFilters(values), { ok: true, filters: kept });
  const next = handleFilteredNavigation(index, values);
  assert.deepEqual(
    next.state.result.hits.map((hit) => hit.id),
    ["b"],
  );
  assert.equal(filterCategoryProvenanceReviewView(next.state), null);
});

test("missing, replaced or changed details are unavailable, never borrowed from another result", () => {
  const entries = [..."abcdef"].map((id) =>
    entry(id, { category: stated(category) }),
  );
  const state = startFilteredNavigation(
    { all: () => entries },
    {
      filters: { category, task: "Read PDFs", kind: "skill" },
      limit: 6,
    },
  );
  const refreshed = new Map([
    ["b", { ...entries[1], id: "replacement" }],
    ["c", { ...entries[2], category: stated("other") }],
    ["d", { ...entries[3], category: undefined }],
    [
      "e",
      { ...entries[4], tasks: stated([{ verb: "read", object: "books" }]) },
    ],
    ["f", entries[5]],
  ]);
  const view = filterCategoryProvenanceReviewView({
    ...state,
    session: { ...state.session, details: (id) => refreshed.get(id) },
  });
  assert.deepEqual(accessibilityProblems(view), []);
  assert.match(
    view.announcement,
    /1 stated by the source, 0 worked out by Tool Belts, 5 unavailable/,
  );
  const html = renderNodes(view.body);
  assert.match(html, /Result 6\. PDF reader \(skill\)/);
  assert.match(html, /Details unavailable \(5\)/);
  assert.equal(html.match(/PDF reader/g).length, 1);
  for (let rank = 1; rank <= 5; rank++)
    assert.match(html, new RegExp(`Result ${rank}\\b`));
});

test("the filter action retains search text and the review stays off the selected item view", () => {
  const index = {
    all: () => [entry("a"), entry("b", { category: stated("other") })],
  };
  const state = startFilteredNavigation(index, {
    text: "reader",
    filters: { category },
  });
  const view = filterCategoryProvenanceReviewView(state);
  assert.doesNotMatch(renderNodes(view.body), /Result 2/);
  const cleared = handleFilteredNavigation(index, clearValues(view));
  assert.equal(cleared.state.text, "reader");
  assert.equal(cleared.state.result.total, 2);
  const selected = handleFilteredNavigation(
    index,
    { action: ["select-result"], id: ["a"] },
    { previous: state },
  );
  assert.equal(selected.kind, "selected");
  assert.equal(filterCategoryProvenanceReviewView(selected.state), null);
});

test("losing a tag match only makes that result unavailable", () => {
  const state = startFilteredNavigation(
    {
      all: () =>
        ["a", "b"].map((id) =>
          entry(id, { category: stated(category), sourceTags: ["alpha"] }),
        ),
    },
    { text: "alpha", filters: { category } },
  );
  const view = filterCategoryProvenanceReviewView({
    ...state,
    session: {
      ...state.session,
      details(id) {
        const item = state.session.details(id);
        return id === "a" ? { ...item, sourceTags: ["beta"] } : item;
      },
    },
  });
  assert.match(
    view.announcement,
    /1 stated by the source, 0 worked out by Tool Belts, 1 unavailable/,
  );
  assert.deepEqual(
    elements(view.body, "li").map((row) => row.children),
    [["Result 2. PDF reader (skill)"], ["Result 1"]],
  );
});

for (const [change, fields, firstId] of [
  [
    "replaces both tags and changes the ranking",
    { sourceTags: ["gamma"] },
    "b",
  ],
  ["replaces one matched word", { sourceTags: ["alpha", "gamma"] }, "a"],
  [
    "moves a word to another field",
    { sourceTags: ["alpha"], sourceCategories: ["beta"] },
    "a",
  ],
  ["adds another match", { sourceTags: ["alpha", "beta", "gamma"] }, "a"],
]) {
  test(`a multiword result is unavailable when a refresh ${change}`, () => {
    function page(changes) {
      const items = [
        entry("a", { category: stated(category), ...changes }),
        entry("b", { category: stated(category), name: "Alpha reader" }),
      ];
      return startFilteredNavigation(
        { all: () => items },
        { text: "alpha beta gamma", filters: { category }, limit: 1 },
      );
    }
    const original = page({ sourceTags: ["alpha", "beta"] });
    const refreshed = page(fields);
    assert.equal(original.result.hits[0].id, "a");
    assert.equal(refreshed.result.total, 2);
    assert.equal(refreshed.result.hits[0].id, firstId);
    assert.equal(
      original.result.hits[0].line,
      formatLine(refreshed.session.details("a")),
    );

    const view = filterCategoryProvenanceReviewView({
      ...original,
      session: { ...original.session, details: refreshed.session.details },
    });
    assert.match(renderNodes(view.body), /Details unavailable \(1\)/);
    assert.deepEqual(
      elements(view.body, "li").map((row) => row.children),
      [["Result 1"]],
    );
    assert.match(
      view.announcement,
      /0 stated by the source, 0 worked out by Tool Belts, 1 unavailable/,
    );
  });
}

for (const field of ["name", "description"]) {
  test(`refreshed details cannot supply a result that lost its search match beyond the truncated ${field}`, () => {
    function page(word) {
      const item = checkIndexEntry(
        entry("a", {
          category: stated("other"),
          [field]: `${"A".repeat(150)} ${word}`,
        }),
      );
      return startFilteredNavigation(
        { all: () => [item] },
        { text: "alpha", filters: { category: "other" } },
      );
    }
    const original = page("alpha");
    const refreshed = page("beta");
    assert.equal(original.result.total, 1);
    assert.equal(refreshed.result.total, 0);
    assert.equal(
      original.result.hits[0].line,
      formatLine(refreshed.session.details("a")),
    );
    const current = filterCategoryProvenanceReviewView(original);
    assert.equal(
      elements(current.body, "li")[0].children[0],
      `Result 1. ${original.session.details("a").name} (skill)`,
    );

    for (const session of [
      refreshed.session,
      { ...original.session, details: refreshed.session.details },
    ]) {
      const stale = filterCategoryProvenanceReviewView({
        ...original,
        session,
      });
      assert.match(renderNodes(stale.body), /Details unavailable \(1\)/);
      assert.match(
        stale.announcement,
        /0 stated by the source, 0 worked out by Tool Belts, 1 unavailable/,
      );
      assert.deepEqual(
        elements(stale.body, "li").map((row) => row.children),
        [["Result 1"]],
      );
    }
  });
}

test("checks each full result heading even when the lookup retains the page and the summary", () => {
  const long = "A".repeat(150);
  const items = [
    entry("a", { name: `${long} alpha`, category: stated(category) }),
    entry("b", { name: "PDF  reader", category: stated(category) }),
    entry("c"),
  ];
  const state = startFilteredNavigation(
    { all: () => items },
    { filters: { category } },
  );
  const changed = new Map([
    ["a", `${long} beta`],
    ["b", "PDF reader"],
  ]);
  const view = filterCategoryProvenanceReviewView({
    ...state,
    session: {
      ...state.session,
      details(id) {
        const item = state.session.details(id);
        return changed.has(id) ? { ...item, name: changed.get(id) } : item;
      },
    },
  });
  assert.match(
    view.announcement,
    /0 stated by the source, 1 worked out by Tool Belts, 2 unavailable/,
  );
  assert.deepEqual(
    elements(view.body, "li").map((row) => row.children),
    [["Result 3. PDF reader (skill)"], ["Result 1"], ["Result 2"]],
  );
});

test("a source correction changes the group only when the page and details agree", () => {
  const original = startFilteredNavigation(
    { all: () => [entry("a")] },
    { filters: { category } },
  );
  const corrected = startFilteredNavigation(
    { all: () => [entry("a", { category: stated(category) })] },
    { filters: { category } },
  );
  const stale = filterCategoryProvenanceReviewView({
    ...original,
    session: corrected.session,
  });
  assert.match(
    stale.announcement,
    /0 stated by the source, 0 worked out by Tool Belts, 1 unavailable/,
  );
  assert.doesNotMatch(renderNodes(stale.body), /PDF reader/);
  const current = filterCategoryProvenanceReviewView(corrected);
  assert.match(
    current.announcement,
    /1 stated by the source, 0 worked out by Tool Belts/,
  );
  assert.match(renderNodes(current.body), /Result 1\. PDF reader \(skill\)/);
});
