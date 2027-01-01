import assert from "node:assert/strict";
import test from "node:test";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  applyIndexFilters,
  indexFilterView,
  readIndexFilters,
} from "../packages/picker/src/index-filters.ts";
import { checkKeyboardReadingOrder } from "../packages/picker/src/picker-keyboard-reading-order.ts";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";

function makeEntry({
  id,
  name = id,
  kind = "tool",
  kindOrigin = "stated",
  category = "documents-and-files",
  categoryOrigin = "stated",
  tasks,
}) {
  return {
    id,
    name,
    kind: { value: kind, origin: kindOrigin },
    ...(category !== undefined
      ? { category: { value: category, origin: categoryOrigin } }
      : {}),
    ...(tasks !== undefined ? { tasks } : {}),
    sources: { value: ["synthetic"], origin: "stated" },
    private: false,
    mayBeSaved: true,
  };
}

function collectForms(nodes, out = []) {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    if (node.tag === "form") out.push(node);
    collectForms(node.children, out);
  }
  return out;
}

function formValues(form) {
  const values = {};
  for (const node of form.children) {
    if (node.tag === "input") {
      assert.equal(node.attrs.type, "hidden");
      values[node.attrs.name] = [
        ...(values[node.attrs.name] ?? []),
        node.attrs.value,
      ];
    } else if (node.tag === "label") {
      const select = node.children.find((child) => child.tag === "select");
      assert.ok(select);
      const options = select.children.filter((child) => child.tag === "option");
      const selected = options.find((option) => option.attrs.selected);
      const chosen = selected ?? options[0];
      assert.ok(chosen);
      values[select.attrs.name] = [
        ...(values[select.attrs.name] ?? []),
        chosen.attrs.value,
      ];
    }
  }
  return values;
}

function checkAccessibilityAndOrder(view) {
  assert.deepEqual(accessibilityProblems(view), []);
  const { keyboardOrder, matchesDocumentOrder } =
    checkKeyboardReadingOrder(view);
  assert.ok(matchesDocumentOrder);
  assert.deepEqual(
    keyboardOrder.slice(0, 4).map(({ tag, label }) => [tag, label]),
    [
      ["select", "Task"],
      ["select", "Category"],
      ["select", "Type"],
      ["button", "Show results"],
    ],
  );
  return keyboardOrder.map(({ label }) => label);
}

