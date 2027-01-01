import assert from "node:assert/strict";
import test from "node:test";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import { SAVE_QUESTION_ACTION } from "../packages/picker/src/save-belt-screen.ts";
import { describeSaveQuestionFirstUse } from "../packages/picker/src/save-question-first-use-context.ts";
import {
  RESTORE_USED_CHOICE,
  PREVIEW_USED_CHOICE,
  originalUsedItemRefs,
  submitSaveQuestionWithRestoreUsed,
} from "../packages/picker/src/save-question-restore-used.ts";

const time = "2026-12-30T10:00:00.000Z";

test("late first use stays distinct from original defaults through preview and restore", async () => {
  const unusedSkill = {
    ref: { kind: "skill", id: "shared-label" },
    item: {
      kind: "skill",
      name: "docs/search",
      repo: "github.com/example/skills",
      path: "skills/docs-search",
      commit: "a".repeat(40),
    },
  };
  const usedTool = {
    ref: { kind: "tool", id: "shared-label" },
    item: {
      kind: "tool",
      server: "docs",
      package: "npm:@example/docs@1.0.0",
      tools: [{ name: "search", fingerprint: `sha256:${"1".repeat(64)}` }],
    },
  };
  const originalEvents = [
    {
      type: "load",
      item: unusedSkill.ref,
      cause: "user",
      time,
      round: 1,
    },
    {
      type: "load",
      item: usedTool.ref,
      cause: "user",
      time,
      round: 1,
    },
    { type: "use", item: usedTool.ref, time, round: 1 },
  ];
  const question = buildSaveQuestion({
    candidates: [unusedSkill, usedTool],
    events: originalEvents,
    job: "Docs search",
    takenNames: [],
  });
  const originalQuestion = structuredClone(question);
  assert.deepEqual(
    question.items.map(({ label }) => label),
    ["docs/search", "docs/search"],
  );
  assert.deepEqual(
    question.items.map(({ checked }) => checked),
    [false, true],
  );

  const laterEvents = [
    ...originalEvents,
    { type: "use", item: unusedSkill.ref, time, round: 2 },
  ];
  const initialDefaults = describeSaveQuestionFirstUse(
    question,
    originalEvents,
  );
  const editedState = {
    name: "late-use-draft",
    selected: [question.items[0].ref],
  };
  const withLateUse = describeSaveQuestionFirstUse(
    question,
    laterEvents,
    editedState,
  );
  assert.deepEqual(
    withLateUse.items.map(
      ({ label, initiallyChecked, selected, firstUseRound }) => ({
        label,
        initiallyChecked,
        selected,
        firstUseRound,
      }),
    ),
    [
      {
        label: "docs/search",
        initiallyChecked: false,
        selected: true,
        firstUseRound: null,
      },
      {
        label: "docs/search",
        initiallyChecked: true,
        selected: false,
        firstUseRound: 1,
      },
    ],
  );
  assert.deepEqual(
    initialDefaults.items.map(({ initiallyChecked }) => initiallyChecked),
    [false, true],
  );
  assert.deepEqual(originalUsedItemRefs(question), [usedTool.ref]);

  let writes = 0;
  let lastText;
  const put = async (text, origin) => {
    writes += 1;
    lastText = text;
    assert.equal(origin, "saved");
    return {
      status: "stored",
      entry: {
        id: "f".repeat(64),
        name: JSON.parse(text).name,
        version: JSON.parse(text).version,
        text,
        origin,
        storedAt: time,
      },
    };
  };

  const preview = await submitSaveQuestionWithRestoreUsed(
    question,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: [PREVIEW_USED_CHOICE],
      name: [editedState.name],
      selected: ["0"],
    },
    put,
  );
  assert.equal(preview.action, "previewed");
  assert.equal(preview.summary.hasChanges, true);
  assert.deepEqual(preview.summary.willReCheck, [
    { ref: usedTool.ref, label: "docs/search" },
  ]);
  assert.deepEqual(preview.summary.willUncheck, [
    { ref: unusedSkill.ref, label: "docs/search" },
  ]);
  assert.equal(writes, 0);
  let html = renderPage(preview.view);
  assert.match(html, /name="name" value="late-use-draft"/);
  assert.deepEqual(
    [...html.matchAll(/name="selected" value="([^"]+)" checked/g)].map(
      (m) => m[1],
    ),
    ["0"],
  );

  const restored = await submitSaveQuestionWithRestoreUsed(
    question,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: [RESTORE_USED_CHOICE],
      name: [editedState.name],
      selected: ["0"],
    },
    put,
  );
  assert.equal(restored.action, "restored");
  assert.equal(restored.restored, true);
  assert.equal(restored.result, null);
  assert.equal(writes, 0);
  assert.deepEqual(restored.summary.currentSelectedRefs, [usedTool.ref]);
  html = renderPage(restored.view);
  assert.match(html, /name="name" value="late-use-draft"/);
  assert.deepEqual(
    [...html.matchAll(/name="selected" value="([^"]+)" checked/g)].map(
      (m) => m[1],
    ),
    ["1"],
  );
  assert.deepEqual(question, originalQuestion);
  assert.deepEqual(originalUsedItemRefs(question), [usedTool.ref]);

  const saved = await submitSaveQuestionWithRestoreUsed(
    question,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: [editedState.name],
      selected: ["1"],
    },
    put,
  );
  assert.equal(saved.result?.status, "saved");
  assert.equal(writes, 1);
  assert.equal(JSON.parse(lastText).name, "late-use-draft");
});
