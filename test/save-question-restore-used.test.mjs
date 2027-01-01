import assert from "node:assert/strict";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  SAVE_QUESTION_ACTION,
  saveQuestionAnswer,
} from "../packages/picker/src/save-belt-screen.ts";
import {
  RESTORE_USED_CHOICE,
  PREVIEW_USED_CHOICE,
  originalUsedItemRefs,
  saveQuestionWithRestoreUsedView,
  submitSaveQuestionWithRestoreUsed,
  summarizeRestoreUsed,
} from "../packages/picker/src/save-question-restore-used.ts";

const time = "2026-12-30T10:00:00.000Z";

function makeSkill(name, path, commitChar) {
  return {
    kind: "skill",
    name,
    repo: "github.com/example/skills",
    path,
    commit: commitChar.repeat(40),
  };
}

function makeTool(server, toolName, fpChar) {
  return {
    kind: "tool",
    server,
    package: `npm:@example/${server}@1.0.0`,
    tools: [{ name: toolName, fingerprint: `sha256:${fpChar.repeat(64)}` }],
  };
}

function buildLongQuestion() {
  const candidates = [
    {
      ref: { kind: "skill", id: "skill:used-a" },
      item: makeSkill("same-label", "skills/used-a", "a"),
    },
    {
      ref: { kind: "skill", id: "skill:unused-b" },
      item: makeSkill("same-label", "skills/unused-b", "b"),
    },
    {
      ref: { kind: "tool", id: "tool:unused-search" },
      item: makeTool("docs-tools", "search_docs", "1"),
    },
    {
      ref: { kind: "tool", id: "tool:used-lint" },
      item: makeTool("lint-tools", "check_lint", "2"),
    },
    {
      ref: { kind: "skill", id: "skill:unused-c" },
      item: makeSkill("extra-notes", "skills/unused-c", "c"),
    },
    {
      ref: { kind: "skill", id: "skill:used-d" },
      item: makeSkill("release-check", "skills/used-d", "d"),
    },
  ];
  const events = [
    {
      type: "load",
      item: candidates[0].ref,
      cause: "user",
      time,
      round: 1,
    },
    { type: "use", item: candidates[0].ref, time, round: 1 },
    {
      type: "load",
      item: candidates[1].ref,
      cause: "automatic",
      time,
      round: 1,
    },
    {
      type: "load",
      item: candidates[2].ref,
      cause: "user",
      time,
      round: 1,
    },
    {
      type: "load",
      item: candidates[3].ref,
      cause: "user",
      time,
      round: 1,
    },
    { type: "use", item: candidates[3].ref, time, round: 1 },
    {
      type: "load",
      item: candidates[4].ref,
      cause: "automatic",
      time,
      round: 1,
    },
    {
      type: "load",
      item: candidates[5].ref,
      cause: "user",
      time,
      round: 1,
    },
    { type: "use", item: candidates[5].ref, time, round: 1 },
  ];
  return buildSaveQuestion({
    candidates,
    events,
    job: "Release checklist",
    takenNames: [],
  });
}

function buildEmptyUsedQuestion() {
  const candidates = [
    {
      ref: { kind: "skill", id: "skill:loaded-only" },
      item: makeSkill("loaded-only", "skills/loaded-only", "e"),
    },
    {
      ref: { kind: "tool", id: "tool:loaded-only" },
      item: makeTool("notes-tools", "read_note", "3"),
    },
  ];
  return buildSaveQuestion({
    candidates,
    events: candidates.map(({ ref }) => ({
      type: "load",
      item: ref,
      cause: "automatic",
      time,
      round: 1,
    })),
    job: "Notes check",
    takenNames: [],
  });
}

function checkedIndexes(html) {
  const matches = [...html.matchAll(/name="selected" value="(\d+)" checked/g)];
  return matches.map((m) => m[1]);
}

function storingPut() {
  let writes = 0;
  let lastText = "";
  const put = async (text, origin) => {
    writes++;
    assert.equal(origin, "saved");
    lastText = text;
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
  };
  return {
    put,
    get writes() {
      return writes;
    },
    get lastText() {
      return lastText;
    },
  };
}

