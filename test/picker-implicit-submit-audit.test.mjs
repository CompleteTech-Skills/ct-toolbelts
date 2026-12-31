import assert from "node:assert/strict";
import test from "node:test";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";
import { offerBeltUpdate } from "../packages/core/src/belt-update-offer.ts";
import { saveQuestionView } from "../packages/picker/src/save-belt-screen.ts";
import { updateBeltView } from "../packages/picker/src/update-belt-screen.ts";
import { el } from "../packages/picker/src/picker-view.ts";
import { auditPickerImplicitSubmit } from "../packages/picker/src/picker-implicit-submit-audit.ts";

const TIME = "2026-12-30T10:00:00.000Z";
const skill = {
  kind: "skill",
  name: "site-check",
  repo: "github.com/example-org/sample-skills",
  path: "skills/site-check",
  commit: "a".repeat(40),
};
const question = buildSaveQuestion({
  candidates: [{ ref: { kind: "skill", id: "skill:site-check" }, item: skill }],
  events: [
    {
      type: "load",
      item: { kind: "skill", id: "skill:site-check" },
      cause: "user",
      time: TIME,
      round: 1,
    },
  ],
  job: "Check a site",
  takenNames: [],
});

function updateOffer() {
  const belt = {
    format_version: 1,
    name: "site-check",
    version: "1.0.0",
    description: "Check a site.",
    license: "CC-BY-4.0",
    tasks: ["check a site"],
    category: "testing-and-quality",
    items: [skill],
  };
  const entry = {
    id: "saved",
    origin: "saved",
    storedAt: TIME,
    name: belt.name,
    version: belt.version,
    text: JSON.stringify(belt),
  };
  const next = {
    ...skill,
    name: "link-audit",
    path: "skills/link-audit",
    commit: "b".repeat(40),
  };
  return offerBeltUpdate(entry, belt, [next]);
}

test("audits real save and update views for implicit defaults and validation", () => {
  const save = auditPickerImplicitSubmit(
    saveQuestionView(question, { name: "" }),
  )[0];
  assert.equal(save.defaultAction, "Save");
  assert.deepEqual(save.enter, {
    submits: false,
    action: "Save",
    reason: "required-field",
  });
  assert.deepEqual(
    save.explicitActions.map((action) => [
      action.label,
      action.bypassesValidation,
    ]),
    [
      ["Save", false],
      ["Not now", true],
      ["Don’t ask in this project", true],
    ],
  );

  const update = auditPickerImplicitSubmit(
    updateBeltView(updateOffer(), { name: "", requiresFreshOffer: true }),
  )[0];
  assert.equal(update.defaultAction, "Save as new");
  assert.deepEqual(update.enter, {
    submits: false,
    action: "Save as new",
    reason: "required-field",
  });
  assert.equal(update.explicitActions[1].disabled, true);
  assert.equal(update.explicitActions[1].bypassesValidation, true);
});

test("finds the first default by document order and reflects button reordering", () => {
  const make = (first) => ({
    title: "Fixture",
    announcement: null,
    body: [
      el(
        "form",
        { id: "f" },
        el("input", { type: "text", name: "query" }),
        first,
        el("button", { type: "submit" }, "Second"),
      ),
    ],
  });
  const first = el("button", { type: "submit" }, "First");
  assert.equal(
    auditPickerImplicitSubmit(make(first))[0].defaultAction,
    "First",
  );
  assert.equal(
    auditPickerImplicitSubmit(
      make(el("button", { type: "submit" }, "Moved")),
    )[0].defaultAction,
    "Moved",
  );
  assert.equal(
    auditPickerImplicitSubmit({
      title: "Fixture",
      announcement: null,
      body: [
        el(
          "form",
          { id: "f" },
          el("button", { type: "submit" }, "Second"),
          first,
        ),
      ],
    })[0].defaultAction,
    "Second",
  );
});

