import assert from "node:assert/strict";
import test from "node:test";
import { checkIndexEntry } from "../packages/core/src/index-entry.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  buildTaskCompletionPreview,
  taskCompletionPreviewView,
} from "../packages/picker/src/filter-task-completion-preview.ts";
import {
  applyIndexFilters,
  readIndexFilters,
} from "../packages/picker/src/index-filters.ts";
import { findKeyboardActionAmbiguities } from "../packages/picker/src/picker-keyboard-action-equivalence.ts";
import { checkKeyboardReadingOrder } from "../packages/picker/src/picker-keyboard-reading-order.ts";
import { auditPickerSubmitActions } from "../packages/picker/src/picker-submit-action-audit.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function entry(id, name, objects, options = {}) {
  return checkIndexEntry({
    id,
    name,
    kind: { value: options.kind ?? "skill", origin: "stated" },
    category: {
      value: options.category ?? "documents-and-files",
      origin: "stated",
    },
    ...(objects.length && {
      tasks: {
        value: objects.map((object) => ({ verb: "convert", object })),
        origin: options.origin ?? "stated",
      },
    }),
    sources: { value: ["synthetic"], origin: "stated" },
    private: false,
    mayBeSaved: true,
  });
}

function elements(nodes, tag) {
  return nodes.flatMap((node) =>
    typeof node === "string"
      ? []
      : [...(node.tag === tag ? [node] : []), ...elements(node.children, tag)],
  );
}

// Submit the rendered hidden fields and only the activated button.
function submissions(view, entries) {
  assert.deepEqual(accessibilityProblems(view), []);
  assert.deepEqual(auditPickerSubmitActions(view), []);
  assert.deepEqual(findKeyboardActionAmbiguities(view), []);
  const order = checkKeyboardReadingOrder(view);
  assert.equal(order.matchesDocumentOrder, true);
  const [form] = elements(view.body, "form");
  const fields = elements(form.children, "input");
  const buttons = elements(form.children, "button");
  assert.equal(buttons.length, order.keyboardOrder.length);
  return buttons.map((button, index) => {
    assert.equal(button.attrs.type, "submit");
    const values = {};
    for (const { attrs } of [...fields, button]) {
      (values[attrs.name] ??= []).push(attrs.value);
    }
    assert.deepEqual(values.action, ["filter-index"]);
    const parsed = readIndexFilters(values);
    assert.equal(parsed.ok, true);
    const matches = applyIndexFilters(entries, parsed.filters);
    const count = new Set(matches.map((match) => match.id)).size;
    const label = order.keyboardOrder[index].label;
    const resultText = `${count} ${count === 1 ? "result" : "results"}`;
    const shownCount = /\b\d+ results?\b/;
    assert.equal(label.match(shownCount)?.[0], resultText);
    assert.equal(
      renderNodes(button.children).match(shownCount)?.[0],
      resultText,
    );
    assert.ok(label.includes(matches[0].name));
    assert.ok(
      label.includes(
        matches[0].tasks.origin === "stated"
          ? "task stated by the source"
          : "task worked out by Tool Belts",
      ),
    );
    return { filters: parsed.filters, label };
  });
}

test("a prefix offers exact alternatives under the current category and type", () => {
  const entries = [
    entry("other-kind", "Other type", ["a PDF to text", "a PDF to audio"], {
      kind: "tool",
    }),
    entry(
      "other-category",
      "Other category",
      ["a PDF to text", "a PDF to slides"],
      { category: "other" },
    ),
    entry(
      "first",
      "Converter",
      ["a PDF", "a PDF to text", "a PDF to text", "a PDF to TEXT", "an image"],
      { origin: "worked-out" },
    ),
    entry("second", "Converter", ["a PDF to text", "a PDF to HTML"]),
    entry("missing", "No tasks", []),
  ];
  const scope = { category: "documents-and-files", kind: "skill" };
  const filters = Object.freeze({ ...scope, task: "convert a PDF" });
  const before = structuredClone(entries);
  const prefix = "CONVERT a p";
  const choices = buildTaskCompletionPreview(entries, filters, prefix);
  assert.deepEqual(
    choices.map(({ value, count, example }) => [
      value,
      count,
      example.id,
      example.taskOrigin,
    ]),
    [
      ["convert a PDF", 1, "first", "worked-out"],
      ["convert a PDF to text", 2, "first", "worked-out"],
      ["convert a PDF to HTML", 1, "second", "stated"],
    ],
  );

  const view = taskCompletionPreviewView(entries, filters, prefix);
  const submitted = submissions(view, entries);
  assert.deepEqual(
    submitted.map(({ filters }) => filters),
    choices.map(({ value }) => ({ ...scope, task: value })),
  );
  for (const { label, filters } of submitted) {
    assert.ok(label.includes(filters.task));
    assert.ok(label.includes("skill"));
  }
  assert.deepEqual(entries, before);
});

