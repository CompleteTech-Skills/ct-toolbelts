import assert from "node:assert/strict";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";
import { createRoundSaveDialog } from "../packages/picker/src/round-save-dialog.ts";
import { SAVE_QUESTION_ACTION } from "../packages/picker/src/save-belt-screen.ts";
import {
  previewSaveNameFromSelection,
  resolveSaveNamePreview,
} from "../packages/picker/src/save-name-suggestion.ts";

const time = "2026-12-30T10:00:00.000Z";
const customName = "my-custom-belt";

const usedSkill = {
  ref: { kind: "skill", id: "site-check" },
  item: {
    kind: "skill",
    name: "site-check",
    repo: "github.com/example/skills",
    path: "skills/site-check",
    commit: "a".repeat(40),
  },
};

const usedTool = {
  ref: { kind: "tool", id: "docs/read" },
  item: {
    kind: "tool",
    server: "docs",
    package: "npm:@example/docs@1.0.0",
    tools: [{ name: "read_docs", fingerprint: `sha256:${"1".repeat(64)}` }],
  },
};

const unusedSibling = {
  ref: { kind: "skill", id: "link-audit" },
  item: {
    kind: "skill",
    name: "link-audit",
    repo: "github.com/example/skills",
    path: "skills/link-audit",
    commit: "b".repeat(40),
  },
};

const candidates = [usedSkill, usedTool, unusedSibling];
const questionOrderBaseName = "site-check-docs-read-docs-link-audit";
const questionOrderTakenName = `${questionOrderBaseName}-2`;

function makeQuestion(takenNames = []) {
  return buildSaveQuestion({
    candidates,
    events: [
      { type: "load", cause: "user", item: usedSkill.ref, time, round: 1 },
      { type: "load", cause: "user", item: usedTool.ref, time, round: 1 },
      { type: "load", cause: "user", item: unusedSibling.ref, time, round: 1 },
      { type: "use", item: usedSkill.ref, time, round: 1 },
      { type: "use", item: usedTool.ref, time, round: 1 },
    ],
    job: "initial job",
    takenNames,
  });
}

function controls(nodes) {
  return nodes.flatMap((node) => {
    if (typeof node === "string") return [];
    if (node.tag === "input" || node.tag === "button") return [node];
    return controls(node.children);
  });
}

function recordingLibrary() {
  const calls = [];
  return {
    calls,
    library: {
      async put(text, origin) {
        calls.push({ text, origin });
        return {
          status: "stored",
          entry: {
            id: `saved-${calls.length}`,
            name: "recorded",
            origin,
            text,
          },
        };
      },
    },
  };
}

function assertInitialView(view, question) {
  const fields = controls(view.body);
  const named = (name) => fields.filter(({ attrs }) => attrs.name === name);
  const [action] = named("action");
  assert.equal(action.attrs.value, SAVE_QUESTION_ACTION);
  assert.equal(named("name")[0].attrs.value, question.suggestedName);

  const boxes = named("selected");
  assert.deepEqual(
    boxes.map(({ attrs }) => [attrs.type, attrs.value, Boolean(attrs.checked)]),
    [
      ["checkbox", "0", true],
      ["checkbox", "1", true],
      ["checkbox", "2", false],
    ],
  );
  assert.deepEqual(
    question.items.map(({ ref, checked }) => [ref, checked]),
    [
      [usedSkill.ref, true],
      [usedTool.ref, true],
      [unusedSibling.ref, false],
    ],
  );
  return { action, boxes, buttons: named("choice") };
}

function runPreviewSequence(question, takenNames, calls) {
  const firstSelection = [unusedSibling.ref, usedTool.ref, usedSkill.ref];
  const secondSelection = [...firstSelection].reverse();

  const firstPreview = previewSaveNameFromSelection(
    question,
    customName,
    firstSelection,
    takenNames,
  );
  assert.deepEqual(firstPreview, {
    status: "preview",
    currentName: customName,
    suggestedName: questionOrderTakenName,
  });
  assert.equal(resolveSaveNamePreview(firstPreview, "keep-name"), customName);
  assert.equal(
    resolveSaveNamePreview(firstPreview, "use-suggestion"),
    questionOrderTakenName,
  );
  assert.equal(calls.length, 0);

  const secondPreview = previewSaveNameFromSelection(
    question,
    customName,
    secondSelection,
    takenNames,
  );
  assert.deepEqual(secondPreview, firstPreview);
  assert.equal(resolveSaveNamePreview(secondPreview, "keep-name"), customName);
  assert.equal(
    resolveSaveNamePreview(secondPreview, "use-suggestion"),
    questionOrderTakenName,
  );
  assert.deepEqual(
    question.items.map(({ checked }) => checked),
    [true, true, false],
  );
  assert.equal(calls.length, 0);

  return { firstPreview, secondPreview };
}

