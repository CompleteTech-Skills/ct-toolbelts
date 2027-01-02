import test from "node:test";
import assert from "node:assert/strict";
import { checkRadioGroupNames } from "../packages/picker/src/picker-radio-group-names.ts";
import { checkKeyboardReadingOrder } from "../packages/picker/src/picker-keyboard-reading-order.ts";
import { auditPickerFieldsetLegends } from "../packages/picker/src/picker-fieldset-legend-audit.ts";
import { el } from "../packages/picker/src/picker-view.ts";

const view = (...body) => ({
  title: "Radio identity across form updates",
  body,
  announcement: null,
});

function radioOption(name, id, value, label, attrs = {}) {
  return el(
    "label",
    { for: id },
    label,
    el("input", { type: "radio", name, id, value, ...attrs }),
  );
}

function assertReachableOrder(report, expectedLabels) {
  assert.equal(report.matchesDocumentOrder, true);
  assert.equal(report.hasPositiveTabindex, false);
  assert.equal(report.firstDivergence, null);
  assert.deepEqual(
    report.documentOrder.map((control) => control.label),
    expectedLabels,
  );
  assert.deepEqual(
    report.keyboardOrder.map((control) => control.label),
    expectedLabels,
  );
}

function positionsOf(expectedLabels, targets) {
  return targets.map((target) => {
    const index = expectedLabels.indexOf(target);
    assert.notEqual(index, -1, `expected reachable control "${target}"`);
    return index;
  });
}

test("tracks radio identity, reachable order, and fieldset names across disable and restore views", () => {
  // Step 1: two same-named groups in separate forms with matching question and option labels.
  const initialView = view(
    el(
      "form",
      { id: "form-a" },
      el(
        "fieldset",
        {},
        el("legend", {}, "Keep this pin?"),
        radioOption("choice", "a-yes", "yes", "Yes"),
        radioOption("choice", "a-no", "no", "No"),
      ),
      el("button", { type: "submit" }, "Save first"),
    ),
    el(
      "form",
      { id: "form-b" },
      el(
        "fieldset",
        {},
        el("legend", {}, "Keep this pin?"),
        radioOption("choice", "b-yes", "yes", "Yes"),
        radioOption("choice", "b-no", "no", "No"),
      ),
      el("button", { type: "submit" }, "Save second"),
    ),
  );

  const initialReachable = [
    "Yes",
    "No",
    "Save first",
    "Yes",
    "No",
    "Save second",
  ];
  assert.deepEqual(
    auditPickerFieldsetLegends([{ name: "initial", view: initialView }]),
    [],
  );
  assertReachableOrder(
    checkKeyboardReadingOrder(initialView),
    initialReachable,
  );

  const initialReport = checkRadioGroupNames(initialView);
  assert.equal(initialReport.indistinguishableGroups.length, 1);
  const [initialA, initialB] = initialReport.indistinguishableGroups[0].groups;
  assert.equal(initialA.formId, "form-a");
  assert.equal(initialB.formId, "form-b");
  assert.equal(initialA.name, "choice");
  assert.equal(initialB.name, "choice");
  assert.deepEqual(initialA.optionNames, ["Yes", "No"]);
  assert.deepEqual(initialB.optionNames, ["Yes", "No"]);
  assert.deepEqual(initialA.keyboardPositions, [0, 1]);
  assert.deepEqual(initialB.keyboardPositions, [3, 4]);

  // Step 2: disable the first fieldset while keeping a control in its first legend.
  // The legend control stays reachable and has no inner text, so both legends still match.
  const disabledView = view(
    el(
      "form",
      { id: "form-a" },
      el(
        "fieldset",
        { disabled: true },
        el(
          "legend",
          {},
          "Keep this pin?",
          el("button", { type: "button", "aria-label": "Unlock first group" }),
        ),
        radioOption("choice", "a-yes", "yes", "Yes"),
        radioOption("choice", "a-no", "no", "No"),
      ),
      el("button", { type: "submit" }, "Save first"),
    ),
    el(
      "form",
      { id: "form-b" },
      el(
        "fieldset",
        {},
        el("legend", {}, "Keep this pin?"),
        radioOption("choice", "b-yes", "yes", "Yes"),
        radioOption("choice", "b-no", "no", "No"),
      ),
      el("button", { type: "submit" }, "Save second"),
    ),
  );

  const disabledReachable = [
    "Unlock first group",
    "Save first",
    "Yes",
    "No",
    "Save second",
  ];
  assert.deepEqual(
    auditPickerFieldsetLegends([{ name: "disabled", view: disabledView }]),
    [],
  );
  assertReachableOrder(
    checkKeyboardReadingOrder(disabledView),
    disabledReachable,
  );

  const disabledReport = checkRadioGroupNames(disabledView);
  assert.equal(disabledReport.indistinguishableGroups.length, 1);
  const [disabledA, disabledB] =
    disabledReport.indistinguishableGroups[0].groups;
  assert.equal(disabledA.formId, "form-a");
  assert.equal(disabledB.formId, "form-b");
  assert.deepEqual(disabledA.optionNames, ["Yes", "No"]);
  assert.deepEqual(disabledB.optionNames, ["Yes", "No"]);
  assert.deepEqual(disabledA.keyboardPositions, []);
  assert.deepEqual(
    disabledB.keyboardPositions,
    positionsOf(disabledReachable, ["Yes", "No"]),
  );

  // Step 3: restore the first fieldset with a distinct visible question.
  const restoredView = view(
    el(
      "form",
      { id: "form-a" },
      el(
        "fieldset",
        {},
        el(
          "legend",
          {},
          "Keep this project pin?",
          el("button", { type: "button", "aria-label": "Lock first group" }),
        ),
        radioOption("choice", "a-yes", "yes", "Yes"),
        radioOption("choice", "a-no", "no", "No"),
      ),
      el("button", { type: "submit" }, "Save first"),
    ),
    el(
      "form",
      { id: "form-b" },
      el(
        "fieldset",
        {},
        el("legend", {}, "Keep this session pin?"),
        radioOption("choice", "b-yes", "yes", "Yes"),
        radioOption("choice", "b-no", "no", "No"),
      ),
      el("button", { type: "submit" }, "Save second"),
    ),
  );

  const restoredReachable = [
    "Lock first group",
    "Yes",
    "No",
    "Save first",
    "Yes",
    "No",
    "Save second",
  ];
  assert.deepEqual(
    auditPickerFieldsetLegends([{ name: "restored", view: restoredView }]),
    [],
  );
  assertReachableOrder(
    checkKeyboardReadingOrder(restoredView),
    restoredReachable,
  );
  assert.deepEqual(
    checkRadioGroupNames(restoredView).indistinguishableGroups,
    [],
  );
});

