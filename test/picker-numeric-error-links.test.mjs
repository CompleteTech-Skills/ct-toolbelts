import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_SCORE_SETTINGS,
  checkScoreSettings,
} from "../packages/core/src/score-settings.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  contextSizeView,
  readContextSize,
} from "../packages/picker/src/context-size-view.ts";
import { auditPickerFormErrors } from "../packages/picker/src/picker-form-error-associations.ts";
import {
  checkKeyboardReadingOrder,
  keyboardReadingOrderProblems,
} from "../packages/picker/src/picker-keyboard-reading-order.ts";
import {
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
import {
  readScoreSettings,
  scoreSettingsView,
} from "../packages/picker/src/score-settings-view.ts";

function collectElements(nodes, found = []) {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    found.push(node);
    collectElements(node.children, found);
  }
  return found;
}

function textOf(node) {
  if (typeof node === "string") return node;
  return node.children.map(textOf).join("");
}

function findById(view, id) {
  return collectElements(view.body).find((node) => node.attrs.id === id);
}

function formActions(view) {
  return collectElements(view.body)
    .filter(
      (node) =>
        node.tag === "input" &&
        node.attrs.type === "hidden" &&
        node.attrs.name === "action",
    )
    .map((node) => node.attrs.value);
}

function assertHealthyView(view, step, errorAuditOptions) {
  assert.deepEqual(
    accessibilityProblems(view),
    [],
    `${step}: accessibilityProblems should be empty`,
  );
  const errorReport = auditPickerFormErrors(view, errorAuditOptions);
  assert.deepEqual(
    errorReport.problems,
    [],
    `${step}: auditPickerFormErrors should report no problems`,
  );
  const orderReport = checkKeyboardReadingOrder(view);
  assert.equal(
    orderReport.matchesDocumentOrder,
    true,
    `${step}: keyboard order should match document order`,
  );
  assert.equal(orderReport.hasPositiveTabindex, false, step);
  assert.deepEqual(keyboardReadingOrderProblems(view), [], step);
  return { errorReport, orderReport };
}

