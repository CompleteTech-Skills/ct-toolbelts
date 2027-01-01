import test from "node:test";
import assert from "node:assert/strict";
import { auditPickerErrorSummaryNavigation } from "../packages/picker/src/picker-error-summary-navigation.ts";
import { el } from "../packages/picker/src/picker-view.ts";

const view = (...body) => ({ title: "Validation", body, announcement: null });
const field = (id, name, messageId, label) => [
  el("label", { for: id }, label),
  el("input", {
    id,
    name,
    "aria-invalid": "true",
    "aria-describedby": messageId,
  }),
  el(
    "p",
    { id: messageId, class: "error" },
    `${label} is outside the allowed range.`,
  ),
];
const summary = (...items) =>
  el(
    "div",
    { id: "errors", class: "error-summary", role: "alert" },
    el("h2", {}, "There are errors"),
    el("ul", {}, ...items.map((item) => el("li", {}, item))),
  );

test("links an ordering error for two score limits to both labelled fields", () => {
  const [warningLabel, warning, warningError] = field(
    "warning",
    "warning",
    "warning-error",
    "Warning limit",
  );
  const [slowLabel, slow, slowError] = field(
    "slow-down",
    "slowDown",
    "slow-error",
    "Slow down limit",
  );
  const result = auditPickerErrorSummaryNavigation(
    view(
      summary(
        el(
          "a",
          { href: "#warning" },
          "Warning limit must be lower than slow down limit.",
        ),
        el(
          "a",
          { href: "#slow-down" },
          "Slow down limit must be greater than the warning limit.",
        ),
      ),
      el(
        "form",
        { id: "score-settings" },
        warningLabel,
        warning,
        warningError,
        slowLabel,
        slow,
        slowError,
      ),
    ),
  );

  assert.deepEqual(result.problems, []);
  assert.deepEqual(
    result.controls.map(({ fieldId }) => fieldId),
    ["warning", "slow-down"],
  );
  assert.match(result.controls[0].message, /lower than slow down limit/);
});

test("reports an actionable problem when a summary target has no associated readable error", () => {
  const result = auditPickerErrorSummaryNavigation(
    view(
      summary(el("a", { href: "#email" }, "Enter a valid email address.")),
      el(
        "form",
        {},
        el("label", { for: "email" }, "Email address"),
        el("input", { id: "email", name: "email" }),
      ),
    ),
  );

  assert.deepEqual(result.controls, []);
  assert.equal(result.problems.length, 1);
  assert.equal(result.problems[0].kind, "missing-associated-error");
  assert.match(result.problems[0].message, /Email address/);
});

test("keeps repeated messages in separate forms bound to their own controls", () => {
  const one = field("email-one", "email", "email-error-one", "Email");
  const two = field("email-two", "email", "email-error-two", "Email");
  const result = auditPickerErrorSummaryNavigation(
    view(
      el(
        "form",
        { id: "first" },
        summary(el("a", { href: "#email-one" }, "Enter a valid email.")),
        ...one,
      ),
      el(
        "form",
        { id: "second" },
        summary(el("a", { href: "#email-two" }, "Enter a valid email.")),
        ...two,
      ),
    ),
  );

  assert.deepEqual(result.problems, []);
  assert.deepEqual(
    result.controls.map(({ formId, fieldId }) => [formId, fieldId]),
    [
      ["first", "email-one"],
      ["second", "email-two"],
    ],
  );
});

test("reports hidden, missing and ambiguous targets and retains a form-level error", () => {
  const result = auditPickerErrorSummaryNavigation(
    view(
      summary(
        el("a", { href: "#hidden" }, "Hidden field is required."),
        el("a", { href: "#missing" }, "Missing field is required."),
        el("a", { href: "#duplicate" }, "Duplicate field is required."),
        el("p", { class: "error" }, "The form could not be saved."),
      ),
      el(
        "form",
        {},
        el("label", { for: "hidden" }, "Hidden field"),
        el("input", {
          id: "hidden",
          hidden: true,
          "aria-describedby": "hidden-error",
        }),
        el("p", { id: "hidden-error", class: "error" }, "Required."),
        el("label", { for: "duplicate" }, "First duplicate"),
        el("input", { id: "duplicate", "aria-describedby": "duplicate-error" }),
        el("p", { id: "duplicate-error", class: "error" }, "Required."),
        el("label", { for: "duplicate" }, "Second duplicate"),
        el("input", { id: "duplicate" }),
      ),
    ),
  );

  assert.deepEqual(
    result.controls.map(({ scope, message }) => [scope, message]),
    [["form", "The form could not be saved."]],
  );
  assert.deepEqual(
    result.problems.map(({ kind }) => kind),
    ["hidden-target", "missing-target", "ambiguous-target"],
  );
});

test("a corrected submission with one remaining error yields one control", () => {
  const onlyRemaining = field(
    "slow-down",
    "slowDown",
    "slow-error",
    "Slow down limit",
  );
  const result = auditPickerErrorSummaryNavigation(
    view(
      summary(
        el(
          "a",
          { href: "#slow-down" },
          "Slow down limit must be at least ten.",
        ),
      ),
      el("form", { id: "score-settings" }, ...onlyRemaining),
    ),
  );

  assert.deepEqual(result.problems, []);
  assert.deepEqual(
    result.controls.map(({ fieldId }) => fieldId),
    ["slow-down"],
  );
});

test("uses the accessible name reference helper to reject a broken explicit name", () => {
  const result = auditPickerErrorSummaryNavigation(
    view(
      summary(el("a", { href: "#field" }, "Value is invalid.")),
      el(
        "form",
        {},
        el("input", {
          id: "field",
          "aria-labelledby": "missing-name",
          "aria-describedby": "field-error",
        }),
        el("p", { id: "field-error", class: "error" }, "Value is invalid."),
      ),
    ),
  );

  assert.equal(result.controls.length, 0);
  assert.equal(result.problems[0].kind, "missing-label");
});
