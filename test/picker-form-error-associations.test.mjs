import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_SCORE_SETTINGS } from "../packages/core/src/score-settings.ts";
import { contextSizeView } from "../packages/picker/src/context-size-view.ts";
import {
  auditPickerFormErrors,
  findFormErrorProblems,
  FORM_ERROR_AUDIT_LIMITS,
} from "../packages/picker/src/picker-form-error-associations.ts";
import { el } from "../packages/picker/src/picker-view.ts";
import { scoreSettingsView } from "../packages/picker/src/score-settings-view.ts";

const view = (...body) => ({ title: "Picker", body, announcement: null });

test("documents structural audit limits on every report", () => {
  assert.ok(Array.isArray(FORM_ERROR_AUDIT_LIMITS));
  assert.ok(FORM_ERROR_AUDIT_LIMITS.length >= 3);
  const report = auditPickerFormErrors(view());
  assert.deepEqual(report.limits, FORM_ERROR_AUDIT_LIMITS);
  assert.equal(report.formsInspected, 0);
  assert.equal(report.invalidFieldsInspected, 0);
  assert.deepEqual(report.problems, []);
});

test("flags actual context-size correction view and clears on corrected submission", () => {
  const key = { agent: "demo-agent", model: "demo-model" };
  const errorView = contextSizeView(
    key,
    { state: "set", tokens: 999999 },
    "Enter a whole number using digits only.",
  );

  const inferred = auditPickerFormErrors(errorView);
  assert.equal(inferred.formsInspected, 2);
  assert.equal(inferred.invalidFieldsInspected, 1);
  assert.deepEqual(inferred.problems, []);

  const unassociatedView = view(
    el(
      "form",
      { id: "unassociated-context-size" },
      el("label", { for: "context-size" }, "Context size in tokens"),
      el("input", {
        id: "context-size",
        name: "tokens",
        type: "number",
        "aria-invalid": "true",
      }),
      el("p", { class: "error" }, "Enter a whole number using digits only."),
    ),
  );
  const unassociated = auditPickerFormErrors(unassociatedView);
  assert.equal(unassociated.problems.length, 1);
  assert.equal(unassociated.problems[0].kind, "missing-error-association");
  assert.equal(unassociated.problems[0].field.id, "context-size");
  assert.equal(unassociated.problems[0].field.name, "tokens");
  assert.equal(unassociated.problems[0].association, "none");

  const serialized = JSON.stringify(inferred);
  assert.doesNotMatch(serialized, /999999/);
  assert.equal("value" in unassociated.problems[0].field, false);

  const explicit = findFormErrorProblems(errorView, {
    invalidFieldIds: ["context-size"],
  });
  assert.deepEqual(explicit, []);

  const skippedInference = auditPickerFormErrors(errorView, {
    inferInvalidFieldsFromView: false,
  });
  assert.equal(skippedInference.invalidFieldsInspected, 1);
  assert.deepEqual(skippedInference.problems, []);

  const correctedView = contextSizeView(key, { state: "set", tokens: 128000 });
  const corrected = auditPickerFormErrors(correctedView);
  assert.equal(corrected.invalidFieldsInspected, 0);
  assert.deepEqual(corrected.problems, []);
});

test("flags actual score-settings correction view without leaking entered values", () => {
  const submitted = {
    warning: ["75"],
    slowDown: ["20"],
    strongWarning: ["10"],
    multiplier: ["synthetic-secret-value"],
  };
  const errorView = scoreSettingsView(
    DEFAULT_SCORE_SETTINGS,
    [
      "Warning limit must be less than slow down limit.",
      "Multiplier must be a plain decimal number.",
    ],
    submitted,
  );

  const report = auditPickerFormErrors(errorView);
  assert.equal(report.formsInspected, 2);
  assert.equal(report.invalidFieldsInspected, 4);
  assert.equal(report.problems.length, 4);
  assert.deepEqual(
    report.problems.map((problem) => problem.field.id),
    [
      "score-setting-warning",
      "score-setting-slowDown",
      "score-setting-strongWarning",
      "score-setting-multiplier",
    ],
  );
  for (const problem of report.problems) {
    assert.equal(problem.kind, "missing-error-association");
    assert.equal("value" in problem.field, false);
  }

  const serialized = JSON.stringify(report);
  assert.doesNotMatch(serialized, /synthetic-secret-value/);
  assert.doesNotMatch(serialized, /\b75\b/);

  const targeted = auditPickerFormErrors(errorView, {
    invalidFieldIds: ["score-setting-multiplier"],
  });
  assert.equal(targeted.invalidFieldsInspected, 1);
  assert.equal(targeted.problems.length, 1);
  assert.equal(targeted.problems[0].field.name, "multiplier");

  const correctedView = scoreSettingsView(DEFAULT_SCORE_SETTINGS, []);
  const corrected = auditPickerFormErrors(correctedView);
  assert.equal(corrected.invalidFieldsInspected, 0);
  assert.deepEqual(corrected.problems, []);
});