test("save dialog keeps custom name after reversing selection and writes exact pins once", async () => {
  const question = makeQuestion([questionOrderBaseName.toUpperCase()]);
  const takenNames = [questionOrderBaseName.toUpperCase()];
  const { calls, library } = recordingLibrary();
  const eligible = candidates.map(({ ref }) => ref);
  let promptCount = 0;

  const dialog = createRoundSaveDialog({
    library,
    prompt(view, shownQuestion, shownEligible) {
      promptCount++;
      assert.deepEqual(shownEligible, eligible);
      const { action, boxes, buttons } = assertInitialView(view, shownQuestion);
      const { secondPreview } = runPreviewSequence(
        shownQuestion,
        takenNames,
        calls,
      );
      const saveButton = buttons.find(({ attrs }) => attrs.value === "save");
      assert.ok(saveButton);
      return {
        action: [action.attrs.value],
        choice: [saveButton.attrs.value],
        name: [resolveSaveNamePreview(secondPreview, "keep-name")],
        selected: boxes.map(({ attrs }) => attrs.value),
      };
    },
  });

  const answer = await dialog.present(question, eligible);
  assert.equal(promptCount, 1);
  assert.deepEqual(answer, {
    choice: "save",
    name: customName,
    selected: [usedSkill.ref, usedTool.ref, unusedSibling.ref],
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].origin, "saved");

  const parsed = readBelt(calls[0].text, "local");
  assert.equal(parsed.ok, true);
  assert.equal(parsed.belt.name, customName);
  assert.deepEqual(parsed.belt.items, [
    usedSkill.item,
    usedTool.item,
    unusedSibling.item,
  ]);

  // Repeating onAnswer for the same settled question must not write again.
  await dialog.onAnswer(question, answer);
  assert.equal(calls.length, 1);
});

test("save dialog can adopt collision-adjusted question-order suggestion after reversal", async () => {
  const question = makeQuestion();
  const takenNames = [questionOrderBaseName];
  const { calls, library } = recordingLibrary();
  const eligible = candidates.map(({ ref }) => ref);

  const dialog = createRoundSaveDialog({
    library,
    prompt(view, shownQuestion) {
      const { action, boxes, buttons } = assertInitialView(view, shownQuestion);
      const { secondPreview } = runPreviewSequence(
        shownQuestion,
        takenNames,
        calls,
      );
      const saveButton = buttons.find(({ attrs }) => attrs.value === "save");
      assert.ok(saveButton);
      return {
        action: [action.attrs.value],
        choice: [saveButton.attrs.value],
        name: [resolveSaveNamePreview(secondPreview, "use-suggestion")],
        selected: [boxes[2].attrs.value, boxes[0].attrs.value],
      };
    },
  });

  const answer = await dialog.present(question, eligible);
  assert.deepEqual(answer, {
    choice: "save",
    name: questionOrderTakenName,
    selected: [unusedSibling.ref, usedSkill.ref],
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].origin, "saved");

  const parsed = readBelt(calls[0].text, "local");
  assert.equal(parsed.ok, true);
  assert.equal(parsed.belt.name, questionOrderTakenName);
  assert.deepEqual(parsed.belt.items, [unusedSibling.item, usedSkill.item]);

  await dialog.onAnswer(question, answer);
  assert.equal(calls.length, 1);
});

for (const choice of ["not-now", "never-in-project"]) {
  test(`preview sequence with ${choice} does not write`, async () => {
    const question = makeQuestion();
    const takenNames = [questionOrderBaseName];
    const { calls, library } = recordingLibrary();
    const eligible = candidates.map(({ ref }) => ref);
    let promptCount = 0;

    const dialog = createRoundSaveDialog({
      library,
      prompt(view, shownQuestion) {
        promptCount++;
        const { action, boxes, buttons } = assertInitialView(
          view,
          shownQuestion,
        );
        const { secondPreview } = runPreviewSequence(
          shownQuestion,
          takenNames,
          calls,
        );
        const button = buttons.find(({ attrs }) => attrs.value === choice);
        assert.ok(button);
        return {
          action: [action.attrs.value],
          choice: [button.attrs.value],
          name: [resolveSaveNamePreview(secondPreview, "keep-name")],
          selected: boxes.map(({ attrs }) => attrs.value),
        };
      },
    });

    const answer = await dialog.present(question, eligible);
    assert.equal(promptCount, 1);
    assert.deepEqual(answer, { choice });
    assert.equal(calls.length, 0);

    await dialog.onAnswer(question, answer);
    assert.equal(calls.length, 0);
  });
}
