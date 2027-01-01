import assert from "node:assert/strict";
import test from "node:test";
import { buildSaveQuestion } from "../packages/core/src/save-question.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  saveQuestionAnswer,
  submitSaveQuestion,
} from "../packages/picker/src/save-belt-screen.ts";
import {
  rebaseSaveReviewSelection,
  saveReviewSelectionRebaseView,
} from "../packages/picker/src/save-review-selection-rebase.ts";

const TIME = "2026-12-30T10:00:00.000Z";

function skillCandidate(
  id,
  name,
  commitChar,
  path,
  repo = "github.com/example/skills",
) {
  return {
    ref: { kind: "skill", id },
    item: {
      kind: "skill",
      name,
      repo,
      path,
      commit: commitChar.repeat(40),
    },
  };
}

function toolCandidate(
  id,
  server,
  toolName,
  fingerprintChar,
  pkg = "npm:@example/ops-tools@1.2.3",
) {
  return {
    ref: { kind: "tool", id },
    item: {
      kind: "tool",
      server,
      package: pkg,
      tools: [
        { name: toolName, fingerprint: `sha256:${fingerprintChar.repeat(64)}` },
      ],
    },
  };
}

function useEvent(ref, round = 1) {
  return { type: "use", item: ref, time: TIME, round };
}

function formValues(selectedIndexes, name, choice = "save") {
  return {
    action: ["save-question-answer"],
    choice: [choice],
    name: [name],
    selected: selectedIndexes,
  };
}

function parseCheckboxControls(html) {
  const pattern =
    /<label><input type="checkbox" name="selected" value="([0-9]+)"([^>]*)>([\s\S]*?)<\/label>/g;
  return [...html.matchAll(pattern)].map((match) => ({
    value: match[1],
    checked: /\bchecked\b/.test(match[2]),
    label: match[3]
      .replace(/<[^>]+>/g, "")
      .replaceAll("&mdash;", "—")
      .replaceAll("&#x2014;", "—")
      .replace(/\s+/g, " ")
      .trim(),
  }));
}

function recordingLibrary() {
  const writes = [];
  return {
    writes,
    async put(text, origin) {
      writes.push({ text, origin, parsed: JSON.parse(text) });
      return {
        status: "stored",
        entry: {
          id: `saved-${writes.length}`,
          name: JSON.parse(text).name,
          origin,
        },
      };
    },
  };
}