test("accepts valid visible specific associations via errormessage, describedby, and label", () => {
  const candidate = view(
    el(
      "form",
      { id: "accessible-form" },
      el("label", { for: "field-a" }, "Field A"),
      el("input", {
        id: "field-a",
        name: "alpha",
        type: "text",
        value: "private-a",
        "aria-invalid": "true",
        "aria-errormessage": "error-a",
      }),
      el("p", { id: "error-a", class: "error" }, "Enter a valid Field A."),
      el("label", { for: "field-b" }, "Field B"),
      el("input", {
        id: "field-b",
        name: "beta",
        type: "text",
        value: "private-b",
        "aria-invalid": "true",
        "aria-describedby": "error-b",
      }),
      el("span", { id: "error-b", role: "alert" }, "Field B is required."),
      el(
        "label",
        { for: "field-c" },
        "Field C ",
        el("span", { class: "error" }, "Field C must be positive."),
      ),
      el("input", {
        id: "field-c",
        name: "gamma",
        type: "number",
        value: "-5",
        "aria-invalid": "true",
      }),
    ),
  );

  const report = auditPickerFormErrors(candidate);
  assert.equal(report.formsInspected, 1);
  assert.equal(report.invalidFieldsInspected, 3);
  assert.deepEqual(report.problems, []);
});

test("detects missing, hidden, and empty referenced error messages", () => {
  const candidate = view(
    el(
      "form",
      { id: "broken-targets" },
      el("label", { for: "missing-ref" }, "Missing ref"),
      el("input", {
        id: "missing-ref",
        name: "one",
        "aria-invalid": "true",
        "aria-errormessage": "does-not-exist",
      }),
      el("label", { for: "hidden-ref" }, "Hidden ref"),
      el("input", {
        id: "hidden-ref",
        name: "two",
        "aria-invalid": "true",
        "aria-describedby": "hidden-msg",
      }),
      el("p", { id: "hidden-msg", class: "error", hidden: true }, "Too short."),
      el("label", { for: "aria-hidden-ref" }, "Aria-hidden ref"),
      el("input", {
        id: "aria-hidden-ref",
        name: "three",
        "aria-invalid": "true",
        "aria-describedby": "aria-hidden-msg",
      }),
      el(
        "div",
        { "aria-hidden": "true" },
        el("p", { id: "aria-hidden-msg", class: "error" }, "Not visible."),
      ),
      el("label", { for: "empty-ref" }, "Empty ref"),
      el("input", {
        id: "empty-ref",
        name: "four",
        "aria-invalid": "true",
        "aria-errormessage": "empty-msg",
      }),
      el("p", { id: "empty-msg", class: "error" }, "   "),
      el(
        "label",
        { for: "hidden-label-error" },
        "Label error ",
        el("span", { class: "error", hidden: true }, "Hidden inline error."),
      ),
      el("input", {
        id: "hidden-label-error",
        name: "five",
        "aria-invalid": "true",
      }),
    ),
  );

  const report = auditPickerFormErrors(candidate);
  assert.equal(report.invalidFieldsInspected, 5);
  assert.deepEqual(
    report.problems.map((problem) => [
      problem.field.id,
      problem.kind,
      problem.association,
      problem.targetId,
    ]),
    [
      [
        "missing-ref",
        "missing-error-target",
        "aria-errormessage",
        "does-not-exist",
      ],
      ["hidden-ref", "hidden-error-message", "aria-describedby", "hidden-msg"],
      [
        "aria-hidden-ref",
        "hidden-error-message",
        "aria-describedby",
        "aria-hidden-msg",
      ],
      ["empty-ref", "empty-error-message", "aria-errormessage", "empty-msg"],
      ["hidden-label-error", "hidden-error-message", "label", null],
    ],
  );
});

test("does not treat plain hints or hidden marked children as error feedback", () => {
  const candidate = view(
    el(
      "form",
      {},
      el("label", { for: "hint-only" }, "Work email"),
      el("input", {
        id: "hint-only",
        name: "email",
        "aria-invalid": "true",
        "aria-describedby": "email-hint",
      }),
      el("p", { id: "email-hint" }, "Required. Use your work email."),
      el("label", { for: "hint-only-error-message" }, "Work email"),
      el("input", {
        id: "hint-only-error-message",
        name: "work-email",
        "aria-invalid": "true",
        "aria-errormessage": "work-email-hint",
      }),
      el("p", { id: "work-email-hint" }, "Required. Use your work email."),
      el("label", { for: "hidden-child" }, "Phone"),
      el("input", {
        id: "hidden-child",
        name: "phone",
        "aria-invalid": "true",
        "aria-describedby": "phone-description",
      }),
      el(
        "p",
        { id: "phone-description" },
        "Use digits only. ",
        el("span", { class: "error", hidden: true }, "Wrong number."),
      ),
    ),
  );

  const report = auditPickerFormErrors(candidate);
  assert.deepEqual(
    report.problems.map((problem) => [
      problem.field.id,
      problem.kind,
      problem.association,
    ]),
    [
      ["hint-only", "missing-error-association", "none"],
      ["hint-only-error-message", "missing-error-association", "none"],
      ["hidden-child", "missing-error-association", "none"],
    ],
  );
});

