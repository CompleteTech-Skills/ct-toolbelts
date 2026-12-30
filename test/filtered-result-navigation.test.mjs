import assert from "node:assert/strict";
import test from "node:test";
import { openLocalIndex } from "../packages/core/src/local-index.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  handleFilteredNavigation,
  startFilteredNavigation,
} from "../packages/picker/src/filtered-result-navigation.ts";
import { readIndexFilters } from "../packages/picker/src/index-filters.ts";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";

const marked = (value, origin = "stated") => ({ value, origin });

function memoryFile(initial) {
  let text = initial;
  return {
    async read() {
      return text;
    },
    async replace(next) {
      text = next;
    },
  };
}

function makeEntry(overrides) {
  return {
    id: overrides.id,
    name: overrides.name,
    kind: overrides.kind ?? marked("skill"),
    sources: overrides.sources ?? marked(["https://example.test"]),
    private: overrides.private ?? false,
    mayBeSaved: overrides.mayBeSaved ?? true,
    ...(overrides.description === undefined
      ? {}
      : { description: overrides.description }),
    ...(overrides.category === undefined
      ? {}
      : { category: overrides.category }),
    ...(overrides.tasks === undefined ? {} : { tasks: overrides.tasks }),
    ...(overrides.useCases === undefined
      ? {}
      : { useCases: overrides.useCases }),
    ...(overrides.sourceTags === undefined
      ? {}
      : { sourceTags: overrides.sourceTags }),
  };
}

function findElements(nodes, predicate, found = []) {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    if (predicate(node)) found.push(node);
    findElements(node.children, predicate, found);
  }
  return found;
}

function formValuesOf(form) {
  const values = {};
  for (const input of findElements(
    form.children,
    (node) => node.tag === "input" && node.attrs.type === "hidden",
  )) {
    const name = input.attrs.name;
    const value = input.attrs.value;
    if (typeof name === "string" && typeof value === "string") {
      values[name] = [...(values[name] ?? []), value];
    }
  }
  return values;
}

function filterOnlyValues(values) {
  const copy = {};
  for (const [key, value] of Object.entries(values)) {
    if (key === "text" || key === "offset") continue;
    copy[key] = value;
  }
  return copy;
}

function findFormByButtonId(view, buttonId) {
  const forms = findElements(view.body, (node) => node.tag === "form");
  return forms.find(
    (form) =>
      findElements(
        form.children,
        (node) => node.tag === "button" && node.attrs.id === buttonId,
      ).length > 0,
  );
}

test("empty browsing shows categories including worked-out entries and has no accessibility problems", async () => {
  const index = await openLocalIndex(memoryFile());
  await index.add("saved", [
    makeEntry({
      id: "belt:pdf-kit",
      name: "PDF Toolkit",
      kind: marked("belt"),
      description: "Convert PDF files and extract text.",
      sourceTags: ["pdf", "documents"],
    }),
    makeEntry({
      id: "tool:security-scan",
      name: "Security Scanner",
      kind: marked("tool"),
      category: marked("security", "stated"),
      description: "Scan packages for vulnerabilities.",
    }),
  ]);

  const initial = startFilteredNavigation(index);
  assert.equal(initial.session, null);
  assert.deepEqual(accessibilityProblems(initial.view), []);
  assert.match(initial.view.announcement ?? "", /browse by category/i);

  const html = renderNodes(initial.view.body);
  assert.match(html, /Browse by category/);
  assert.match(html, /documents-and-files \(1\)/);
  assert.match(html, /security \(1\)/);

  // Stored records remain unmodified (worked-out category is not persisted).
  assert.equal(index.get("belt:pdf-kit")?.category, undefined);

  // Submit the category browse form without text through readIndexFilters.
  const categoryForm = findFormByButtonId(
    initial.view,
    "browse-category-documents-and-files",
  );
  assert.ok(categoryForm);
  const values = formValuesOf(categoryForm);
  const parsed = readIndexFilters(filterOnlyValues(values));
  assert.deepEqual(parsed, {
    ok: true,
    filters: { category: "documents-and-files" },
  });

  const browsed = handleFilteredNavigation(index, values, {
    previous: initial,
  });
  assert.equal(browsed.ok, true);
  assert.equal(browsed.kind, "results");
  assert.equal(browsed.state.text, "");
  assert.deepEqual(browsed.state.filters, {
    category: "documents-and-files",
  });
  assert.equal(browsed.state.offset, 0);
  assert.deepEqual(accessibilityProblems(browsed.view), []);
  const browsedHtml = renderNodes(browsed.view.body);
  assert.match(browsedHtml, /PDF Toolkit/);
  assert.match(browsedHtml, /documents-and-files \(worked out by Tool Belts\)/);
  assert.match(browsed.view.announcement ?? "", /1 of 1 result, page 1\./i);
});

