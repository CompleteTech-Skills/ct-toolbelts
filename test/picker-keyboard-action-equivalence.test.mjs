import assert from "node:assert/strict";
import test from "node:test";
import { findKeyboardActionAmbiguities } from "../packages/picker/src/picker-keyboard-action-equivalence.ts";
import { scoreSettingsView } from "../packages/picker/src/score-settings-view.ts";
import { actionForm, el } from "../packages/picker/src/picker-view.ts";

const view = (...body) => ({ title: "Actions", body, announcement: null });
const submit = (label, attrs = {}) =>
  el("button", { type: "submit", ...attrs }, label);

test("reports same spoken result controls with different hidden targets", () => {
  const report = findKeyboardActionAmbiguities(
    view(
      actionForm(
        "choose-result",
        { result: "first-private-id" },
        submit("Select result"),
      ),
      actionForm(
        "choose-result",
        { result: "second-private-id" },
        submit("Select result"),
      ),
    ),
  );

  assert.equal(report.length, 1);
  assert.deepEqual(report[0], {
    firstPosition: 1,
    secondPosition: 2,
    firstLabel: "Select result",
    secondLabel: "Select result",
    message:
      'Keyboard stops 1 and 2 both announce "Select result" in the same group but submit different targets.',
  });
  assert.doesNotMatch(JSON.stringify(report), /private-id/);
});

test("uses visible fieldset legends to distinguish otherwise identical names", () => {
  const group = (legend, result) =>
    actionForm(
      "choose-result",
      { result },
      el("fieldset", {}, el("legend", {}, legend), submit("Select result")),
    );
  assert.deepEqual(
    findKeyboardActionAmbiguities(
      view(group("First result", "one"), group("Second result", "two")),
    ),
    [],
  );
});

test("ignores repeated equivalent controls and disabled controls", () => {
  assert.deepEqual(
    findKeyboardActionAmbiguities(
      view(
        actionForm(
          "choose-result",
          { result: "same" },
          submit("Select result"),
          submit("Select result"),
          submit("Select result", { disabled: true }),
        ),
        el(
          "fieldset",
          { disabled: true },
          submit("Select result", { name: "action", value: "different" }),
        ),
      ),
    ),
    [],
  );
});

test("inspects refreshed score actions through the real score settings view", () => {
  const scoreView = scoreSettingsView(
    { warning: 25, slowDown: 50, strongWarning: 75, multiplier: 5 },
    [],
    undefined,
    [
      { value: "refresh-score", label: "Refresh score" },
      { value: "refresh-score", label: "Refresh score" },
    ],
  );
  const report = findKeyboardActionAmbiguities(scoreView);
  assert.deepEqual(report, []);
});
