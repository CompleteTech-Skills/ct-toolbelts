import assert from "node:assert/strict";
import test from "node:test";
import {
  indexFilterView,
  readIndexFilters,
} from "../packages/picker/src/index-filters.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function entry(name, task, origin) {
  return {
    id: name,
    name,
    kind: { value: "tool", origin: "stated" },
    category: { value: "security", origin: "stated" },
    tasks: { value: [{ verb: "scan", object: task }], origin },
    sources: { value: ["https://example.test"], origin: "stated" },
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

function valuesOf(form) {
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

function selectedValues(view, name) {
  const [select] = findElements(
    view.body,
    (node) => node.tag === "select" && node.attrs.name === name,
  );
  assert.ok(select);
  return findElements(select.children, (node) => node.tag === "option")
    .filter((option) => option.attrs.selected === true)
    .map((option) => option.attrs.value);
}

test("keeps an unavailable task visible and clearable after index refresh", () => {
  const filters = {
    task: "scan old files",
    category: "security",
    kind: "tool",
  };
  const refreshed = [entry("Current entry", "new files", "stated")];
  const view = indexFilterView(refreshed, filters);
  const taskSelect = findElements(
    view.body,
    (node) => node.tag === "select" && node.attrs.name === "task",
  )[0];
  const taskOptions = findElements(
    taskSelect.children,
    (node) => node.tag === "option",
  );
  assert.deepEqual(
    taskOptions.map((option) => ({
      value: option.attrs.value,
      label: textOf(option),
      selected: option.attrs.selected === true,
    })),
    [
      { value: "", label: "Any", selected: false },
      {
        value: "scan old files",
        label: "scan old files (no longer available)",
        selected: true,
      },
      {
        value: "scan new files",
        label: "scan new files (stated by the source)",
        selected: false,
      },
    ],
  );
  assert.deepEqual(selectedValues(view, "category"), ["security"]);
  assert.deepEqual(selectedValues(view, "kind"), ["tool"]);
  assert.equal(
    view.announcement,
    "0 results; remove the task filter (1 results)",
  );
  assert.match(renderNodes(view.body), /No results match these filters\./);

  const clearForm = findElements(view.body, (node) => node.tag === "form").find(
    (form) =>
      findElements(form.children, (node) => node.tag === "button").some(
        (button) => textOf(button) === "Remove the task filter (1 results)",
      ),
  );
  assert.ok(
    clearForm,
    "a keyboard-operable submit button clears the task filter",
  );
  const submitted = valuesOf(clearForm);
  assert.deepEqual(readIndexFilters(submitted), {
    ok: true,
    filters: { category: "security", kind: "tool" },
  });

  const restored = [entry("Restored entry", "old files", "worked-out")];
  const restoredView = indexFilterView(restored, filters);
  const restoredTaskOptions = findElements(
    findElements(
      restoredView.body,
      (node) => node.tag === "select" && node.attrs.name === "task",
    )[0].children,
    (node) => node.tag === "option",
  );
  assert.equal(
    restoredTaskOptions.filter(
      (option) =>
        textOf(option) === "scan old files (worked out by Tool Belts)",
    ).length,
    1,
  );
  assert.deepEqual(selectedValues(restoredView, "task"), ["scan old files"]);
  assert.equal(restoredView.announcement, "1 result");
  assert.match(
    renderNodes(restoredView.body.slice(1)),
    /scan old files \(worked out by Tool Belts\)/,
  );
});
