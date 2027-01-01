import assert from "node:assert/strict";
import test from "node:test";
import { auditPickerFormErrors } from "../packages/picker/src/picker-form-error-associations.ts";
import { pickerTableHeaderProblems } from "../packages/picker/src/picker-accessible-table-headers.ts";
import { checkKeyboardReadingOrder } from "../packages/picker/src/picker-keyboard-reading-order.ts";
import { el } from "../packages/picker/src/picker-view.ts";

const records = {
  cedar: { name: "Cedar", minimum: "4" },
  maple: { name: "Maple", minimum: "7" },
};

function pickerView(
  order,
  { missingHeader = false, misplacedError = false } = {},
) {
  const bodyRows = order.map((key) => {
    const record = records[key];
    const fieldId = `${key}-minimum`;
    const errorId = `${key}-minimum-error`;
    const associatedError =
      misplacedError && key === "cedar" ? "maple-minimum-error" : errorId;
    return el(
      "tr",
      { id: `${key}-row` },
      el("th", { id: `${key}-row-heading`, scope: "row" }, record.name),
      el(
        "td",
        {
          headers:
            missingHeader && key === "cedar"
              ? `${key}-row-heading absent-column-heading`
              : `${key}-row-heading minimum-column-heading`,
        },
        el(
          "form",
          { id: `${key}-form` },
          el("label", { for: fieldId }, `${record.name} minimum score`),
          el("input", {
            id: fieldId,
            name: `${key}-minimum`,
            type: "number",
            "aria-invalid": "true",
            "aria-describedby": associatedError,
          }),
          el(
            "p",
            { id: errorId, class: "error", role: "alert" },
            `${record.name} minimum score must be a whole number from 1 to 10.`,
          ),
          el(
            "button",
            { type: "submit", id: `${key}-save` },
            `Save ${record.name}`,
          ),
        ),
      ),
    );
  });

  return {
    title: "Review minimum scores",
    body: [
      el(
        "table",
        { "aria-label": "Minimum scores by item" },
        el(
          "thead",
          {},
          el(
            "tr",
            {},
            el("th", { scope: "col" }, "Item"),
            el(
              "th",
              { id: "minimum-column-heading", scope: "col" },
              "Minimum score",
            ),
          ),
        ),
        el("tbody", {}, ...bodyRows),
      ),
    ],
    announcement: null,
  };
}

const controlIds = (view) =>
  checkKeyboardReadingOrder(view).keyboardOrder.map(({ id }) => id);

test("keyboard users can follow invalid fields and their errors after table rows reorder", () => {
  const beforeCorrection = pickerView(["cedar", "maple"]);
  const afterCorrection = pickerView(["maple", "cedar"]);

  for (const [step, view, order] of [
    ["initial submission", beforeCorrection, ["cedar", "maple"]],
    ["correction with reordered rows", afterCorrection, ["maple", "cedar"]],
  ]) {
    assert.deepEqual(pickerTableHeaderProblems(view.body), [], step);
    const errors = auditPickerFormErrors(view);
    assert.equal(errors.invalidFieldsInspected, 2, step);
    assert.deepEqual(errors.problems, [], step);

    const keyboard = checkKeyboardReadingOrder(view);
    assert.equal(keyboard.matchesDocumentOrder, true, step);
    assert.deepEqual(
      keyboard.keyboardOrder.map(({ id, label }) => [id, label]),
      order.flatMap((key) => [
        [`${key}-minimum`, `${records[key].name} minimum score`],
        [`${key}-save`, `Save ${records[key].name}`],
      ]),
      step,
    );
    for (const key of order) {
      const input = view.body[0].children[1].children
        .find((row) => row.attrs.id === `${key}-row`)
        .children[1].children[0].children.find((node) => node.tag === "input");
      assert.equal(
        input.attrs["aria-describedby"],
        `${key}-minimum-error`,
        step,
      );
      assert.match(
        view.body[0].children[1].children
          .find((row) => row.attrs.id === `${key}-row`)
          .children[1].children[0].children.find(
            (node) => node.attrs.id === `${key}-minimum-error`,
          ).children[0],
        new RegExp(records[key].name),
        step,
      );
    }
  }

  assert.deepEqual(controlIds(afterCorrection), [
    "maple-minimum",
    "maple-save",
    "cedar-minimum",
    "cedar-save",
  ]);
});

test("missing table headers and a cross-row error reference are detected", () => {
  const missingHeader = pickerView(["cedar", "maple"], { missingHeader: true });
  assert.equal(pickerTableHeaderProblems(missingHeader.body).length, 1);
  assert.deepEqual(auditPickerFormErrors(missingHeader).problems, []);

  const misplacedError = pickerView(["cedar", "maple"], {
    misplacedError: true,
  });
  assert.deepEqual(pickerTableHeaderProblems(misplacedError.body), []);
  const errors = auditPickerFormErrors(misplacedError);
  assert.deepEqual(
    errors.problems.map(({ kind, field, targetId }) => [
      kind,
      field.id,
      targetId,
    ]),
    [
      ["unspecific-error-message", "cedar-minimum", "maple-minimum-error"],
      ["unspecific-error-message", "maple-minimum", "maple-minimum-error"],
    ],
  );
  assert.equal(
    checkKeyboardReadingOrder(misplacedError).matchesDocumentOrder,
    true,
  );
});
