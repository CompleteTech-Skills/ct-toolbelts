import assert from "node:assert/strict";
import test from "node:test";
import {
  auditPickerSelectReachableOptions,
  auditSelectReachableOptions,
} from "../packages/picker/src/picker-select-reachable-options.ts";
import { el, renderNodes } from "../packages/picker/src/picker-view.ts";

const form = (attrs, ...children) => el("form", attrs, ...children);
const select = (attrs, ...options) => el("select", attrs, ...options);
const option = (attrs, text) => el("option", attrs, text);

test("initially empty select fails and passes once populated with a usable option", () => {
  const emptyTree = [
    form(
      { id: "belt-form" },
      el("label", { for: "belt-select" }, "Belt"),
      select({ id: "belt-select", name: "belt" }),
    ),
  ];

  // Ensure fixtures use only supported picker elements and attributes.
  assert.match(renderNodes(emptyTree), /<select id="belt-select"/);

  assert.deepEqual(auditSelectReachableOptions(emptyTree, "picker"), [
    {
      view: "picker",
      label: "Belt",
      form: "belt-form",
      formIndex: 0,
      reason: "no-options",
      multiple: false,
      required: false,
      message:
        'Select "Belt" in form "belt-form" is enabled but has no options.',
    },
  ]);

  const populatedTree = [
    form(
      { id: "belt-form" },
      el("label", { for: "belt-select" }, "Belt"),
      select(
        { id: "belt-select", name: "belt" },
        option({ value: "testing" }, "Testing"),
      ),
    ),
  ];

  assert.match(renderNodes(populatedTree), /<option value="testing">Testing/);
  assert.deepEqual(auditSelectReachableOptions(populatedTree, "picker"), []);
});

test("reports selects whose only options are disabled or hidden", () => {
  const tree = [
    form(
      { id: "source-form" },
      el("label", { for: "disabled-only" }, "Disabled source"),
      select(
        { id: "disabled-only" },
        option({ value: "a", disabled: true }, "Alpha"),
        option({ value: "b", disabled: true }, "Beta"),
      ),
      el("label", { for: "hidden-only" }, "Hidden source"),
      select(
        { id: "hidden-only" },
        option({ value: "c", hidden: true }, "Gamma"),
        option({ value: "d", "aria-hidden": "true" }, "Delta"),
      ),
      el("label", { for: "mixed-unusable" }, "Mixed unusable"),
      select(
        { id: "mixed-unusable" },
        option({ value: "e", disabled: true }, "Epsilon"),
        option({ value: "f", hidden: true }, "Zeta"),
      ),
    ),
  ];

  assert.match(renderNodes(tree), /hidden/);
  const issues = auditSelectReachableOptions(tree, "sources");
  assert.deepEqual(
    issues.map(({ label, reason }) => ({ label, reason })),
    [
      { label: "Disabled source", reason: "no-usable-options" },
      { label: "Hidden source", reason: "no-usable-options" },
      { label: "Mixed unusable", reason: "no-usable-options" },
    ],
  );
});

test("allows a selected disabled option beside usable alternatives", () => {
  const tree = [
    form(
      { id: "version-form" },
      el("label", { for: "version" }, "Version"),
      select(
        { id: "version", required: true },
        option(
          { value: "1.0.0", selected: true, disabled: true },
          "1.0.0 (removed)",
        ),
        option({ value: "1.1.0" }, "1.1.0"),
      ),
    ),
  ];

  assert.match(renderNodes(tree), /selected disabled/);
  assert.deepEqual(auditSelectReachableOptions(tree, "versions"), []);
});

test("handles single vs multiple selection for empty placeholders", () => {
  const tree = [
    form(
      { id: "choice-form" },
      el("label", { for: "req-single" }, "Required single"),
      select(
        { id: "req-single", required: true },
        option({ value: "" }, "Choose one"),
        option({ value: "old", disabled: true }, "Old option"),
      ),
      el("label", { for: "aria-req-single" }, "ARIA required single"),
      select(
        { id: "aria-req-single", "aria-required": "true" },
        option({}, ""),
      ),
      el("label", { for: "opt-single" }, "Optional single"),
      select({ id: "opt-single" }, option({ value: "" }, "Any")),
      el("label", { for: "req-multi" }, "Required multiple"),
      select(
        { id: "req-multi", multiple: true, required: true },
        option({ value: "" }, "Default"),
      ),
      el("label", { for: "req-multi-disabled" }, "Disabled multiple"),
      select(
        { id: "req-multi-disabled", multiple: true, required: true },
        option({ value: "a", disabled: true }, "Alpha"),
      ),
    ),
  ];

  assert.match(renderNodes(tree), /multiple/);
  const issues = auditSelectReachableOptions(tree, "choices");
  assert.deepEqual(
    issues.map(({ label, reason, multiple, required }) => ({
      label,
      reason,
      multiple,
      required,
    })),
    [
      {
        label: "Required single",
        reason: "only-empty-placeholder",
        multiple: false,
        required: true,
      },
      {
        label: "ARIA required single",
        reason: "only-empty-placeholder",
        multiple: false,
        required: true,
      },
      {
        label: "Disabled multiple",
        reason: "no-usable-options",
        multiple: true,
        required: true,
      },
    ],
  );
});

