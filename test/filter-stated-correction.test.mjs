import assert from "node:assert/strict";
import test from "node:test";
import { openLocalIndex } from "../packages/core/src/local-index.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  handleFilteredNavigation,
  startFilteredNavigation,
} from "../packages/picker/src/filtered-result-navigation.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const marked = (value, origin = "stated") => ({ value, origin });

function memoryFile(initial = "") {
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

function belt(category) {
  return {
    id: "belt:workbook-converter",
    name: "Workbook Converter",
    kind: marked("belt"),
    description: "Review security vulnerabilities.",
    ...(category === undefined ? {} : { category }),
    tasks: marked([{ verb: "convert", object: "workbook files" }]),
    sources: marked(["https://example.test/workbook-converter"]),
    private: false,
    mayBeSaved: true,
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

function formValues(form) {
  const values = {};
  for (const input of findElements(
    form.children,
    (node) => node.tag === "input",
  )) {
    const name = input.attrs.name;
    const value = input.attrs.value;
    if (typeof name === "string" && typeof value === "string") {
      values[name] = [...(values[name] ?? []), value];
    }
  }
  return values;
}

function buttonForm(view, id) {
  return findElements(view.body, (node) => node.tag === "form").find(
    (form) =>
      findElements(
        form.children,
        (node) => node.tag === "button" && node.attrs.id === id,
      ).length > 0,
  );
}

function categoryCount(view, category) {
  const button = findElements(
    view.body,
    (node) =>
      node.tag === "button" && node.attrs.id === `browse-category-${category}`,
  )[0];
  if (!button) return 0;
  const match = button.children.join("").match(/\((\d+)\)$/);
  assert.ok(match, `category button has a count: ${category}`);
  return Number(match[1]);
}

test("a stated category correction rerenders the active filter and keeps rendered navigation coherent", async () => {
  const index = await openLocalIndex(memoryFile());
  await index.add("saved", [
    belt(),
    {
      id: "belt:security-checker",
      name: "Security Checker",
      kind: marked("belt"),
      category: marked("security"),
      description:
        "Convert workbook files while checking security vulnerabilities.",
      tasks: marked([{ verb: "convert", object: "workbook files" }]),
      sources: marked(["https://example.test/security-checker"]),
      private: false,
      mayBeSaved: true,
    },
  ]);

  const browse = startFilteredNavigation(index);
  assert.equal(categoryCount(browse.view, "security"), 2);
  assert.equal(categoryCount(browse.view, "documents-and-files"), 0);
  assert.deepEqual(accessibilityProblems(browse.view), []);

  const firstFiltered = handleFilteredNavigation(
    index,
    {
      action: ["filter-index"],
      text: ["convert workbook"],
      category: ["security"],
    },
    { previous: browse },
  );
  assert.equal(firstFiltered.ok, true);
  assert.equal(firstFiltered.state.result?.total, 2);
  assert.equal(firstFiltered.state.result?.hidden.total, 0);
  assert.match(
    renderNodes(firstFiltered.view.body),
    /security \(worked out by Tool Belts\)/,
  );
  assert.match(
    renderNodes(firstFiltered.view.body),
    /security \(stated by the source\)/,
  );
  assert.deepEqual(accessibilityProblems(firstFiltered.view), []);

  await index.replaceScope("saved", [
    belt(marked("documents-and-files")),
    {
      id: "belt:security-checker",
      name: "Security Checker",
      kind: marked("belt"),
      category: marked("security"),
      description:
        "Convert workbook files while checking security vulnerabilities.",
      tasks: marked([{ verb: "convert", object: "workbook files" }]),
      sources: marked(["https://example.test/security-checker"]),
      private: false,
      mayBeSaved: true,
    },
  ]);

  const corrected = handleFilteredNavigation(
    index,
    {
      action: ["filter-index"],
      text: ["convert workbook"],
      category: ["security"],
    },
    { previous: firstFiltered.state },
  );
  assert.equal(corrected.ok, true);
  assert.equal(corrected.state.text, "convert workbook");
  assert.equal(corrected.state.result?.total, 1);
  assert.equal(corrected.state.result?.hidden.total, 1);
  assert.equal(categoryCount(corrected.view, "security"), 1);
  assert.equal(categoryCount(corrected.view, "documents-and-files"), 1);
  const correctedHtml = renderNodes(corrected.view.body);
  assert.match(correctedHtml, /Hidden matches/);
  assert.match(correctedHtml, /1 text match is hidden by the category filter/i);
  assert.match(correctedHtml, /Workbook Converter/);
  assert.match(correctedHtml, /documents-and-files.*hidden by category/);
  assert.match(correctedHtml, /security \(stated by the source\)/);
  assert.match(correctedHtml, /Clear the category filter/);
  assert.match(correctedHtml, /Security Checker/);
  assert.deepEqual(accessibilityProblems(corrected.view), []);

  const clearCategory = buttonForm(corrected.view, "clear-hidden-category");
  assert.ok(clearCategory);
  const clearValues = formValues(clearCategory);
  assert.deepEqual(clearValues.text, ["convert workbook"]);
  assert.equal(clearValues.category, undefined);
  const noCategory = handleFilteredNavigation(index, clearValues, {
    previous: corrected.state,
  });
  assert.equal(noCategory.ok, true);
  assert.equal(noCategory.state.text, "convert workbook");
  assert.equal(noCategory.state.result?.total, 2);
  assert.deepEqual(accessibilityProblems(noCategory.view), []);

  const browseCorrectedForm = buttonForm(
    noCategory.view,
    "browse-category-documents-and-files",
  );
  assert.ok(browseCorrectedForm);
  const browseValues = formValues(browseCorrectedForm);
  assert.deepEqual(browseValues.text, ["convert workbook"]);
  assert.deepEqual(browseValues.category, ["documents-and-files"]);
  const correctedCategory = handleFilteredNavigation(index, browseValues, {
    previous: noCategory.state,
  });
  assert.equal(correctedCategory.ok, true);
  assert.equal(correctedCategory.state.text, "convert workbook");
  assert.equal(correctedCategory.state.result?.total, 1);
  const categoryHtml = renderNodes(correctedCategory.view.body);
  assert.match(categoryHtml, /Workbook Converter/);
  assert.match(categoryHtml, /documents-and-files \(stated by the source\)/);
  assert.deepEqual(accessibilityProblems(correctedCategory.view), []);

  const selectForm = buttonForm(correctedCategory.view, "select-result-0");
  assert.ok(selectForm);
  const selected = handleFilteredNavigation(index, formValues(selectForm), {
    previous: correctedCategory.state,
  });
  assert.equal(selected.ok, true);
  assert.equal(selected.kind, "selected");
  assert.equal(selected.selectedEntry?.id, "belt:workbook-converter");
  assert.equal(selected.selectedEntry?.category?.value, "documents-and-files");
  assert.equal(selected.selectedEntry?.category?.origin, "stated");
  assert.deepEqual(accessibilityProblems(selected.view), []);
});