test("restore button is distinct from save, decline, and opt-out and bypasses form validation", () => {
  const q = buildLongQuestion();
  const html = renderPage(
    saveQuestionWithRestoreUsedView(q, {
      name: "custom-name",
      selected: [q.items[2].ref],
    }),
  );
  assert.match(
    html,
    new RegExp(
      `type="submit" name="choice" value="${RESTORE_USED_CHOICE}" formnovalidate`,
    ),
  );
  assert.match(html, /type="submit" name="choice" value="save"/);
  assert.match(
    html,
    /type="submit" name="choice" value="not-now" formnovalidate/,
  );
  assert.match(
    html,
    /type="submit" name="choice" value="never-in-project" formnovalidate/,
  );
  assert.deepEqual(
    saveQuestionAnswer(q, {
      action: [SAVE_QUESTION_ACTION],
      choice: [RESTORE_USED_CHOICE],
      name: ["custom-name"],
      selected: ["0"],
    }),
    { choice: "invalid-action" },
  );
});

test("preview submit refreshes the summary from edited checkboxes without saving", async () => {
  const q = buildLongQuestion();
  const store = storingPut();
  const initialHtml = renderPage(saveQuestionWithRestoreUsedView(q));
  assert.match(
    initialHtml,
    /Selection already matches the original used items\./,
  );

  const preview = await submitSaveQuestionWithRestoreUsed(
    q,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: [PREVIEW_USED_CHOICE],
      name: ["edited-name"],
      selected: ["0", "2", "3"],
    },
    store.put,
  );

  assert.equal(preview.action, "previewed");
  assert.equal(preview.restored, false);
  assert.equal(preview.result, null);
  assert.equal(store.writes, 0);
  assert.deepEqual(preview.summary.willReCheck, [
    { ref: q.items[5].ref, label: "release-check" },
  ]);
  assert.deepEqual(preview.summary.willUncheck, [
    { ref: q.items[2].ref, label: "docs-tools/search_docs" },
  ]);

  const html = renderPage(preview.view);
  assert.match(html, /re-check 1 used item/);
  assert.match(html, /uncheck 1 unused item/);
  assert.match(html, /release-check/);
  assert.match(html, /docs-tools\/search_docs/);
  assert.match(html, /name="name" value="edited-name"/);
  assert.deepEqual(checkedIndexes(html), ["0", "2", "3"]);
});

test("restores original used items after manually checking an unused tool and keeps edited name", async () => {
  const q = buildLongQuestion();
  const before = structuredClone(q);
  const store = storingPut();

  const summary = summarizeRestoreUsed(q, [
    q.items[0].ref,
    q.items[2].ref,
    q.items[3].ref,
  ]);
  assert.equal(summary.hasChanges, true);
  assert.deepEqual(summary.willReCheck, [
    { ref: q.items[5].ref, label: "release-check" },
  ]);
  assert.deepEqual(summary.willUncheck, [
    { ref: q.items[2].ref, label: "docs-tools/search_docs" },
  ]);
  assert.match(summary.summaryText, /re-check 1 used item/i);
  assert.match(summary.summaryText, /uncheck 1 unused item/i);

  const viewHtml = renderPage(
    saveQuestionWithRestoreUsedView(q, {
      name: "my-custom-release",
      selected: [q.items[0].ref, q.items[2].ref, q.items[3].ref],
    }),
  );
  assert.match(viewHtml, /docs-tools\/search_docs/);
  assert.match(viewHtml, /tool: tool:unused-search/);
  assert.match(viewHtml, /release-check/);
  assert.match(viewHtml, /skill: skill:used-d/);

  const restored = await submitSaveQuestionWithRestoreUsed(
    q,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: [RESTORE_USED_CHOICE],
      name: ["my-custom-release"],
      selected: ["0", "2", "3", "not-an-index", "99"],
    },
    store.put,
  );
  assert.equal(restored.action, "restored");
  assert.equal(restored.restored, true);
  assert.equal(restored.result, null);
  assert.equal(store.writes, 0);

  const restoredHtml = renderPage(restored.view);
  assert.match(restoredHtml, /name="name" value="my-custom-release"/);
  assert.deepEqual(checkedIndexes(restoredHtml), ["0", "3", "5"]);
  assert.match(restoredHtml, /Nothing was saved yet/i);
  assert.deepEqual(q, before);

  // Explicit save after restore writes the exact intended original used items.
  const saved = await submitSaveQuestionWithRestoreUsed(
    q,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: ["my-custom-release"],
      selected: checkedIndexes(restoredHtml),
    },
    store.put,
  );
  assert.equal(saved.action, "answered");
  assert.equal(saved.restored, false);
  assert.equal(saved.result?.status, "saved");
  assert.equal(store.writes, 1);

  const parsed = readBelt(store.lastText, "local");
  assert.equal(parsed.ok, true);
  assert.equal(parsed.belt.name, "my-custom-release");
  assert.deepEqual(
    parsed.belt.items.map((item) =>
      item.kind === "skill"
        ? item.path
        : `${item.server}/${item.tools[0].name}`,
    ),
    ["skills/used-a", "lint-tools/check_lint", "skills/used-d"],
  );
});

