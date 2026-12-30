import assert from "node:assert/strict";
import test from "node:test";
import { openLocalIndex } from "../packages/core/src/local-index.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { handleFilteredNavigation } from "../packages/picker/src/filtered-result-navigation.ts";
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

function buttonIds(view) {
  return findElements(view.body, (node) => node.tag === "button")
    .map((node) => node.attrs.id)
    .filter((id) => typeof id === "string");
}

function buttonText(form) {
  return findElements(form.children, (node) => node.tag === "button")
    .flatMap((button) => button.children)
    .filter((child) => typeof child === "string")
    .join("");
}

test("offers deterministic pair recovery for two equally effective pairs and submits rendered forms", async () => {
  const index = await openLocalIndex(memoryFile());
  await index.add("saved", [
    makeEntry({
      id: "skill:pdf-a",
      name: "PDF Tool A",
      kind: marked("skill"),
      category: marked("documents-and-files"),
      tasks: marked([{ verb: "convert", object: "PDFs" }]),
    }),
    makeEntry({
      id: "skill:pdf-b",
      name: "PDF Tool B",
      kind: marked("skill"),
      category: marked("documents-and-files"),
      tasks: marked([{ verb: "convert", object: "PDFs" }]),
    }),
    makeEntry({
      id: "tool:sec-a",
      name: "Security Tool A",
      kind: marked("tool"),
      category: marked("security"),
      tasks: marked([{ verb: "scan", object: "packages" }]),
    }),
    makeEntry({
      id: "tool:sec-b",
      name: "Security Tool B",
      kind: marked("tool"),
      category: marked("security"),
      tasks: marked([{ verb: "scan", object: "packages" }]),
    }),
  ]);

  const outcome = handleFilteredNavigation(index, {
    action: ["filter-index"],
    task: ["convert PDF"],
    category: ["security"],
    kind: ["belt"],
  });
  assert.equal(outcome.ok, true);
  assert.equal(outcome.state.result?.total, 0);
  assert.equal(outcome.state.result?.hidden.total, 0);
  assert.deepEqual(accessibilityProblems(outcome.view), []);

  const ids = buttonIds(outcome.view).filter((id) =>
    id.startsWith("remove-filter"),
  );
  assert.deepEqual(ids, [
    "remove-filters-category-kind",
    "remove-filters-task-kind",
  ]);

  const keepTaskForm = findFormByButtonId(
    outcome.view,
    "remove-filters-category-kind",
  );
  const keepCategoryForm = findFormByButtonId(
    outcome.view,
    "remove-filters-task-kind",
  );
  const clearAllForm = findFormByButtonId(outcome.view, "remove-all-filters");
  assert.ok(keepTaskForm);
  assert.ok(keepCategoryForm);
  assert.ok(clearAllForm);

  assert.equal(
    buttonText(keepTaskForm),
    "Remove the category and type filters, keeping task “convert PDF” (2 results)",
  );
  assert.equal(
    buttonText(keepCategoryForm),
    "Remove the task and type filters, keeping category “security” (2 results)",
  );
  assert.equal(
    outcome.view.announcement,
    "0 results; remove the category and type filters, keeping task “convert PDF” (2 results).",
  );

  // Submit the form keeping task="convert PDF".
  const taskValues = formValuesOf(keepTaskForm);
  assert.deepEqual(readIndexFilters(filterOnlyValues(taskValues)), {
    ok: true,
    filters: { task: "convert PDF" },
  });
  const recoveredByTask = handleFilteredNavigation(index, taskValues, {
    previous: outcome.state,
  });
  assert.equal(recoveredByTask.ok, true);
  assert.deepEqual(recoveredByTask.state.filters, { task: "convert PDF" });
  assert.deepEqual(
    recoveredByTask.state.result?.hits.map((hit) => hit.id).sort(),
    ["skill:pdf-a", "skill:pdf-b"],
  );
  assert.deepEqual(accessibilityProblems(recoveredByTask.view), []);

  // Submit the form keeping category="security".
  const categoryValues = formValuesOf(keepCategoryForm);
  assert.deepEqual(readIndexFilters(filterOnlyValues(categoryValues)), {
    ok: true,
    filters: { category: "security" },
  });
  const recoveredByCategory = handleFilteredNavigation(index, categoryValues, {
    previous: outcome.state,
  });
  assert.equal(recoveredByCategory.ok, true);
  assert.deepEqual(recoveredByCategory.state.filters, {
    category: "security",
  });
  assert.deepEqual(
    recoveredByCategory.state.result?.hits.map((hit) => hit.id).sort(),
    ["tool:sec-a", "tool:sec-b"],
  );
  assert.deepEqual(accessibilityProblems(recoveredByCategory.view), []);

  // Submit clear-all and verify it returns to browse view.
  const cleared = handleFilteredNavigation(index, formValuesOf(clearAllForm), {
    previous: outcome.state,
  });
  assert.equal(cleared.ok, true);
  assert.equal(cleared.kind, "browse");
  assert.equal(cleared.state.session, null);
});