test("label split keeps original edits on exact refs and leaves a new unused sibling unchecked", async () => {
  const usedSkill = skillCandidate(
    "skill:check-a",
    "check",
    "a",
    "skills/check-a",
  );
  const unusedTool = toolCandidate("tool:ops-lint", "ops-tools", "lint", "1");
  const uncheckedUsed = skillCandidate(
    "skill:release-notes",
    "release-notes",
    "b",
    "skills/release-notes",
  );
  const secondUnusedSkill = skillCandidate(
    "skill:check-b",
    "check",
    "c",
    "skills/check-b",
  );

  const initialEvents = [useEvent(usedSkill.ref), useEvent(uncheckedUsed.ref)];
  const oldQuestion = buildSaveQuestion({
    candidates: [usedSkill, unusedTool, uncheckedUsed],
    events: initialEvents,
    job: "folder split",
    takenNames: [],
  });

  // Before the sibling arrives, the used skill uses its short label.
  assert.deepEqual(
    oldQuestion.items.map((row) => [row.label, row.checked]),
    [
      ["check", true],
      ["ops-tools/lint", false],
      ["release-notes", true],
    ],
  );

  // Keep usedSkill checked, leave unusedTool unchecked, explicitly uncheck uncheckedUsed.
  const draft = saveQuestionAnswer(
    oldQuestion,
    formValues(["0"], "folder-split-belt"),
  );

  const refreshedQuestion = buildSaveQuestion({
    candidates: [usedSkill, unusedTool, uncheckedUsed, secondUnusedSkill],
    events: initialEvents,
    job: "folder split",
    takenNames: [],
  });

  // Adding a second skill with the same name and repo but another path expands both labels.
  assert.equal(
    refreshedQuestion.items[0].label,
    "check — github.com/example/skills/skills/check-a",
  );
  assert.equal(
    refreshedQuestion.items[3].label,
    "check — github.com/example/skills/skills/check-b",
  );

  const rebase = rebaseSaveReviewSelection(
    oldQuestion,
    { name: draft.name, selected: draft.selected },
    refreshedQuestion,
  );

  assert.equal(rebase.name, "folder-split-belt");
  assert.equal(rebase.namePreserved, true);
  assert.equal(rebase.reordered, false);
  assert.equal(rebase.needsFreshReview, false);
  assert.deepEqual(rebase.carriedDeselections, [uncheckedUsed.ref]);
  assert.deepEqual(rebase.followedDefaults, [usedSkill.ref, unusedTool.ref]);
  assert.equal(rebase.added.length, 1);
  assert.deepEqual(rebase.added[0].ref, secondUnusedSkill.ref);
  assert.equal(rebase.added[0].selected, false);
  assert.deepEqual(rebase.selected, [usedSkill.ref]);

  const html = renderPage(saveReviewSelectionRebaseView(rebase));
  const controls = parseCheckboxControls(html);
  assert.deepEqual(
    controls.map((control) => ({
      value: control.value,
      checked: control.checked,
    })),
    [
      { value: "0", checked: true },
      { value: "1", checked: false },
      { value: "2", checked: false },
      { value: "3", checked: false },
    ],
  );
  assert.equal(
    controls[0].label,
    "check — github.com/example/skills/skills/check-a (skill: skill:check-a)",
  );
  assert.equal(
    controls[3].label,
    "check — github.com/example/skills/skills/check-b (skill: skill:check-b)",
  );
  assert.match(html, /Added items \(1\)/);
  assert.match(html, /unchecked: unused in this session/);

  // Reorder candidates and rebase the same draft again.
  const reorderedQuestion = buildSaveQuestion({
    candidates: [secondUnusedSkill, uncheckedUsed, unusedTool, usedSkill],
    events: initialEvents,
    job: "folder split",
    takenNames: [],
  });
  const reorderedRebase = rebaseSaveReviewSelection(
    oldQuestion,
    { name: draft.name, selected: draft.selected },
    reorderedQuestion,
  );
  assert.equal(reorderedRebase.reordered, true);
  assert.deepEqual(reorderedRebase.selected, [usedSkill.ref]);
  assert.deepEqual(reorderedRebase.carriedDeselections, [uncheckedUsed.ref]);

  const reorderedControls = parseCheckboxControls(
    renderPage(saveReviewSelectionRebaseView(reorderedRebase)),
  );
  const checkedIndexes = reorderedControls
    .filter((control) => control.checked)
    .map((control) => control.value);
  assert.deepEqual(checkedIndexes, ["3"]);

  // Cancelling produces zero writes to the recording fake library.
  const library = recordingLibrary();
  const cancelled = await submitSaveQuestion(
    reorderedQuestion,
    formValues(checkedIndexes, reorderedRebase.name, "not-now"),
    library.put,
  );
  assert.equal(cancelled.result.status, "not-saved");
  assert.equal(library.writes.length, 0);

  // Explicit save writes only the exact pinned usedSkill item.
  const saved = await submitSaveQuestion(
    reorderedQuestion,
    formValues(checkedIndexes, reorderedRebase.name, "save"),
    library.put,
  );
  assert.equal(saved.result.status, "saved");
  assert.equal(library.writes.length, 1);
  assert.equal(library.writes[0].origin, "saved");
  assert.equal(library.writes[0].parsed.name, "folder-split-belt");
  assert.deepEqual(library.writes[0].parsed.items, [usedSkill.item]);
});