test("distinguishes repeated forms and checks only invalid forms and fields", () => {
  const repeated = view(
    el(
      "form",
      { id: "form-first" },
      el("label", { for: "email-1" }, "Email"),
      el("input", {
        id: "email-1",
        name: "email",
        value: "first-secret@example.test",
        "aria-invalid": "true",
      }),
      el("p", { class: "error" }, "Enter a valid email address."),
    ),
    el(
      "form",
      { id: "form-second" },
      el("label", { for: "email-2" }, "Email"),
      el("input", {
        id: "email-2",
        name: "email",
        value: "valid@example.test",
      }),
    ),
  );

  const report = auditPickerFormErrors(repeated);
  assert.equal(report.formsInspected, 2);
  assert.equal(report.invalidFieldsInspected, 1);
  assert.equal(report.problems.length, 1);
  assert.equal(report.problems[0].field.formIndex, 0);
  assert.equal(report.problems[0].field.formId, "form-first");
  assert.equal(report.problems[0].field.id, "email-1");
  assert.doesNotMatch(JSON.stringify(report), /first-secret@example\.test/);

  const selected = auditPickerFormErrors(repeated, {
    invalidFields: [{ formId: "form-second", name: "email" }],
  });
  assert.equal(selected.invalidFieldsInspected, 2);
  assert.deepEqual(
    selected.problems.map((problem) => problem.field.formId),
    ["form-first", "form-second"],
  );
});

test("handles multiple errors and shared help paragraph accurately", () => {
  const onlySharedHelp = view(
    el("p", { id: "shared-help" }, "Use lowercase letters and digits."),
    el(
      "form",
      { id: "multi-error" },
      el("label", { for: "first-name" }, "First"),
      el("input", {
        id: "first-name",
        name: "first",
        "aria-invalid": "true",
        "aria-describedby": "shared-help",
      }),
      el("label", { for: "second-name" }, "Second"),
      el("input", {
        id: "second-name",
        name: "second",
        "aria-invalid": "true",
        "aria-describedby": "shared-help",
      }),
    ),
  );

  const sharedReport = auditPickerFormErrors(onlySharedHelp);
  assert.equal(sharedReport.invalidFieldsInspected, 2);
  assert.deepEqual(
    sharedReport.problems.map((problem) => [
      problem.field.id,
      problem.kind,
      problem.targetId,
    ]),
    [
      ["first-name", "unspecific-error-message", "shared-help"],
      ["second-name", "unspecific-error-message", "shared-help"],
    ],
  );

  const sharedHelpPlusSpecificErrors = view(
    el("p", { id: "shared-help" }, "Use lowercase letters and digits."),
    el(
      "form",
      { id: "multi-error-fixed" },
      el("label", { for: "first-name" }, "First"),
      el("input", {
        id: "first-name",
        name: "first",
        "aria-invalid": "true",
        "aria-describedby": "shared-help first-error",
      }),
      el("p", { id: "first-error", class: "error" }, "First is invalid."),
      el("label", { for: "second-name" }, "Second"),
      el("input", {
        id: "second-name",
        name: "second",
        "aria-invalid": "true",
        "aria-describedby": "shared-help second-error",
      }),
      el("p", { id: "second-error", class: "error" }, "Second is invalid."),
    ),
  );

  const fixedReport = auditPickerFormErrors(sharedHelpPlusSpecificErrors);
  assert.equal(fixedReport.invalidFieldsInspected, 2);
  assert.deepEqual(fixedReport.problems, []);
});

test("flags shared error containers referenced by multiple fields", () => {
  const sharedError = view(
    el(
      "form",
      {},
      el("p", { id: "shared-err", class: "error" }, "Check both values."),
      el("label", { for: "min-val" }, "Min"),
      el("input", {
        id: "min-val",
        name: "min",
        "aria-invalid": "true",
        "aria-errormessage": "shared-err",
      }),
      el("label", { for: "max-val" }, "Max"),
      el("input", {
        id: "max-val",
        name: "max",
        "aria-invalid": "true",
        "aria-errormessage": "shared-err",
      }),
    ),
  );

  const report = auditPickerFormErrors(sharedError);
  assert.deepEqual(
    report.problems.map((problem) => [problem.field.id, problem.kind]),
    [
      ["min-val", "unspecific-error-message"],
      ["max-val", "unspecific-error-message"],
    ],
  );
});

test("does not collect textarea text inside wrapping label or mutate the view", () => {
  const candidate = view(
    el(
      "form",
      {},
      el(
        "label",
        {},
        "Notes",
        el(
          "textarea",
          {
            id: "notes",
            name: "notes",
            "aria-invalid": "true",
          },
          "entered-sensitive-note",
        ),
      ),
    ),
  );
  const snapshot = structuredClone(candidate);
  const report = auditPickerFormErrors(candidate);

  assert.equal(report.problems.length, 1);
  assert.equal(report.problems[0].field.label, "Notes");
  assert.doesNotMatch(JSON.stringify(report), /entered-sensitive-note/);
  assert.deepEqual(candidate, snapshot);
});