test("offers only the one viable pair when other kept constraints match nothing", async () => {
  const index = await openLocalIndex(memoryFile());
  await index.add("saved", [
    makeEntry({
      id: "belt:infra",
      name: "Infra Kit",
      kind: marked("belt"),
      category: marked("infrastructure"),
      tasks: marked([{ verb: "deploy", object: "service" }]),
    }),
    makeEntry({
      id: "skill:docs",
      name: "Docs Helper",
      kind: marked("skill"),
      category: marked("documents-and-files"),
      tasks: marked([{ verb: "format", object: "markdown" }]),
    }),
  ]);

  const outcome = handleFilteredNavigation(index, {
    action: ["filter-index"],
    task: ["check links"],
    category: ["security"],
    kind: ["belt"],
  });
  assert.equal(outcome.ok, true);
  assert.equal(outcome.state.result?.total, 0);
  assert.deepEqual(accessibilityProblems(outcome.view), []);

  const ids = buttonIds(outcome.view).filter((id) =>
    id.startsWith("remove-filter"),
  );
  assert.deepEqual(ids, ["remove-filters-task-category"]);

  const keepKindForm = findFormByButtonId(
    outcome.view,
    "remove-filters-task-category",
  );
  assert.ok(keepKindForm);
  assert.ok(findFormByButtonId(outcome.view, "remove-all-filters"));

  assert.equal(
    buttonText(keepKindForm),
    "Remove the task and category filters, keeping type “belt” (1 result)",
  );
  assert.equal(
    outcome.view.announcement,
    "0 results; remove the task and category filters, keeping type “belt” (1 result).",
  );

  const values = formValuesOf(keepKindForm);
  assert.deepEqual(readIndexFilters(filterOnlyValues(values)), {
    ok: true,
    filters: { kind: "belt" },
  });
  const recovered = handleFilteredNavigation(index, values, {
    previous: outcome.state,
  });
  assert.equal(recovered.ok, true);
  assert.deepEqual(recovered.state.filters, { kind: "belt" });
  assert.deepEqual(
    recovered.state.result?.hits.map((hit) => hit.id),
    ["belt:infra"],
  );
  assert.deepEqual(accessibilityProblems(recovered.view), []);
});

test("shows no pair suggestions when no recovery exists, keeping clear-all available", async () => {
  const index = await openLocalIndex(memoryFile());
  await index.add("saved", [
    makeEntry({
      id: "skill:docs",
      name: "Docs Helper",
      kind: marked("skill"),
      category: marked("documents-and-files"),
      tasks: marked([{ verb: "format", object: "markdown" }]),
    }),
  ]);

  const outcome = handleFilteredNavigation(index, {
    action: ["filter-index"],
    task: ["check links"],
    category: ["security"],
    kind: ["belt"],
  });
  assert.equal(outcome.ok, true);
  assert.equal(outcome.state.result?.total, 0);
  assert.deepEqual(accessibilityProblems(outcome.view), []);

  const html = renderNodes(outcome.view.body);
  assert.doesNotMatch(html, /Remove the .* filter/);
  assert.equal(outcome.view.announcement, "0 results match these filters.");

  const clearAllForm = findFormByButtonId(outcome.view, "remove-all-filters");
  assert.ok(clearAllForm);
  const cleared = handleFilteredNavigation(index, formValuesOf(clearAllForm), {
    previous: outcome.state,
  });
  assert.equal(cleared.ok, true);
  assert.equal(cleared.kind, "browse");
  assert.equal(cleared.state.session, null);
});

