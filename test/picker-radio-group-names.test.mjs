import test from "node:test";
import assert from "node:assert/strict";
import { checkRadioGroupNames } from "../packages/picker/src/picker-radio-group-names.ts";
import { el } from "../packages/picker/src/picker-view.ts";
import { approvalScopeFormView } from "../packages/picker/src/approval-scope-form.ts";

const view = (...body) => ({ title: "Picker", body, announcement: null });
const option = (name, value, label = value) =>
  el("label", {}, label, el("input", { type: "radio", name, value }));
const question = (name, legend, descriptionId, description, options) =>
  el(
    "fieldset",
    descriptionId ? { "aria-describedby": descriptionId } : {},
    el("legend", {}, legend),
    ...(descriptionId ? [el("p", { id: descriptionId }, description)] : []),
    ...options.map(([value, label]) => option(name, value, label)),
  );

test("reports indistinguishable radio questions and their keyboard positions", () => {
  const report = checkRadioGroupNames(
    view(
      el(
        "form",
        { id: "pins" },
        question("choice-a", "Keep this pin?", null, "", [
          ["yes", "Yes"],
          ["no", "No"],
        ]),
        question("choice-b", "Keep this pin?", null, "", [
          ["yes", "Yes"],
          ["no", "No"],
        ]),
      ),
    ),
  );

  assert.equal(report.indistinguishableGroups.length, 1);
  assert.deepEqual(
    report.indistinguishableGroups[0].groups.map((group) => group.legend),
    ["Keep this pin?", "Keep this pin?"],
  );
  assert.deepEqual(
    report.indistinguishableGroups[0].groups.map((group) => group.optionNames),
    [
      ["Yes", "No"],
      ["Yes", "No"],
    ],
  );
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

test("keeps repeated labels distinct when associated question descriptions differ", () => {
  const report = checkRadioGroupNames(
    view(
      el(
        "form",
        {},
        question(
          "choice-a",
          "Keep this pin?",
          "pin-context",
          "For the work project",
          [
            ["yes", "Yes"],
            ["no", "No"],
          ],
        ),
        question(
          "choice-b",
          "Keep this pin?",
          "session-context",
          "For every session",
          [
            ["yes", "Yes"],
            ["no", "No"],
          ],
        ),
      ),
    ),
  );

  assert.deepEqual(report.indistinguishableGroups, []);
});

test("respects form ownership and reports duplicates only within distinct groups", () => {
  const report = checkRadioGroupNames(
    view(
      el(
        "form",
        { id: "one" },
        question("same", "Mode?", null, "", [
          ["on", "On"],
          ["off", "Off"],
        ]),
      ),
      el(
        "form",
        { id: "two" },
        question("same", "Mode?", null, "", [
          ["on", "On"],
          ["off", "Off"],
        ]),
      ),
      el(
        "fieldset",
        {},
        el("legend", {}, "External mode?"),
        option("external", "on", "On"),
        option("external", "off", "Off"),
      ),
      el(
        "form",
        { id: "three" },
        el(
          "fieldset",
          {},
          el("legend", {}, "Third mode?"),
          el(
            "label",
            {},
            "On",
            el("input", {
              type: "radio",
              name: "external",
              value: "on",
              form: "three",
            }),
          ),
          el(
            "label",
            {},
            "Off",
            el("input", {
              type: "radio",
              name: "external",
              value: "off",
              form: "three",
            }),
          ),
        ),
      ),
    ),
  );

  assert.equal(report.indistinguishableGroups.length, 1);
  assert.deepEqual(
    report.indistinguishableGroups[0].groups.map((group) => group.formId),
    ["one", "two"],
    "equal names in different forms remain separate groups and are both reported",
  );
});

test("ignores hidden controls and accepts visually identical legends with distinct options", () => {
  const report = checkRadioGroupNames(
    view(
      el(
        "form",
        {},
        el(
          "fieldset",
          {},
          el("legend", {}, "Choose"),
          option("first", "red", "Red"),
          el("input", { type: "hidden", name: "first", value: "hidden" }),
        ),
        el(
          "fieldset",
          {},
          el("legend", {}, "Choose"),
          option("second", "blue", "Blue"),
          el("input", { type: "hidden", name: "second", value: "hidden" }),
        ),
      ),
    ),
  );

  assert.deepEqual(report.indistinguishableGroups, []);
});

test("composed approval questions retain subject context when choices repeat", () => {
  const approval = (subjectName, formId) =>
    approvalScopeFormView(
      {
        reviewId: `review-${formId}`,
        scope: "belt",
        subjectId: `subject-${formId}`,
        subjectName,
        current: "one-time",
      },
      { formId },
    );
  const report = checkRadioGroupNames(
    view(
      ...approval("Build tools", "build").body,
      ...approval("Release tools", "release").body,
    ),
  );

  assert.deepEqual(report.indistinguishableGroups, []);
});
