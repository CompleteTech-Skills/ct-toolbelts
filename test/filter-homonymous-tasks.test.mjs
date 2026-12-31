import assert from "node:assert/strict";
import test from "node:test";
import { openLocalIndex } from "../packages/core/src/local-index.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { handleFilteredNavigation } from "../packages/picker/src/filtered-result-navigation.ts";
import {
  applyIndexFilters,
  indexFilterView,
  readIndexFilters,
  suggestRemoval,
} from "../packages/picker/src/index-filters.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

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
    ...(overrides.category === undefined
      ? {}
      : { category: overrides.category }),
    ...(overrides.tasks === undefined ? {} : { tasks: overrides.tasks }),
  };
}

// Synthetic entries covering:
// - same verb, different objects: "check links" vs "check secrets", "rotate secrets" vs "rotate keys"
// - same object, different verbs: "check secrets" vs "rotate secrets"
// - same task with different capitalization: "check links" vs "check Links"
// - stated and worked-out tasks, categories, and entry kinds across skill, tool, and belt
function homonymousEntries() {
  return [
    makeEntry({
      id: "skill:check-links-lower",
      name: "Link Checker Lower",
      kind: marked("skill", "stated"),
      category: marked("documents-and-files", "stated"),
      tasks: marked([{ verb: "check", object: "links" }], "stated"),
    }),
    makeEntry({
      id: "skill:check-links-title",
      name: "Link Checker Title",
      kind: marked("skill", "stated"),
      category: marked("other", "worked-out"),
      tasks: marked([{ verb: "check", object: "Links" }], "stated"),
    }),
    makeEntry({
      id: "tool:check-secrets",
      name: "Secret Checker",
      kind: marked("tool", "worked-out"),
      category: marked("security", "stated"),
      tasks: marked([{ verb: "check", object: "secrets" }], "worked-out"),
    }),
    makeEntry({
      id: "belt:rotate-secrets",
      name: "Secret Rotator Kit",
      kind: marked("belt", "stated"),
      category: marked("infrastructure", "stated"),
      tasks: marked([{ verb: "rotate", object: "secrets" }], "stated"),
    }),
    makeEntry({
      id: "tool:rotate-keys",
      name: "Key Rotator",
      kind: marked("tool", "stated"),
      category: marked("security", "stated"),
      tasks: marked([{ verb: "rotate", object: "keys" }], "worked-out"),
    }),
  ];
}

function findElements(nodes, predicate, found = []) {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    if (predicate(node)) found.push(node);
    findElements(node.children, predicate, found);
  }
  return found;
}