test("explains when an inferred category hides a correct belt and recovers without erasing unrelated choices", async () => {
  const index = await openLocalIndex(memoryFile());
  await index.add("saved", [
    makeEntry({
      id: "belt:pdf-kit",
      name: "PDF Toolkit",
      kind: marked("belt"),
      description: "Convert PDF files and extract text.",
      sourceTags: ["pdf", "documents"],
    }),
    makeEntry({
      id: "tool:security-scan",
      name: "Security Scanner",
      kind: marked("tool"),
      category: marked("security", "stated"),
      description: "Scan packages for vulnerabilities.",
    }),
  ]);

  // User searches for PDF convert with category=security and unrelated kind=belt.
  const submitted = {
    action: ["filter-index"],
    text: ["PDF convert"],
    category: ["security"],
    kind: ["belt"],
  };
  assert.equal(readIndexFilters(filterOnlyValues(submitted)).ok, true);

  const hiddenOutcome = handleFilteredNavigation(index, submitted);
  assert.equal(hiddenOutcome.ok, true);
  assert.equal(hiddenOutcome.kind, "results");
  assert.equal(hiddenOutcome.state.result?.total, 0);
  assert.equal(hiddenOutcome.state.result?.hidden.total, 1);
  assert.deepEqual(accessibilityProblems(hiddenOutcome.view), []);

  const hiddenHtml = renderNodes(hiddenOutcome.view.body);
  assert.match(hiddenHtml, /Hidden matches/);
  assert.match(hiddenHtml, /1 text match is hidden by the category filter/i);
  assert.match(hiddenHtml, /PDF Toolkit/);
  assert.match(hiddenHtml, /documents-and-files \(worked out\)/);
  assert.match(
    hiddenOutcome.view.announcement ?? "",
    /0 results; 1 text match is hidden by the category filter/i,
  );

  // Follow the keyboard-accessible button that clears only the obscuring category filter.
  const clearForm = findFormByButtonId(
    hiddenOutcome.view,
    "clear-hidden-category",
  );
  assert.ok(clearForm);
  const clearValues = formValuesOf(clearForm);
  assert.deepEqual(readIndexFilters(filterOnlyValues(clearValues)), {
    ok: true,
    filters: { kind: "belt" },
  });
  assert.deepEqual(clearValues.text, ["PDF convert"]);
  assert.equal(clearValues.category, undefined);
  assert.deepEqual(clearValues.kind, ["belt"]);

  const recovered = handleFilteredNavigation(index, clearValues, {
    previous: hiddenOutcome.state,
  });
  assert.equal(recovered.ok, true);
  assert.equal(recovered.state.text, "PDF convert");
  assert.deepEqual(recovered.state.filters, { kind: "belt" });
  assert.equal(recovered.state.offset, 0);
  assert.equal(recovered.state.result?.total, 1);
  assert.equal(recovered.state.result?.hidden.total, 0);
  assert.deepEqual(accessibilityProblems(recovered.view), []);

  const recoveredHtml = renderNodes(recovered.view.body);
  assert.match(recoveredHtml, /PDF Toolkit/);
  assert.match(
    recoveredHtml,
    /documents-and-files \(worked out by Tool Belts\)/,
  );
  assert.match(recovered.view.announcement ?? "", /1 of 1 result, page 1\./i);

  // Follow the selection from the rendered results.
  const selectForm = findFormByButtonId(recovered.view, "select-result-0");
  assert.ok(selectForm);
  const selected = handleFilteredNavigation(index, formValuesOf(selectForm), {
    previous: recovered.state,
  });
  assert.equal(selected.ok, true);
  assert.equal(selected.kind, "selected");
  assert.equal(selected.selectedEntry?.id, "belt:pdf-kit");
  assert.equal(selected.selectedEntry?.category?.origin, "worked-out");
  assert.deepEqual(accessibilityProblems(selected.view), []);
  assert.match(selected.view.announcement ?? "", /Selected PDF Toolkit\./);
});

