import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_SCORE_SETTINGS } from "../packages/core/src/score-settings.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  contextSizeView,
  readContextSize,
} from "../packages/picker/src/context-size-view.ts";
import {
  PICKER_ANNOUNCEMENT_ID,
  renderPage,
} from "../packages/picker/src/picker-view.ts";
import { createScorePreferencesFlow } from "../packages/picker/src/score-preferences-flow.ts";
import {
  readScoreSettings,
  scoreSettingsView,
} from "../packages/picker/src/score-settings-view.ts";

function elements(nodes, predicate, found = []) {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    if (predicate(node)) found.push(node);
    elements(node.children, predicate, found);
  }
  return found;
}

function textOf(node) {
  if (typeof node === "string") return node;
  return node.children.map(textOf).join("");
}

function visibleControls(view) {
  return elements(view.body, (node) => {
    if (node.tag === "button") return true;
    if (node.tag === "input") return node.attrs.type !== "hidden";
    return false;
  });
}

function formFor(view, action) {
  return elements(view.body, (node) => node.tag === "form").find(
    (form) =>
      elements(
        form.children,
        (node) =>
          node.tag === "input" &&
          node.attrs.type === "hidden" &&
          node.attrs.name === "action" &&
          node.attrs.value === action,
      ).length > 0,
  );
}

function visibleFieldValues(form, overrides = {}) {
  const values = {};
  for (const input of elements(
    form.children,
    (node) => node.tag === "input" && node.attrs.type !== "hidden",
  )) {
    const name = input.attrs.name;
    assert.equal(typeof name, "string");
    values[name] = Object.hasOwn(overrides, name)
      ? overrides[name]
      : [typeof input.attrs.value === "string" ? input.attrs.value : ""];
  }
  return values;
}

function assertUniqueLabels(view, step) {
  const inputs = elements(
    view.body,
    (node) => node.tag === "input" && node.attrs.type !== "hidden",
  );
  const labels = elements(view.body, (node) => node.tag === "label");
  const seenIds = new Set();
  const seenFor = new Set();

  for (const label of labels) {
    const target = label.attrs.for;
    assert.equal(typeof target, "string", `${step}: label needs for attribute`);
    assert.equal(
      seenFor.has(target),
      false,
      `${step}: duplicate label for "${target}"`,
    );
    seenFor.add(target);
    assert.ok(textOf(label).trim().length > 0, `${step}: non-empty label text`);
  }

  assert.equal(
    labels.length,
    inputs.length,
    `${step}: one label per visible input`,
  );

  for (const input of inputs) {
    const id = input.attrs.id;
    assert.equal(typeof id, "string", `${step}: input needs id attribute`);
    assert.equal(seenIds.has(id), false, `${step}: duplicate input id "${id}"`);
    seenIds.add(id);
    assert.equal(
      seenFor.has(id),
      true,
      `${step}: input "${id}" has matching label`,
    );
  }
}

function assertNaturalKeyboardOrder(controls, step) {
  for (const control of controls) {
    assert.equal(
      control.attrs.tabindex,
      undefined,
      `${step}: control "${control.attrs.id ?? textOf(control)}" uses natural tab order`,
    );
  }
}

function announcementText(page) {
  const pattern = new RegExp(
    `<div id="${PICKER_ANNOUNCEMENT_ID}" aria-live="polite" aria-atomic="true">([\\s\\S]*?)</div>`,
  );
  const match = page.match(pattern);
  assert.ok(match, "rendered page includes polite announcement live region");
  return match[1];
}

function memoryFile(initial) {
  let content = initial;
  return {
    async read() {
      return content;
    },
    async replace(text) {
      content = text;
    },
  };
}