test("visible text on a first-legend control keeps it reachable and enters the legend text", () => {
  const legendControlView = view(
    el(
      "form",
      { id: "form-a" },
      el(
        "fieldset",
        { disabled: true },
        el(
          "legend",
          {},
          "Keep this pin? ",
          el("button", { type: "button" }, "Unlock"),
        ),
        radioOption("choice", "a-yes", "yes", "Yes"),
        radioOption("choice", "a-no", "no", "No"),
      ),
    ),
    el(
      "form",
      { id: "form-b" },
      el(
        "fieldset",
        {},
        el("legend", {}, "Keep this pin?"),
        radioOption("choice", "b-yes", "yes", "Yes"),
        radioOption("choice", "b-no", "no", "No"),
      ),
    ),
  );

  assert.deepEqual(
    auditPickerFieldsetLegends([
      { name: "legend-control", view: legendControlView },
    ]),
    [],
  );
  assertReachableOrder(checkKeyboardReadingOrder(legendControlView), [
    "Unlock",
    "Yes",
    "No",
  ]);
  // The button text "Unlock" is included in the first legend's collected text.
  assert.deepEqual(
    checkRadioGroupNames(legendControlView).indistinguishableGroups,
    [],
  );
});

test("reports genuinely indistinguishable pair with a hidden option and external labels", () => {
  const externalView = view(
    el("label", { for: "ext-a-yes" }, "Yes"),
    el("label", { for: "ext-a-no" }, "No"),
    el("span", { id: "ext-b-yes-label" }, "Yes"),
    el("span", { id: "ext-b-no-label" }, "No"),
    el("p", { id: "shared-desc" }, "Applies to future sessions."),
    el(
      "form",
      { id: "form-a" },
      el(
        "fieldset",
        { "aria-describedby": "shared-desc" },
        el("legend", {}, "Keep this pin?"),
        el("input", {
          type: "radio",
          name: "choice",
          id: "ext-a-yes",
          value: "yes",
        }),
        el("input", {
          type: "radio",
          name: "choice",
          id: "ext-a-maybe",
          value: "maybe",
          hidden: true,
        }),
        el("label", { for: "ext-a-maybe" }, "Maybe"),
        el("input", {
          type: "radio",
          name: "choice",
          id: "ext-a-no",
          value: "no",
        }),
      ),
      el("button", { type: "submit" }, "Continue A"),
    ),
    el(
      "form",
      { id: "form-b" },
      el(
        "fieldset",
        { "aria-describedby": "shared-desc" },
        el("legend", {}, "Keep this pin?"),
        el("input", {
          type: "radio",
          name: "choice",
          id: "ext-b-yes",
          value: "yes",
          "aria-labelledby": "ext-b-yes-label",
        }),
        el("input", {
          type: "radio",
          name: "choice",
          id: "ext-b-no",
          value: "no",
          "aria-labelledby": "ext-b-no-label",
        }),
      ),
      el("button", { type: "submit" }, "Continue B"),
    ),
  );

  const reachable = ["Yes", "No", "Continue A", "Yes", "No", "Continue B"];
  assert.deepEqual(
    auditPickerFieldsetLegends([{ name: "external", view: externalView }]),
    [],
  );
  assertReachableOrder(checkKeyboardReadingOrder(externalView), reachable);

  const report = checkRadioGroupNames(externalView);
  assert.equal(report.indistinguishableGroups.length, 1);
  const [groupA, groupB] = report.indistinguishableGroups[0].groups;
  assert.equal(groupA.formId, "form-a");
  assert.equal(groupB.formId, "form-b");
  assert.equal(groupA.questionText, "Applies to future sessions.");
  assert.equal(groupB.questionText, "Applies to future sessions.");
  assert.deepEqual(groupA.optionNames, ["Yes", "No"]);
  assert.deepEqual(groupB.optionNames, ["Yes", "No"]);
  assert.deepEqual(groupA.keyboardPositions, [0, 1]);
  assert.deepEqual(groupB.keyboardPositions, [3, 4]);
});

