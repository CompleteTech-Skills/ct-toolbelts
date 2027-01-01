import test from "node:test";
import assert from "node:assert/strict";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  APPROVAL_CHOICE_QUESTION_CHECK_ACTION,
  APPROVAL_CHOICE_QUESTION_RETURN_ACTION,
  approvalChoiceQuestionCheckView,
  buildApprovalChoiceQuestions,
  compareApprovalChoicePrediction,
  findApprovalChoiceQuestion,
  readApprovalChoiceQuestionAction,
} from "../packages/picker/src/approval-choice-question-check.ts";
import {
  approvalChoiceScopeSwitchView,
  submitApprovalChoiceAfterScopeSwitch,
} from "../packages/picker/src/approval-choice-scope-switch.ts";
import { APPROVAL_SCOPE_SUBMIT_ACTION } from "../packages/picker/src/approval-scope-form.ts";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";

function collectElements(node, predicate, out = []) {
  if (typeof node === "string") return out;
  if (predicate(node)) out.push(node);
  for (const child of node.children) collectElements(child, predicate, out);
  return out;
}

function readHiddenFields(form) {
  const values = {};
  for (const input of collectElements(
    form,
    (node) => node.tag === "input" && node.attrs.type === "hidden",
  )) {
    const name = input.attrs.name;
    if (typeof name !== "string") continue;
    values[name] = [...(values[name] ?? []), String(input.attrs.value ?? "")];
  }
  return values;
}

function formsByAction(view) {
  const result = new Map();
  for (const form of collectElements(
    { tag: "root", attrs: {}, children: view.body },
    (node) => node.tag === "form",
  )) {
    const hidden = readHiddenFields(form);
    const action = hidden.action?.[0];
    if (action) result.set(action, { form, hidden });
  }
  return result;
}

function radioInputs(view) {
  return collectElements(
    { tag: "root", attrs: {}, children: view.body },
    (node) => node.tag === "input" && node.attrs.type === "radio",
  );
}

function assertNeverAskUnselected(view) {
  for (const input of radioInputs(view)) {
    if (input.attrs.value === "never-ask") {
      assert.notEqual(
        input.attrs.checked,
        true,
        "Never ask must never be preselected",
      );
    }
  }
}

function assertNoQuizPreselectionOrApprovalFields(view) {
  const root = { tag: "root", attrs: {}, children: view.body };
  const checked = collectElements(
    root,
    (node) => node.attrs.checked === true || node.attrs.selected === true,
  );
  assert.deepEqual(checked, []);

  const settingInputs = collectElements(
    root,
    (node) => node.attrs.name === "setting",
  );
  assert.deepEqual(settingInputs, []);
}

function scopeTarget(
  scope,
  subjectId,
  subjectName,
  current = null,
  reviewId = "rev-synthetic-1",
) {
  return { reviewId, scope, subjectId, subjectName, current };
}

function exampleTarget(target, overrides = {}) {
  return {
    scope: target.scope,
    subjectId: target.subjectId,
    subjectName: target.subjectName,
    approvedVersion: "1.0.0",
    nextVersion: "1.1.0",
    ...overrides,
  };
}