test("context size view supports initial entry, error correction, saved values, and skipped state", () => {
  const key = { agent: "codex", model: "synthetic-model" };

  // Initial entry
  const initialView = contextSizeView(key, { state: "unasked" });
  assert.deepEqual(accessibilityProblems(initialView), []);
  assertUniqueLabels(initialView, "context initial");
  const initialControls = visibleControls(initialView);
  assertNaturalKeyboardOrder(initialControls, "context initial");
  assert.deepEqual(
    initialControls.map((node) =>
      node.tag === "input" ? node.attrs.name : textOf(node).trim(),
    ),
    ["tokens", "Save", "Not sure"],
  );
  assert.equal(initialView.announcement, null);
  assert.equal(announcementText(renderPage(initialView)), "");

  const saveForm = formFor(initialView, "save-context-size");
  const skipForm = formFor(initialView, "skip-context-size");
  assert.ok(saveForm, "save-context-size form present");
  assert.ok(skipForm, "skip-context-size form present");
  assert.deepEqual(
    readContextSize(visibleFieldValues(saveForm, { tokens: ["64000"] })),
    { ok: true, tokens: 64_000 },
  );

  // Correction after invalid input
  const invalid = readContextSize(
    visibleFieldValues(saveForm, { tokens: ["500"] }),
  );
  assert.equal(invalid.ok, false);
  const errorView = contextSizeView(key, { state: "unasked" }, invalid.message);
  assert.deepEqual(accessibilityProblems(errorView), []);
  assertUniqueLabels(errorView, "context error");
  assertNaturalKeyboardOrder(visibleControls(errorView), "context error");
  assert.equal(errorView.announcement, invalid.message);
  const errorPage = renderPage(errorView);
  assert.equal(announcementText(errorPage), invalid.message);

  const errorAlert = elements(
    errorView.body,
    (node) => node.attrs.role === "alert",
  )[0];
  assert.ok(errorAlert, "context error renders an alert");
  assert.equal(textOf(errorAlert), invalid.message);
  const errorInput = elements(
    errorView.body,
    (node) => node.tag === "input" && node.attrs.id === "context-size",
  )[0];
  assert.equal(errorInput.attrs["aria-invalid"], "true");
  assert.equal(errorInput.attrs["aria-describedby"], errorAlert.attrs.id);

  // Saved value
  const savedView = contextSizeView(key, { state: "set", tokens: 64_000 });
  assert.deepEqual(accessibilityProblems(savedView), []);
  assertUniqueLabels(savedView, "context saved");
  assertNaturalKeyboardOrder(visibleControls(savedView), "context saved");
  assert.equal(savedView.announcement, null);
  assert.equal(
    elements(savedView.body, (node) => node.attrs.role === "alert").length,
    0,
  );
  const savedInput = elements(
    savedView.body,
    (node) => node.tag === "input" && node.attrs.id === "context-size",
  )[0];
  assert.equal(savedInput.attrs["aria-invalid"], undefined);
  assert.equal(savedInput.attrs["aria-describedby"], undefined);
  assert.deepEqual(
    readContextSize(
      visibleFieldValues(formFor(savedView, "save-context-size")),
    ),
    {
      ok: true,
      tokens: 64_000,
    },
  );

  // Skipped choice
  const skippedView = contextSizeView(key, { state: "skipped" });
  assert.deepEqual(accessibilityProblems(skippedView), []);
  assertUniqueLabels(skippedView, "context skipped");
  assertNaturalKeyboardOrder(visibleControls(skippedView), "context skipped");
  assert.equal(skippedView.announcement, null);
  assert.match(
    renderPage(skippedView),
    /You chose not to set a context size\. You can change this later\./,
  );
});

