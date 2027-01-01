import assert from "node:assert/strict";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import { SAVE_SELECTION_GROUP_FIELD } from "../packages/picker/src/save-selection-keyboard-groups.ts";
import {
  applySaveSelectionMixedGroupState,
  saveSelectionMixedGroupStateView,
  summarizeSaveSelectionMixedGroups,
} from "../packages/picker/src/save-selection-mixed-group-state.ts";
import { previewSaveChoiceFile } from "../packages/picker/src/save-choice-file-preview.ts";
import {
  RESTORE_USED_CHOICE,
  submitSaveQuestionWithRestoreUsed,
} from "../packages/picker/src/save-question-restore-used.ts";
import { SAVE_QUESTION_ACTION } from "../packages/picker/src/save-belt-screen.ts";

const time = "2026-12-31T10:00:00.000Z";

function skill(name, path, digit) {
  return {
    kind: "skill",
    name,
    repo: "github.com/example/skills",
    path,
    commit: digit.repeat(40),
  };
}

function tool(server, name, digit) {
  return {
    kind: "tool",
    server,
    package: `npm:@example/${server}-tools@1.0.0`,
    tools: [{ name, fingerprint: `sha256:${digit.repeat(64)}` }],
  };
}

function makeQuestion() {
  const candidates = [
    {
      ref: { kind: "skill", id: "skill:used" },
      item: skill("release-check", "skills/release-check", "a"),
    },
    {
      ref: { kind: "skill", id: "skill:unused" },
      item: skill("unused-notes", "skills/unused-notes", "b"),
    },
    {
      ref: { kind: "tool", id: "tool:alpha:used" },
      item: tool("alpha", "check_release", "1"),
    },
    {
      ref: { kind: "tool", id: "tool:alpha:unused" },
      item: tool("alpha", "read_notes", "2"),
    },
    {
      ref: { kind: "tool", id: "tool:beta:used" },
      item: tool("beta", "publish_preview", "3"),
    },
    {
      ref: { kind: "tool", id: "tool:beta:unused" },
      item: tool("beta", "read_status", "4"),
    },
  ];
  return buildSaveQuestion({
    candidates,
    events: [
      { type: "use", item: candidates[0].ref, time, round: 1 },
      { type: "use", item: candidates[2].ref, time, round: 1 },
      { type: "use", item: candidates[4].ref, time, round: 1 },
    ],
    job: "release checklist",
    takenNames: [],
  });
}

function selectedIndexes(html) {
  return [...html.matchAll(/name="selected" value="(\d+)" checked/g)].map(
    (match) => Number(match[1]),
  );
}

function refsFor(question, indexes) {
  return indexes.map((index) => question.items[index].ref);
}

function identity(ref) {
  return `${ref.kind}:${ref.id}`;
}

function itemIdentities(item) {
  return item.kind === "skill"
    ? [`skill:${item.path}`]
    : item.tools.map((entry) => `tool:${item.server}/${entry.name}`);
}

function assertGroups(question, state, expected) {
  const summary = summarizeSaveSelectionMixedGroups(question, state);
  assert.deepEqual(
    summary.groups.map(
      ({ id, selectedCount, totalCount, usedUncheckedCount }) => ({
        id,
        selectedCount,
        totalCount,
        usedUncheckedCount,
      }),
    ),
    expected,
  );
  return summary;
}

async function assertDraft(
  question,
  state,
  expectedIndexes,
  expectedName,
  expectedFileItems,
  expectedGroups,
) {
  const html = renderPage(saveSelectionMixedGroupStateView(question, state));
  assert.deepEqual(selectedIndexes(html), expectedIndexes);
  assert.match(html, new RegExp(`name="name" value="${expectedName}"`));
  assertGroups(question, state, expectedGroups);

  const preview = await previewSaveChoiceFile(question, state);
  assert.equal(preview.status, "ready");
  assert.equal(preview.name, expectedName);
  assert.ok(preview.text);
  const parsed = readBelt(preview.text, "local");
  assert.equal(parsed.ok, true);
  assert.equal(parsed.belt.name, expectedName);
  assert.deepEqual(
    parsed.belt.items.flatMap(itemIdentities),
    expectedFileItems,
  );
  return { html, preview };
}