test("detects missing fieldset legend name alongside external-label indistinguishable groups", () => {
  const unnamedFieldsetView = view(
    el("span", { id: "ext-yes-a" }, "Yes"),
    el("span", { id: "ext-no-a" }, "No"),
    el("span", { id: "ext-yes-b" }, "Yes"),
    el("span", { id: "ext-no-b" }, "No"),
    el(
      "form",
      { id: "form-a" },
      el(
        "fieldset",
        {},
        el("input", {
          type: "radio",
          name: "choice",
          id: "u-a-yes",
          "aria-labelledby": "ext-yes-a",
        }),
        el("input", {
          type: "radio",
          name: "choice",
          id: "u-a-no",
          "aria-labelledby": "ext-no-a",
        }),
      ),
    ),
    el(
      "form",
      { id: "form-b" },
      el(
        "fieldset",
        {},
        el("input", {
          type: "radio",
          name: "choice",
          id: "u-b-yes",
          "aria-labelledby": "ext-yes-b",
        }),
        el("input", {
          type: "radio",
          name: "choice",
          id: "u-b-no",
          "aria-labelledby": "ext-no-b",
        }),
      ),
    ),
  );

  assert.deepEqual(
    auditPickerFieldsetLegends([
      { name: "unnamed", view: unnamedFieldsetView },
    ]),
    [
      { view: "unnamed", controlGroup: "choice", reason: "missing-group-name" },
      { view: "unnamed", controlGroup: "choice", reason: "missing-group-name" },
    ],
  );
  assertReachableOrder(checkKeyboardReadingOrder(unnamedFieldsetView), [
    "Yes",
    "No",
    "Yes",
    "No",
  ]);
  const report = checkRadioGroupNames(unnamedFieldsetView);
  assert.equal(report.indistinguishableGroups.length, 1);
  assert.deepEqual(
    report.indistinguishableGroups[0].groups.map(
      (group) => group.keyboardPositions,
    ),
    [
      [0, 1],
      [2, 3],
    ],
  );
});
