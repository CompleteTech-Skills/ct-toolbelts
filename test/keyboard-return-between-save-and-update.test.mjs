import assert from "node:assert/strict";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { offerBeltUpdate } from "../packages/core/src/belt-update-offer.ts";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { findKeyboardActionAmbiguities } from "../packages/picker/src/picker-keyboard-action-equivalence.ts";
import { checkKeyboardReadingOrder } from "../packages/picker/src/picker-keyboard-reading-order.ts";
import {
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
import {
  SAVE_QUESTION_ACTION,
  saveQuestionView,
  submitSaveQuestion,
} from "../packages/picker/src/save-belt-screen.ts";
import {
  UPDATE_BELT_ACTION,
  submitUpdateBelt,
  updateBeltView,
} from "../packages/picker/src/update-belt-screen.ts";

const TIME = "2026-12-30T10:00:00.000Z";
const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const COMMIT_C = "c".repeat(40);

function fingerprint(index) {
  return `sha256:${index.toString(16).padStart(64, "0")}`;
}

function makeLongToolServer(serverName, count = 14) {
  return {
    kind: "tool",
    server: serverName,
    package: `npm:@example/${serverName}@1.0.0`,
    tools: Array.from({ length: count }, (_, idx) => ({
      name: `check_rule_${String(idx + 1).padStart(2, "0")}`,
      fingerprint: fingerprint(idx + 1),
    })),
  };
}

function makeSaveQuestion() {
  const usedSkill = {
    kind: "skill",
    name: "release-check",
    repo: "github.com/example/release-skills",
    path: "skills/release-check",
    commit: COMMIT_A,
  };
  const uncheckedSkill = {
    kind: "skill",
    name: "release-checks",
    repo: "github.com/example/release-skills",
    path: "skills/release-checks",
    commit: COMMIT_B,
  };
  const longToolGroup = makeLongToolServer("release-audit-tools", 14);

  return buildSaveQuestion({
    candidates: [
      { ref: { kind: "skill", id: "skill:used" }, item: usedSkill },
      { ref: { kind: "skill", id: "skill:unchecked" }, item: uncheckedSkill },
      { ref: { kind: "tool", id: "tool:long-group" }, item: longToolGroup },
    ],
    events: [
      {
        type: "load",
        item: { kind: "skill", id: "skill:used" },
        cause: "user",
        time: TIME,
        round: 1,
      },
      {
        type: "use",
        item: { kind: "skill", id: "skill:used" },
        time: TIME,
        round: 1,
      },
      {
        type: "load",
        item: { kind: "skill", id: "skill:unchecked" },
        cause: "automatic",
        time: TIME,
        round: 1,
      },
      {
        type: "load",
        item: { kind: "tool", id: "tool:long-group" },
        cause: "user",
        time: TIME,
        round: 1,
      },
    ],
    job: "Release audit",
    takenNames: [],
  });
}

function makeUpdateFixture() {
  const originalSkill = {
    kind: "skill",
    name: "release-check",
    repo: "github.com/example/release-skills",
    path: "skills/release-check",
    commit: COMMIT_A,
  };
  const addedUncheckedSkill = {
    kind: "skill",
    name: "release-checks",
    repo: "github.com/example/release-skills",
    path: "skills/release-checks",
    commit: COMMIT_C,
  };
  const addedLongToolGroup = makeLongToolServer("release-audit-tools", 14);

  const belt = {
    format_version: 1,
    name: "release-audit-base",
    version: "1.0.0",
    description: "Run release checks before publishing.",
    license: "CC-BY-4.0",
    tasks: ["audit a release"],
    category: "testing-and-quality",
    items: [originalSkill],
  };
  const text = JSON.stringify(belt, null, 2);
  const entry = {
    id: "d".repeat(64),
    origin: "saved",
    storedAt: TIME,
    name: belt.name,
    version: belt.version,
    text,
  };
  const offer = offerBeltUpdate(entry, belt, [
    addedUncheckedSkill,
    addedLongToolGroup,
  ]);
  assert.ok(offer, "expected a non-null update offer");
  return { belt, entry, offer };
}

function makeFakeLibrary(entry) {
  const entries = new Map([[entry.id, { ...entry }]]);
  let putCalls = 0;
  let replaceCalls = 0;

  return {
    get putCalls() {
      return putCalls;
    },
    get replaceCalls() {
      return replaceCalls;
    },
    async get(id) {
      const current = entries.get(id);
      return current ? { ...current } : undefined;
    },
    async put(text, origin, options = {}) {
      putCalls += 1;
      const parsed = readBelt(
        text,
        origin === "imported" ? "portable" : "local",
      );
      if (!parsed.ok) return { status: "invalid", problems: parsed.problems };
      const existing = [...entries.values()].find(
        (item) => item.name === parsed.belt.name,
      );
      if (existing && !options.replace) return { status: "exists" };
      const next = {
        id: existing ? existing.id : `copy-${entries.size + 1}`,
        origin,
        storedAt: TIME,
        name: parsed.belt.name,
        version: parsed.belt.version,
        text,
      };
      entries.set(next.id, next);
      return { status: "stored", entry: { ...next } };
    },
    async replaceIfUnchanged(id, expectedText, text, origin) {
      replaceCalls += 1;
      const current = entries.get(id);
      if (!current || current.text !== expectedText) {
        return { status: "changed" };
      }
      const parsed = readBelt(
        text,
        origin === "imported" ? "portable" : "local",
      );
      if (!parsed.ok) return { status: "invalid", problems: parsed.problems };
      const next = {
        id,
        origin,
        storedAt: TIME,
        name: parsed.belt.name,
        version: parsed.belt.version,
        text,
      };
      entries.set(id, next);
      return { status: "stored", entry: { ...next } };
    },
  };
}

function findElements(nodes, predicate, found = []) {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    if (predicate(node)) found.push(node);
    findElements(node.children, predicate, found);
  }
  return found;
}