test("restore keeps exact rows when used and unused items share a conflicting reference", async () => {
  const q = buildLongQuestion();
  q.items[0].ref.id = "shared";
  q.items[1].ref.id = "shared";
  q.items[0].checked = true;
  q.items[1].checked = false;
  const restored = await submitSaveQuestionWithRestoreUsed(
    q,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: [RESTORE_USED_CHOICE],
      name: ["draft"],
      selected: [],
    },
    async () => {
      throw new Error("restore must not write");
    },
  );
  assert.deepEqual(checkedIndexes(renderPage(restored.view)), ["0", "3", "5"]);
});

test("empty original selection clears manually checked items without losing edited name", async () => {
  const q = buildEmptyUsedQuestion();
  assert.deepEqual(originalUsedItemRefs(q), []);

  const store = storingPut();
  const editedSummary = summarizeRestoreUsed(q, [q.items[1].ref]);
  assert.equal(editedSummary.hasChanges, true);
  assert.equal(editedSummary.willReCheck.length, 0);
  assert.deepEqual(editedSummary.willUncheck, [
    { ref: q.items[1].ref, label: "notes-tools/read_note" },
  ]);
  assert.match(
    editedSummary.summaryText,
    /no used items were originally checked/i,
  );

  const restored = await submitSaveQuestionWithRestoreUsed(
    q,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: [RESTORE_USED_CHOICE],
      name: ["empty-check-belt"],
      selected: ["1"],
    },
    store.put,
  );
  assert.equal(restored.action, "restored");
  assert.equal(restored.restored, true);
  assert.equal(restored.result, null);
  assert.equal(store.writes, 0);

  const html = renderPage(restored.view);
  assert.match(html, /name="name" value="empty-check-belt"/);
  assert.deepEqual(checkedIndexes(html), []);
  assert.match(html, /No used items were originally checked/i);

  // Explicit save with empty selection is refused by core and does not write.
  const saveAttempt = await submitSaveQuestionWithRestoreUsed(
    q,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: ["empty-check-belt"],
      selected: [],
    },
    store.put,
  );
  assert.equal(saveAttempt.action, "answered");
  assert.equal(saveAttempt.result?.status, "invalid");
  assert.equal(store.writes, 0);
});

test("repeated labels are disambiguated by item ref on summary, restore, and explicit save", async () => {
  const q = buildLongQuestion();
  const store = storingPut();

  // Uncheck used "same-label" (0) and check unused "same-label" (1).
  const swapped = [q.items[1].ref, q.items[3].ref, q.items[5].ref];
  const summary = summarizeRestoreUsed(q, swapped);
  assert.deepEqual(summary.willReCheck, [
    {
      ref: { kind: "skill", id: "skill:used-a" },
      label: "same-label — github.com/example/skills/skills/used-a",
    },
  ]);
  assert.deepEqual(summary.willUncheck, [
    {
      ref: { kind: "skill", id: "skill:unused-b" },
      label: "same-label — github.com/example/skills/skills/unused-b",
    },
  ]);

  const viewHtml = renderPage(
    saveQuestionWithRestoreUsedView(q, {
      name: "repeat-label-belt",
      selected: swapped,
    }),
  );
  assert.match(viewHtml, /skill: skill:used-a/);
  assert.match(viewHtml, /skill: skill:unused-b/);

  const restored = await submitSaveQuestionWithRestoreUsed(
    q,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: [RESTORE_USED_CHOICE],
      name: ["repeat-label-belt"],
      selected: ["1", "3", "5"],
    },
    store.put,
  );
  const restoredHtml = renderPage(restored.view);
  assert.deepEqual(checkedIndexes(restoredHtml), ["0", "3", "5"]);
  assert.equal(store.writes, 0);

  const saved = await submitSaveQuestionWithRestoreUsed(
    q,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: ["repeat-label-belt"],
      selected: checkedIndexes(restoredHtml),
    },
    store.put,
  );
  assert.equal(saved.result?.status, "saved");
  const parsed = readBelt(store.lastText, "local");
  assert.equal(parsed.ok, true);
  assert.equal(parsed.belt.items[0].path, "skills/used-a");
});