test("avoids removal suggestions for an empty index while keeping clear-all available", async () => {
  const index = await openLocalIndex(memoryFile());

  const outcome = handleFilteredNavigation(index, {
    action: ["filter-index"],
    task: ["convert PDF"],
    category: ["security"],
    kind: ["belt"],
  });
  assert.equal(outcome.ok, true);
  assert.equal(outcome.state.result?.total, 0);
  assert.deepEqual(accessibilityProblems(outcome.view), []);

  const ids = buttonIds(outcome.view).filter((id) =>
    id.startsWith("remove-filter"),
  );
  assert.deepEqual(ids, []);
  assert.equal(outcome.view.announcement, "0 results match these filters.");

  const clearAllForm = findFormByButtonId(outcome.view, "remove-all-filters");
  assert.ok(clearAllForm);
  const cleared = handleFilteredNavigation(index, formValuesOf(clearAllForm), {
    previous: outcome.state,
  });
  assert.equal(cleared.ok, true);
  assert.equal(cleared.kind, "browse");
});

test("prefers single-filter suggestions over pair recovery when removing one filter restores matches", async () => {
  const index = await openLocalIndex(memoryFile());
  await index.add("saved", [
    makeEntry({
      id: "skill:pdf",
      name: "PDF Converter",
      kind: marked("skill"),
      category: marked("documents-and-files"),
      tasks: marked([{ verb: "convert", object: "PDFs" }]),
    }),
    makeEntry({
      id: "tool:sec",
      name: "Security Scanner",
      kind: marked("tool"),
      category: marked("security"),
      tasks: marked([{ verb: "scan", object: "packages" }]),
    }),
  ]);

  const outcome = handleFilteredNavigation(index, {
    action: ["filter-index"],
    task: ["convert PDF"],
    category: ["documents-and-files"],
    kind: ["belt"],
  });
  assert.equal(outcome.ok, true);
  assert.equal(outcome.state.result?.total, 0);
  assert.deepEqual(accessibilityProblems(outcome.view), []);

  const ids = buttonIds(outcome.view).filter((id) =>
    id.startsWith("remove-filter"),
  );
  assert.deepEqual(ids, ["remove-filter-kind"]);
  assert.equal(
    outcome.view.announcement,
    "0 results; remove the type filter (1 result).",
  );

  const singleForm = findFormByButtonId(outcome.view, "remove-filter-kind");
  assert.ok(singleForm);
  const recovered = handleFilteredNavigation(index, formValuesOf(singleForm), {
    previous: outcome.state,
  });
  assert.equal(recovered.ok, true);
  assert.deepEqual(recovered.state.filters, {
    task: "convert PDF",
    category: "documents-and-files",
  });
  assert.deepEqual(
    recovered.state.result?.hits.map((hit) => hit.id),
    ["skill:pdf"],
  );
});

test("escapes hostile retained task values in rendered pair-recovery pages", async () => {
  const index = await openLocalIndex(memoryFile());
  const hostileTask = "check <script>alert(1)</script>";
  await index.add("saved", [
    makeEntry({
      id: "skill:hostile-task",
      name: "Hostile Task Entry",
      kind: marked("skill"),
      category: marked("documents-and-files"),
      tasks: marked([{ verb: "check", object: "<script>alert(1)</script>" }]),
    }),
  ]);

  const outcome = handleFilteredNavigation(index, {
    action: ["filter-index"],
    task: [hostileTask],
    category: ["security"],
    kind: ["belt"],
  });
  assert.equal(outcome.ok, true);
  const html = renderPage(outcome.view);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/);
});
