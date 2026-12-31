import assert from "node:assert/strict";
import test from "node:test";
import { startLocalQuery } from "../packages/core/src/local-query-pages.ts";
import { openLocalIndex } from "../packages/core/src/local-index.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  handleFilteredNavigation,
  startFilteredNavigation,
} from "../packages/picker/src/filtered-result-navigation.ts";
import { categoryTaskProvenanceView } from "../packages/picker/src/filter-category-task-provenance.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const marked = (value, origin = "stated") => ({ value, origin });

function memoryFile() {
  let text = "";
  return {
    async read() {
      return text;
    },
    async replace(next) {
      text = next;
    },
  };
}

function entry(
  id,
  name,
  { task, category, kind = "skill", taskOrigin = "stated" },
) {
  return {
    id,
    name,
    kind: marked(kind),
    tasks: marked([{ verb: "organize", object: task }], taskOrigin),
    category: marked(category),
    sources: marked(["https://example.test"]),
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

function textOf(node) {
  if (typeof node === "string") return node;
  return node.children.map(textOf).join("");
}

function hiddenValues(form) {
  const values = {};
  for (const input of findElements(
    form.children,
    (node) => node.tag === "input" && node.attrs.type === "hidden",
  )) {
    const { name, value } = input.attrs;
    if (typeof name === "string" && typeof value === "string") {
      values[name] = [...(values[name] ?? []), value];
    }
  }
  return values;
}

function filterForm(view) {
  return findElements(view.body, (node) => node.tag === "form").find((form) =>
    findElements(form.children, (node) => node.tag === "select").some(
      (select) => select.attrs.name === "task",
    ),
  );
}

function resultIds(outcome) {
  return outcome.state.result?.hits.map(({ id }) => id) ?? [];
}

test("multilingual task filtering survives form selection and empty-result recovery", async () => {
  const index = await openLocalIndex(memoryFile());
  const cases = [
    { id: "skill:jp", task: "日本語の資料", query: "日本語の資料" },
    { id: "skill:thai", task: "เก่งภาษาไทย", query: "เก่งภาษาไทย" },
    { id: "skill:width", task: "ＦＩＮＤＩＮＧ", query: "finding" },
  ];
  await index.add(
    "saved",
    cases
      .map(({ id, task }) =>
        entry(id, `Organizer ${id}`, {
          task,
          category: "documents-and-files",
          taskOrigin: "stated",
        }),
      )
      .concat([
        entry("tool:jp", "Japanese Tool", {
          task: "日本語の資料",
          category: "documents-and-files",
          kind: "tool",
        }),
        entry("belt:thai-inferred", "Inferred Thai Organizer", {
          task: "เก่งภาษาไทย",
          category: "documents-and-files",
          kind: "belt",
          taskOrigin: "worked-out",
        }),
      ]),
  );

  for (const { id, task, query } of cases) {
    const initial = startFilteredNavigation(index);
    assert.deepEqual(accessibilityProblems(initial.view), []);
    const form = filterForm(initial.view);
    assert.ok(form, `rendered task filter for ${id}`);
    const taskSelect = findElements(
      form.children,
      (node) => node.tag === "select" && node.attrs.name === "task",
    )[0];
    assert.ok(taskSelect);
    const taskFilter = `organize ${task}`;
    const option = findElements(
      taskSelect.children,
      (node) =>
        node.tag === "option" &&
        node.attrs.value?.normalize("NFKC").toLowerCase() ===
          taskFilter.normalize("NFKC").toLowerCase(),
    )[0];
    assert.ok(
      option,
      `task option ${taskFilter}; available: ${findElements(
        taskSelect.children,
        (node) => node.tag === "option",
      )
        .map((node) => node.attrs.value)
        .join(" | ")}`,
    );
    assert.match(textOf(option), new RegExp(taskFilter));
    const taskLabel = findElements(
      form.children,
      (node) => node.tag === "label" && textOf(node).includes("Task"),
    )[0];
    assert.ok(taskLabel, "task select has a visible label");
    const categoryCount = findElements(
      initial.view.body,
      (node) =>
        node.tag === "button" && textOf(node) === "documents-and-files (5)",
    );
    assert.equal(categoryCount.length, 1, "category browse count is rendered");

    const selectedValues = hiddenValues(form);
    selectedValues.text = [query];
    selectedValues.task = [taskFilter];
    const selected = handleFilteredNavigation(index, selectedValues, {
      previous: initial,
    });
    assert.equal(selected.ok, true);
    assert.deepEqual(accessibilityProblems(selected.view), []);

    const combinedValues = {
      action: ["filter-index"],
      text: [query],
      task: [taskFilter],
      category: ["documents-and-files"],
      kind: ["skill"],
    };
    const combined = handleFilteredNavigation(index, combinedValues, {
      previous: selected.state,
    });
    assert.equal(combined.ok, true);
    assert.deepEqual(resultIds(combined), [id]);
    const coreResult = startLocalQuery(index, {
      text: query,
      filters: {
        task: taskFilter,
        category: "documents-and-files",
        kind: "skill",
      },
    }).result;
    assert.deepEqual(
      combined.state.result?.hits.map(({ id: resultId }) => resultId),
      coreResult.hits.map(({ id: resultId }) => resultId),
    );
  }

  const provenance = categoryTaskProvenanceView(index.all(), {
    category: "documents-and-files",
  });
  assert.match(renderNodes(provenance.body), /1 stated, 1 inferred/);
  assert.deepEqual(accessibilityProblems(provenance), []);

  const query = "organize 日本語の資料";
  const empty = handleFilteredNavigation(index, {
    action: ["filter-index"],
    task: [query],
    category: ["security"],
    kind: ["belt"],
  });
  assert.equal(empty.ok, true);
  assert.deepEqual(resultIds(empty), []);
  assert.match(empty.view.announcement ?? "", /0 results;.*日本語の資料/);
  assert.deepEqual(accessibilityProblems(empty.view), []);
  const emptyTaskOption = findElements(
    filterForm(empty.view).children,
    (node) => node.tag === "option" && node.attrs.value === query,
  )[0];
  assert.ok(emptyTaskOption);
  assert.ok(
    findElements(
      filterForm(empty.view).children,
      (node) => node.tag === "label" && textOf(node).includes("Task"),
    ).length,
  );

  const removal = findElements(
    empty.view.body,
    (node) => node.tag === "form",
  ).find((form) =>
    findElements(form.children, (node) => node.tag === "button").some(
      (button) => button.attrs.id === "remove-filters-category-kind",
    ),
  );
  assert.ok(removal);
  const suggested = hiddenValues(removal);
  assert.deepEqual(suggested.task, [query]);
  const recovered = handleFilteredNavigation(index, suggested, {
    previous: empty.state,
  });
  assert.equal(recovered.ok, true);
  assert.equal(recovered.state.text, "");
  assert.deepEqual(recovered.state.filters, { task: query });
  assert.deepEqual(resultIds(recovered), ["skill:jp", "tool:jp"]);
  assert.match(
    renderNodes(recovered.view.body),
    /value="organize 日本語の資料" selected/,
  );
  assert.deepEqual(accessibilityProblems(recovered.view), []);
});
