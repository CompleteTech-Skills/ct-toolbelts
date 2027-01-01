import assert from "node:assert/strict";
import test from "node:test";
import { findKeyboardActionAmbiguities } from "../packages/picker/src/picker-keyboard-action-equivalence.ts";
import {
  checkKeyboardReadingOrder,
  keyboardReadingOrderProblems,
} from "../packages/picker/src/picker-keyboard-reading-order.ts";
import { actionForm, el } from "../packages/picker/src/picker-view.ts";

const view = (...body) => ({
  title: "Native input names",
  body,
  announcement: null,
});

test("uses explicit value for submit, reset, and button inputs and alt for image submitters", () => {
  const tree = view(
    el("input", {
      type: "submit",
      id: "submit-id",
      name: "action",
      value: "  Save   changes  ",
    }),
    el("input", {
      type: "reset",
      id: "reset-id",
      name: "action",
      value: "Clear draft",
    }),
    el("input", {
      type: "button",
      id: "button-id",
      name: "action",
      value: "Preview",
    }),
    el("input", {
      type: "image",
      id: "image-id",
      name: "action",
      src: "go.png",
      value: "unused-image-value",
      alt: "Go now",
    }),
  );

  const report = checkKeyboardReadingOrder(tree);
  assert.equal(report.matchesDocumentOrder, true);
  assert.deepEqual(
    report.documentOrder.map((control) => control.label),
    ["Save changes", "Clear draft", "Preview", "Go now"],
  );
  assert.deepEqual(
    report.keyboardOrder.map((control) => control.label),
    ["Save changes", "Clear draft", "Preview", "Go now"],
  );
});

test("keeps text-like input values out of the report and ignores blank native action labels", () => {
  const tree = view(
    el("input", {
      type: "text",
      name: "query",
      value: "private-search-text",
    }),
    el("input", {
      name: "notes",
      value: "implicit-text-secret",
    }),
    el("input", {
      type: "search",
      name: "filter",
      value: "private-filter-value",
    }),
    el("input", {
      type: "password",
      name: "secret",
      value: "private-password-value",
    }),
    el("input", {
      type: "submit",
      name: "action",
      value: "   ",
      title: "Submit fallback",
    }),
    el("input", {
      type: "image",
      src: "icon.png",
      value: "do-not-use-image-value",
      alt: "   ",
      title: "Image fallback",
    }),
  );

  const report = checkKeyboardReadingOrder(tree);
  assert.deepEqual(
    report.documentOrder.map((control) => control.label),
    ["query", "notes", "filter", "secret", "Submit fallback", "Image fallback"],
  );
  assert.doesNotMatch(
    JSON.stringify(report),
    /private-search-text|implicit-text-secret|private-filter-value|private-password-value|do-not-use-image-value/,
  );
});

test("preserves ARIA and explicit/wrapping label precedence over value and alt", () => {
  const tree = view(
    el("span", { id: "confirm-heading" }, "Confirm selection"),
    el("input", {
      type: "submit",
      "aria-labelledby": "confirm-heading",
      "aria-label": "Ignored aria label",
      value: "Ignored value",
    }),
    el("input", {
      type: "image",
      src: "send.png",
      "aria-label": "Send item",
      alt: "Ignored alt",
    }),
    el("label", { for: "explicit-submit" }, "Explicit label"),
    el("input", {
      id: "explicit-submit",
      type: "submit",
      value: "Ignored submit value",
    }),
    el(
      "label",
      {},
      "Wrapped reset ",
      el("input", {
        type: "reset",
        value: "Ignored reset value",
      }),
    ),
    el("input", {
      type: "button",
      "aria-labelledby": "missing-id",
      value: "Visible button value",
    }),
  );

  const report = checkKeyboardReadingOrder(tree);
  assert.deepEqual(
    report.documentOrder.map((control) => control.label),
    [
      "Confirm selection",
      "Send item",
      "Explicit label",
      "Wrapped reset",
      "Visible button value",
    ],
  );
});

test("handles mixed-case element names and attributes consistently across helpers", () => {
  const tree = view(
    actionForm(
      "review",
      { target: "first-item" },
      el("INPUT", {
        TYPE: "SUBMIT",
        NAME: "action",
        VALUE: "Approve",
      }),
    ),
    actionForm(
      "review",
      { target: "second-item" },
      el("INPUT", {
        TyPe: "ImAgE",
        NaMe: "action",
        SrC: "approve.png",
        AlT: "Approve",
      }),
    ),
    actionForm(
      "review",
      { target: "third-item" },
      el("INPUT", {
        TYPE: "BUTTON",
        NAME: "action",
        VALUE: "Hold",
      }),
    ),
  );

  const order = checkKeyboardReadingOrder(tree);
  assert.deepEqual(
    order.keyboardOrder.map((control) => control.label),
    ["Approve", "Approve", "Hold"],
  );

  const ambiguities = findKeyboardActionAmbiguities(tree);
  assert.equal(ambiguities.length, 1);
  assert.deepEqual(ambiguities[0], {
    firstPosition: 1,
    secondPosition: 2,
    firstLabel: "Approve",
    secondLabel: "Approve",
    message:
      'Keyboard stops 1 and 2 both announce "Approve" in the same group but submit different targets.',
  });
});