test("score settings view supports initial entry, error correction, saved values, and restored defaults", async () => {
  // Initial entry
  const initialView = scoreSettingsView(DEFAULT_SCORE_SETTINGS);
  assert.deepEqual(accessibilityProblems(initialView), []);
  assertUniqueLabels(initialView, "score initial");
  const initialControls = visibleControls(initialView);
  assertNaturalKeyboardOrder(initialControls, "score initial");
  assert.deepEqual(
    initialControls.map((node) =>
      node.tag === "input" ? node.attrs.name : textOf(node).trim(),
    ),
    [
      "warning",
      "slowDown",
      "strongWarning",
      "multiplier",
      "Save",
      "Restore defaults",
    ],
  );
  assert.equal(initialView.announcement, null);
  assert.equal(announcementText(renderPage(initialView)), "");

  const saveForm = formFor(initialView, "save-levels");
  const resetForm = formFor(initialView, "reset-levels");
  assert.ok(saveForm, "save-levels form present");
  assert.ok(resetForm, "reset-levels form present");
  assert.deepEqual(readScoreSettings(visibleFieldValues(saveForm)), {
    ok: true,
    settings: DEFAULT_SCORE_SETTINGS,
  });

  // Correction after invalid input
  const submitted = visibleFieldValues(saveForm, {
    warning: ["80"],
    slowDown: ["50"],
    strongWarning: ["75"],
    multiplier: ["abc"],
  });
  const invalid = readScoreSettings(submitted);
  assert.equal(invalid.ok, false);
  const errorView = scoreSettingsView(
    DEFAULT_SCORE_SETTINGS,
    invalid.problems,
    submitted,
  );
  assert.deepEqual(accessibilityProblems(errorView), []);
  assertUniqueLabels(errorView, "score error");
  assertNaturalKeyboardOrder(visibleControls(errorView), "score error");
  assert.equal(errorView.announcement, invalid.problems.join(" "));
  const errorPage = renderPage(errorView);
  assert.equal(announcementText(errorPage), invalid.problems.join(" "));

  const alertList = elements(
    errorView.body,
    (node) => node.tag === "ul" && node.attrs.role === "alert",
  )[0];
  assert.ok(alertList, "score error renders an alert list");
  const fieldset = elements(
    errorView.body,
    (node) => node.tag === "fieldset",
  )[0];
  assert.equal(
    fieldset.attrs["aria-describedby"],
    `${alertList.attrs.id} score-setting-rules`,
  );
  const errorValues = visibleFieldValues(formFor(errorView, "save-levels"));
  assert.deepEqual(errorValues, submitted);

  // Saved custom values and restored defaults via flow
  const flow = createScorePreferencesFlow({
    file: memoryFile(undefined),
    loadInput: {
      items: [{ kind: "tool", tokens: 600, loaded: true }],
      totalContext: 200_000,
    },
    estimate: false,
    personPresent: true,
  });
  await flow.open();

  const customValues = visibleFieldValues(formFor(errorView, "save-levels"), {
    warning: ["20.5"],
    slowDown: ["45"],
    strongWarning: ["70.5"],
    multiplier: ["0.0000001"],
  });
  assert.equal(readScoreSettings(customValues).ok, true);

  const savedState = await flow.handle({
    action: ["save-levels"],
    ...customValues,
  });
  assert.deepEqual(savedState.problems, []);
  assert.deepEqual(accessibilityProblems(savedState.view), []);
  assertUniqueLabels(savedState.view, "score saved");
  assertNaturalKeyboardOrder(visibleControls(savedState.view), "score saved");
  assert.equal(savedState.view.announcement, null);
  assert.equal(
    elements(savedState.view.body, (node) => node.attrs.role === "alert")
      .length,
    0,
  );
  assert.deepEqual(
    readScoreSettings(
      visibleFieldValues(formFor(savedState.view, "save-levels")),
    ),
    {
      ok: true,
      settings: {
        warning: 20.5,
        slowDown: 45,
        strongWarning: 70.5,
        multiplier: 0.0000001,
      },
    },
  );

  const restoredState = await flow.handle({ action: ["reset-levels"] });
  assert.deepEqual(restoredState.problems, []);
  assert.deepEqual(accessibilityProblems(restoredState.view), []);
  assertUniqueLabels(restoredState.view, "score restored");
  assertNaturalKeyboardOrder(
    visibleControls(restoredState.view),
    "score restored",
  );
  assert.equal(restoredState.view.announcement, null);
  assert.equal(
    elements(restoredState.view.body, (node) => node.attrs.role === "alert")
      .length,
    0,
  );
  assert.deepEqual(
    readScoreSettings(
      visibleFieldValues(formFor(restoredState.view, "save-levels")),
    ),
    { ok: true, settings: DEFAULT_SCORE_SETTINGS },
  );
});
