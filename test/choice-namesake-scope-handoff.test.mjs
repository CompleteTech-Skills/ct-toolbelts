import test from "node:test";
import assert from "node:assert/strict";
import { approvalTargetKey } from "../packages/picker/src/approval-choice-subject-disambiguation.ts";
import { buildNamesakeApprovalScopeSwitch } from "../packages/picker/src/namesake-approval-scope-switch.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function target(scope, subjectId, subjectName) {
  return {
    reviewId: "review-handoff",
    scope,
    subjectId,
    subjectName,
    current: null,
  };
}

function radios(view) {
  const found = [];
  function visit(node) {
    if (typeof node === "string") return;
    if (node.tag === "input" && node.attrs.type === "radio") {
      found.push({ value: node.attrs.value, checked: node.attrs.checked });
    }
    for (const child of node.children) visit(child);
  }
  for (const node of view.body) visit(node);
  return found;
}

test("same-name scope handoff keeps draft choices, examples, and descriptions on the active subject", () => {
  const providerA = target("provider", "provider:alpha", "Shared Guide");
  const skill = target("skill", "skill:guide", "Shared Guide");
  const providerB = target("provider", "provider:beta", "Shared Guide");
  const targets = [providerA, skill, providerB];
  const examplesByTargetKey = {
    [approvalTargetKey(providerA)]: {
      approvedVersion: "1.0-alpha",
      nextVersion: "1.1-alpha",
      siblingItemName: "alpha-only-download",
    },
    [approvalTargetKey(providerB)]: {
      approvedVersion: "2.0-beta",
      nextVersion: "2.1-beta",
      siblingItemName: "beta-only-download",
    },
  };

  // This is an unsubmitted draft on a broad provider target.
  const initial = buildNamesakeApprovalScopeSwitch(
    targets,
    providerA,
    providerA,
    {
      draft: {
        reviewId: providerA.reviewId,
        scope: providerA.scope,
        subjectId: providerA.subjectId,
        subjectName: providerA.subjectName,
        setting: "one-time-plus-updates",
      },
      examplesByTargetKey,
    },
  );
  assert.equal(initial.previousEntry.targetKey, approvalTargetKey(providerA));
  assert.equal(initial.activeEntry.targetKey, approvalTargetKey(providerA));
  assert.equal(initial.question.subjectId, providerA.subjectId);
  assert.match(
    initial.question.updatesVsDownloadNote,
    /downloading and loading new members/,
  );
  assert.deepEqual(radios(initial.view), [
    { value: "one-time", checked: undefined },
    { value: "one-time-plus-updates", checked: true },
    { value: "never-ask", checked: undefined },
  ]);
  assert.equal(initial.transition.activeDraft.setting, "one-time-plus-updates");
  const initialText = renderNodes(initial.view.body);
  assert.match(initialText, /1\.0-alpha/);
  assert.match(initialText, /alpha-only-download/);
  assert.doesNotMatch(initialText, /beta-only-download/);

  const toSkill = buildNamesakeApprovalScopeSwitch(targets, providerA, skill, {
    draft: initial.transition.activeDraft,
    examplesByTargetKey,
  });
  assert.equal(toSkill.previousEntry.targetKey, approvalTargetKey(providerA));
  assert.equal(toSkill.activeEntry.targetKey, approvalTargetKey(skill));
  assert.equal(toSkill.question.scope, "skill");
  assert.equal(toSkill.question.subjectId, skill.subjectId);
  assert.equal(toSkill.question.choiceCount, 2);
  assert.equal(toSkill.question.neverAskAvailable, false);
  assert.deepEqual(radios(toSkill.view), [
    { value: "one-time", checked: true },
    { value: "one-time-plus-updates", checked: undefined },
  ]);
  assert.equal(toSkill.transition.draftCleared, true);
  assert.equal(toSkill.transition.activeDraft, null);
  const skillText = renderNodes(toSkill.view.body);
  assert.match(
    skillText,
    /Single skill only \(Skill: Shared Guide \(skill:guide\)\)/,
  );
  assert.match(
    skillText,
    /One time plus updates.*covers updates to this skill/,
  );
  assert.doesNotMatch(skillText, /alpha-only-download|beta-only-download/);
  assert.doesNotMatch(skillText, /1\.0-alpha|2\.0-beta/);
  assert.equal(toSkill.hypotheticalChoices.length, 2);

  const toOtherProvider = buildNamesakeApprovalScopeSwitch(
    targets,
    skill,
    providerB,
    { examplesByTargetKey },
  );
  assert.equal(
    toOtherProvider.previousEntry.targetKey,
    approvalTargetKey(skill),
  );
  assert.equal(
    toOtherProvider.activeEntry.targetKey,
    approvalTargetKey(providerB),
  );
  assert.equal(toOtherProvider.question.scope, "provider");
  assert.equal(toOtherProvider.question.subjectId, providerB.subjectId);
  assert.equal(toOtherProvider.question.choiceCount, 3);
  assert.equal(toOtherProvider.question.neverAskAvailable, true);
  assert.deepEqual(radios(toOtherProvider.view), [
    { value: "one-time", checked: true },
    { value: "one-time-plus-updates", checked: undefined },
    { value: "never-ask", checked: undefined },
  ]);
  const providerText = renderNodes(toOtherProvider.view.body);
  assert.match(providerText, /2\.0-beta/);
  assert.match(providerText, /beta-only-download/);
  assert.match(
    providerText,
    /downloading and loading new members from this provider/,
  );
  assert.doesNotMatch(providerText, /1\.0-alpha|alpha-only-download/);
  assert.equal(
    toOtherProvider.activeEntry.examples.subjectId,
    providerB.subjectId,
  );
  assert.equal(toOtherProvider.hypotheticalChoices.length, 3);
  assert.equal(providerA.current, null);
  assert.equal(skill.current, null);
  assert.equal(providerB.current, null);
});