test("explicitly unchecked used skill stays off after label split while a new used sibling starts checked", async () => {
  const usedSkill = skillCandidate(
    "skill:check-a",
    "check",
    "a",
    "skills/check-a",
  );
  const unusedTool = toolCandidate("tool:ops-lint", "ops-tools", "lint", "1");
  const usedTool = toolCandidate("tool:ops-verify", "ops-tools", "verify", "2");
  const secondUsedSkill = skillCandidate(
    "skill:check-b",
    "check",
    "d",
    "skills/check-b",
  );

  const oldQuestion = buildSaveQuestion({
    candidates: [usedSkill, unusedTool, usedTool],
    events: [useEvent(usedSkill.ref), useEvent(usedTool.ref)],
    job: "label split used",
    takenNames: [],
  });
  assert.equal(oldQuestion.items[0].label, "check");

  // Explicitly uncheck usedSkill (index 0) and explicitly check unusedTool (index 1);
  // leave usedTool (index 2) at its used default.
  const draft = saveQuestionAnswer(
    oldQuestion,
    formValues(["1", "2"], "split-used-belt"),
  );

  const refreshedQuestion = buildSaveQuestion({
    candidates: [secondUsedSkill, usedTool, usedSkill, unusedTool],
    events: [
      useEvent(usedSkill.ref),
      useEvent(usedTool.ref),
      useEvent(secondUsedSkill.ref, 2),
    ],
    job: "label split used",
    takenNames: [],
  });

  const rebase = rebaseSaveReviewSelection(
    oldQuestion,
    { name: draft.name, selected: draft.selected },
    refreshedQuestion,
  );

  assert.equal(rebase.reordered, true);
  assert.equal(rebase.needsFreshReview, false);
  // The original deselection stays on skill:check-a and is never inferred onto skill:check-b.
  assert.deepEqual(rebase.carriedDeselections, [usedSkill.ref]);
  assert.deepEqual(rebase.carriedSelections, [unusedTool.ref]);
  assert.deepEqual(rebase.followedDefaults, [usedTool.ref]);
  assert.equal(rebase.added.length, 1);
  assert.deepEqual(rebase.added[0].ref, secondUsedSkill.ref);
  assert.equal(rebase.added[0].selected, true);
  assert.deepEqual(rebase.selected, [
    secondUsedSkill.ref,
    usedTool.ref,
    unusedTool.ref,
  ]);

  const html = renderPage(saveReviewSelectionRebaseView(rebase));
  const controls = parseCheckboxControls(html);
  assert.equal(
    controls[0].label,
    "check — github.com/example/skills/skills/check-b (skill: skill:check-b)",
  );
  assert.equal(
    controls[2].label,
    "check — github.com/example/skills/skills/check-a (skill: skill:check-a)",
  );
  const checkedIndexes = controls
    .filter((control) => control.checked)
    .map((control) => control.value);
  assert.deepEqual(checkedIndexes, ["0", "1", "3"]);
  assert.match(html, /Added items \(1\)/);
  assert.match(html, /checked: used in this session/);

  const library = recordingLibrary();
  const optedOut = await submitSaveQuestion(
    refreshedQuestion,
    formValues(checkedIndexes, rebase.name, "never-in-project"),
    library.put,
  );
  assert.equal(optedOut.result.status, "opt-out");
  assert.equal(library.writes.length, 0);

  const saved = await submitSaveQuestion(
    refreshedQuestion,
    formValues(checkedIndexes, rebase.name, "save"),
    library.put,
  );
  assert.equal(saved.result.status, "saved");
  assert.equal(library.writes.length, 1);
  assert.equal(library.writes[0].origin, "saved");
  assert.equal(library.writes[0].parsed.name, "split-used-belt");
  assert.deepEqual(library.writes[0].parsed.items, [
    secondUsedSkill.item,
    {
      kind: "tool",
      server: "ops-tools",
      package: "npm:@example/ops-tools@1.2.3",
      tools: [
        { name: "verify", fingerprint: `sha256:${"2".repeat(64)}` },
        { name: "lint", fingerprint: `sha256:${"1".repeat(64)}` },
      ],
    },
  ]);
});

test("rebasing after label split does not mutate inputs or write on invalid action", async () => {
  const usedSkill = skillCandidate(
    "skill:check-a",
    "check",
    "a",
    "skills/check-a",
  );
  const unusedTool = toolCandidate("tool:ops-lint", "ops-tools", "lint", "1");
  const secondSkill = skillCandidate(
    "skill:check-b",
    "check",
    "e",
    "skills/check-b",
  );

  const oldQuestion = buildSaveQuestion({
    candidates: [usedSkill, unusedTool],
    events: [useEvent(usedSkill.ref)],
    job: "immutability check",
    takenNames: [],
  });
  const refreshedQuestion = buildSaveQuestion({
    candidates: [secondSkill, unusedTool, usedSkill],
    events: [useEvent(usedSkill.ref)],
    job: "immutability check",
    takenNames: [],
  });

  const oldSnapshot = JSON.stringify(oldQuestion);
  const refreshedSnapshot = JSON.stringify(refreshedQuestion);

  const rebase = rebaseSaveReviewSelection(
    oldQuestion,
    { name: oldQuestion.suggestedName, selected: [] },
    refreshedQuestion,
  );
  assert.equal(rebase.namePreserved, false);
  assert.deepEqual(rebase.selected, []);

  const library = recordingLibrary();
  const invalid = await submitSaveQuestion(
    refreshedQuestion,
    {
      action: ["unexpected-action"],
      choice: ["save"],
      name: [rebase.name],
      selected: ["0"],
    },
    library.put,
  );
  assert.equal(invalid.result.status, "not-saved");
  assert.equal(library.writes.length, 0);
  assert.equal(JSON.stringify(oldQuestion), oldSnapshot);
  assert.equal(JSON.stringify(refreshedQuestion), refreshedSnapshot);
});
