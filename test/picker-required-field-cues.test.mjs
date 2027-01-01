import assert from "node:assert/strict";
import test from "node:test";
import { approvalChoiceFields } from "../packages/picker/src/approval-choices.ts";
import { contextSizeView } from "../packages/picker/src/context-size-view.ts";
import { requiredFieldCueProblems } from "../packages/picker/src/picker-required-field-cues.ts";
import { el } from "../packages/picker/src/picker-view.ts";

const view = (...body) => ({ title: "Picker", body, announcement: null });

test("real context-size and approval forms have no contradictory required cues", () => {
  const context = contextSizeView(
    { agent: "codex", model: "example" },
    { state: "unasked" },
  );
  const approval = view(approvalChoiceFields("belt", null));

  assert.deepEqual(requiredFieldCueProblems(context), []);
  assert.deepEqual(requiredFieldCueProblems(approval), []);
});

test("reports a visible required instruction missing from assistive state", () => {
  const candidate = view(
    el(
      "form",
      {},
      el(
        "label",
        {},
        "Project name (mandatory)",
        el("input", { name: "project", type: "text" }),
      ),
    ),
  );

  assert.deepEqual(requiredFieldCueProblems(candidate), [
    {
      control: "Project name (mandatory)",
      group: null,
      message:
        'Project name (mandatory) is described as required but is not marked required to assistive technology. Add required or aria-required="true", or change the visible instruction.',
    },
  ]);

  const ariaRequired = view(
    el(
      "label",
      {},
      "Project name is mandatory",
      el("input", { name: "project", type: "text", "aria-required": "true" }),
    ),
  );
  assert.deepEqual(requiredFieldCueProblems(ariaRequired), []);
});

test("reports assistive required state that visible instructions call optional", () => {
  const candidate = view(
    el(
      "form",
      {},
      el(
        "label",
        {},
        "Phone number (optional)",
        el("input", { name: "phone", type: "tel", required: true }),
      ),
    ),
  );

  const problems = requiredFieldCueProblems(candidate);
  assert.equal(problems.length, 1);
  assert.equal(problems[0].control, "Phone number (optional)");
  assert.match(
    problems[0].message,
    /remove required.*or change the visible instruction/i,
  );
});

test("reports a labelled radio group once, and keeps repeated names in separate forms distinct", () => {
  const requiredButNotMarked = (legend, formName) =>
    el(
      "form",
      { "aria-label": formName },
      el(
        "fieldset",
        {},
        el("legend", {}, legend),
        el("p", {}, "You must choose one option."),
        el(
          "label",
          {},
          el("input", { type: "radio", name: "choice", value: "a" }),
          "A",
        ),
        el(
          "label",
          {},
          el("input", { type: "radio", name: "choice", value: "b" }),
          "B",
        ),
      ),
    );
  const candidate = view(
    requiredButNotMarked("First approval", "First form"),
    requiredButNotMarked("Second approval", "Second form"),
  );

  const problems = requiredFieldCueProblems(candidate);
  assert.deepEqual(
    problems.map(({ control, group }) => ({ control, group })),
    [
      { control: "choice", group: "First approval" },
      { control: "choice", group: "Second approval" },
    ],
  );
  assert.equal(problems.length, 2);
  assert.ok(
    problems.every(({ message }) => /required or aria-required/i.test(message)),
  );
});

test("does not treat radio group names as visible required or optional cues", () => {
  const radioGroup = (name, required) =>
    el(
      "fieldset",
      {},
      el("legend", {}, "Delivery"),
      el(
        "label",
        {},
        el("input", { type: "radio", name, value: "post", required }),
        "Post",
      ),
      el(
        "label",
        {},
        el("input", { type: "radio", name, value: "courier" }),
        "Courier",
      ),
    );

  assert.deepEqual(
    requiredFieldCueProblems(
      view(
        radioGroup("delivery-optional", true),
        radioGroup("delivery-required", false),
      ),
    ),
    [],
  );

  assert.deepEqual(
    requiredFieldCueProblems(
      view(
        el(
          "fieldset",
          {},
          el("legend", {}, "Delivery"),
          el("input", {
            type: "radio",
            name: "delivery-optional",
            required: true,
          }),
          el("input", { type: "radio", name: "delivery-optional" }),
          el("input", { type: "radio", name: "delivery-required" }),
          el("input", { type: "radio", name: "delivery-required" }),
        ),
      ),
    ),
    [],
  );
});