function textOf(node) {
  if (typeof node === "string") return node;
  return node.children.map(textOf).join("");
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

function findFormByButtonText(view, label) {
  const forms = findElements(view.body, (node) => node.tag === "form");
  return forms.find((form) =>
    findElements(form.children, (node) => node.tag === "button").some(
      (button) => textOf(button).includes(label),
    ),
  );
}

function selectOptions(view, name) {
  const [select] = findElements(
    view.body,
    (node) => node.tag === "select" && node.attrs.name === name,
  );
  assert.ok(select, `missing select[name="${name}"]`);
  return findElements(select.children, (node) => node.tag === "option").map(
    (option) => ({
      value: option.attrs.value,
      selected: option.attrs.selected === true,
    }),
  );
}

function categoryCounts(view) {
  const sections = findElements(
    view.body,
    (node) =>
      node.tag === "section" &&
      findElements(
        node.children,
        (child) => child.tag === "h2" && textOf(child) === "Browse by category",
      ).length > 0,
  );
  assert.equal(sections.length, 1);
  return findElements(
    sections[0].children,
    (node) => node.tag === "button",
  ).map((button) => textOf(button));
}

function resultHeadingNames(view) {
  return findElements(view.body, (node) => node.tag === "h3").map(textOf);
}

function selectFormsById(view) {
  const map = new Map();
  for (const form of findElements(view.body, (node) => node.tag === "form")) {
    const values = formValuesOf(form);
    if (values.action?.[0] === "select-result" && values.id?.[0]) {
      map.set(values.id[0], form);
    }
  }
  return map;
}

test("one case-insensitive task option selects both link entries in either order", async () => {
  // Navigation recomputes inferred tasks, so compare the same stated tasks.
  const entries = homonymousEntries().filter(
    (entry) => entry.tasks.origin === "stated",
  );
  for (const rows of [entries, entries.toReversed()]) {
    const view = indexFilterView(rows, { task: "CHECK LINKS" });
    const index = await openLocalIndex(memoryFile());
    await index.add("saved", rows);
    const navigation = handleFilteredNavigation(index, {
      action: ["filter-index"],
      task: ["CHECK LINKS"],
    });
    assert.equal(navigation.ok, true);
    const options = selectOptions(view, "task");
    assert.deepEqual(selectOptions(navigation.view, "task"), options);
    assert.deepEqual(
      options.filter((option) => option.selected),
      [{ value: "check Links", selected: true }],
    );
    assert.deepEqual(resultHeadingNames(view).sort(), [
      "Link Checker Lower",
      "Link Checker Title",
    ]);
    const html = renderNodes(view.body);
    assert.match(html, /check links \(stated by the source\)/);
    assert.match(html, /check Links \(stated by the source\)/);
  }
});

test("navigation preserves distinct searches for case variants in either order", async () => {
  // NFKC composes j with a caron, but leaves uppercase J and the caron separate.
  const upper = "check J\u030c";
  const lower = "check j\u030c";
  const composed = "check \u01f0";
  const file = memoryFile();
  const saved = await openLocalIndex(file);
  await saved.add("saved", [
    makeEntry({
      id: "upper",
      name: "Upper",
      tasks: marked([{ verb: "check", object: "J\u030c" }]),
    }),
    makeEntry({
      id: "lower",
      name: "Lower",
      tasks: marked([{ verb: "check", object: "j\u030c" }]),
    }),
    makeEntry({
      id: "composed",
      name: "Composed",
      tasks: marked([{ verb: "check", object: "\u01f0" }]),
    }),
  ]);
  const entries = (await openLocalIndex(file)).all();
  // LocalIndex.all sorts by id, so reverse the snapshot given to navigation.
  for (const rows of [entries, entries.toReversed()]) {
    const index = { all: () => rows };
    const browse = handleFilteredNavigation(index, {
      action: ["filter-index"],
    });
    assert.equal(browse.ok, true);
    const options = selectOptions(browse.view, "task");
    assert.deepEqual(
      options.map(({ value }) => value),
      ["", upper, lower, composed],
    );

    for (const { value } of options.slice(1)) {
      const outcome = handleFilteredNavigation(index, {
        action: ["filter-index"],
        task: [value],
      });
      assert.equal(outcome.ok, true);
      assert.deepEqual(
        selectOptions(outcome.view, "task").filter((option) => option.selected),
        [{ value, selected: true }],
      );
      assert.deepEqual(
        outcome.state.result.hits.map((hit) => hit.id),
        value === upper ? ["upper"] : ["composed", "lower"],
      );
    }

    for (const task of [upper, lower]) {
      assert.deepEqual(
        applyIndexFilters(rows, { task })
          .map((entry) => entry.id)
          .sort(),
        ["lower", "upper"],
      );
      assert.deepEqual(selectOptions(indexFilterView(rows, { task }), "task"), [
        { value: "", selected: false },
        { value: upper, selected: true },
        { value: composed, selected: false },
      ]);
    }
  }
});

test("indexFilterView keeps homonymous tasks distinct across task, category, and remove-category recovery", () => {
  const entries = homonymousEntries();

  const initial = indexFilterView(entries, {});
  assert.deepEqual(
    selectOptions(initial, "task").map((option) => option.value),
    ["", "check Links", "check secrets", "rotate keys", "rotate secrets"],
  );
  assert.deepEqual(categoryCounts(initial), [
    "security (2)",
    "infrastructure (1)",
    "documents-and-files (1)",
    "other (1)",
  ]);

  // Apply a full worked-out task choice sharing verb "check" with link entries
  // and object "secrets" with "rotate secrets".
  const parsedTask = readIndexFilters({
    action: ["filter-index"],
    task: ["check secrets"],
  });
  assert.deepEqual(parsedTask, {
    ok: true,
    filters: { task: "check secrets" },
  });

  const withTask = indexFilterView(entries, parsedTask.filters);
  assert.deepEqual(
    applyIndexFilters(entries, parsedTask.filters).map((entry) => entry.id),
    ["tool:check-secrets"],
  );
  assert.deepEqual(resultHeadingNames(withTask), ["Secret Checker"]);
  assert.deepEqual(categoryCounts(withTask), ["security (1)"]);
  assert.equal(withTask.announcement, "1 result");
  assert.deepEqual(
    selectOptions(withTask, "task")
      .filter((option) => option.selected)
      .map((option) => option.value),
    ["check secrets"],
  );
  const withTaskHtml = renderNodes(withTask.body);
  assert.match(withTaskHtml, /tool \(worked out by Tool Belts\)/);
  assert.match(withTaskHtml, /security \(stated by the source\)/);
  assert.match(withTaskHtml, /check secrets \(worked out by Tool Belts\)/);

  // Combine with a category that only contains a different-verb entry ("rotate secrets").
  const combinedFilters = {
    task: "check secrets",
    category: "infrastructure",
  };
  assert.deepEqual(applyIndexFilters(entries, combinedFilters), []);
  assert.deepEqual(suggestRemoval(entries, combinedFilters), [
    { filter: "task", found: 1 },
    { filter: "category", found: 1 },
  ]);

  const empty = indexFilterView(entries, combinedFilters);
  assert.deepEqual(resultHeadingNames(empty), []);
  assert.deepEqual(categoryCounts(empty), ["security (1)"]);
  assert.equal(
    empty.announcement,
    "0 results; remove the task filter (1 results)",
  );
  assert.deepEqual(
    selectOptions(empty, "task")
      .filter((option) => option.selected)
      .map((option) => option.value),
    ["check secrets"],
  );
  assert.deepEqual(
    selectOptions(empty, "category")
      .filter((option) => option.selected)
      .map((option) => option.value),
    ["infrastructure"],
  );

  // Remove only the category filter from the empty result.
  const removeCategoryForm = findFormByButtonText(
    empty,
    "Remove the category filter (1 results)",
  );
  assert.ok(removeCategoryForm);
  const removeCategoryValues = formValuesOf(removeCategoryForm);
  const parsedRecovered = readIndexFilters(removeCategoryValues);
  assert.deepEqual(parsedRecovered, {
    ok: true,
    filters: { task: "check secrets" },
  });

  const recovered = indexFilterView(entries, parsedRecovered.filters);
  assert.deepEqual(resultHeadingNames(recovered), ["Secret Checker"]);
  assert.deepEqual(categoryCounts(recovered), ["security (1)"]);
  assert.equal(recovered.announcement, "1 result");
  assert.deepEqual(
    selectOptions(recovered, "task")
      .filter((option) => option.selected)
      .map((option) => option.value),
    ["check secrets"],
  );
  assert.deepEqual(
    selectOptions(recovered, "category")
      .filter((option) => option.selected)
      .map((option) => option.value),
    [],
  );
  const recoveredHtml = renderNodes(recovered.body);
  assert.match(recoveredHtml, /tool \(worked out by Tool Belts\)/);
  assert.match(recoveredHtml, /security \(stated by the source\)/);
  assert.match(recoveredHtml, /check secrets \(worked out by Tool Belts\)/);
});

test("handleFilteredNavigation keeps same-task different-capitalization entries individually selectable across category recovery", async () => {
  const index = await openLocalIndex(memoryFile());
  await index.add("saved", homonymousEntries());

  const taskOutcome = handleFilteredNavigation(index, {
    action: ["filter-index"],
    task: ["check links"],
  });
  assert.equal(taskOutcome.ok, true);
  assert.equal(taskOutcome.state.result?.total, 2);
  assert.deepEqual(
    taskOutcome.state.result?.hits.map((hit) => hit.id),
    ["skill:check-links-lower", "skill:check-links-title"],
  );
  assert.deepEqual(resultHeadingNames(taskOutcome.view), [
    "Link Checker Lower",
    "Link Checker Title",
  ]);
  assert.deepEqual(categoryCounts(taskOutcome.view), [
    "software-development (0)",
    "testing-and-quality (0)",
    "security (0)",
    "infrastructure (0)",
    "data-and-analysis (0)",
    "documents-and-files (1)",
    "design-and-media (0)",
    "writing-and-content (0)",
    "research-and-search (0)",
    "communication (0)",
    "business-and-finance (0)",
    "other (1)",
  ]);
  assert.equal(taskOutcome.view.announcement, "2 of 2 results, page 1.");
  assert.deepEqual(accessibilityProblems(taskOutcome.view), []);

  const taskHtml = renderNodes(taskOutcome.view.body);
  assert.match(taskHtml, /documents-and-files \(stated by the source\)/);
  assert.match(taskHtml, /other \(worked out by Tool Belts\)/);
  assert.match(taskHtml, /check links \(stated by the source\)/);
  assert.match(taskHtml, /check Links \(stated by the source\)/);
  assert.deepEqual(
    selectOptions(taskOutcome.view, "task")
      .filter((option) => option.selected)
      .map((option) => option.value),
    ["check Links"],
  );

  // Select each entry individually even though their stated task differs only in case.
  const forms = selectFormsById(taskOutcome.view);
  assert.deepEqual(
    [...forms.keys()],
    ["skill:check-links-lower", "skill:check-links-title"],
  );

  const lowerSelected = handleFilteredNavigation(
    index,
    formValuesOf(forms.get("skill:check-links-lower")),
    { previous: taskOutcome.state },
  );
  assert.equal(lowerSelected.ok, true);
  assert.equal(lowerSelected.kind, "selected");
  assert.equal(lowerSelected.selectedEntry?.id, "skill:check-links-lower");
  assert.equal(lowerSelected.selectedEntry?.tasks?.value[0]?.object, "links");
  assert.equal(lowerSelected.selectedEntry?.category?.origin, "stated");
  assert.deepEqual(accessibilityProblems(lowerSelected.view), []);

  const backForm = findFormByButtonId(lowerSelected.view, "back-to-results");
  assert.ok(backForm);
  const backOutcome = handleFilteredNavigation(index, formValuesOf(backForm), {
    previous: lowerSelected.state,
  });
  assert.equal(backOutcome.ok, true);
  assert.deepEqual(
    backOutcome.state.result?.hits.map((hit) => hit.id),
    ["skill:check-links-lower", "skill:check-links-title"],
  );

  const titleForms = selectFormsById(backOutcome.view);
  const titleSelected = handleFilteredNavigation(
    index,
    formValuesOf(titleForms.get("skill:check-links-title")),
    { previous: backOutcome.state },
  );
  assert.equal(titleSelected.ok, true);
  assert.equal(titleSelected.kind, "selected");
  assert.equal(titleSelected.selectedEntry?.id, "skill:check-links-title");
  assert.equal(titleSelected.selectedEntry?.tasks?.value[0]?.object, "Links");
  assert.equal(titleSelected.selectedEntry?.category?.origin, "worked-out");
  assert.deepEqual(accessibilityProblems(titleSelected.view), []);

  // Combine with a category that leaves 0 results, then remove only that category.
  const emptyOutcome = handleFilteredNavigation(
    index,
    {
      action: ["filter-index"],
      task: ["check links"],
      category: ["security"],
    },
    { previous: backOutcome.state },
  );
  assert.equal(emptyOutcome.ok, true);
  assert.equal(emptyOutcome.state.result?.total, 0);
  assert.equal(emptyOutcome.state.result?.hidden.total, 0);
  assert.deepEqual(accessibilityProblems(emptyOutcome.view), []);
  assert.ok(findFormByButtonId(emptyOutcome.view, "remove-filter-task"));

  const removeCategoryForm = findFormByButtonId(
    emptyOutcome.view,
    "remove-filter-category",
  );
  assert.ok(removeCategoryForm);
  const removeCategoryValues = formValuesOf(removeCategoryForm);
  assert.deepEqual(readIndexFilters(filterOnlyValues(removeCategoryValues)), {
    ok: true,
    filters: { task: "check links" },
  });

  const recovered = handleFilteredNavigation(index, removeCategoryValues, {
    previous: emptyOutcome.state,
  });
  assert.equal(recovered.ok, true);
  assert.deepEqual(recovered.state.filters, { task: "check links" });
  assert.equal(recovered.state.result?.total, 2);
  assert.deepEqual(
    recovered.state.result?.hits.map((hit) => hit.id),
    ["skill:check-links-lower", "skill:check-links-title"],
  );
  assert.equal(recovered.view.announcement, "2 of 2 results, page 1.");
  assert.deepEqual(
    selectOptions(recovered.view, "task")
      .filter((option) => option.selected)
      .map((option) => option.value),
    ["check Links"],
  );
  assert.deepEqual(accessibilityProblems(recovered.view), []);

  // Refuse selecting an entry that is hidden by the active task filter.
  const refused = handleFilteredNavigation(
    index,
    {
      action: ["select-result"],
      id: ["tool:check-secrets"],
      task: ["check links"],
    },
    { previous: recovered.state },
  );
  assert.equal(refused.ok, false);
});

test("same-object different-verb task choice isolates its entry and preserves origin labels after category recovery", async () => {
  const index = await openLocalIndex(memoryFile());
  await index.add("saved", homonymousEntries());

  const initial = handleFilteredNavigation(index, {
    action: ["filter-index"],
    task: ["rotate secrets"],
  });
  assert.equal(initial.ok, true);
  assert.equal(initial.state.result?.total, 1);
  assert.deepEqual(
    initial.state.result?.hits.map((hit) => hit.id),
    ["belt:rotate-secrets"],
  );
  assert.deepEqual(categoryCounts(initial.view), [
    "software-development (0)",
    "testing-and-quality (0)",
    "security (0)",
    "infrastructure (1)",
    "data-and-analysis (0)",
    "documents-and-files (0)",
    "design-and-media (0)",
    "writing-and-content (0)",
    "research-and-search (0)",
    "communication (0)",
    "business-and-finance (0)",
    "other (0)",
  ]);
  assert.deepEqual(accessibilityProblems(initial.view), []);

  const initialHtml = renderNodes(initial.view.body);
  assert.match(initialHtml, /belt \(stated by the source\)/);
  assert.match(initialHtml, /infrastructure \(stated by the source\)/);
  assert.match(initialHtml, /rotate secrets \(stated by the source\)/);

  const empty = handleFilteredNavigation(
    index,
    {
      action: ["filter-index"],
      task: ["rotate secrets"],
      category: ["security"],
    },
    { previous: initial.state },
  );
  assert.equal(empty.ok, true);
  assert.equal(empty.state.result?.total, 0);
  assert.deepEqual(accessibilityProblems(empty.view), []);

  const removeCategoryForm = findFormByButtonId(
    empty.view,
    "remove-filter-category",
  );
  assert.ok(removeCategoryForm);
  const recovered = handleFilteredNavigation(
    index,
    formValuesOf(removeCategoryForm),
    { previous: empty.state },
  );
  assert.equal(recovered.ok, true);
  assert.deepEqual(recovered.state.filters, { task: "rotate secrets" });
  assert.deepEqual(
    recovered.state.result?.hits.map((hit) => hit.id),
    ["belt:rotate-secrets"],
  );
  assert.deepEqual(
    selectOptions(recovered.view, "task")
      .filter((option) => option.selected)
      .map((option) => option.value),
    ["rotate secrets"],
  );

  // Removing only the task instead switches to the category containing the
  // same-object ("check secrets") and same-verb ("rotate keys") tools.
  const removeTaskForm = findFormByButtonId(empty.view, "remove-filter-task");
  assert.ok(removeTaskForm);
  const byCategory = handleFilteredNavigation(
    index,
    formValuesOf(removeTaskForm),
    { previous: empty.state },
  );
  assert.equal(byCategory.ok, true);
  assert.deepEqual(byCategory.state.filters, { category: "security" });
  assert.deepEqual(
    byCategory.state.result?.hits.map((hit) => hit.id),
    ["tool:check-secrets", "tool:rotate-keys"],
  );
  assert.deepEqual(
    selectOptions(byCategory.view, "task").filter((option) => option.selected),
    [],
  );
  assert.deepEqual(accessibilityProblems(byCategory.view), []);
});