function textOf(node) {
  if (typeof node === "string") return node;
  return node.children.map(textOf).join("").replace(/\s+/g, " ").trim();
}

function findById(view, id) {
  return findElements(view.body, (node) => node.attrs.id === id)[0];
}

function describedByText(view, control) {
  const ref = control.attrs["aria-describedby"];
  if (typeof ref !== "string" || ref.trim() === "") return "";
  return ref
    .trim()
    .split(/\s+/)
    .map((id) => {
      const target = findById(view, id);
      assert.ok(target, `expected aria-describedby target #${id}`);
      return textOf(target);
    })
    .join(" ");
}

function wrappingLabelText(view, control) {
  const labels = findElements(
    view.body,
    (node) =>
      node.tag.toLowerCase() === "label" &&
      findElements(node.children, (child) => child === control).length > 0,
  );
  if (labels.length > 0) return textOf(labels[0]);
  if (typeof control.attrs.id === "string") {
    const linked = findElements(
      view.body,
      (node) =>
        node.tag.toLowerCase() === "label" &&
        node.attrs.for === control.attrs.id,
    )[0];
    if (linked) return textOf(linked);
  }
  return "";
}

function hiddenActionValue(form) {
  const input = findElements(
    form.children,
    (node) =>
      node.tag.toLowerCase() === "input" &&
      node.attrs.type === "hidden" &&
      node.attrs.name === "action",
  )[0];
  return input && typeof input.attrs.value === "string"
    ? input.attrs.value
    : null;
}

function findSubmitButton(view, label) {
  return findElements(
    view.body,
    (node) =>
      node.tag.toLowerCase() === "button" &&
      (node.attrs.type === undefined || node.attrs.type === "submit") &&
      textOf(node) === label,
  )[0];
}

