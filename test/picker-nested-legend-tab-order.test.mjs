import test from "node:test";
import assert from "node:assert/strict";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  checkKeyboardReadingOrder,
  keyboardReadingOrderProblems,
} from "../packages/picker/src/picker-keyboard-reading-order.ts";
import { el } from "../packages/picker/src/picker-view.ts";

const view = (...body) => ({ title: "Picker", body, announcement: null });

test("nested disabled fieldsets keep only actions exempt from every disabled ancestor", () => {
  const nested = view(
    el(
      "fieldset",
      { disabled: true },
      el(
        "legend",
        {},
        "Outer group",
        el("button", { id: "outer-first-legend" }, "Outer first legend"),
        el(
          "fieldset",
          { disabled: true },
          el(
            "legend",
            {},
            "Inner group",
            el("button", { id: "inner-first-legend" }, "Inner first legend"),
          ),
          el("button", { id: "inner-disabled-body" }, "Inner body"),
        ),
      ),
      el(
        "legend",
        {},
        el("button", { id: "outer-second-legend" }, "Outer second legend"),
      ),
      el("button", { id: "outer-disabled-body" }, "Outer body"),
      el(
        "fieldset",
        { disabled: true },
        el(
          "legend",
          {},
          el(
            "button",
            { id: "nested-under-disabled-outer" },
            "Nested first legend",
          ),
        ),
        el("button", { id: "nested-disabled-body" }, "Nested body"),
      ),
    ),
    el("label", { for: "standalone" }, "Standalone choice"),
    el("input", { id: "standalone", type: "text" }),
    el("p", { id: "aria-name" }, "Apply choice"),
    el(
      "button",
      { id: "labelled-by-action", "aria-labelledby": "aria-name" },
      "Apply",
    ),
  );

  const report = checkKeyboardReadingOrder(nested);
  assert.deepEqual(
    report.documentOrder.map(
      ({ tag, id, label, tabindex, documentIndex, keyboardIndex }) => ({
        tag,
        id,
        label,
        tabindex,
        documentIndex,
        keyboardIndex,
      }),
    ),
    [
      {
        tag: "button",
        id: "outer-first-legend",
        label: "Outer first legend",
        tabindex: null,
        documentIndex: 0,
        keyboardIndex: 0,
      },
      {
        tag: "button",
        id: "inner-first-legend",
        label: "Inner first legend",
        tabindex: null,
        documentIndex: 1,
        keyboardIndex: 1,
      },
      {
        tag: "input",
        id: "standalone",
        label: "Standalone choice",
        tabindex: null,
        documentIndex: 2,
        keyboardIndex: 2,
      },
      {
        tag: "button",
        id: "labelled-by-action",
        label: "Apply choice",
        tabindex: null,
        documentIndex: 3,
        keyboardIndex: 3,
      },
    ],
  );
  assert.deepEqual(
    report.keyboardOrder.map(({ id, label }) => ({ id, label })),
    [
      { id: "outer-first-legend", label: "Outer first legend" },
      { id: "inner-first-legend", label: "Inner first legend" },
      { id: "standalone", label: "Standalone choice" },
      { id: "labelled-by-action", label: "Apply choice" },
    ],
  );
  assert.equal(report.matchesDocumentOrder, true);
  assert.equal(report.hasPositiveTabindex, false);
  assert.equal(report.firstDivergence, null);
  assert.deepEqual(keyboardReadingOrderProblems(nested), []);

  const sharedProblems = accessibilityProblems(nested);
  assert.deepEqual(sharedProblems, []);
});

test("positive tabindex on a reachable first-legend action reports the first divergence", () => {
  const positive = view(
    el(
      "fieldset",
      { disabled: true },
      el(
        "legend",
        {},
        el(
          "button",
          { id: "reachable-positive", tabindex: "1" },
          "Priority action",
        ),
      ),
      el("button", { id: "disabled-action", tabindex: "2" }, "Disabled action"),
    ),
    el("button", { id: "later-action" }, "Later action"),
  );

  const report = checkKeyboardReadingOrder(positive);
  assert.equal(report.hasPositiveTabindex, true);
  assert.deepEqual(
    report.documentOrder.map(({ id, label }) => ({ id, label })),
    [
      { id: "reachable-positive", label: "Priority action" },
      { id: "later-action", label: "Later action" },
    ],
  );
  assert.deepEqual(
    report.keyboardOrder.map(({ id, label }) => ({ id, label })),
    [
      { id: "reachable-positive", label: "Priority action" },
      { id: "later-action", label: "Later action" },
    ],
  );
  assert.equal(report.matchesDocumentOrder, true);
  assert.equal(report.firstDivergence, null);

  const diverging = view(
    el("button", { id: "first-in-document" }, "First in document"),
    el(
      "fieldset",
      { disabled: true },
      el(
        "legend",
        {},
        el(
          "button",
          { id: "reachable-positive", tabindex: "1" },
          "Priority action",
        ),
      ),
      el(
        "button",
        { id: "disabled-positive", tabindex: "2" },
        "Disabled action",
      ),
    ),
    el("button", { id: "last-in-document" }, "Last in document"),
  );
  const divergence = checkKeyboardReadingOrder(diverging);
  assert.deepEqual(
    divergence.documentOrder.map(({ id }) => id),
    ["first-in-document", "reachable-positive", "last-in-document"],
  );
  assert.deepEqual(
    divergence.keyboardOrder.map(({ id }) => id),
    ["reachable-positive", "first-in-document", "last-in-document"],
  );
  assert.deepEqual(
    {
      index: divergence.firstDivergence?.index,
      expected: divergence.firstDivergence?.expected.id,
      actual: divergence.firstDivergence?.actual.id,
      expectedLabel: divergence.firstDivergence?.expectedLabel,
      actualLabel: divergence.firstDivergence?.actualLabel,
    },
    {
      index: 0,
      expected: "first-in-document",
      actual: "reachable-positive",
      expectedLabel: "First in document",
      actualLabel: "Priority action",
    },
  );
  assert.equal(
    keyboardReadingOrderProblems(diverging)[0]?.message,
    divergence.firstDivergence?.message,
  );
  assert.deepEqual(
    accessibilityProblems(diverging).map(({ rule, message }) => ({
      rule,
      message,
    })),
    [
      {
        rule: "keyboard",
        message:
          "Avoid positive tabindex and button or link roles on other elements.",
      },
      {
        rule: "keyboard",
        message:
          "Avoid positive tabindex and button or link roles on other elements.",
      },
    ],
  );
});