test("respects intentionally disabled controls, disabled fieldsets, and first legend exception", () => {
  const tree = [
    form(
      { id: "fieldset-form" },
      el("label", {}, "Directly disabled", select({ disabled: true })),
      el(
        "fieldset",
        { disabled: true },
        el(
          "legend",
          {},
          el("label", { for: "legend-one" }, "First legend select"),
          select({ id: "legend-one" }),
        ),
        el(
          "legend",
          {},
          el("label", { for: "legend-two" }, "Second legend select"),
          select({ id: "legend-two" }),
        ),
        el("label", { for: "fieldset-body" }, "Fieldset body select"),
        select({ id: "fieldset-body" }),
      ),
      el(
        "fieldset",
        { disabled: true },
        el(
          "legend",
          {},
          el(
            "fieldset",
            { disabled: true },
            el("label", { for: "nested-disabled" }, "Nested disabled"),
            select({ id: "nested-disabled" }),
          ),
        ),
      ),
      el(
        "div",
        { hidden: true },
        el("label", { for: "hidden-container" }, "Hidden section"),
        select({ id: "hidden-container" }),
      ),
    ),
  ];

  assert.match(renderNodes(tree), /<fieldset disabled>/);
  const issues = auditSelectReachableOptions(tree, "disabled-cases");
  assert.deepEqual(
    issues.map(({ label, reason }) => ({ label, reason })),
    [{ label: "First legend select", reason: "no-options" }],
  );
});

test("distinguishes identical visible labels on separate forms", () => {
  const tree = [
    form(
      { "aria-label": "Install form" },
      el("label", { for: "scope-1" }, "Scope"),
      select({ id: "scope-1" }),
    ),
    form(
      { "aria-label": "Update form" },
      el("label", { for: "scope-2" }, "Scope"),
      select(
        { id: "scope-2" },
        option({ value: "x", disabled: true }, "Unavailable"),
      ),
    ),
    form({}, el("label", {}, "Scope", select({ name: "scope" }))),
    form(
      {},
      el(
        "label",
        {},
        "Scope",
        select({ name: "scope" }, option({ value: "ok" }, "OK")),
      ),
    ),
  ];

  const issues = auditSelectReachableOptions(tree, "multi-form");
  assert.deepEqual(
    issues.map(({ label, form: formId, formIndex, reason }) => ({
      label,
      form: formId,
      formIndex,
      reason,
    })),
    [
      {
        label: "Scope",
        form: "Install form",
        formIndex: 0,
        reason: "no-options",
      },
      {
        label: "Scope",
        form: "Update form",
        formIndex: 1,
        reason: "no-usable-options",
      },
      {
        label: "Scope",
        form: "form #3",
        formIndex: 2,
        reason: "no-options",
      },
    ],
  );
});

test("supports auditPickerSelectReachableOptions across named PickerViews", () => {
  const views = [
    {
      name: "empty view",
      view: {
        title: "Empty",
        body: [
          form(
            { id: "f1" },
            el("label", { for: "s1" }, "Format"),
            select({ id: "s1" }),
          ),
        ],
        announcement: null,
      },
    },
    {
      name: "ready view",
      view: {
        title: "Ready",
        body: [
          form(
            { id: "f2" },
            el("label", { for: "s2" }, "Format"),
            select({ id: "s2" }, option({ value: "yaml" }, "YAML")),
          ),
        ],
        announcement: null,
      },
    },
  ];

  const issues = auditPickerSelectReachableOptions(views);
  assert.equal(issues.length, 1);
  assert.equal(issues[0].view, "empty view");
  assert.equal(issues[0].label, "Format");
  assert.equal(issues[0].form, "f1");
});