function collectSubmissionValues(
  view,
  form,
  submitButton,
  { nameOverride, selectedOverride } = {},
) {
  const values = {};
  const add = (key, value) => {
    values[key] = [...(values[key] ?? []), value];
  };

  const controls = findElements(form.children, (node) =>
    ["input", "select"].includes(node.tag.toLowerCase()),
  );
  for (const control of controls) {
    const name = control.attrs.name;
    if (typeof name !== "string" || name === "") continue;
    const type =
      typeof control.attrs.type === "string"
        ? control.attrs.type.toLowerCase()
        : "text";
    if (name === "name" && nameOverride !== undefined) continue;
    if (name === "selected" && selectedOverride !== undefined) continue;
    if (type === "checkbox" || type === "radio") {
      if (
        control.attrs.checked === true &&
        typeof control.attrs.value === "string"
      ) {
        add(name, control.attrs.value);
      }
      continue;
    }
    if (typeof control.attrs.value === "string") {
      add(name, control.attrs.value);
    }
  }

  if (nameOverride !== undefined) add("name", nameOverride);
  if (selectedOverride !== undefined) {
    for (const value of selectedOverride) add("selected", value);
  }
  if (
    typeof submitButton.attrs.name === "string" &&
    typeof submitButton.attrs.value === "string"
  ) {
    add(submitButton.attrs.name, submitButton.attrs.value);
  }
  return values;
}

function assertQuestionSemantics(view, step) {
  assert.deepEqual(
    accessibilityProblems(view),
    [],
    `${step}: expected no accessibility problems`,
  );
  const readingOrder = checkKeyboardReadingOrder(view);
  assert.equal(
    readingOrder.matchesDocumentOrder,
    true,
    `${step}: keyboard order should match document order`,
  );
  assert.equal(
    readingOrder.hasPositiveTabindex,
    false,
    `${step}: must not rely on positive tabindex`,
  );
  assert.deepEqual(
    findKeyboardActionAmbiguities(view),
    [],
    `${step}: expected unambiguous keyboard submit targets`,
  );

  const ids = new Set();
  for (const node of findElements(
    view.body,
    (element) => typeof element.attrs.id === "string",
  )) {
    const id = node.attrs.id;
    assert.equal(ids.has(id), false, `${step}: duplicate id ${id}`);
    ids.add(id);
  }

  const update = renderUpdate(view);
  assert.doesNotMatch(
    update.main,
    /\sstyle=/i,
    `${step}: rendered markup must not contain inline styles`,
  );
  const page = renderPage(view);
  assert.match(page, /aria-live="polite"/, `${step}: expected live region`);
  return { readingOrder, update, page };
}

