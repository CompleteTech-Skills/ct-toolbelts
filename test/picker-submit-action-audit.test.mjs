import assert from "node:assert/strict";
import test from "node:test";
import { auditPickerSubmitActions } from "../packages/picker/src/picker-submit-action-audit.ts";
import { saveQuestionView } from "../packages/picker/src/save-belt-screen.ts";
import { updateBeltView } from "../packages/picker/src/update-belt-screen.ts";
import { el } from "../packages/picker/src/picker-view.ts";

const form = (id, ...buttons) =>
  el(
    "form",
    {},
    el("input", { type: "hidden", name: "action", value: "handle-row" }),
    el("input", { type: "hidden", name: "row", value: id }),
    ...buttons,
  );
const button = (label, attrs = {}) =>
  el("button", { type: "submit", ...attrs }, label);
const view = (...forms) => ({
  title: "Audit",
  body: forms,
  announcement: null,
});

test("reports differently labelled buttons that submit identical values, including unnamed buttons", () => {
  const problems = auditPickerSubmitActions(
    view(
      form(
        "one",
        button("Approve", { name: "choice", value: "same" }),
        button("Continue", { name: "choice", value: "same" }),
      ),
    ),
  );
  assert.equal(problems.length, 1);
  assert.equal(problems[0].handler, "handle-row");
  assert.match(problems[0].message, /Approve/);
  assert.match(problems[0].message, /Continue/);

  const unnamed = auditPickerSubmitActions(
    view(form("one", button("First"), button("Second"))),
  );
  assert.equal(unnamed.length, 1);
  assert.match(unnamed[0].message, /First.*Second/);
});

test("ignores distinct choices, disabled buttons, and equivalent actions on separate rows", () => {
  const problems = auditPickerSubmitActions(
    view(
      form(
        "one",
        button("Save", { name: "choice", value: "save" }),
        button("Cancel", { name: "choice", value: "cancel" }),
        button("Unavailable", {
          name: "choice",
          value: "save",
          disabled: true,
        }),
      ),
      form(
        "two",
        button("Save", { name: "choice", value: "save" }),
        button("Cancel", { name: "choice", value: "cancel" }),
      ),
    ),
  );
  assert.deepEqual(problems, []);
});

test("ignores disabled attributes with string values on buttons and hidden inputs", () => {
  const problems = auditPickerSubmitActions(
    view(
      el(
        "form",
        {},
        el("input", {
          type: "hidden",
          name: "choice",
          value: "baseline",
          disabled: "",
        }),
        button("Save", { name: "choice", value: "selected" }),
        button("Unavailable", {
          name: "choice",
          value: "selected",
          disabled: "disabled",
        }),
      ),
    ),
  );
  assert.deepEqual(problems, []);
});

test("omits a string-disabled hidden field when comparing button submissions", () => {
  const problems = auditPickerSubmitActions(
    view(
      el(
        "form",
        {},
        button("Before", { name: "choice", value: "selected" }),
        el("input", {
          type: "hidden",
          name: "choice",
          value: "baseline",
          disabled: "",
        }),
        button("After", { name: "choice", value: "selected" }),
      ),
    ),
  );
  assert.equal(problems.length, 1);
  assert.deepEqual(
    [problems[0].firstLabel, problems[0].secondLabel],
    ["Before", "After"],
  );
});

test("ignores disabled fieldset controls except controls inside its first legend", () => {
  const disabledFieldset = el(
    "fieldset",
    { disabled: "" },
    el(
      "legend",
      {},
      button("Legend action", { name: "choice", value: "same" }),
    ),
    button("Unavailable", { name: "choice", value: "same" }),
    el("input", { type: "hidden", name: "choice", value: "baseline" }),
  );
  const problems = auditPickerSubmitActions(
    view(
      el(
        "form",
        {},
        button("Save", { name: "choice", value: "same" }),
        disabledFieldset,
      ),
    ),
  );
  assert.deepEqual(
    problems.map(({ firstLabel, secondLabel }) => [firstLabel, secondLabel]),
    [["Save", "Legend action"]],
  );
});

test("keeps submitter values in tree order around hidden fields", () => {
  const problems = auditPickerSubmitActions(
    view(
      el(
        "form",
        {},
        button("Before", { name: "choice", value: "selected" }),
        el("input", { type: "hidden", name: "choice", value: "baseline" }),
        button("After", { name: "choice", value: "selected" }),
      ),
    ),
  );
  assert.deepEqual(problems, []);
});

test("audits the real save and update forms without reporting their distinct choices", () => {
  const save = saveQuestionView({
    suggestedName: "example",
    items: [],
    choices: ["save", "not-now", "never-in-project"],
  });
  const update = updateBeltView({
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
  assert.deepEqual(auditPickerSubmitActions(save), []);
  assert.deepEqual(auditPickerSubmitActions(update), []);
});

test("hidden action fields distinguish handlers and button labels are visible in diagnostics", () => {
  const bad = view(
    el(
      "form",
      {},
      el("input", { type: "hidden", name: "action", value: "update" }),
      el("button", { type: "submit" }, el("strong", {}, "Keep")),
      el("button", { type: "submit" }, "Skip"),
    ),
  );
  const [problem] = auditPickerSubmitActions(bad);
  assert.ok(problem);
  assert.equal(problem.firstLabel, "Keep");
  assert.equal(problem.secondLabel, "Skip");
  assert.match(problem.message, /Keep/);
  assert.match(problem.message, /Skip/);
});
