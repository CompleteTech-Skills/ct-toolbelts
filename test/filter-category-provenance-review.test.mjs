import assert from "node:assert/strict";
import test from "node:test";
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
    session: { details: (id) => refreshed.get(id) },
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