test("keyboard navigation moves from save question to update question with independent action targets and zero writes on cancel", async () => {
  const saveQuestion = makeSaveQuestion();
  const { belt, entry, offer } = makeUpdateFixture();
  const library = makeFakeLibrary(entry);
  let saveWrites = 0;
  const savePut = async () => {
    saveWrites += 1;
    throw new Error("cancel must never write");
  };

  // Render save question with similar names, a long tool group, and an initially unchecked skill.
  const saveView = saveQuestionView(saveQuestion);
  assertQuestionSemantics(saveView, "initial save question");

  const saveForm = findElements(
    saveView.body,
    (node) => node.tag.toLowerCase() === "form",
  )[0];
  assert.ok(saveForm, "save question needs a form");
  assert.equal(hiddenActionValue(saveForm), SAVE_QUESTION_ACTION);

  const saveNameInput = findElements(
    saveForm.children,
    (node) => node.tag.toLowerCase() === "input" && node.attrs.name === "name",
  )[0];
  assert.ok(saveNameInput);
  assert.match(wrappingLabelText(saveView, saveNameInput), /Belt name/);

  const checkboxes = findElements(
    saveForm.children,
    (node) =>
      node.tag.toLowerCase() === "input" && node.attrs.type === "checkbox",
  );
  assert.equal(checkboxes.length, 3);

  const labeledChoices = checkboxes.map((checkbox) => ({
    checkbox,
    value: checkbox.attrs.value,
    checked: checkbox.attrs.checked === true,
    label: wrappingLabelText(saveView, checkbox),
    description: describedByText(saveView, checkbox),
  }));

  const usedChoice = labeledChoices.find((choice) =>
    choice.label.includes("skill:used"),
  );
  const uncheckedChoice = labeledChoices.find((choice) =>
    choice.label.includes("skill:unchecked"),
  );
  const toolGroupChoice = labeledChoices.find((choice) =>
    choice.label.includes("tool:long-group"),
  );
  assert.ok(usedChoice && usedChoice.checked === true);
  assert.match(usedChoice.description, /Used in this session/);
  assert.ok(uncheckedChoice && uncheckedChoice.checked === false);
  assert.match(uncheckedChoice.description, /Unused in this session/);
  assert.ok(toolGroupChoice);
  assert.match(toolGroupChoice.label, /release-audit-tools/);

  // Follow accessible names to edit selection (include the initially unchecked skill), then cancel via Not now.
  const saveCancel = findSubmitButton(saveView, "Not now");
  assert.ok(saveCancel);
  assert.equal(saveCancel.attrs.formnovalidate, true);
  const editedSelection = [usedChoice.value, uncheckedChoice.value];
  const saveCancelled = await submitSaveQuestion(
    saveQuestion,
    collectSubmissionValues(saveView, saveForm, saveCancel, {
      nameOverride: "release-audit-edited",
      selectedOverride: editedSelection,
    }),
    savePut,
  );
  assert.equal(saveCancelled.result.status, "not-saved");
  assert.equal(saveWrites, 0);
  assert.equal(saveCancelled.view.announcement, "Nothing was saved.");

  // Open the update question and verify its independent form target and button descriptions.
  const updateView = updateBeltView(offer);
  const { update: updateMarkup } = assertQuestionSemantics(
    updateView,
    "initial update question",
  );
  const updateForm = findElements(
    updateView.body,
    (node) => node.tag.toLowerCase() === "form",
  )[0];
  assert.ok(updateForm);
  assert.equal(hiddenActionValue(updateForm), UPDATE_BELT_ACTION);
  assert.notEqual(
    hiddenActionValue(updateForm),
    hiddenActionValue(saveForm),
    "save and update questions must have independent action targets",
  );

  const updateNameInput = findElements(
    updateForm.children,
    (node) => node.tag.toLowerCase() === "input" && node.attrs.name === "name",
  )[0];
  assert.ok(updateNameInput);
  assert.equal(updateNameInput.attrs.value, "");
  assert.match(
    wrappingLabelText(updateView, updateNameInput),
    /New belt name \(Save as new only\)/,
  );
  assert.match(
    describedByText(updateView, updateNameInput),
    /Creates a copy at version 1\.0\.0/,
  );

  // Confirm the long tool group and similarly named skill are rendered in Added items.
  assert.match(updateMarkup.main, /release-audit-tools/);
  assert.match(updateMarkup.main, /check_rule_01/);
  assert.match(updateMarkup.main, /check_rule_14/);
  assert.match(updateMarkup.main, /release-checks/);

  const saveAsNewButton = findSubmitButton(updateView, "Save as new");
  const updateButton = findSubmitButton(updateView, "Update belt");
  const updateCancel = findSubmitButton(updateView, "Not now");
  assert.ok(saveAsNewButton && updateButton && updateCancel);
  assert.notEqual(
    saveAsNewButton.attrs["aria-describedby"],
    updateButton.attrs["aria-describedby"],
  );
  assert.notEqual(
    updateButton.attrs["aria-describedby"],
    updateCancel.attrs["aria-describedby"],
  );
  assert.match(
    describedByText(updateView, updateButton),
    /Updates release-audit-base in place to version 1\.1\.0/,
  );
  assert.match(
    describedByText(updateView, updateCancel),
    /Leaves release-audit-base unchanged and creates no copy/,
  );

  const updateCancelled = await submitUpdateBelt(
    offer,
    belt,
    collectSubmissionValues(updateView, updateForm, updateCancel, {
      nameOverride: "release-audit-copy",
    }),
    library,
  );
  assert.equal(updateCancelled.result.status, "not-saved");
  assert.equal(library.putCalls, 0);
  assert.equal(library.replaceCalls, 0);
  assert.equal(saveWrites, 0);
});