test("includes an associated external default and reports a disabled default without skipping it", () => {
  const view = {
    title: "Fixture",
    announcement: null,
    body: [
      el(
        "button",
        { type: "submit", form: "f", disabled: true },
        "Unavailable",
      ),
      el(
        "form",
        { id: "f" },
        el("input", { type: "text", name: "name" }),
        el("button", { type: "submit" }, "Later"),
      ),
      el("input", {
        type: "text",
        name: "external-name",
        form: "g",
        required: true,
      }),
      el("form", { id: "g" }, el("button", { type: "submit" }, "Save")),
    ],
  };
  assert.deepEqual(auditPickerImplicitSubmit(view)[0], {
    formIndex: 0,
    defaultAction: "Unavailable",
    defaultDisabled: true,
    textFields: 1,
    enter: {
      submits: false,
      action: "Unavailable",
      reason: "disabled-default",
    },
    explicitActions: [
      { label: "Unavailable", disabled: true, bypassesValidation: false },
      { label: "Later", disabled: false, bypassesValidation: false },
    ],
  });
  assert.deepEqual(auditPickerImplicitSubmit(view)[1].enter, {
    submits: false,
    action: "Save",
    reason: "required-field",
  });
});

test("treats present boolean attributes as set regardless of their string value", () => {
  const view = {
    title: "Fixture",
    announcement: null,
    body: [
      el(
        "form",
        {},
        el("input", { type: "text", name: "one" }),
        el("button", { type: "submit", disabled: "" }, "Empty disabled"),
      ),
      el(
        "form",
        {},
        el("input", { type: "text", name: "two" }),
        el("button", { type: "submit", disabled: "disabled" }, "Disabled"),
      ),
      el(
        "form",
        {},
        el("input", { type: "text", name: "required", required: true }),
        el("button", { type: "submit", formnovalidate: "" }, "Skip validation"),
      ),
      el(
        "form",
        {},
        el("input", {
          type: "checkbox",
          name: "choice",
          required: true,
          checked: "",
        }),
        el("button", { type: "submit" }, "Save checkbox"),
      ),
      el(
        "form",
        {},
        el(
          "select",
          { name: "choice", required: true },
          el("option", { value: "yes", selected: "" }, "Yes"),
        ),
        el("button", { type: "submit" }, "Save select"),
      ),
    ],
  };
  const [emptyDisabled, disabled, noValidate, checked, selected] =
    auditPickerImplicitSubmit(view);
  assert.equal(emptyDisabled.defaultDisabled, true);
  assert.equal(emptyDisabled.enter.reason, "disabled-default");
  assert.equal(disabled.defaultDisabled, true);
  assert.equal(disabled.enter.reason, "disabled-default");
  assert.equal(noValidate.enter.submits, true);
  assert.equal(noValidate.explicitActions[0].bypassesValidation, true);
  assert.equal(checked.enter.submits, true);
  assert.equal(selected.enter.submits, true);
});

test("a default action permits Enter regardless of blocking field count", () => {
  const view = {
    title: "Fixture",
    announcement: null,
    body: [
      el(
        "form",
        {},
        el("input", { type: "text", name: "one" }),
        el("button", { type: "submit" }, "Go"),
      ),
      el(
        "form",
        {},
        el("input", { type: "text", name: "one" }),
        el("input", { type: "search", name: "two" }),
        el("button", { type: "submit" }, "Blocked"),
      ),
    ],
  };
  const [single, multiple] = auditPickerImplicitSubmit(view);
  assert.deepEqual(single.enter, {
    submits: true,
    action: "Go",
    reason: "default-action",
  });
  assert.deepEqual(multiple.enter, {
    submits: true,
    action: "Blocked",
    reason: "default-action",
  });
});

test("a required radio group is satisfied by a checked radio of its form", () => {
  const view = {
    title: "Fixture",
    announcement: null,
    body: [
      el(
        "form",
        { id: "approval" },
        el("input", {
          type: "radio",
          name: "setting",
          value: "once",
          required: true,
        }),
        el("input", {
          type: "radio",
          name: "setting",
          value: "always",
          required: true,
          checked: true,
        }),
        el("button", { type: "submit" }, "Continue"),
      ),
      el("input", {
        type: "radio",
        name: "setting",
        value: "external",
        required: true,
        form: "other",
      }),
      el("form", { id: "other" }, el("button", { type: "submit" }, "Other")),
    ],
  };

  const [approval, other] = auditPickerImplicitSubmit(view);
  assert.deepEqual(approval.enter, {
    submits: true,
    action: "Continue",
    reason: "default-action",
  });
  assert.deepEqual(other.enter, {
    submits: false,
    action: "Other",
    reason: "required-field",
  });
});