test("switching from a belt quiz to a single skill drops new-sibling and never offers Never ask", () => {
  const belt = scopeTarget(
    "belt",
    "belt:site-checks",
    "Site Checks Belt",
    "never-ask",
  );
  const skill = scopeTarget(
    "skill",
    "skill:link-audit",
    "Link Audit",
    "never-ask",
  );
  const beltExamples = exampleTarget(belt, {
    siblingItemId: "skill:new-audit-helper",
    siblingItemName: "New Audit Helper",
  });
  const skillExamples = exampleTarget(skill);
  const draft = {
    reviewId: belt.reviewId,
    scope: belt.scope,
    subjectId: belt.subjectId,
    subjectName: belt.subjectName,
    setting: "never-ask",
  };
  const snapshot = structuredClone({
    belt,
    skill,
    beltExamples,
    skillExamples,
    draft,
  });

  // Reader starts mid-question on the belt under "never-ask" / "new-sibling".
  const initialBeltView = approvalChoiceQuestionCheckView(
    beltExamples,
    "never-ask",
    "new-sibling",
  );
  assert.deepEqual(accessibilityProblems(initialBeltView), []);
  assertNoQuizPreselectionOrApprovalFields(initialBeltView);
  const beltQuizHidden = formsByAction(initialBeltView).get(
    APPROVAL_CHOICE_QUESTION_CHECK_ACTION,
  ).hidden;

  // Switch midway to a single skill.
  const { transition, view: switchView } = approvalChoiceScopeSwitchView(
    belt,
    skill,
    { draft },
  );
  assert.deepEqual(accessibilityProblems(switchView), []);
  assertNeverAskUnselected(switchView);
  assert.equal(transition.sameSubject, false);
  assert.deepEqual(transition.disappearedSettings, ["never-ask"]);
  assert.deepEqual(transition.addedSettings, []);
  assert.deepEqual(transition.availableSettings, [
    "one-time",
    "one-time-plus-updates",
  ]);
  assert.equal(transition.draftCleared, true);
  assert.equal(transition.activeDraft, null);
  assert.equal(transition.neverAskPreselected, false);
  assert.equal(transition.savesSettings, false);
  assert.equal(transition.submitsApprovals, false);
  assert.match(transition.reason, /Never ask disappeared/i);
  assert.match(transition.reason, /cannot gain new items/i);
  assert.match(switchView.announcement ?? "", /skill: Link Audit/i);
  assert.match(
    switchView.announcement ?? "",
    /Never ask is no longer available/i,
  );
  assert.deepEqual(
    radioInputs(switchView).map((input) => input.attrs.value),
    ["one-time", "one-time-plus-updates"],
  );

  // Skill questions lose new-sibling and never offer Never ask.
  const skillQuestions = buildApprovalChoiceQuestions(skillExamples);
  assert.deepEqual(
    [...new Set(skillQuestions.map((question) => question.choice.setting))],
    ["one-time", "one-time-plus-updates"],
  );
  assert.deepEqual(
    [...new Set(skillQuestions.map((question) => question.id))],
    ["same-version", "update", "failed-check"],
  );
  assert.throws(
    () =>
      findApprovalChoiceQuestion(skillExamples, "never-ask", "same-version"),
    TypeError,
  );
  assert.throws(
    () => findApprovalChoiceQuestion(skillExamples, "one-time", "new-sibling"),
    TypeError,
  );

  // Stale belt prediction form is refused for the skill target.
  const staleQuizAction = readApprovalChoiceQuestionAction(
    {
      ...beltQuizHidden,
      prediction: ["downloads-and-loads-without-asking"],
    },
    skillExamples,
  );
  assert.equal(staleQuizAction.ok, false);

  // Current skill question and feedback describe Link Audit and the selected setting only.
  const skillView = approvalChoiceQuestionCheckView(
    skillExamples,
    "one-time-plus-updates",
    "update",
  );
  assert.deepEqual(accessibilityProblems(skillView), []);
  assertNoQuizPreselectionOrApprovalFields(skillView);
  const skillHidden = formsByAction(skillView).get(
    APPROVAL_CHOICE_QUESTION_CHECK_ACTION,
  ).hidden;
  const skillAction = readApprovalChoiceQuestionAction(
    { ...skillHidden, prediction: ["loads-with-warning"] },
    skillExamples,
  );
  assert.deepEqual(skillAction, {
    ok: true,
    kind: "reveal",
    subjectId: skill.subjectId,
    setting: "one-time-plus-updates",
    questionId: "update",
    prediction: "loads-with-warning",
  });

  const skillFeedback = approvalChoiceQuestionCheckView(
    skillExamples,
    skillAction.setting,
    skillAction.questionId,
    { revealed: true, prediction: skillAction.prediction },
  );
  assert.deepEqual(accessibilityProblems(skillFeedback), []);
  const feedbackHtml = renderNodes(skillFeedback.body);
  assert.match(feedbackHtml, /Check wording for Link Audit/);
  assert.match(feedbackHtml, /One time plus updates/);
  assert.match(
    feedbackHtml,
    /Your prediction matches the documented outcome\./,
  );
  assert.doesNotMatch(feedbackHtml, /Site Checks Belt/);
  assert.doesNotMatch(feedbackHtml, /Never ask/);

  // Nothing was mutated.
  assert.deepEqual(
    { belt, skill, beltExamples, skillExamples, draft },
    snapshot,
  );
});