test("reports ambiguity when a button element and input submitter share a visible name with different targets", () => {
  const differing = view(
    actionForm(
      "choose",
      { item: "one" },
      el("button", { type: "submit", id: "btn-one" }, "Select item"),
    ),
    actionForm(
      "choose",
      { item: "two" },
      el("input", {
        type: "submit",
        id: "input-two",
        name: "choice",
        value: "Select item",
      }),
    ),
  );

  const order = checkKeyboardReadingOrder(differing);
  assert.deepEqual(
    order.keyboardOrder.map((control) => control.label),
    ["Select item", "Select item"],
  );
  assert.deepEqual(findKeyboardActionAmbiguities(differing), [
    {
      firstPosition: 1,
      secondPosition: 2,
      firstLabel: "Select item",
      secondLabel: "Select item",
      message:
        'Keyboard stops 1 and 2 both announce "Select item" in the same group but submit different targets.',
    },
  ]);

  const identical = view(
    actionForm(
      "choose",
      { item: "same" },
      el("button", { type: "submit", name: "choice", value: "same" }, "Select"),
    ),
    actionForm(
      "choose",
      { item: "same" },
      el("input", { type: "submit", name: "choice", value: "Select" }),
    ),
  );
  assert.equal(findKeyboardActionAmbiguities(identical).length, 1);

  const sameHiddenAndSubmitter = view(
    actionForm(
      "choose",
      { item: "same" },
      el("button", { type: "submit" }, "Select"),
    ),
    actionForm(
      "choose",
      { item: "same" },
      el("input", { type: "submit", value: "Select" }),
    ),
  );
  assert.deepEqual(findKeyboardActionAmbiguities(sameHiddenAndSubmitter), []);
});

test("stops flagging distinct input submitters that only share a field name", () => {
  const tree = view(
    actionForm(
      "decide",
      { item: "one" },
      el("input", { type: "submit", name: "action", value: "Approve" }),
      el("input", { type: "submit", name: "action", value: "Reject" }),
    ),
    actionForm(
      "decide",
      { item: "two" },
      el("input", { type: "submit", name: "action", value: "Defer" }),
    ),
  );

  const order = checkKeyboardReadingOrder(tree);
  assert.deepEqual(
    order.documentOrder.map((control) => control.label),
    ["Approve", "Reject", "Defer"],
  );
  assert.deepEqual(findKeyboardActionAmbiguities(tree), []);
});

test("preserves disabled exclusions, stop positions, form ownership, and positive tabindex divergence messages", () => {
  const tree = view(
    el(
      "form",
      { id: "form-a" },
      el("input", { type: "hidden", name: "target", value: "alpha" }),
    ),
    el(
      "form",
      { id: "form-b" },
      el("input", { type: "hidden", name: "target", value: "beta" }),
    ),
    el("input", {
      type: "submit",
      form: "form-a",
      name: "action",
      value: "Run",
    }),
    el("input", {
      type: "submit",
      form: "form-a",
      name: "action",
      value: "Run",
      disabled: true,
    }),
    el(
      "fieldset",
      { disabled: true },
      el("input", {
        type: "submit",
        form: "form-b",
        name: "action",
        value: "Run",
      }),
    ),
    el("button", { type: "submit", form: "form-b", tabindex: "2" }, "Run"),
    el("input", {
      type: "submit",
      form: "form-a",
      name: "action",
      value: "Cancel",
      tabindex: "1",
    }),
  );

  const order = checkKeyboardReadingOrder(tree);
  assert.equal(order.matchesDocumentOrder, false);
  assert.equal(order.hasPositiveTabindex, true);
  assert.deepEqual(
    order.documentOrder.map((control) => control.label),
    ["Run", "Run", "Cancel"],
  );
  assert.deepEqual(
    order.keyboardOrder.map((control) => control.label),
    ["Cancel", "Run", "Run"],
  );
  assert.equal(
    order.firstDivergence?.message,
    'Keyboard order diverges from document order at stop 1: expected "Run" but focus moves to "Cancel".',
  );
  assert.deepEqual(keyboardReadingOrderProblems(tree), [
    {
      rule: "keyboard",
      message:
        'Keyboard order diverges from document order at stop 1: expected "Run" but focus moves to "Cancel".',
    },
  ]);

  assert.deepEqual(findKeyboardActionAmbiguities(tree), [
    {
      firstPosition: 2,
      secondPosition: 3,
      firstLabel: "Run",
      secondLabel: "Run",
      message:
        'Keyboard stops 2 and 3 both announce "Run" in the same group but submit different targets.',
    },
  ]);
});