test("after validation errors, messages are readable, current choices stay identifiable, and cancel never writes", async () => {
  const saveQuestion = makeSaveQuestion();
  const { belt, entry, offer } = makeUpdateFixture();
  const library = makeFakeLibrary(entry);
  let saveWrites = 0;
  const savePut = async () => {
    saveWrites += 1;
    throw new Error("invalid submit and cancel must never write");
  };

  // Trigger a validation error on the save question after toggling the initially unchecked skill.
  const saveView = saveQuestionView(saveQuestion);
  const saveForm = findElements(
    saveView.body,
    (node) => node.tag.toLowerCase() === "form",
  )[0];
  const saveSubmit = findSubmitButton(saveView, "Save");
  assert.ok(saveForm && saveSubmit);

  const invalidSave = await submitSaveQuestion(
    saveQuestion,
    collectSubmissionValues(saveView, saveForm, saveSubmit, {
      nameOverride: "invalid name with spaces",
      selectedOverride: ["0", "1", "2"],
    }),
    savePut,
  );
  assert.equal(invalidSave.result.status, "invalid");
  assert.equal(saveWrites, 0);

  const { update: saveErrorMarkup } = assertQuestionSemantics(
    invalidSave.view,
    "save question after validation error",
  );
  const saveErrorNode = findElements(
    invalidSave.view.body,
    (node) =>
      node.tag.toLowerCase() === "p" &&
      node.attrs.role === "status" &&
      node.attrs.class === "error",
  )[0];
  assert.ok(saveErrorNode, "save validation error needs a role=status message");
  const saveErrorText = textOf(saveErrorNode);
  assert.ok(saveErrorText.length > 0);
  assert.equal(saveErrorMarkup.announcement, saveErrorText);
  assert.match(saveErrorText, /Invalid belt name/i);

  const retrySaveForm = findElements(
    invalidSave.view.body,
    (node) => node.tag.toLowerCase() === "form",
  )[0];
  assert.equal(hiddenActionValue(retrySaveForm), SAVE_QUESTION_ACTION);
  const retrySaveName = findElements(
    retrySaveForm.children,
    (node) => node.tag.toLowerCase() === "input" && node.attrs.name === "name",
  )[0];
  assert.equal(retrySaveName.attrs.value, "invalid name with spaces");

  const retryCheckboxes = findElements(
    retrySaveForm.children,
    (node) =>
      node.tag.toLowerCase() === "input" && node.attrs.type === "checkbox",
  );
  assert.equal(retryCheckboxes.length, 3);
  for (const checkbox of retryCheckboxes) {
    assert.equal(checkbox.attrs.checked, true);
    assert.ok(wrappingLabelText(invalidSave.view, checkbox).length > 0);
    assert.ok(describedByText(invalidSave.view, checkbox).length > 0);
  }

  // Cancel from the save retry view without writing.
  const retrySaveCancel = findSubmitButton(invalidSave.view, "Not now");
  assert.ok(retrySaveCancel);
  const saveCancelAfterError = await submitSaveQuestion(
    saveQuestion,
    collectSubmissionValues(invalidSave.view, retrySaveForm, retrySaveCancel),
    savePut,
  );
  assert.equal(saveCancelAfterError.result.status, "not-saved");
  assert.equal(saveWrites, 0);

  // Move to the update question and trigger a validation error on Save as new.
  const updateView = updateBeltView(offer);
  assertQuestionSemantics(updateView, "update question after save error");
  const updateForm = findElements(
    updateView.body,
    (node) => node.tag.toLowerCase() === "form",
  )[0];
  const saveAsNewButton = findSubmitButton(updateView, "Save as new");
  assert.ok(updateForm && saveAsNewButton);

  const invalidUpdate = await submitUpdateBelt(
    offer,
    belt,
    collectSubmissionValues(updateView, updateForm, saveAsNewButton, {
      nameOverride: "bad update name!",
    }),
    library,
  );
  assert.equal(invalidUpdate.result.status, "invalid");
  assert.equal(library.putCalls, 0);
  assert.equal(library.replaceCalls, 0);

  const { update: updateErrorMarkup } = assertQuestionSemantics(
    invalidUpdate.view,
    "update question after validation error",
  );
  const updateErrorNode = findElements(
    invalidUpdate.view.body,
    (node) =>
      node.tag.toLowerCase() === "p" &&
      node.attrs.role === "status" &&
      node.attrs.class === "error",
  )[0];
  assert.ok(
    updateErrorNode,
    "update validation error needs a role=status message",
  );
  const updateErrorText = textOf(updateErrorNode);
  assert.ok(updateErrorText.length > 0);
  assert.equal(updateErrorMarkup.announcement, updateErrorText);

  const retryUpdateForm = findElements(
    invalidUpdate.view.body,
    (node) => node.tag.toLowerCase() === "form",
  )[0];
  assert.equal(hiddenActionValue(retryUpdateForm), UPDATE_BELT_ACTION);
  const retryUpdateName = findElements(
    retryUpdateForm.children,
    (node) => node.tag.toLowerCase() === "input" && node.attrs.name === "name",
  )[0];
  assert.equal(retryUpdateName.attrs.value, "bad update name!");
  for (const label of ["Save as new", "Update belt", "Not now"]) {
    const button = findSubmitButton(invalidUpdate.view, label);
    assert.ok(button, `expected ${label} button to remain present`);
    assert.ok(
      describedByText(invalidUpdate.view, button).length > 0,
      `expected ${label} outcome description to remain associated`,
    );
  }

  // Cancel from the update retry view without writing.
  const retryUpdateCancel = findSubmitButton(invalidUpdate.view, "Not now");
  assert.ok(retryUpdateCancel);
  const updateCancelAfterError = await submitUpdateBelt(
    offer,
    belt,
    collectSubmissionValues(
      invalidUpdate.view,
      retryUpdateForm,
      retryUpdateCancel,
    ),
    library,
  );
  assert.equal(updateCancelAfterError.result.status, "not-saved");
  assert.equal(library.putCalls, 0);
  assert.equal(library.replaceCalls, 0);
  assert.equal(saveWrites, 0);

  // Return to save question and confirm opt-out action also remains independent and writes nothing.
  const returnedSaveView = saveQuestionView(saveQuestion);
  assertQuestionSemantics(
    returnedSaveView,
    "save question after update cancel",
  );
  const returnedSaveForm = findElements(
    returnedSaveView.body,
    (node) => node.tag.toLowerCase() === "form",
  )[0];
  assert.equal(hiddenActionValue(returnedSaveForm), SAVE_QUESTION_ACTION);
  const returnedSaveName = findElements(
    returnedSaveForm.children,
    (node) => node.tag.toLowerCase() === "input" && node.attrs.name === "name",
  )[0];
  assert.equal(returnedSaveName.attrs.value, saveQuestion.suggestedName);
  const optOutButton = findSubmitButton(
    returnedSaveView,
    "Don’t ask in this project",
  );
  assert.ok(optOutButton);
  const optOutResult = await submitSaveQuestion(
    saveQuestion,
    collectSubmissionValues(returnedSaveView, returnedSaveForm, optOutButton),
    savePut,
  );
  assert.equal(optOutResult.result.status, "opt-out");
  assert.equal(saveWrites, 0);
});