test("distinct IDs count once per task and same-name examples remain distinguishable", () => {
  const first = entry("red", "Twin", ["a file", "a file to CSV"]);
  const second = entry("blue", "Twin", ["a file", "a file to JSON"]);
  const entries = [first, structuredClone(first), second];
  const view = taskCompletionPreviewView(entries, {}, "convert a file");
  const [both, csv, json] = submissions(view, entries);
  assert.match(both.label, /2 results/);
  assert.deepEqual(csv.filters, { task: "convert a file to CSV" });
  assert.deepEqual(json.filters, { task: "convert a file to JSON" });
  assert.notEqual(
    csv.label.replace(csv.filters.task, ""),
    json.label.replace(json.filters.task, ""),
  );
});

test("shortening a long shared prefix keeps the suffix, full keyboard label and exact submitted value", () => {
  const common =
    "a collection of research notes & annotations from the archive ";
  const objects = [common + "to <text>", common + "to HTML"];
  const entries = [entry("archive", "A & B", objects, { kind: "tool" })];
  const view = taskCompletionPreviewView(
    entries,
    { kind: "tool", task: "old task" },
    "convert " + common,
  );
  const submitted = submissions(view, entries);
  assert.deepEqual(
    submitted.map(({ filters }) => filters),
    objects.map((object) => ({ kind: "tool", task: "convert " + object })),
  );
  for (const { label, filters } of submitted)
    assert.ok(label.includes(filters.task));
  const buttons = elements(view.body, "button");
  assert.match(buttons[0].children.join(""), /….*to <text>/);
  assert.match(buttons[1].children.join(""), /….*to HTML/);
  assert.doesNotMatch(renderNodes(view.body), /<text>|A & B/);
});

test("case-equivalent choices retain the active spelling without merging different spacing", () => {
  const entries = [
    entry("one", "One", ["a file", "a FILE"]),
    entry("two", "Two", ["a  file"]),
  ];
  const task = "CONVERT A File";
  const view = taskCompletionPreviewView(entries, { task });
  assert.deepEqual(
    submissions(view, entries).map(({ filters }) => filters),
    [{ task }, { task: "convert a  file" }],
  );
});

test("two tasks on the same example remain distinct when spoken spacing collapses", () => {
  const entries = [entry("shared", "Shared", ["a file", "a  file"])];
  const view = taskCompletionPreviewView(entries, {}, "convert a");
  const choices = submissions(view, entries);
  assert.deepEqual(
    choices.map(({ filters }) => filters.task),
    ["convert a file", "convert a  file"],
  );
  assert.notEqual(choices[0].label, choices[1].label);
});

test("a refreshed scope or unmatched prefix leaves no stale choice", () => {
  const entries = [entry("one", "One", ["a PDF"])];
  assert.equal(buildTaskCompletionPreview(entries, {}, "convert").length, 1);
  for (const [filters, prefix] of [
    [{}, "PDF"],
    [{ kind: "belt" }, "convert"],
    [{ category: "other" }, "convert"],
  ]) {
    const view = taskCompletionPreviewView(entries, filters, prefix);
    assert.deepEqual(accessibilityProblems(view), []);
    assert.match(view.announcement, /No matching tasks/);
    assert.deepEqual(elements(view.body, "form"), []);
    assert.doesNotMatch(renderNodes(view.body), /One/);
  }
});