test("context size view links numeric validation errors, keeps actions and order, and clears on correction", () => {
  const key = { agent: "demo-agent", model: "demo-model" };

  // Clean initial view has no error references or invalid markers.
  const initialView = contextSizeView(key, { state: "unasked" });
  const initialCheck = assertHealthyView(initialView, "context initial");
  assert.equal(initialCheck.errorReport.invalidFieldsInspected, 0);
  assert.deepEqual(
    initialCheck.orderReport.keyboardOrder.map((control) => control.label),
    ["Context size in tokens", "Save", "Not sure"],
  );
  assert.deepEqual(formActions(initialView), [
    "save-context-size",
    "skip-context-size",
  ]);
  const initialInput = findById(initialView, "context-size");
  assert.equal(initialInput.attrs["aria-invalid"], undefined);
  assert.equal(initialInput.attrs["aria-describedby"], undefined);
  assert.equal(findById(initialView, "context-size-error"), undefined);
  assert.equal(initialView.announcement, null);

  // Real non-digit validation result connects the alert to the input.
  const nonDigits = readContextSize({ tokens: ["32K"] });
  assert.equal(nonDigits.ok, false);
  const nonDigitsView = contextSizeView(
    key,
    { state: "unasked" },
    nonDigits.message,
  );
  const nonDigitsCheck = assertHealthyView(nonDigitsView, "context non-digits");
  assert.equal(nonDigitsCheck.errorReport.invalidFieldsInspected, 1);
  assert.deepEqual(
    nonDigitsCheck.orderReport.keyboardOrder.map((control) => control.label),
    ["Context size in tokens", "Save", "Not sure"],
  );
  assert.deepEqual(formActions(nonDigitsView), [
    "save-context-size",
    "skip-context-size",
  ]);
  const nonDigitsInput = findById(nonDigitsView, "context-size");
  const nonDigitsError = findById(nonDigitsView, "context-size-error");
  assert.ok(nonDigitsError);
  assert.equal(nonDigitsError.attrs.role, "alert");
  assert.equal(textOf(nonDigitsError), nonDigits.message);
  assert.equal(nonDigitsInput.attrs["aria-invalid"], "true");
  assert.equal(nonDigitsInput.attrs["aria-describedby"], "context-size-error");
  assert.equal(nonDigitsView.announcement, nonDigits.message);

  const nonDigitsUpdate = renderUpdate(nonDigitsView);
  assert.match(nonDigitsUpdate.main, /id="context-size-error"/);
  assert.match(nonDigitsUpdate.main, /aria-invalid="true"/);
  assert.match(nonDigitsUpdate.main, /aria-describedby="context-size-error"/);
  assert.equal(nonDigitsUpdate.announcement, nonDigits.message);

  // Out-of-range numeric error preserves submitted digits and existing cancel action.
  const tooSmall = readContextSize({ tokens: ["500"] });
  assert.equal(tooSmall.ok, false);
  const savedBefore = { state: "set", tokens: 32_000 };
  const tooSmallView = contextSizeView(
    key,
    savedBefore,
    tooSmall.message,
    { value: "500", status: "unsaved" },
    undefined,
    "edit-1",
  );
  const tooSmallCheck = assertHealthyView(tooSmallView, "context too small");
  assert.equal(tooSmallCheck.errorReport.invalidFieldsInspected, 1);
  assert.deepEqual(formActions(tooSmallView), [
    "save-context-size",
    "skip-context-size",
    "cancel-context-size",
  ]);
  assert.deepEqual(
    tooSmallCheck.orderReport.keyboardOrder.map((control) => control.label),
    ["Context size in tokens (500 is unsaved)", "Save", "Not sure", "Cancel"],
  );
  const tooSmallInput = findById(tooSmallView, "context-size");
  assert.equal(tooSmallInput.attrs.value, "500");
  assert.equal(tooSmallInput.attrs["aria-invalid"], "true");
  assert.equal(tooSmallInput.attrs["aria-describedby"], "context-size-error");
  assert.equal(
    textOf(findById(tooSmallView, "context-size-error")),
    tooSmall.message,
  );

  // Successful resubmission clears obsolete error markers and alert text.
  const valid = readContextSize({ tokens: ["64000"] });
  assert.deepEqual(valid, { ok: true, tokens: 64_000 });
  const correctedView = contextSizeView(key, {
    state: "set",
    tokens: valid.tokens,
  });
  const correctedCheck = assertHealthyView(correctedView, "context corrected");
  assert.equal(correctedCheck.errorReport.invalidFieldsInspected, 0);
  const correctedInput = findById(correctedView, "context-size");
  assert.equal(correctedInput.attrs.value, "64000");
  assert.equal(correctedInput.attrs["aria-invalid"], undefined);
  assert.equal(correctedInput.attrs["aria-describedby"], undefined);
  assert.equal(findById(correctedView, "context-size-error"), undefined);
  assert.equal(correctedView.announcement, null);

  const correctedUpdate = renderUpdate(correctedView);
  assert.doesNotMatch(correctedUpdate.main, /aria-invalid=/);
  assert.doesNotMatch(correctedUpdate.main, /aria-describedby=/);
  assert.doesNotMatch(correctedUpdate.main, /context-size-error/);
  assert.equal(correctedUpdate.announcement, null);
});