test("switching from a single skill to a belt adds Never ask with download feedback and never preselects it", () => {
  const skill = scopeTarget(
    "skill",
    "skill:link-audit",
    "Link Audit",
    "one-time",
  );
  const belt = scopeTarget(
    "belt",
    "belt:site-checks",
    "Site Checks Belt",
    "never-ask",
  );
  const beltExamples = exampleTarget(belt, {
    siblingItemId: "skill:new-audit-helper",
    siblingItemName: "New Audit Helper",
  });
  const draft = {
    reviewId: skill.reviewId,
    scope: skill.scope,
    subjectId: skill.subjectId,
    subjectName: skill.subjectName,
    setting: "one-time-plus-updates",
  };

  const { transition, view: switchView } = approvalChoiceScopeSwitchView(
    skill,
    belt,
    {
      draft,
      examples: {
        siblingItemId: beltExamples.siblingItemId,
        siblingItemName: beltExamples.siblingItemName,
      },
    },
  );
  assert.deepEqual(accessibilityProblems(switchView), []);
  assertNeverAskUnselected(switchView);
  assert.deepEqual(transition.disappearedSettings, []);
  assert.deepEqual(transition.addedSettings, ["never-ask"]);
  assert.equal(transition.draftCleared, true);
  assert.equal(transition.activeDraft, null);
  assert.equal(transition.neverAskPreselected, false);
  assert.equal(transition.savesSettings, false);
  assert.equal(transition.submitsApprovals, false);
  assert.match(transition.reason, /Never ask became available/i);
  assert.match(transition.reason, /downloads and loads new items/i);
  assert.match(transition.downloadNote, /downloading and loading new items/i);
  assert.match(switchView.announcement ?? "", /belt: Site Checks Belt/i);
  assert.match(switchView.announcement ?? "", /download/i);
  assert.match(switchView.announcement ?? "", /Never ask is not selected/i);

  const switchPage = renderPage(switchView);
  assert.match(switchPage, /New Audit Helper/);
  assert.match(switchPage, /downloading and loading new items from this belt/i);

  // New-item quiz question on the belt explains downloading for Never ask.
  const neverAskQuestion = findApprovalChoiceQuestion(
    beltExamples,
    "never-ask",
    "new-sibling",
  );
  assert.equal(neverAskQuestion.downloadIncluded, true);
  assert.equal(
    neverAskQuestion.expectedPrediction,
    "downloads-and-loads-without-asking",
  );

  const quizView = approvalChoiceQuestionCheckView(
    beltExamples,
    "never-ask",
    "new-sibling",
  );
  assert.deepEqual(accessibilityProblems(quizView), []);
  assertNoQuizPreselectionOrApprovalFields(quizView);

  const quizHidden = formsByAction(quizView).get(
    APPROVAL_CHOICE_QUESTION_CHECK_ACTION,
  ).hidden;
  const quizAction = readApprovalChoiceQuestionAction(
    {
      ...quizHidden,
      prediction: ["downloads-and-loads-without-asking"],
    },
    beltExamples,
  );
  assert.equal(quizAction.ok, true);

  const revealed = approvalChoiceQuestionCheckView(
    beltExamples,
    quizAction.setting,
    quizAction.questionId,
    { revealed: true, prediction: quizAction.prediction },
  );
  assert.deepEqual(accessibilityProblems(revealed), []);
  const revealedHtml = renderNodes(revealed.body);
  assert.match(revealedHtml, /Check wording for Site Checks Belt/);
  assert.match(
    revealedHtml,
    /Downloads and loads the new item without asking again/,
  );
  assert.match(revealedHtml, /download/i);
  assert.match(revealedHtml, /New Audit Helper/);
  assert.doesNotMatch(revealedHtml, /Link Audit/);
  assert.doesNotMatch(revealedHtml, /checked|name="setting"/);
});