test("initially empty index shows its own state without filter-removal promises", () => {
  const noFilterView = indexFilterView([], {});
  const noFilterLabels = checkAccessibilityAndOrder(noFilterView);
  const noFilterHtml = renderNodes(noFilterView.body);
  const noFilterPage = renderPage(noFilterView);

  assert.equal(
    noFilterView.announcement,
    "0 results; there are no indexed items to browse",
  );
  assert.match(
    noFilterPage,
    /<div id="announcement" aria-live="polite" aria-atomic="true">0 results; there are no indexed items to browse<\/div>/,
  );
  assert.match(noFilterHtml, /<h2>Empty index<\/h2>/);
  assert.match(noFilterHtml, /There are no indexed items to browse\./);
  assert.doesNotMatch(noFilterHtml, /No results match these filters\./);
  assert.doesNotMatch(noFilterHtml, /Remove all filters/);
  assert.doesNotMatch(noFilterHtml, /Remove the /);
  assert.doesNotMatch(noFilterHtml, /Clear category filter/);
  assert.doesNotMatch(noFilterHtml, /Browse by category/);
  assert.equal(collectForms(noFilterView.body).length, 1);
  assert.deepEqual(noFilterLabels, [
    "Task",
    "Category",
    "Type",
    "Show results",
  ]);
  assert.deepEqual(readIndexFilters(formValues(noFilterView.body[0])), {
    ok: true,
    filters: {},
  });

  const activeFilters = {
    task: "sort PDFs",
    category: "documents-and-files",
    kind: "tool",
  };
  const filteredEmptyView = indexFilterView([], activeFilters);
  const filteredEmptyLabels = checkAccessibilityAndOrder(filteredEmptyView);
  const filteredEmptyHtml = renderNodes(filteredEmptyView.body);

  assert.equal(
    filteredEmptyView.announcement,
    "0 results; there are no indexed items to browse",
  );
  assert.match(filteredEmptyHtml, /<h2>Empty index<\/h2>/);
  assert.match(
    filteredEmptyHtml,
    /There are no indexed items to browse\. Removing filters will not show results until items are indexed\./,
  );
  assert.doesNotMatch(filteredEmptyHtml, /No results match these filters\./);
  assert.doesNotMatch(filteredEmptyHtml, /Remove all filters/);
  assert.doesNotMatch(filteredEmptyHtml, /Remove the /);
  assert.doesNotMatch(filteredEmptyHtml, /Clear category filter/);
  assert.match(
    filteredEmptyHtml,
    /<option value="sort PDFs" selected>sort PDFs \(no longer available\)<\/option>/,
  );
  assert.equal(collectForms(filteredEmptyView.body).length, 1);
  assert.deepEqual(filteredEmptyLabels, [
    "Task",
    "Category",
    "Type",
    "Show results",
  ]);
  assert.deepEqual(readIndexFilters(formValues(filteredEmptyView.body[0])), {
    ok: true,
    filters: activeFilters,
  });

  const categoryOnlyEmptyView = indexFilterView([], { category: "other" });
  checkAccessibilityAndOrder(categoryOnlyEmptyView);
  const categoryOnlyHtml = renderNodes(categoryOnlyEmptyView.body);
  assert.equal(
    categoryOnlyEmptyView.announcement,
    "0 results; there are no indexed items to browse",
  );
  assert.doesNotMatch(categoryOnlyHtml, /Clear category filter/);
  assert.doesNotMatch(categoryOnlyHtml, /Remove all filters/);
  assert.equal(collectForms(categoryOnlyEmptyView.body).length, 1);
});