test("after a name validation failure, restoring keeps the edited name and a later save submits restored items", async () => {
  const q = buildLongQuestion();
  const store = storingPut();

  const failed = await submitSaveQuestionWithRestoreUsed(
    q,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: ["bad name!"],
      selected: ["1", "2"],
    },
    store.put,
  );
  assert.equal(failed.action, "answered");
  assert.equal(failed.result?.status, "invalid");
  assert.equal(store.writes, 0);

  const failedHtml = renderPage(failed.view);
  assert.match(failedHtml, /Invalid belt name\./);
  assert.match(failedHtml, /name="name" value="bad name!"/);
  assert.deepEqual(checkedIndexes(failedHtml), ["1", "2"]);
  assert.match(
    failedHtml,
    new RegExp(`value="${RESTORE_USED_CHOICE}" formnovalidate`),
  );

  const restored = await submitSaveQuestionWithRestoreUsed(
    q,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: [RESTORE_USED_CHOICE],
      name: ["bad name!"],
      selected: ["1", "2"],
    },
    store.put,
  );
  assert.equal(restored.action, "restored");
  assert.equal(restored.restored, true);
  assert.equal(restored.result, null);
  assert.equal(store.writes, 0);

  const restoredHtml = renderPage(restored.view);
  assert.match(restoredHtml, /name="name" value="bad name!"/);
  assert.deepEqual(checkedIndexes(restoredHtml), ["0", "3", "5"]);

  const saved = await submitSaveQuestionWithRestoreUsed(
    q,
    {
      action: [SAVE_QUESTION_ACTION],
      choice: ["save"],
      name: ["good-name"],
      selected: checkedIndexes(restoredHtml),
    },
    store.put,
  );
  assert.equal(saved.result?.status, "saved");
  assert.equal(store.writes, 1);
  const parsed = readBelt(store.lastText, "local");
  assert.equal(parsed.ok, true);
  assert.equal(parsed.belt.name, "good-name");
  assert.deepEqual(
    parsed.belt.items.map((item) =>
      item.kind === "skill"
        ? item.path
        : `${item.server}/${item.tools[0].name}`,
    ),
    ["skills/used-a", "lint-tools/check_lint", "skills/used-d"],
  );
});

test("non-save choices and wrong action never restore or call put", async () => {
  const q = buildLongQuestion();
  const store = storingPut();

  for (const [choice, expected] of [
    ["not-now", "not-saved"],
    ["never-in-project", "opt-out"],
  ]) {
    const submitted = await submitSaveQuestionWithRestoreUsed(
      q,
      {
        action: [SAVE_QUESTION_ACTION],
        choice: [choice],
        name: ["custom-name"],
        selected: ["1"],
      },
      store.put,
    );
    assert.equal(submitted.action, "answered");
    assert.equal(submitted.restored, false);
    assert.equal(submitted.result?.status, expected);
  }

  const wrongAction = await submitSaveQuestionWithRestoreUsed(
    q,
    {
      action: ["other-action"],
      choice: [RESTORE_USED_CHOICE],
      name: ["custom-name"],
      selected: ["1"],
    },
    store.put,
  );
  assert.equal(wrongAction.action, "answered");
  assert.equal(wrongAction.restored, false);
  assert.equal(wrongAction.result?.status, "not-saved");
  assert.equal(store.writes, 0);
});
