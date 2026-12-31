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

for (const attribute of ["hidden", "inert"]) {
  for (const location of ["button", "ancestor"]) {
    test(`keeps Select targets aligned after Help with ${attribute} on the ${location}`, () => {
      const attrs = { [attribute]: "" };
      const help =
        location === "button"
          ? el("button", { type: "button", ...attrs }, "Help")
          : el("section", attrs, el("button", { type: "button" }, "Help"));
      const report = findKeyboardActionAmbiguities(
        view(
          help,
          actionForm("choose", { result: "one" }, submit("Select")),
          actionForm("choose", { result: "two" }, submit("Select")),
        ),
      );

      assert.equal(report.length, 1);
      assert.deepEqual(
        [report[0].firstPosition, report[0].secondPosition],
        [1, 2],
      );
      assert.equal(report[0].firstLabel, "Select");
      assert.equal(report[0].secondLabel, "Select");
    });
  }
}

test("an inactive submitter between equivalent targets cannot create a warning", () => {
  assert.deepEqual(
    findKeyboardActionAmbiguities(
      view(
        actionForm("choose", { result: "same" }, submit("Select")),
        actionForm(
          "choose",
          { result: "other" },
          submit("Select", { INERT: true }),
        ),
        actionForm(
          "choose",
          { result: "same" },
          submit("Select", { tabindex: "1" }),
        ),
      ),
    ),
    [],
  );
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

test("keeps keyboard positions aligned after links in disabled fieldsets", () => {
  const report = findKeyboardActionAmbiguities(
    view(
      el(
        "fieldset",
        { disabled: true },
        el("a", { href: "https://example.com/help" }, "Help"),
      ),
      actionForm("choose", { result: "one" }, submit("Select result")),
      actionForm("choose", { result: "two" }, submit("Select result")),
    ),
  );
  assert.equal(report.length, 1);
  assert.deepEqual([report[0].firstPosition, report[0].secondPosition], [2, 3]);
});

test("treats hidden fields in different name orders as the same target", () => {
  assert.deepEqual(
    findKeyboardActionAmbiguities(
      view(
        actionForm(
          "choose",
          { result: "one", scope: "all" },
          submit("Select result"),
        ),
        actionForm(
          "choose",
          { scope: "all", result: "one" },
          submit("Select result"),
        ),
      ),
    ),
    [],
  );
});

test("preserves text adjacency in inline legend markup", () => {
  const group = (legend, result) =>
    actionForm(
      "choose",
      { result },
      el("fieldset", {}, el("legend", {}, ...legend), submit("Select result")),
    );
  const report = findKeyboardActionAmbiguities(
    view(
      group(["Result"], "one"),
      group(["Res", el("strong", {}, "ult")], "two"),
    ),
  );
  assert.equal(report.length, 1);
});

test("resolves external submitters through their form attribute", () => {
  const report = findKeyboardActionAmbiguities(
    view(
      el(
        "form",
        { id: "first" },
        el("input", { type: "hidden", name: "result", value: "one" }),
      ),
      el(
        "form",
        { id: "second" },
        el("input", { type: "hidden", name: "result", value: "two" }),
      ),
      submit("Select result", { form: "first", name: "choice", value: "one" }),
      submit("Select result", { form: "second", name: "choice", value: "two" }),
    ),
  );
  assert.equal(report.length, 1);
  assert.deepEqual([report[0].firstPosition, report[0].secondPosition], [1, 2]);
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
