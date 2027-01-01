import test from "node:test";
import assert from "node:assert/strict";
import {
  checkKeyboardReadingOrder,
  keyboardReadingOrderProblems,
} from "../packages/picker/src/picker-keyboard-reading-order.ts";
import { el } from "../packages/picker/src/picker-view.ts";

const view = (...body) => ({ title: "Picker", body, announcement: null });
const labels = (controls) => controls.map((control) => control.label);

test("skips hidden and inert controls but keeps stops with aria-hidden alone", () => {
  const picker = view(
    el("button", { tabindex: "2" }, "Start"),
    el("button", { HIDDEN: "", tabindex: "1" }, "Remove"),
    el("div", { Inert: true, tabindex: "0" }, "Shortcut"),
    el("button", { "aria-hidden": "true" }, "Review"),
    el(
      "section",
      { "aria-hidden": "true" },
      el("button", { tabindex: "3" }, "Apply"),
    ),
  );

  const report = checkKeyboardReadingOrder(picker);
  assert.deepEqual(labels(report.documentOrder), ["Start", "Review", "Apply"]);
  assert.deepEqual(labels(report.keyboardOrder), ["Start", "Apply", "Review"]);
  assert.equal(report.matchesDocumentOrder, false);
  assert.equal(report.firstDivergence.index, 1);
  assert.equal(report.firstDivergence.expectedLabel, "Review");
  assert.equal(report.firstDivergence.actualLabel, "Apply");
  assert.equal(report.firstDivergence.expected.keyboardIndex, 2);
  assert.equal(report.firstDivergence.actual.documentIndex, 2);
});

for (const attribute of ["hidden", "inert"]) {
  test(`a nested ${attribute} section drops out of both orders until rebuilt active`, () => {
    const build = (attrs) =>
      view(
        el("button", {}, "Back"),
        el(
          "section",
          attrs,
          el(
            "section",
            {},
            el("input", { "aria-label": "Query" }),
            el("div", { tabindex: "1" }, "Jump to results"),
          ),
        ),
        el("button", {}, "Next"),
      );

    const inactive = build({ [attribute]: "" });
    const report = checkKeyboardReadingOrder(inactive);
    assert.deepEqual(labels(report.documentOrder), ["Back", "Next"]);
    assert.deepEqual(labels(report.keyboardOrder), ["Back", "Next"]);
    assert.equal(report.hasPositiveTabindex, false);
    assert.equal(report.matchesDocumentOrder, true);
    assert.equal(report.firstDivergence, null);
    assert.deepEqual(keyboardReadingOrderProblems(inactive), []);

    const active = checkKeyboardReadingOrder(build({}));
    assert.deepEqual(labels(active.documentOrder), [
      "Back",
      "Query",
      "Jump to results",
      "Next",
    ]);
    assert.deepEqual(labels(active.keyboardOrder), [
      "Jump to results",
      "Back",
      "Query",
      "Next",
    ]);
    assert.equal(active.hasPositiveTabindex, true);
    assert.equal(active.matchesDocumentOrder, false);
    assert.equal(active.firstDivergence.index, 0);
    assert.equal(active.firstDivergence.expectedLabel, "Back");
    assert.equal(active.firstDivergence.actualLabel, "Jump to results");
  });
}

test("the first legend exception only lifts the disabled fieldset restriction", () => {
  const group = (attrs, label) =>
    el(
      "fieldset",
      { disabled: true, ...attrs },
      el("legend", {}, el("button", {}, label)),
      el("button", { tabindex: "1" }, "Locked"),
    );

  const report = checkKeyboardReadingOrder(
    view(
      group({ hidden: true }, "Hidden legend"),
      group({ inert: true }, "Inert legend"),
      group({}, "Unlock"),
    ),
  );
  assert.deepEqual(labels(report.documentOrder), ["Unlock"]);
  assert.deepEqual(labels(report.keyboardOrder), ["Unlock"]);
  assert.equal(report.hasPositiveTabindex, false);
  assert.equal(report.firstDivergence, null);
});
