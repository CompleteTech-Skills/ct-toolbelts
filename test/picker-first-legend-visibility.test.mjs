import test from "node:test";
import assert from "node:assert/strict";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { approvalChoiceFields } from "../packages/picker/src/approval-choices.ts";
import { el } from "../packages/picker/src/picker-view.ts";

const view = (...body) => ({ title: "Picker", body, announcement: null });
const radio = (name, label, extra = {}) =>
  el("label", {}, label, el("input", { type: "radio", name, ...extra }));
const rules = (candidate) =>
  accessibilityProblems(candidate).map(({ rule }) => rule);
const groupProblems = (candidate) =>
  accessibilityProblems(candidate).filter(({ rule }) => rule === "group");

test("empty or whitespace-only first legend is not rescued by a later legend or option labels", () => {
  const emptyFirst = view(
    el(
      "fieldset",
      {},
      el("legend", {}),
      el("legend", {}, "Later visible question"),
      radio("choice", "First option"),
      radio("choice", "Second option"),
    ),
  );
  assert.deepEqual(rules(emptyFirst), ["group"]);
  assert.equal(groupProblems(emptyFirst).length, 1);

  const whitespaceFirst = view(
    el(
      "fieldset",
      {},
      el("legend", {}, "   \n\t  "),
      el("legend", {}, "Second legend"),
      radio("choice", "Option A"),
      radio("choice", "Option B"),
    ),
  );
  assert.deepEqual(rules(whitespaceFirst), ["group"]);
  assert.equal(groupProblems(whitespaceFirst).length, 1);
});

test("hidden or aria-hidden first legend is rejected even with a later visible legend", () => {
  const hiddenFirst = view(
    el(
      "fieldset",
      {},
      el("legend", { hidden: true }, "Hidden question"),
      el("legend", {}, "Later visible question"),
      radio("mode", "Fast"),
      radio("mode", "Safe"),
    ),
  );
  assert.deepEqual(rules(hiddenFirst), ["group"]);

  const ariaHiddenFirst = view(
    el(
      "fieldset",
      {},
      el("legend", { "aria-hidden": "true" }, "Hidden from screen readers"),
      radio("mode", "Fast"),
      radio("mode", "Safe"),
    ),
  );
  assert.deepEqual(rules(ariaHiddenFirst), ["group"]);

  const ariaHiddenMixedCase = view(
    el(
      "fieldset",
      {},
      el("legend", { "aria-hidden": " TRUE " }, "Hidden with whitespace"),
      el("legend", {}, "Fallback legend"),
      radio("mode", "Fast"),
      radio("mode", "Safe"),
    ),
  );
  assert.deepEqual(rules(ariaHiddenMixedCase), ["group"]);
});

test("first legend derives readable text without hidden or aria-hidden descendants", () => {
  const mixedVisible = view(
    el(
      "fieldset",
      {},
      el(
        "legend",
        {},
        el("span", { hidden: true }, "Deprecated "),
        "Choose ",
        el("span", { "aria-hidden": "true" }, "(icon) "),
        "one",
      ),
      radio("plan", "Basic"),
      radio("plan", "Full"),
    ),
  );
  assert.deepEqual(rules(mixedVisible), []);

  const allHiddenChildren = view(
    el(
      "fieldset",
      {},
      el(
        "legend",
        {},
        el("span", { hidden: true }, "Hidden text"),
        "   ",
        el("span", { "aria-hidden": "true" }, "Also hidden"),
      ),
      radio("plan", "Basic"),
      radio("plan", "Full"),
    ),
  );
  assert.deepEqual(rules(allHiddenChildren), ["group"]);

  const nestedHiddenDescendant = view(
    el(
      "fieldset",
      {},
      el(
        "legend",
        {},
        el("span", {}, el("span", { hidden: true }, "Deep hidden")),
      ),
      radio("plan", "Basic"),
      radio("plan", "Full"),
    ),
  );
  assert.deepEqual(rules(nestedHiddenDescendant), ["group"]);

  const ariaFalseInsideVisible = view(
    el(
      "fieldset",
      {},
      el("legend", {}, el("span", { "aria-hidden": "false" }, "Visible text")),
      radio("plan", "Basic"),
      radio("plan", "Full"),
    ),
  );
  assert.deepEqual(rules(ariaFalseInsideVisible), []);

  const ariaFalseInsideHidden = view(
    el(
      "fieldset",
      {},
      el(
        "legend",
        {},
        el(
          "span",
          { hidden: true },
          el("span", { "aria-hidden": "false" }, "Still hidden"),
        ),
      ),
      radio("plan", "Basic"),
      radio("plan", "Full"),
    ),
  );
  assert.deepEqual(rules(ariaFalseInsideHidden), ["group"]);
});

