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

function skillCandidate(id, name, commitChar, path = `skills/${name}`) {
  return {
    ref: { kind: "skill", id },
    item: {
      kind: "skill",
      name,
      repo: "github.com/example/skills",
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
  pkg = "npm:@example/tools@1.0.0",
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

function checkedIndexesFromHtml(html) {
  const matches = [
    ...html.matchAll(
      /<input[^>]*name="selected"[^>]*value="([0-9]+)"[^>]*checked[^>]*>/g,
    ),
  ];
  return matches.map((match) => match[1]);
}

function formValues(selectedIndexes, name, choice = "save") {
  return {
    action: ["save-question-answer"],
    choice: [choice],
    name: [name],
    selected: selectedIndexes,
  };
}

test("carries explicit edits across pure reordering and preserves edited name", () => {
  const usedA = skillCandidate("skill:alpha", "alpha", "a");
  const unusedB = skillCandidate("skill:beta", "beta", "b");
  const untouchedC = skillCandidate("skill:gamma", "gamma", "c");

  const oldQuestion = buildSaveQuestion({
    candidates: [usedA, unusedB, untouchedC],
    events: [useEvent(usedA.ref)],
    job: "release prep",
    takenNames: [],
  });

  // User explicitly unchecked usedA (0), checked unusedB (1), left untouchedC (2) alone.
  const oldAnswer = saveQuestionAnswer(
    oldQuestion,
    formValues(["1"], "custom-release-belt"),
  );

  // Rebuilt question reverses order and marks untouchedC as used.
  const refreshedQuestion = buildSaveQuestion({
    candidates: [untouchedC, unusedB, usedA],
    events: [useEvent(usedA.ref), useEvent(untouchedC.ref, 2)],
    job: "release prep",
    takenNames: ["release-prep"],
  });

  const rebase = rebaseSaveReviewSelection(
    oldQuestion,
    { name: oldAnswer.name, selected: oldAnswer.selected },
    refreshedQuestion,
  );

  assert.equal(rebase.reordered, true);
  assert.equal(rebase.name, "custom-release-belt");
  assert.equal(rebase.namePreserved, true);
  assert.equal(rebase.needsFreshReview, false);
  assert.deepEqual(rebase.carriedSelections, [unusedB.ref]);
  assert.deepEqual(rebase.carriedDeselections, [usedA.ref]);
  assert.deepEqual(rebase.followedDefaults, [untouchedC.ref]);
  assert.deepEqual(rebase.selected, [untouchedC.ref, unusedB.ref]);

  const html = renderPage(saveReviewSelectionRebaseView(rebase));
  assert.match(html, /name="name" value="custom-release-belt"/);
  assert.match(html, /Carried your explicit edits across the reordered list/);

  // Round trip using the rendered form's current checkbox indexes (0=gamma, 1=beta, 2=alpha).
  const checkedIndexes = checkedIndexesFromHtml(html);
  assert.deepEqual(checkedIndexes, ["0", "1"]);
  const roundTripped = saveQuestionAnswer(
    refreshedQuestion,
    formValues(checkedIndexes, "custom-release-belt"),
  );
  assert.deepEqual(roundTripped.selected, [untouchedC.ref, unusedB.ref]);
  assert.equal(roundTripped.name, "custom-release-belt");
});

test("keeps a same-label pair distinct when reordered and handles added unused rows", () => {
  const firstHelper = skillCandidate(
    "skill:first-helper",
    "helper",
    "1",
    "skills/first-helper",
  );
  const secondHelper = skillCandidate(
    "skill:second-helper",
    "helper",
    "2",
    "skills/second-helper",
  );
  const sameIdTool = toolCandidate("skill:first-helper", "helper", "run", "3");
  const addedUnused = skillCandidate("skill:added", "added-unused", "4");

  const oldQuestion = buildSaveQuestion({
    candidates: [firstHelper, secondHelper, sameIdTool],
    events: [useEvent(firstHelper.ref)],
    job: "same label test",
    takenNames: [],
  });

  // Keep firstHelper checked, explicitly check sameIdTool (shares id with firstHelper!),
  // leave secondHelper unchecked (same label "helper" as firstHelper).
  const rebase = rebaseSaveReviewSelection(
    oldQuestion,
    {
      name: oldQuestion.suggestedName,
      selected: [firstHelper.ref, sameIdTool.ref],
    },
    buildSaveQuestion({
      candidates: [addedUnused, secondHelper, sameIdTool, firstHelper],
      events: [useEvent(firstHelper.ref)],
      job: "same label test",
      takenNames: [],
    }),
  );

  assert.equal(rebase.reordered, true);
  assert.deepEqual(rebase.selected, [sameIdTool.ref, firstHelper.ref]);
  assert.deepEqual(rebase.carriedSelections, [sameIdTool.ref]);
  assert.equal(rebase.added.length, 1);
  assert.deepEqual(rebase.added[0].ref, addedUnused.ref);
  assert.equal(rebase.added[0].selected, false);

  const html = renderPage(saveReviewSelectionRebaseView(rebase));
  assert.match(html, /Added items \(1\)/);
  assert.match(html, /added-unused.*unchecked: unused in this session/);
  assert.deepEqual(checkedIndexesFromHtml(html), ["2", "3"]);

  const roundTripped = saveQuestionAnswer(
    rebase.question,
    formValues(checkedIndexesFromHtml(html), rebase.name),
  );
  assert.deepEqual(roundTripped.selected, [sameIdTool.ref, firstHelper.ref]);
});

test("calls out a replacement fingerprint for fresh review and shows removed rows separately", () => {
  const originalTool = toolCandidate("tool:inspect", "ops", "inspect", "a");
  const replacedTool = toolCandidate("tool:inspect", "ops", "inspect", "f");
  const removedSkill = skillCandidate("skill:gone", "gone-skill", "9");
  const keptSkill = skillCandidate("skill:kept", "kept-skill", "5");

  const oldQuestion = buildSaveQuestion({
    candidates: [originalTool, removedSkill, keptSkill],
    events: [useEvent(originalTool.ref), useEvent(keptSkill.ref)],
    job: "fingerprint check",
    takenNames: [],
  });

  // User had selected all three (including unused removedSkill).
  const refreshedQuestion = buildSaveQuestion({
    candidates: [keptSkill, replacedTool],
    events: [useEvent(keptSkill.ref), useEvent(replacedTool.ref)],
    job: "fingerprint check",
    takenNames: [],
  });

  const rebase = rebaseSaveReviewSelection(
    oldQuestion,
    {
      name: "reviewed-belt",
      selected: [originalTool.ref, removedSkill.ref, keptSkill.ref],
    },
    refreshedQuestion,
  );

  assert.equal(rebase.needsFreshReview, true);
  assert.equal(rebase.changed.length, 1);
  assert.deepEqual(rebase.changed[0].ref, replacedTool.ref);
  assert.equal(rebase.changed[0].wasSelected, true);
  assert.equal(rebase.removed.length, 1);
  assert.deepEqual(rebase.removed[0].ref, removedSkill.ref);
  assert.equal(rebase.removed[0].wasSelected, true);

  // Replacement fingerprint is NOT auto-checked; removed row is excluded.
  assert.deepEqual(rebase.selected, [keptSkill.ref]);

  const html = renderPage(saveReviewSelectionRebaseView(rebase));
  assert.match(html, /Changed versions needing fresh review \(1\)/);
  assert.match(html, /left unchecked for fresh review/);
  assert.match(html, /Removed items \(1\)/);
  assert.match(
    html,
    /gone-skill.*was checked before rebuild; no longer available/,
  );
  assert.deepEqual(checkedIndexesFromHtml(html), ["0"]);

  const roundTripped = saveQuestionAnswer(
    refreshedQuestion,
    formValues(checkedIndexesFromHtml(html), rebase.name),
  );
  assert.deepEqual(roundTripped.selected, [keptSkill.ref]);
});

test("preserves an explicit uncheck-all choice and never saves or mutates inputs", async () => {
  const usedA = skillCandidate("skill:one", "one", "1");
  const usedB = toolCandidate("tool:two", "srv", "two", "2");

  const oldQuestion = buildSaveQuestion({
    candidates: [usedA, usedB],
    events: [useEvent(usedA.ref), useEvent(usedB.ref)],
    job: "empty selection",
    takenNames: [],
  });

  const oldSnapshot = JSON.stringify(oldQuestion);
  const refreshedQuestion = buildSaveQuestion({
    candidates: [usedB, usedA],
    events: [useEvent(usedA.ref), useEvent(usedB.ref)],
    job: "empty selection",
    takenNames: [],
  });
  const refreshedSnapshot = JSON.stringify(refreshedQuestion);

  let writes = 0;
  const rebase = rebaseSaveReviewSelection(
    oldQuestion,
    { name: "my-empty-review", selected: [] },
    refreshedQuestion,
  );

  assert.deepEqual(rebase.selected, []);
  assert.deepEqual(rebase.carriedDeselections, [usedB.ref, usedA.ref]);
  assert.equal(rebase.name, "my-empty-review");

  const html = renderPage(saveReviewSelectionRebaseView(rebase));
  assert.deepEqual(checkedIndexesFromHtml(html), []);
  assert.match(html, /Nothing has been saved yet/);

  const roundTripped = saveQuestionAnswer(
    refreshedQuestion,
    formValues(checkedIndexesFromHtml(html), rebase.name),
  );
  assert.deepEqual(roundTripped.selected, []);

  // Submitting "not-now" or rendering never calls put.
  const submission = await submitSaveQuestion(
    refreshedQuestion,
    formValues(checkedIndexesFromHtml(html), rebase.name, "not-now"),
    async () => {
      writes++;
      return { status: "exists" };
    },
  );
  assert.equal(submission.result.status, "not-saved");
  assert.equal(writes, 0);
  assert.equal(JSON.stringify(oldQuestion), oldSnapshot);
  assert.equal(JSON.stringify(refreshedQuestion), refreshedSnapshot);
});

test("uses refreshed suggested name when user did not edit it and handles unchanged definition key order", () => {
  const toolA = {
    ref: { kind: "tool", id: "tool:order" },
    item: {
      kind: "tool",
      server: "srv",
      package: "npm:@example/srv@1.0.0",
      tools: [{ name: "check", fingerprint: `sha256:${"7".repeat(64)}` }],
    },
  };
  const toolAOtherKeyOrder = {
    ref: { kind: "tool", id: "tool:order" },
    item: {
      tools: [{ fingerprint: `sha256:${"7".repeat(64)}`, name: "check" }],
      package: "npm:@example/srv@1.0.0",
      server: "srv",
      kind: "tool",
    },
  };

  const oldQuestion = buildSaveQuestion({
    candidates: [toolA],
    events: [],
    job: "draft belt",
    takenNames: [],
  });
  const refreshedQuestion = buildSaveQuestion({
    candidates: [toolAOtherKeyOrder],
    events: [],
    job: "draft belt",
    takenNames: ["draft-belt"],
  });

  const rebase = rebaseSaveReviewSelection(
    oldQuestion,
    { name: oldQuestion.suggestedName, selected: [toolA.ref] },
    refreshedQuestion,
  );

  assert.equal(rebase.namePreserved, false);
  assert.equal(rebase.name, "draft-belt-2");
  assert.equal(rebase.needsFreshReview, false);
  assert.deepEqual(rebase.selected, [toolA.ref]);
  assert.deepEqual(rebase.carriedSelections, [toolA.ref]);
});