test("restore used items follows mixed keyboard group edits through preview, dismissal, and save", async () => {
  const question = makeQuestion();
  const originalUsed = [
    question.items[0].ref,
    question.items[2].ref,
    question.items[4].ref,
  ];
  const alphaOnly = [question.items[0].ref, question.items[4].ref];
  const alphaClearedGroups = [
    { id: "skills", selectedCount: 1, totalCount: 2, usedUncheckedCount: 0 },
    {
      id: "server:alpha",
      selectedCount: 0,
      totalCount: 2,
      usedUncheckedCount: 1,
    },
    {
      id: "server:beta",
      selectedCount: 1,
      totalCount: 2,
      usedUncheckedCount: 0,
    },
  ];
  let state = { selected: originalUsed };
  const initial = await assertDraft(
    question,
    state,
    [0, 2, 4],
    "release-checklist",
    [
      "skill:skills/release-check",
      "tool:alpha/check_release",
      "tool:beta/publish_preview",
    ],
    [
      { id: "skills", selectedCount: 1, totalCount: 2, usedUncheckedCount: 0 },
      {
        id: "server:alpha",
        selectedCount: 1,
        totalCount: 2,
        usedUncheckedCount: 0,
      },
      {
        id: "server:beta",
        selectedCount: 1,
        totalCount: 2,
        usedUncheckedCount: 0,
      },
    ],
  );
  assert.deepEqual(
    refsFor(question, selectedIndexes(initial.html)).map(identity),
    originalUsed.map(identity),
  );

  const cleared = applySaveSelectionMixedGroupState(
    question,
    { [SAVE_SELECTION_GROUP_FIELD]: ["server:alpha:clear"] },
    state,
  );
  assert.ok(cleared);
  state = { ...cleared.state, name: "release-edited" };
  assert.equal(cleared.selectedCount, 0);
  assert.match(cleared.announcement, /1 used member is unchecked/);
  const afterClear = await assertDraft(
    question,
    state,
    [0, 4],
    "release-edited",
    ["skill:skills/release-check", "tool:beta/publish_preview"],
    alphaClearedGroups,
  );
  assert.deepEqual(
    refsFor(question, selectedIndexes(afterClear.html)).map(identity),
    ["skill:skill:used", "tool:tool:beta:used"],
  );

  const selected = applySaveSelectionMixedGroupState(
    question,
    {
      [SAVE_SELECTION_GROUP_FIELD]: ["server:beta:select"],
      selected: ["0", "4"],
      name: ["release-edited"],
    },
    state,
  );
  assert.ok(selected);
  state = selected.state;
  assert.equal(selected.selectedCount, 2);
  assert.match(selected.announcement, /0 used members are unchecked/);
  const afterSelect = await assertDraft(
    question,
    state,
    [0, 4, 5],
    "release-edited",
    [
      "skill:skills/release-check",
      "tool:beta/publish_preview",
      "tool:beta/read_status",
    ],
    [
      { id: "skills", selectedCount: 1, totalCount: 2, usedUncheckedCount: 0 },
      {
        id: "server:alpha",
        selectedCount: 0,
        totalCount: 2,
        usedUncheckedCount: 1,
      },
      {
        id: "server:beta",
        selectedCount: 2,
        totalCount: 2,
        usedUncheckedCount: 0,
      },
    ],
  );
  assert.deepEqual(
    refsFor(question, selectedIndexes(afterSelect.html)).map(identity),
    ["skill:skill:used", "tool:tool:beta:used", "tool:tool:beta:unused"],
  );

  const restoreValues = {
    action: [SAVE_QUESTION_ACTION],
    choice: [RESTORE_USED_CHOICE],
    name: ["release-edited"],
    selected: selectedIndexes(afterSelect.html).map(String),
  };
  let writes = 0;
  const refuseWrite = async () => {
    writes++;
    throw new Error("restore must not write");
  };
  const restored = await submitSaveQuestionWithRestoreUsed(
    question,
    restoreValues,
    refuseWrite,
  );
  assert.equal(restored.action, "restored");
  assert.equal(restored.result, null);
  assert.equal(writes, 0);
  assert.deepEqual(
    restored.summary.currentSelectedRefs.map(identity),
    originalUsed.map(identity),
  );
  assert.deepEqual(selectedIndexes(renderPage(restored.view)), [0, 2, 4]);
  assert.match(renderPage(restored.view), /name="name" value="release-edited"/);
  state = {
    name: "release-edited",
    selected: restored.summary.currentSelectedRefs,
  };
  const afterRestore = await assertDraft(
    question,
    state,
    [0, 2, 4],
    "release-edited",
    [
      "skill:skills/release-check",
      "tool:alpha/check_release",
      "tool:beta/publish_preview",
    ],
    [
      { id: "skills", selectedCount: 1, totalCount: 2, usedUncheckedCount: 0 },
      {
        id: "server:alpha",
        selectedCount: 1,
        totalCount: 2,
        usedUncheckedCount: 0,
      },
      {
        id: "server:beta",
        selectedCount: 1,
        totalCount: 2,
        usedUncheckedCount: 0,
      },
    ],
  );
  assert.deepEqual(
    refsFor(question, selectedIndexes(afterRestore.html)).map(identity),
    originalUsed.map(identity),
  );

  const restoredAgain = await submitSaveQuestionWithRestoreUsed(
    question,
    {
      ...restoreValues,
      selected: selectedIndexes(afterRestore.html).map(String),
    },
    refuseWrite,
  );
  assert.equal(restoredAgain.action, "restored");
  assert.equal(restoredAgain.summary.hasChanges, false);
  assert.equal(writes, 0);
  const afterSecondRestore = await assertDraft(
    question,
    {
      name: "release-edited",
      selected: restoredAgain.summary.currentSelectedRefs,
    },
    [0, 2, 4],
    "release-edited",
    [
      "skill:skills/release-check",
      "tool:alpha/check_release",
      "tool:beta/publish_preview",
    ],
    [
      { id: "skills", selectedCount: 1, totalCount: 2, usedUncheckedCount: 0 },
      {
        id: "server:alpha",
        selectedCount: 1,
        totalCount: 2,
        usedUncheckedCount: 0,
      },
      {
        id: "server:beta",
        selectedCount: 1,
        totalCount: 2,
        usedUncheckedCount: 0,
      },
    ],
  );
  assert.equal(afterSecondRestore.preview.text, afterRestore.preview.text);

  const mixedNotNow = await submitSaveQuestionWithRestoreUsed(
    question,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["not-now"],
      name: ["release-edited"],
      selected: ["0", "5"],
    },
    refuseWrite,
  );
  assert.equal(mixedNotNow.result.status, "not-saved");
  assert.equal(writes, 0);
  const mixedState = {
    name: "release-edited",
    selected: [question.items[0].ref, question.items[5].ref],
  };
  const mixedPreview = await previewSaveChoiceFile(question, mixedState);
  assert.equal(mixedPreview.status, "ready");
  assert.deepEqual(
    readBelt(mixedPreview.text, "local").belt.items.flatMap(itemIdentities),
    ["skill:skills/release-check", "tool:beta/read_status"],
  );

  const finalSelection = selectedIndexes(afterSecondRestore.html);
  const library = [];
  const saveValues = {
    action: [SAVE_QUESTION_ACTION],
    choice: ["save"],
    name: ["release-edited"],
    selected: finalSelection.map(String),
  };
  const finalPreview = await previewSaveChoiceFile(question, {
    name: saveValues.name[0],
    selected: refsFor(question, finalSelection),
  });
  const saved = await submitSaveQuestionWithRestoreUsed(
    question,
    saveValues,
    async (text, origin) => {
      library.push({ text, origin });
      const parsed = readBelt(text, "local");
      assert.equal(parsed.ok, true);
      return {
        status: "stored",
        entry: {
          id: "f".repeat(64),
          origin,
          storedAt: time,
          name: parsed.belt.name,
          version: parsed.belt.version,
          text,
        },
      };
    },
  );
  assert.equal(saved.result.status, "saved");
  assert.equal(library.length, 1);
  assert.equal(library[0].origin, "saved");
  assert.equal(library[0].text, finalPreview.text);
  assert.deepEqual(
    readBelt(library[0].text, "local").belt.items.flatMap(itemIdentities),
    [
      "skill:skills/release-check",
      "tool:alpha/check_release",
      "tool:beta/publish_preview",
    ],
  );
});