test("preserves shared fieldset rule for nested groups", () => {
  const outerValidInnerHidden = view(
    el(
      "fieldset",
      {},
      el("legend", {}, "Outer question"),
      el(
        "fieldset",
        {},
        el("legend", { hidden: true }, "Inner hidden"),
        radio("nested", "One"),
        radio("nested", "Two"),
      ),
    ),
  );
  assert.deepEqual(rules(outerValidInnerHidden), []);

  const outerEmptyInnerValid = view(
    el(
      "fieldset",
      {},
      el("legend", {}),
      el(
        "fieldset",
        {},
        el("legend", {}, "Inner question"),
        radio("inner", "One"),
        radio("inner", "Two"),
      ),
    ),
  );
  assert.deepEqual(rules(outerEmptyInnerValid), []);

  const splitAcrossInnerAndOuter = view(
    el(
      "fieldset",
      {},
      el("legend", { hidden: true }, "Hidden outer"),
      el(
        "fieldset",
        {},
        el("legend", {}, "Inner question"),
        radio("split", "Inside inner"),
      ),
      radio("split", "Outside inner"),
    ),
  );
  assert.deepEqual(rules(splitAcrossInnerAndOuter), ["group"]);
  assert.equal(groupProblems(splitAcrossInnerAndOuter).length, 1);
});

test("groups radios by owning form and name with one diagnostic per affected group", () => {
  const radioForm = (legendNode) =>
    el(
      "form",
      {},
      el(
        "fieldset",
        {},
        legendNode,
        radio("setting", "Yes"),
        radio("setting", "No"),
      ),
    );

  const oneValidOneInvalid = view(
    radioForm(el("legend", {}, "First question")),
    radioForm(el("legend", { hidden: true }, "Second hidden")),
  );
  assert.deepEqual(rules(oneValidOneInvalid), ["group"]);
  assert.equal(groupProblems(oneValidOneInvalid).length, 1);

  const bothInvalid = view(
    radioForm(el("legend", {})),
    radioForm(el("legend", { "aria-hidden": "true" }, "Hidden")),
  );
  assert.deepEqual(rules(bothInvalid), ["group", "group"]);

  const bothValid = view(
    radioForm(el("legend", {}, "First question")),
    radioForm(el("legend", {}, "Second question")),
  );
  assert.deepEqual(rules(bothValid), []);
});

test("actual rendered picker approval choices with valid legends pass", () => {
  const candidate = view(
    el("form", {}, approvalChoiceFields("skill", "one-time")),
    el(
      "form",
      {},
      approvalChoiceFields("belt", "one-time-plus-updates", {
        idPrefix: "second",
        subjectName: "sample-belt",
      }),
    ),
  );
  assert.deepEqual(accessibilityProblems(candidate), []);
});

test("existing label and keyboard diagnostics remain independent of group diagnostics", () => {
  const candidate = view(
    el(
      "fieldset",
      {},
      el("legend", { hidden: true }, "Hidden legend"),
      el("input", { type: "radio", name: "action", tabindex: "2" }),
      el("input", {
        type: "radio",
        name: "action",
        "aria-label": "Second option",
      }),
    ),
  );
  assert.deepEqual(rules(candidate), ["label", "keyboard", "group"]);
});