test("score settings view handles two simultaneous errors, partial correction, and successful resubmission", () => {
  const expectedLabels = [
    "Warning limit",
    "Slow down limit",
    "Strong warning limit",
    "Multiplier",
    "Save",
    "Restore defaults",
  ];

  // Clean baseline has only rules on the fieldset and no field error links.
  const initialView = scoreSettingsView(DEFAULT_SCORE_SETTINGS);
  const initialCheck = assertHealthyView(initialView, "score initial");
  assert.equal(initialCheck.errorReport.invalidFieldsInspected, 0);
  assert.deepEqual(
    initialCheck.orderReport.keyboardOrder.map((control) => control.label),
    expectedLabels,
  );
  assert.deepEqual(formActions(initialView), ["save-levels", "reset-levels"]);
  const initialFieldset = collectElements(initialView.body).find(
    (node) => node.tag === "fieldset",
  );
  assert.equal(
    initialFieldset.attrs["aria-describedby"],
    "score-setting-rules",
  );

  // Step 1: Two simultaneous numeric format errors.
  const bothInvalidValues = {
    warning: ["abc"],
    slowDown: ["50"],
    strongWarning: ["75"],
    multiplier: ["1e2"],
  };
  const bothInvalid = readScoreSettings(bothInvalidValues);
  assert.equal(bothInvalid.ok, false);
  assert.equal(bothInvalid.problems.length, 2);
  const bothInvalidView = scoreSettingsView(
    DEFAULT_SCORE_SETTINGS,
    bothInvalid.problems,
    bothInvalidValues,
  );
  const bothInvalidCheck = assertHealthyView(
    bothInvalidView,
    "score two simultaneous errors",
  );
  assert.equal(bothInvalidCheck.errorReport.invalidFieldsInspected, 2);
  assert.deepEqual(
    bothInvalidCheck.orderReport.keyboardOrder.map((control) => control.label),
    expectedLabels,
  );
  assert.deepEqual(formActions(bothInvalidView), [
    "save-levels",
    "reset-levels",
  ]);
  const summary = findById(bothInvalidView, "score-settings-errors");
  assert.ok(summary);
  assert.equal(summary.attrs.role, "alert");
  assert.equal(
    summary.children.length,
    2,
    "summary lists both validation problems",
  );

  assert.equal(
    findById(bothInvalidView, "score-setting-warning").attrs.value,
    "abc",
  );
  assert.equal(
    findById(bothInvalidView, "score-setting-warning").attrs["aria-invalid"],
    "true",
  );
  assert.equal(
    findById(bothInvalidView, "score-setting-warning").attrs[
      "aria-describedby"
    ],
    "score-setting-warning-error",
  );
  assert.equal(
    textOf(findById(bothInvalidView, "score-setting-warning-error")),
    "Warning limit must be a plain decimal number.",
  );

  assert.equal(
    findById(bothInvalidView, "score-setting-multiplier").attrs.value,
    "1e2",
  );
  assert.equal(
    findById(bothInvalidView, "score-setting-multiplier").attrs["aria-invalid"],
    "true",
  );
  assert.equal(
    findById(bothInvalidView, "score-setting-multiplier").attrs[
      "aria-describedby"
    ],
    "score-setting-multiplier-error",
  );
  assert.equal(
    textOf(findById(bothInvalidView, "score-setting-multiplier-error")),
    "Multiplier must be a plain decimal number.",
  );

  for (const cleanKey of ["slowDown", "strongWarning"]) {
    const input = findById(bothInvalidView, `score-setting-${cleanKey}`);
    assert.equal(input.attrs["aria-invalid"], undefined);
    assert.equal(input.attrs["aria-describedby"], undefined);
    assert.equal(
      findById(bothInvalidView, `score-setting-${cleanKey}-error`),
      undefined,
    );
  }

  // Step 2: Partial correction fixes warning while multiplier remains invalid.
  const partialValues = {
    warning: ["20"],
    slowDown: ["50"],
    strongWarning: ["75"],
    multiplier: ["1e2"],
  };
  const partial = readScoreSettings(partialValues);
  assert.equal(partial.ok, false);
  assert.deepEqual(partial.problems, [
    "Multiplier must be a plain decimal number.",
  ]);
  const partialView = scoreSettingsView(
    DEFAULT_SCORE_SETTINGS,
    partial.problems,
    partialValues,
  );
  const partialCheck = assertHealthyView(partialView, "score partial fix");
  assert.equal(partialCheck.errorReport.invalidFieldsInspected, 1);

  const partialWarning = findById(partialView, "score-setting-warning");
  assert.equal(partialWarning.attrs.value, "20");
  assert.equal(partialWarning.attrs["aria-invalid"], undefined);
  assert.equal(partialWarning.attrs["aria-describedby"], undefined);
  assert.equal(findById(partialView, "score-setting-warning-error"), undefined);

  const partialMultiplier = findById(partialView, "score-setting-multiplier");
  assert.equal(partialMultiplier.attrs.value, "1e2");
  assert.equal(partialMultiplier.attrs["aria-invalid"], "true");
  assert.equal(
    partialMultiplier.attrs["aria-describedby"],
    "score-setting-multiplier-error",
  );
  assert.equal(
    textOf(findById(partialView, "score-setting-multiplier-error")),
    "Multiplier must be a plain decimal number.",
  );
  const partialUpdate = renderUpdate(partialView);
  assert.doesNotMatch(partialUpdate.main, /score-setting-warning-error/);
  assert.match(partialUpdate.main, /score-setting-multiplier-error/);

  // Step 3: Successful resubmission clears all errors and restores rules-only description.
  const fixedValues = {
    warning: ["20"],
    slowDown: ["50"],
    strongWarning: ["75"],
    multiplier: ["4.5"],
  };
  const fixed = readScoreSettings(fixedValues);
  assert.deepEqual(fixed, {
    ok: true,
    settings: { warning: 20, slowDown: 50, strongWarning: 75, multiplier: 4.5 },
  });
  const fixedView = scoreSettingsView(fixed.settings, []);
  const fixedCheck = assertHealthyView(fixedView, "score corrected");
  assert.equal(fixedCheck.errorReport.invalidFieldsInspected, 0);
  assert.equal(findById(fixedView, "score-settings-errors"), undefined);
  assert.equal(fixedView.announcement, null);
  const fixedFieldset = collectElements(fixedView.body).find(
    (node) => node.tag === "fieldset",
  );
  assert.equal(fixedFieldset.attrs["aria-describedby"], "score-setting-rules");
  for (const key of ["warning", "slowDown", "strongWarning", "multiplier"]) {
    const input = findById(fixedView, `score-setting-${key}`);
    assert.equal(input.attrs["aria-invalid"], undefined);
    assert.equal(input.attrs["aria-describedby"], undefined);
    assert.equal(findById(fixedView, `score-setting-${key}-error`), undefined);
  }
  const fixedPage = renderPage(fixedView);
  assert.doesNotMatch(fixedPage, /aria-invalid=/);
  assert.doesNotMatch(fixedPage, /score-settings-errors/);
});