test("switching between two similarly named providers updates subject, feedback, and rejects stale predictions", () => {
  const providerNorth = scopeTarget(
    "provider",
    "provider:harbor-north",
    "Harbor Tools",
    "never-ask",
  );
  const providerSouth = scopeTarget(
    "provider",
    "provider:harbor-south",
    "Harbor Tools",
    "never-ask",
  );
  const northExamples = exampleTarget(providerNorth, {
    siblingItemId: "skill:harbor-north-helper",
    siblingItemName: "Harbor North Helper",
  });
  const southExamples = exampleTarget(providerSouth, {
    siblingItemId: "skill:harbor-south-helper",
    siblingItemName: "Harbor South Helper",
  });
  const draft = {
    reviewId: providerNorth.reviewId,
    scope: providerNorth.scope,
    subjectId: providerNorth.subjectId,
    subjectName: providerNorth.subjectName,
    setting: "never-ask",
  };

  const northQuizView = approvalChoiceQuestionCheckView(
    northExamples,
    "never-ask",
    "new-sibling",
  );
  const northHidden = formsByAction(northQuizView).get(
    APPROVAL_CHOICE_QUESTION_CHECK_ACTION,
  ).hidden;

  const { transition, view: switchView } = approvalChoiceScopeSwitchView(
    providerNorth,
    providerSouth,
    {
      draft,
      examples: {
        siblingItemId: southExamples.siblingItemId,
        siblingItemName: southExamples.siblingItemName,
      },
    },
  );
  assert.deepEqual(accessibilityProblems(switchView), []);
  assertNeverAskUnselected(switchView);
  assert.equal(transition.sameSubject, false);
  assert.equal(transition.sameDisplayNameDifferentSubject, true);
  assert.equal(transition.draftCleared, true);
  assert.equal(transition.activeDraft, null);
  assert.equal(transition.neverAskPreselected, false);
  assert.equal(transition.savesSettings, false);
  assert.equal(transition.submitsApprovals, false);
  assert.match(transition.reason, /same display name/i);
  assert.match(transition.reason, /provider:harbor-north/);
  assert.match(transition.reason, /provider:harbor-south/);
  assert.match(switchView.announcement ?? "", /provider:harbor-south/);
  assert.match(switchView.announcement ?? "", /Different target/i);
  assert.match(switchView.announcement ?? "", /Never ask is not selected/i);

  const switchPage = renderPage(switchView);
  assert.match(switchPage, /provider:harbor-north/);
  assert.match(switchPage, /provider:harbor-south/);
  assert.match(
    switchPage,
    /downloading and loading new items from this provider/i,
  );

  // Prediction form bound to Harbor North is rejected against Harbor South.
  const staleAction = readApprovalChoiceQuestionAction(
    {
      ...northHidden,
      prediction: ["downloads-and-loads-without-asking"],
    },
    southExamples,
  );
  assert.equal(staleAction.ok, false);
  assert.match(staleAction.message, /not available for this scope/i);

  // Harbor South question for "one-time-plus-updates" / "new-sibling" explains asking before download.
  const southView = approvalChoiceQuestionCheckView(
    southExamples,
    "one-time-plus-updates",
    "new-sibling",
  );
  assert.deepEqual(accessibilityProblems(southView), []);
  assertNoQuizPreselectionOrApprovalFields(southView);
  const southHidden = formsByAction(southView).get(
    APPROVAL_CHOICE_QUESTION_CHECK_ACTION,
  ).hidden;
  assert.equal(southHidden.subject[0], providerSouth.subjectId);

  const southAction = readApprovalChoiceQuestionAction(
    {
      ...southHidden,
      prediction: ["asks-first"],
    },
    southExamples,
  );
  assert.deepEqual(southAction, {
    ok: true,
    kind: "reveal",
    subjectId: providerSouth.subjectId,
    setting: "one-time-plus-updates",
    questionId: "new-sibling",
    prediction: "asks-first",
  });

  const southFeedback = approvalChoiceQuestionCheckView(
    southExamples,
    southAction.setting,
    southAction.questionId,
    { revealed: true, prediction: southAction.prediction },
  );
  assert.deepEqual(accessibilityProblems(southFeedback), []);
  const southHtml = renderNodes(southFeedback.body);
  assert.match(southHtml, /One time plus updates/);
  assert.match(southHtml, /Harbor South Helper/);
  assert.doesNotMatch(southHtml, /Harbor North Helper/);
  assert.match(southHtml, /Asks before downloading or loading the new item/);
  assert.match(southHtml, /Your prediction matches the documented outcome\./);
  assert.match(southHtml, /download/i);
});

