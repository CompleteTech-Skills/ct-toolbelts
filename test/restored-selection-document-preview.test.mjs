import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";
import { SAVE_QUESTION_ACTION } from "../packages/picker/src/save-belt-screen.ts";
import {
  previewSaveChoiceFile,
  previewSaveChoiceFileFromValues,
  saveChoiceFilePreviewView,
} from "../packages/picker/src/save-choice-file-preview.ts";
import {
  PREVIEW_USED_CHOICE,
  RESTORE_USED_CHOICE,
  originalUsedItemRefs,
  saveQuestionWithRestoreUsedView,
  submitSaveQuestionWithRestoreUsed,
} from "../packages/picker/src/save-question-restore-used.ts";

const TIME = "2026-12-30T10:00:00.000Z";
const SKILL_COMMIT = "a".repeat(40);
const FP_USED_TOOL = `sha256:${"1".repeat(64)}`;
const FP_UNUSED_TOOL = `sha256:${"2".repeat(64)}`;
const FP_SECOND_SERVER = `sha256:${"3".repeat(64)}`;
const SERVER_ONE_PACKAGE = "npm:@example/server-one@1.2.3";
const SERVER_TWO_URL = "https://example.com/server-two";

const usedSkillRef = { kind: "skill", id: "skill:used-check" };
const usedToolOneRef = { kind: "tool", id: "tool:read-item" };
const unusedToolOneRef = { kind: "tool", id: "tool:delete-item" };
const unusedServerTwoRef = { kind: "tool", id: "tool:list-notes" };

function buildQuestion() {
  return buildSaveQuestion({
    candidates: [
      {
        ref: usedSkillRef,
        item: {
          kind: "skill",
          name: "used-check",
          repo: "github.com/example/skills",
          path: "skills/used-check",
          commit: SKILL_COMMIT,
        },
      },
      {
        ref: usedToolOneRef,
        item: {
          kind: "tool",
          server: "server-one",
          package: SERVER_ONE_PACKAGE,
          tools: [{ name: "read_item", fingerprint: FP_USED_TOOL }],
        },
      },
      {
        ref: unusedToolOneRef,
        item: {
          kind: "tool",
          server: "server-one",
          package: SERVER_ONE_PACKAGE,
          tools: [{ name: "delete_item", fingerprint: FP_UNUSED_TOOL }],
        },
      },
      {
        ref: unusedServerTwoRef,
        item: {
          kind: "tool",
          server: "server-two",
          url: SERVER_TWO_URL,
          tools: [{ name: "list_notes", fingerprint: FP_SECOND_SERVER }],
        },
      },
    ],
    events: [
      { type: "load", item: usedSkillRef, cause: "user", time: TIME, round: 1 },
      { type: "use", item: usedSkillRef, time: TIME, round: 1 },
      {
        type: "load",
        item: usedToolOneRef,
        cause: "user",
        time: TIME,
        round: 1,
      },
      { type: "use", item: usedToolOneRef, time: TIME, round: 1 },
      {
        type: "load",
        item: unusedToolOneRef,
        cause: "user",
        time: TIME,
        round: 1,
      },
      {
        type: "load",
        item: unusedServerTwoRef,
        cause: "user",
        time: TIME,
        round: 1,
      },
    ],
    job: "Verify restore preview",
    takenNames: [],
  });
}

function walkElements(nodes, visit) {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    visit(node);
    walkElements(node.children, visit);
  }
}

function readFormState(view) {
  let name = null;
  const selected = [];
  walkElements(view.body, (element) => {
    if (
      element.tag === "input" &&
      element.attrs.type === "text" &&
      element.attrs.name === "name" &&
      typeof element.attrs.value === "string"
    ) {
      name = element.attrs.value;
    }
    if (
      element.tag === "input" &&
      element.attrs.type === "checkbox" &&
      element.attrs.name === "selected" &&
      element.attrs.checked === true &&
      typeof element.attrs.value === "string"
    ) {
      selected.push(element.attrs.value);
    }
  });
  return { name, selected };
}