test("score settings view links related threshold ordering errors to every involved control", () => {
  const orderedValues = {
    warning: ["60"],
    slowDown: ["50"],
    strongWarning: ["40"],
    multiplier: ["3.25"],
  };
  const checked = readScoreSettings(orderedValues);
  assert.equal(checked.ok, false);
  assert.deepEqual(checked.problems, [
    "Warning limit must be lower than slow down limit.",
    "Slow down limit must be lower than strong warning limit.",
  ]);
  const view = scoreSettingsView(
    DEFAULT_SCORE_SETTINGS,
    checked.problems,
    orderedValues,
  );
  const report = assertHealthyView(view, "score ordering errors");
  assert.equal(report.errorReport.invalidFieldsInspected, 3);

  assert.equal(
    textOf(findById(view, "score-setting-warning-error")),
    "Warning limit must be lower than slow down limit.",
  );
  assert.equal(
    textOf(findById(view, "score-setting-slowDown-error")),
    "Warning limit must be lower than slow down limit. Slow down limit must be lower than strong warning limit.",
  );
  assert.equal(
    textOf(findById(view, "score-setting-strongWarning-error")),
    "Slow down limit must be lower than strong warning limit.",
  );

  const multiplierInput = findById(view, "score-setting-multiplier");
  assert.equal(multiplierInput.attrs.value, "3.25");
  assert.equal(multiplierInput.attrs["aria-invalid"], undefined);
  assert.equal(multiplierInput.attrs["aria-describedby"], undefined);
  assert.equal(findById(view, "score-setting-multiplier-error"), undefined);
});

test("score settings view keeps unrelated form problems at summary level only", () => {
  const unknownCheck = checkScoreSettings({
    ...DEFAULT_SCORE_SETTINGS,
    extra: 1,
  });
  assert.equal(unknownCheck.ok, false);
  const problems = [
    ...unknownCheck.problems,
    "Could not save score settings. Previous values were kept.",
  ];
  const view = scoreSettingsView(DEFAULT_SCORE_SETTINGS, problems);
  const report = assertHealthyView(view, "score unrelated summary problems", {
    inferInvalidFieldsFromView: false,
    invalidFieldIds: [],
  });
  assert.equal(report.errorReport.invalidFieldsInspected, 0);

  const summary = findById(view, "score-settings-errors");
  assert.ok(summary);
  assert.deepEqual(
    summary.children.map((item) => textOf(item)),
    problems,
  );
  const fieldset = collectElements(view.body).find(
    (node) => node.tag === "fieldset",
  );
  assert.equal(
    fieldset.attrs["aria-describedby"],
    "score-settings-errors score-setting-rules",
  );
  for (const key of ["warning", "slowDown", "strongWarning", "multiplier"]) {
    const input = findById(view, `score-setting-${key}`);
    assert.equal(input.attrs["aria-invalid"], undefined);
    assert.equal(input.attrs["aria-describedby"], undefined);
    assert.equal(findById(view, `score-setting-${key}-error`), undefined);
  }
});