test("removing the final entry with active filters transitions to empty-index state and repopulating restores guidance and origins", () => {
  const onlyEntry = makeEntry({
    id: "single-tool",
    name: "Single Tool",
    kind: "tool",
    category: "documents-and-files",
    tasks: {
      value: [{ verb: "sort", object: "notes" }],
      origin: "stated",
    },
  });
  const activeFilters = {
    task: "sort notes",
    category: "documents-and-files",
    kind: "tool",
  };

  // Step 1: Single matching entry.
  const populatedView = indexFilterView([onlyEntry], activeFilters);
  checkAccessibilityAndOrder(populatedView);
  assert.equal(applyIndexFilters([onlyEntry], activeFilters).length, 1);
  assert.equal(populatedView.announcement, "1 result");
  const populatedHtml = renderNodes(populatedView.body);
  assert.match(populatedHtml, /Single Tool/);
  assert.match(populatedHtml, /sort notes \(stated by the source\)/);
  assert.doesNotMatch(populatedHtml, /Empty index/);

  // Step 2: Final entry removed while filters are still active.
  const emptiedView = indexFilterView([], activeFilters);
  const emptiedLabels = checkAccessibilityAndOrder(emptiedView);
  const emptiedHtml = renderNodes(emptiedView.body);
  assert.equal(
    emptiedView.announcement,
    "0 results; there are no indexed items to browse",
  );
  assert.match(emptiedHtml, /<h2>Empty index<\/h2>/);
  assert.match(
    emptiedHtml,
    /There are no indexed items to browse\. Removing filters will not show results until items are indexed\./,
  );
  assert.doesNotMatch(emptiedHtml, /No results match these filters\./);
  assert.doesNotMatch(emptiedHtml, /Remove all filters/);
  assert.doesNotMatch(emptiedHtml, /Remove the /);
  assert.doesNotMatch(emptiedHtml, /Clear category filter/);
  assert.match(
    emptiedHtml,
    /<option value="sort notes" selected>sort notes \(no longer available\)<\/option>/,
  );
  assert.deepEqual(emptiedLabels, ["Task", "Category", "Type", "Show results"]);
  assert.deepEqual(readIndexFilters(formValues(emptiedView.body[0])), {
    ok: true,
    filters: activeFilters,
  });

  // Step 3: Repopulate with stated and inferred (worked-out) tasks.
  const repopulatedEntries = [
    makeEntry({
      id: "stated-tool",
      name: "Stated Tool",
      kind: "tool",
      category: "documents-and-files",
      tasks: {
        value: [{ verb: "sort", object: "notes" }],
        origin: "stated",
      },
    }),
    makeEntry({
      id: "inferred-skill",
      name: "Inferred Skill",
      kind: "skill",
      kindOrigin: "worked-out",
      category: "documents-and-files",
      categoryOrigin: "worked-out",
      tasks: {
        value: [{ verb: "sort", object: "notes" }],
        origin: "worked-out",
      },
    }),
  ];

  // Active filter matches only the stated tool (kind: "tool").
  const matchedAfterRepopulate = indexFilterView(
    repopulatedEntries,
    activeFilters,
  );
  checkAccessibilityAndOrder(matchedAfterRepopulate);
  assert.equal(matchedAfterRepopulate.announcement, "1 result");
  const matchedHtml = renderNodes(matchedAfterRepopulate.body);
  assert.match(matchedHtml, /Stated Tool/);
  assert.match(matchedHtml, /sort notes \(stated by the source\)/);
  assert.doesNotMatch(matchedHtml, /no longer available/);
  assert.doesNotMatch(matchedHtml, /Empty index/);

  // Clearing the type filter reveals both stated and inferred entries.
  const bothEntriesView = indexFilterView(repopulatedEntries, {
    task: "sort notes",
    category: "documents-and-files",
  });
  checkAccessibilityAndOrder(bothEntriesView);
  assert.equal(bothEntriesView.announcement, "2 results");
  const bothHtml = renderNodes(bothEntriesView.body);
  assert.match(bothHtml, /Stated Tool/);
  assert.match(bothHtml, /sort notes \(stated by the source\)/);
  assert.match(bothHtml, /Inferred Skill/);
  assert.match(bothHtml, /sort notes \(worked out by Tool Belts\)/);
  assert.match(bothHtml, /documents-and-files \(2\)/);

  // When entries exist again but filters hide them, ordinary recovery suggestions remain.
  const hiddenWithSuggestionView = indexFilterView(repopulatedEntries, {
    task: "sort notes",
    category: "security",
  });
  checkAccessibilityAndOrder(hiddenWithSuggestionView);
  const hiddenSuggestionHtml = renderNodes(hiddenWithSuggestionView.body);
  assert.equal(
    hiddenWithSuggestionView.announcement,
    "0 results; remove the category filter (2 results)",
  );
  assert.match(hiddenSuggestionHtml, /No results match these filters\./);
  assert.match(
    hiddenSuggestionHtml,
    /Remove the category filter \(2 results\)/,
  );
  assert.doesNotMatch(hiddenSuggestionHtml, /Empty index/);

  const hiddenNoSingleRemovalView = indexFilterView(repopulatedEntries, {
    task: "sort notes",
    category: "security",
    kind: "belt",
  });
  checkAccessibilityAndOrder(hiddenNoSingleRemovalView);
  const hiddenNoSingleHtml = renderNodes(hiddenNoSingleRemovalView.body);
  assert.equal(hiddenNoSingleRemovalView.announcement, "0 results");
  assert.match(hiddenNoSingleHtml, /No results match these filters\./);
  assert.match(hiddenNoSingleHtml, /Remove all filters/);
  assert.doesNotMatch(hiddenNoSingleHtml, /Empty index/);
});