test("ignores optional sibling instructions for required radios and keeps radio labels", () => {
  const fieldset = el(
    "fieldset",
    {},
    el("legend", {}, "Approval"),
    el("p", {}, "Choose one."),
    el(
      "label",
      {},
      el("input", { type: "radio", name: "choice", required: true }),
      "Yes",
    ),
    el("label", {}, el("input", { type: "radio", name: "choice" }), "No"),
    el("label", {}, "Comment (optional)", el("input", { name: "comment" })),
  );
  assert.deepEqual(requiredFieldCueProblems(view(fieldset)), []);

  const withoutFieldset = view(
    el(
      "label",
      {},
      "Choice (required)",
      el("input", { type: "radio", name: "choice" }),
    ),
  );
  assert.equal(requiredFieldCueProblems(withoutFieldset).length, 1);
});

test("ignores fieldset text associated with a different control", () => {
  const makeFieldset = (otherControl) =>
    el(
      "fieldset",
      {},
      el("legend", {}, "Approval"),
      el(
        "label",
        {},
        el("input", { type: "radio", name: "choice", required: true }),
        "Yes",
      ),
      el("label", {}, el("input", { type: "radio", name: "choice" }), "No"),
      ...otherControl,
    );

  const describedHint = view(
    makeFieldset([
      el("p", { id: "reason-help" }, "Optional: explain your choice."),
      el(
        "label",
        {},
        "Reason",
        el("input", { name: "reason", "aria-describedby": "reason-help" }),
      ),
    ]),
  );
  const plainControlContainer = view(
    makeFieldset([
      el("div", {}, "Comment (optional)", el("input", { name: "comment" })),
    ]),
  );

  assert.deepEqual(requiredFieldCueProblems(describedHint), []);
  assert.deepEqual(requiredFieldCueProblems(plainControlContainer), []);
});

test("ignores unrelated optional instructions before a required radio group", () => {
  const fieldset = (beforeRadios) =>
    el(
      "fieldset",
      {},
      el("legend", {}, "Approval"),
      ...beforeRadios,
      el(
        "label",
        {},
        el("input", { type: "radio", name: "choice", required: true }),
        "Yes",
      ),
      el("label", {}, el("input", { type: "radio", name: "choice" }), "No"),
    );

  const cases = [
    ["bare text", ["Comment (optional)"]],
    ["paragraph", [el("p", {}, "Comment (optional)")]],
    [
      "label for a separate input",
      [
        el("label", { for: "comment" }, "Comment (optional)"),
        el("input", { id: "comment", name: "comment" }),
      ],
    ],
    [
      "help text described by a separate input",
      [
        el("p", { id: "comment-help" }, "Optional: explain your choice."),
        el(
          "label",
          {},
          "Comment",
          el("input", {
            name: "comment",
            "aria-describedby": "comment-help",
          }),
        ),
      ],
    ],
  ];

  for (const [name, beforeRadios] of cases) {
    assert.deepEqual(
      requiredFieldCueProblems(view(fieldset(beforeRadios))),
      [],
      name,
    );
  }
});

test("ignores bare and paragraph text after the first radio in its fieldset", () => {
  const makeFieldset = (instruction) =>
    el(
      "fieldset",
      {},
      el("legend", {}, "Approval"),
      el(
        "label",
        {},
        el("input", { type: "radio", name: "choice", required: true }),
        "Yes",
      ),
      el("label", {}, el("input", { type: "radio", name: "choice" }), "No"),
      instruction,
      el("input", { name: "comment" }),
    );

  assert.deepEqual(
    requiredFieldCueProblems(view(makeFieldset("Comment (optional)"))),
    [],
  );
  assert.deepEqual(
    requiredFieldCueProblems(
      view(makeFieldset(el("p", {}, "Comment (optional)"))),
    ),
    [],
  );
});

test("ignores disabled controls, optional fields, and unexplained asterisks", () => {
  const candidate = view(
    el(
      "form",
      {},
      el("label", {}, "Account *", el("input", { name: "account" })),
      el("label", {}, "Nickname (optional)", el("input", { name: "nickname" })),
      el(
        "label",
        {},
        "Disabled (required)",
        el("input", { name: "disabled", required: true, disabled: true }),
      ),
      el(
        "fieldset",
        { disabled: true },
        el("legend", {}, "Unavailable choices"),
        el("label", {}, "Choice is required", el("input", { name: "choice" })),
      ),
    ),
  );

  assert.deepEqual(requiredFieldCueProblems(candidate), []);
});
