import assert from "node:assert/strict";
import test from "node:test";
import { auditPickerNestedActions } from "../packages/picker/src/picker-nested-actions.ts";
import { saveQuestionView } from "../packages/picker/src/save-belt-screen.ts";
import { updateBeltView } from "../packages/picker/src/update-belt-screen.ts";
import { el } from "../packages/picker/src/picker-view.ts";

const view = (...body) => ({ title: "Picker", body, announcement: null });

const saveView = saveQuestionView({
  suggestedName: "example",
  items: [],
  choices: ["save", "not-now", "never-in-project"],
});
const updateView = updateBeltView({
  entry: {
    id: "entry",
    origin: "saved",
    storedAt: "2026-12-30T00:00:00.000Z",
    name: "example",
    version: "1.0.0",
    text: "{}",
  },
  gained: ["new item"],
  conflicts: [],
  nextVersion: "1.1.0",
  items: [],
  choices: ["update", "save-as-new", "not-now"],
});

test("realistic save and update picker views have no nested action structure", () => {
  assert.deepEqual(auditPickerNestedActions(saveView), []);
  assert.deepEqual(auditPickerNestedActions(updateView), []);
});

test("reports buttons inside links and links inside buttons with form and action context", () => {
  const result = auditPickerNestedActions(
    view(
      el(
        "form",
        { id: "row-form" },
        el(
          "a",
          { href: "https://example.com/item" },
          "Open",
          el("button", {}, "Choose"),
        ),
        el(
          "button",
          {},
          "More",
          el("a", { href: "https://example.com/help" }, "Help"),
        ),
      ),
    ),
  );
  assert.deepEqual(
    result.map(({ kind, formIndex, actions }) => ({
      kind,
      formIndex,
      actions: actions.length,
    })),
    [
      { kind: "button-in-link", formIndex: 0, actions: 2 },
      { kind: "link-in-button", formIndex: 0, actions: 2 },
    ],
  );
  assert.match(result[0].message, /Open/);
  assert.match(result[0].message, /Choose/);
  assert.equal(result[0].formLocation, "body[0]");
});

test("reports nested actions even when a control or fieldset is disabled", () => {
  const cases = [
    {
      nested: el(
        "fieldset",
        { disabled: true },
        el(
          "button",
          {},
          "More",
          el("a", { href: "https://example.com/help" }, "Help"),
        ),
      ),
      kind: "link-in-button",
    },
    {
      nested: el(
        "fieldset",
        { disabled: true },
        el(
          "a",
          { href: "https://example.com/item" },
          "Open",
          el("button", {}, "Choose"),
        ),
      ),
      kind: "button-in-link",
    },
    {
      nested: el(
        "a",
        { href: "https://example.com/item", disabled: true },
        "Open",
        el("button", {}, "Choose"),
      ),
      kind: "button-in-link",
    },
  ];

  for (const { nested, kind } of cases) {
    assert.deepEqual(
      auditPickerNestedActions(view(nested)).map((item) => item.kind),
      [kind],
    );
  }
});

test("reports nested forms against their enclosing form", () => {
  const result = auditPickerNestedActions(
    view(
      el(
        "form",
        { id: "outer" },
        "Outer",
        el("form", { id: "inner" }, "Inner"),
      ),
    ),
  );
  assert.equal(result.length, 1);
  assert.equal(result[0].kind, "nested-form");
  assert.equal(result[0].formIndex, 0);
  assert.equal(result[0].formLocation, "body[0]");
  assert.deepEqual(result[0].actions, [
    "form at body[0]",
    "form at body[0].children[1]",
  ]);
});

test("reports multiple controls wrapped by one label, including checkboxes", () => {
  const result = auditPickerNestedActions(
    view(
      el(
        "form",
        {},
        el(
          "label",
          {},
          "Choose items",
          el("input", { type: "checkbox", name: "one" }),
          el("input", { type: "checkbox", name: "two" }),
        ),
      ),
    ),
  );
  assert.equal(result.length, 1);
  assert.equal(result[0].kind, "multiple-controls-in-label");
  assert.equal(result[0].formIndex, 0);
  assert.equal(result[0].actions.length, 2);
});

test("accepts one labelled checkbox, ordinary fieldsets, and controls for a separate form", () => {
  const result = auditPickerNestedActions(
    view(
      el(
        "form",
        { id: "first" },
        el("label", {}, "Enabled", el("input", { type: "checkbox" })),
      ),
      el(
        "fieldset",
        {},
        el("legend", {}, "Options"),
        el("label", { for: "outside" }, "Outside control"),
      ),
      el("form", { id: "second" }, "Second form"),
      el("button", { form: "second", type: "submit" }, "Submit second"),
    ),
  );
  assert.deepEqual(result, []);
});

test("uses stable tree locations when labels repeat", () => {
  const result = auditPickerNestedActions(
    view(
      el(
        "form",
        {},
        el(
          "a",
          { href: "https://example.com/one" },
          "Open",
          el("button", {}, "Choose"),
        ),
      ),
      el(
        "form",
        {},
        el(
          "a",
          { href: "https://example.com/two" },
          "Open",
          el("button", {}, "Choose"),
        ),
      ),
    ),
  );
  assert.deepEqual(
    result.map((item) => [item.location, item.formIndex, item.formLocation]),
    [
      ["body[0].children[0].children[1]", 0, "body[0]"],
      ["body[1].children[0].children[1]", 1, "body[1]"],
    ],
  );
});