function formValues(name, selected, choice) {
  return {
    action: [SAVE_QUESTION_ACTION],
    choice: [choice],
    name: [name],
    selected: [...selected],
  };
}

function normalizeEol(text) {
  return text.replace(/\r\n/g, "\n");
}

async function withTempLibrary(fn) {
  const raw = await mkdtemp(join(tmpdir(), "ct-restored-preview-"));
  const root = await realpath(raw);
  const library = openBeltLibrary({
    root,
    read: (text) => readBelt(text, "local"),
    now: () => new Date(TIME),
  });
  try {
    await fn(library);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("edited and restored document previews match exact members, grouping, pins, and explicit save without writing early", async () => {
  const question = buildQuestion();
  const snapshot = structuredClone(question);
  const writes = [];
  const denyWrite = async (text, origin) => {
    writes.push({ text, origin });
    throw new Error("preview and restore actions must never write");
  };

  // Initial form checks only the originally used skill and used tool on server-one.
  const initialView = saveQuestionWithRestoreUsedView(question);
  const initialState = readFormState(initialView);
  assert.equal(initialState.name, "verify-restore-preview");
  assert.deepEqual(initialState.selected, ["0", "1"]);
  assert.deepEqual(originalUsedItemRefs(question), [
    usedSkillRef,
    usedToolOneRef,
  ]);

  // Edit checks (drop used skill, keep used tool, add unused tool on server-one
  // and unused second server) and edit the proposed belt name.
  const editedName = "edited-restore-belt";
  const editedSelected = ["1", "2", "3"];
  const editedPreviewAction = await submitSaveQuestionWithRestoreUsed(
    question,
    formValues(editedName, editedSelected, PREVIEW_USED_CHOICE),
    denyWrite,
  );
  assert.equal(editedPreviewAction.action, "previewed");
  assert.equal(editedPreviewAction.restored, false);
  assert.equal(editedPreviewAction.result, null);
  assert.equal(writes.length, 0);

  const editedFormState = readFormState(editedPreviewAction.view);
  assert.equal(editedFormState.name, editedName);
  assert.deepEqual(editedFormState.selected, editedSelected);

  // Preview the edited selection and parse the predicted local document.
  const editedPreview = await previewSaveChoiceFileFromValues(
    question,
    formValues(editedFormState.name, editedFormState.selected, "save"),
  );
  assert.equal(editedPreview.status, "ready");
  assert.equal(editedPreview.name, editedName);
  assert.equal(editedPreview.version, "1.0.0");
  assert.deepEqual(editedPreview.problems, []);
  assert.deepEqual(editedPreview.selected, [
    usedToolOneRef,
    unusedToolOneRef,
    unusedServerTwoRef,
  ]);
  assert.ok(editedPreview.text !== null);

  const parsedEdited = readBelt(editedPreview.text, "local");
  assert.equal(parsedEdited.ok, true);
  assert.equal(parsedEdited.belt.name, editedName);
  assert.equal(parsedEdited.belt.version, "1.0.0");
  assert.deepEqual(parsedEdited.belt.items, [
    {
      kind: "tool",
      server: "server-one",
      package: SERVER_ONE_PACKAGE,
      tools: [
        { name: "read_item", fingerprint: FP_USED_TOOL },
        { name: "delete_item", fingerprint: FP_UNUSED_TOOL },
      ],
    },
    {
      kind: "tool",
      server: "server-two",
      url: SERVER_TWO_URL,
      tools: [{ name: "list_notes", fingerprint: FP_SECOND_SERVER }],
    },
  ]);

  // Restore original used items while preserving the edited name; no write occurs.
  const restored = await submitSaveQuestionWithRestoreUsed(
    question,
    formValues(
      editedFormState.name,
      editedFormState.selected,
      RESTORE_USED_CHOICE,
    ),
    denyWrite,
  );
  assert.equal(restored.action, "restored");
  assert.equal(restored.restored, true);
  assert.equal(restored.result, null);
  assert.equal(restored.summary.hasChanges, false);
  assert.equal(writes.length, 0);

  const restoredFormState = readFormState(restored.view);
  assert.equal(restoredFormState.name, editedName);
  assert.deepEqual(restoredFormState.selected, ["0", "1"]);

  // Preview the restored selection from form values and parse the predicted document.
  const restoredPreview = await previewSaveChoiceFileFromValues(
    question,
    formValues(restoredFormState.name, restoredFormState.selected, "save"),
  );
  assert.equal(restoredPreview.status, "ready");
  assert.equal(restoredPreview.name, editedName);
  assert.equal(restoredPreview.version, "1.0.0");
  assert.deepEqual(restoredPreview.problems, []);
  assert.deepEqual(restoredPreview.selected, [usedSkillRef, usedToolOneRef]);
  assert.ok(restoredPreview.text !== null);
  assert.notEqual(
    normalizeEol(restoredPreview.text),
    normalizeEol(editedPreview.text),
  );

  const parsedRestored = readBelt(restoredPreview.text, "local");
  assert.equal(parsedRestored.ok, true);
  assert.equal(parsedRestored.belt.name, editedName);
  assert.equal(parsedRestored.belt.version, "1.0.0");
  assert.deepEqual(parsedRestored.belt.items, [
    {
      kind: "skill",
      name: "used-check",
      repo: "github.com/example/skills",
      path: "skills/used-check",
      commit: SKILL_COMMIT,
    },
    {
      kind: "tool",
      server: "server-one",
      package: SERVER_ONE_PACKAGE,
      tools: [{ name: "read_item", fingerprint: FP_USED_TOOL }],
    },
  ]);

  // Verify the state-based preview helper and view agree with the restored preview.
  const restoredStatePreview = await previewSaveChoiceFile(question, {
    name: restoredFormState.name,
    selected: [usedSkillRef, usedToolOneRef],
  });
  assert.equal(restoredStatePreview.status, "ready");
  assert.equal(
    normalizeEol(restoredStatePreview.text),
    normalizeEol(restoredPreview.text),
  );
  const restoredPreviewView = await saveChoiceFilePreviewView(question, {
    name: restoredFormState.name,
    selected: [usedSkillRef, usedToolOneRef],
  });
  assert.deepEqual(readFormState(restoredPreviewView), restoredFormState);
  assert.equal(writes.length, 0);

  // Explicit save through a temporary recording writer matches the restored preview.
  await withTempLibrary(async (library) => {
    const recorded = [];
    const recordingPut = async (text, origin) => {
      recorded.push({ text, origin });
      return library.put(text, origin);
    };

    const saved = await submitSaveQuestionWithRestoreUsed(
      question,
      formValues(restoredFormState.name, restoredFormState.selected, "save"),
      recordingPut,
    );
    assert.equal(saved.action, "answered");
    assert.equal(saved.restored, false);
    assert.equal(saved.result?.status, "saved");
    assert.equal(recorded.length, 1);
    assert.equal(recorded[0].origin, "saved");
    assert.equal(
      normalizeEol(recorded[0].text),
      normalizeEol(restoredPreview.text),
    );

    const parsedSaved = readBelt(recorded[0].text, "local");
    assert.equal(parsedSaved.ok, true);
    assert.deepEqual(parsedSaved.belt, parsedRestored.belt);

    const stored = await library.get(saved.result.id);
    assert.equal(stored?.origin, "saved");
    assert.equal(
      normalizeEol(stored?.text ?? ""),
      normalizeEol(restoredPreview.text),
    );
  });

  // None of the preview, restore, or save actions mutated the presented question.
  assert.deepEqual(question, snapshot);
});