test("preserves active text across filter changes, resets paging on change, and supports empty browsing recovery", async () => {
  const index = await openLocalIndex(memoryFile());
  await index.add("saved", [
    makeEntry({
      id: "item:1",
      name: "PDF Helper One",
      kind: marked("skill"),
      description: "Convert PDF files into text.",
    }),
    makeEntry({
      id: "item:2",
      name: "PDF Helper Two",
      kind: marked("skill"),
      description: "Convert PDF files into markdown.",
    }),
    makeEntry({
      id: "item:3",
      name: "PDF Helper Three",
      kind: marked("tool"),
      description: "Convert PDF files into HTML.",
    }),
  ]);

  const page1 = handleFilteredNavigation(
    index,
    { action: ["filter-index"], text: ["PDF"] },
    { limit: 2 },
  );
  assert.equal(page1.ok, true);
  assert.equal(page1.state.offset, 0);
  assert.equal(page1.state.result?.hits.length, 2);
  assert.equal(page1.state.result?.nextOffset, 2);

  // Advance to page 2.
  const nextForm = findFormByButtonId(page1.view, "page-next");
  assert.ok(nextForm);
  const page2 = handleFilteredNavigation(index, formValuesOf(nextForm), {
    previous: page1.state,
  });
  assert.equal(page2.ok, true);
  assert.equal(page2.state.offset, 2);
  assert.equal(page2.state.result?.hits.length, 1);
  assert.equal(page2.state.text, "PDF");
  assert.match(page2.view.announcement ?? "", /page 2\./i);

  // Change type filter while keeping text: offset resets to 0.
  const narrowed = handleFilteredNavigation(
    index,
    { action: ["filter-index"], text: ["PDF"], kind: ["tool"] },
    { previous: page2.state },
  );
  assert.equal(narrowed.ok, true);
  assert.equal(narrowed.state.text, "PDF");
  assert.deepEqual(narrowed.state.filters, { kind: "tool" });
  assert.equal(narrowed.state.offset, 0);
  assert.equal(narrowed.state.result?.total, 1);
  assert.equal(narrowed.state.result?.hits[0].id, "item:3");

  // Empty browsing (no text, unmatched category filter) suggests removing the filter.
  const emptyBrowse = handleFilteredNavigation(index, {
    action: ["filter-index"],
    category: ["security"],
  });
  assert.equal(emptyBrowse.ok, true);
  assert.equal(emptyBrowse.state.result?.total, 0);
  assert.equal(emptyBrowse.state.result?.hidden.total, 0);
  assert.deepEqual(accessibilityProblems(emptyBrowse.view), []);
  assert.match(
    renderNodes(emptyBrowse.view.body),
    /Remove the category filter \(3 results\)/,
  );
  assert.match(
    emptyBrowse.view.announcement ?? "",
    /0 results; remove the category filter \(3 results\)/i,
  );

  // Removing the empty browse filter returns to the browse view cleanly.
  const removeForm = findFormByButtonId(
    emptyBrowse.view,
    "remove-filter-category",
  );
  assert.ok(removeForm);
  const backToBrowse = handleFilteredNavigation(
    index,
    formValuesOf(removeForm),
    { previous: emptyBrowse.state },
  );
  assert.equal(backToBrowse.ok, true);
  assert.equal(backToBrowse.kind, "browse");
  assert.equal(backToBrowse.state.session, null);
  assert.deepEqual(accessibilityProblems(backToBrowse.view), []);
});

test("refuses invalid actions, unknown parameters, bad offsets, and unshown selection ids", async () => {
  const index = await openLocalIndex(memoryFile());
  await index.add("saved", [
    makeEntry({
      id: "item:visible",
      name: "PDF Visible",
      kind: marked("skill"),
    }),
    makeEntry({
      id: "item:other",
      name: "Security Tool",
      kind: marked("tool"),
      category: marked("security", "stated"),
    }),
  ]);

  const active = startFilteredNavigation(index, { text: "PDF" });
  assert.equal(
    handleFilteredNavigation(index, { action: ["delete-all"] }).ok,
    false,
  );
  assert.equal(
    handleFilteredNavigation(index, {
      action: ["filter-index"],
      unexpected: ["x"],
    }).ok,
    false,
  );
  assert.equal(
    handleFilteredNavigation(index, {
      action: ["filter-index"],
      text: ["PDF"],
      offset: ["-1"],
    }).ok,
    false,
  );
  assert.equal(
    handleFilteredNavigation(
      index,
      { action: ["select-result"], id: ["item:other"] },
      { previous: active },
    ).ok,
    false,
  );
});

test("escapes hostile entry text in rendered pages", async () => {
  const index = await openLocalIndex(memoryFile());
  await index.add("saved", [
    makeEntry({
      id: "item:hostile",
      name: '<script>alert("xss")</script>',
      description: '<img src=x onerror="bad">',
      kind: marked("skill"),
    }),
  ]);

  const state = startFilteredNavigation(index, { text: "alert" });
  const html = renderPage(state.view);
  assert.match(html, /&lt;script&gt;alert\(&quot;xss&quot;\)&lt;\/script&gt;/);
  assert.match(html, /&lt;img src=x onerror=&quot;bad&quot;&gt;/);
  assert.doesNotMatch(html, /<script>alert/);
  assert.doesNotMatch(html, /<img\b/i);
});