test("returning to the original subject lets the reader change the predicted outcome without persisting choices", () => {
  const belt = scopeTarget(
    "belt",
    "belt:site-checks",
    "Site Checks Belt",
    "never-ask",
  );
  const skill = scopeTarget("skill", "skill:link-audit", "Link Audit", null);
  const beltExamples = exampleTarget(belt, {
    siblingItemId: "skill:new-audit-helper",
    siblingItemName: "New Audit Helper",
  });

  // First attempt on the belt: reader predicts "asks-first" for Never ask / new-sibling.
  const firstView = approvalChoiceQuestionCheckView(
    beltExamples,
    "never-ask",
    "new-sibling",
  );
  const firstHidden = formsByAction(firstView).get(
    APPROVAL_CHOICE_QUESTION_CHECK_ACTION,
  ).hidden;
  const firstAction = readApprovalChoiceQuestionAction(
    { ...firstHidden, prediction: ["asks-first"] },
    beltExamples,
  );
  assert.equal(firstAction.ok, true);

  const firstFeedback = approvalChoiceQuestionCheckView(
    beltExamples,
    firstAction.setting,
    firstAction.questionId,
    { revealed: true, prediction: firstAction.prediction },
  );
  assert.deepEqual(accessibilityProblems(firstFeedback), []);
  const firstHtml = renderNodes(firstFeedback.body);
  assert.match(
    firstHtml,
    /Your prediction differs from the documented outcome\./,
  );
  assert.match(firstHtml, /Asks before downloading or loading the new item/);
  assert.match(
    firstHtml,
    /Downloads and loads the new item without asking again/,
  );

  // Switch away to a single skill midway.
  const away = approvalChoiceScopeSwitchView(belt, skill, {
    draft: {
      reviewId: belt.reviewId,
      scope: belt.scope,
      subjectId: belt.subjectId,
      subjectName: belt.subjectName,
      setting: "never-ask",
    },
  });
  assert.equal(away.transition.draftCleared, true);
  assert.deepEqual(away.transition.disappearedSettings, ["never-ask"]);

  // Return to the original belt after cancellation.
  const back = approvalChoiceScopeSwitchView(skill, belt, {
    returningAfterCancel: true,
    examples: {
      siblingItemId: beltExamples.siblingItemId,
      siblingItemName: beltExamples.siblingItemName,
    },
  });
  assert.deepEqual(accessibilityProblems(back.view), []);
  assertNeverAskUnselected(back.view);
  assert.deepEqual(back.transition.addedSettings, ["never-ask"]);
  assert.equal(back.transition.neverAskPreselected, false);
  assert.equal(back.transition.savesSettings, false);
  assert.equal(back.transition.submitsApprovals, false);
  assert.match(back.view.announcement ?? "", /Returned after cancellation/i);
  assert.match(
    back.view.announcement ?? "",
    /Never ask is now available and includes downloading new items/i,
  );

  // Return from the revealed feedback view to the same question with nothing preselected.
  const returnHidden = formsByAction(firstFeedback).get(
    APPROVAL_CHOICE_QUESTION_RETURN_ACTION,
  ).hidden;
  const returnAction = readApprovalChoiceQuestionAction(
    returnHidden,
    beltExamples,
  );
  assert.deepEqual(returnAction, {
    ok: true,
    kind: "return",
    subjectId: belt.subjectId,
    setting: "never-ask",
    questionId: "new-sibling",
  });

  const retryView = approvalChoiceQuestionCheckView(
    beltExamples,
    returnAction.setting,
    returnAction.questionId,
  );
  assert.deepEqual(accessibilityProblems(retryView), []);
  assertNoQuizPreselectionOrApprovalFields(retryView);
  assert.doesNotMatch(renderNodes(retryView.body), /Documented outcome:/);

  // Reader changes their predicted outcome to the documented one.
  const retryHidden = formsByAction(retryView).get(
    APPROVAL_CHOICE_QUESTION_CHECK_ACTION,
  ).hidden;
  const secondAction = readApprovalChoiceQuestionAction(
    {
      ...retryHidden,
      prediction: ["downloads-and-loads-without-asking"],
    },
    beltExamples,
  );
  assert.equal(secondAction.ok, true);

  const beltQuestion = findApprovalChoiceQuestion(
    beltExamples,
    "never-ask",
    "new-sibling",
  );
  assert.equal(
    compareApprovalChoicePrediction(beltQuestion, firstAction.prediction)
      .matched,
    false,
  );
  assert.equal(
    compareApprovalChoicePrediction(beltQuestion, secondAction.prediction)
      .matched,
    true,
  );

  const secondFeedback = approvalChoiceQuestionCheckView(
    beltExamples,
    secondAction.setting,
    secondAction.questionId,
    { revealed: true, prediction: secondAction.prediction },
  );
  assert.deepEqual(accessibilityProblems(secondFeedback), []);
  const secondHtml = renderNodes(secondFeedback.body);
  assert.match(secondHtml, /Check wording for Site Checks Belt/);
  assert.match(secondHtml, /Your prediction matches the documented outcome\./);
  assert.match(secondHtml, /New Audit Helper/);
  assert.match(secondHtml, /download/i);
  assert.doesNotMatch(secondHtml, /name="setting"|set-approval-choice|checked/);
});

test("approval-form collisions and stale scope-switch submissions are refused without granting permissions", () => {
  const belt = scopeTarget(
    "belt",
    "belt:site-checks",
    "Site Checks Belt",
    "never-ask",
  );
  const skill = scopeTarget("skill", "skill:link-audit", "Link Audit", null);
  const beltExamples = exampleTarget(belt);
  const skillExamples = exampleTarget(skill);

  // Quiz reader rejects any payload carrying approval form "setting".
  const settingCollision = readApprovalChoiceQuestionAction(
    {
      action: [APPROVAL_CHOICE_QUESTION_CHECK_ACTION],
      subject: [belt.subjectId],
      choice: ["never-ask"],
      question: ["new-sibling"],
      prediction: ["downloads-and-loads-without-asking"],
      setting: ["never-ask"],
    },
    beltExamples,
  );
  assert.equal(settingCollision.ok, false);
  assert.match(settingCollision.message, /does not accept approval form/i);

  // Scope-switch submit rejects stale belt approval form when switched to skill.
  const oldBeltForm = approvalChoiceScopeSwitchView(skill, belt).view;
  const oldBeltHidden = formsByAction(oldBeltForm).get(
    APPROVAL_SCOPE_SUBMIT_ACTION,
  ).hidden;
  const staleSubmit = submitApprovalChoiceAfterScopeSwitch(
    { ...oldBeltHidden, setting: ["never-ask"] },
    belt,
    skill,
  );
  assert.equal(staleSubmit.submission.status, "stale");
  assert.equal("proposal" in staleSubmit.submission, false);
  assert.equal(staleSubmit.transition.savesSettings, false);
  assert.equal(staleSubmit.transition.submitsApprovals, false);
  assertNeverAskUnselected(staleSubmit.view);

  // Submitting Never ask directly against the skill form after switching is also rejected.
  const skillForm = approvalChoiceScopeSwitchView(belt, skill).view;
  const skillHidden = formsByAction(skillForm).get(
    APPROVAL_SCOPE_SUBMIT_ACTION,
  ).hidden;
  const deniedNeverAsk = submitApprovalChoiceAfterScopeSwitch(
    { ...skillHidden, setting: ["never-ask"] },
    belt,
    skill,
  );
  assert.equal(deniedNeverAsk.submission.status, "invalid");
  assert.equal("proposal" in deniedNeverAsk.submission, false);
  assert.match(
    deniedNeverAsk.submission.message,
    /Never ask is not available/i,
  );
  assertNeverAskUnselected(deniedNeverAsk.view);

  // Quiz reader on skill rejects unavailable choice/question pairs.
  assert.equal(
    readApprovalChoiceQuestionAction(
      {
        action: [APPROVAL_CHOICE_QUESTION_CHECK_ACTION],
        subject: [skill.subjectId],
        choice: ["never-ask"],
        question: ["same-version"],
        prediction: ["loads-without-asking"],
      },
      skillExamples,
    ).ok,
    false,
  );
  assert.equal(
    readApprovalChoiceQuestionAction(
      {
        action: [APPROVAL_CHOICE_QUESTION_CHECK_ACTION],
        subject: [skill.subjectId],
        choice: ["one-time"],
        question: ["new-sibling"],
        prediction: ["asks-first"],
      },
      skillExamples,
    ).ok,
    false,
  );
});
