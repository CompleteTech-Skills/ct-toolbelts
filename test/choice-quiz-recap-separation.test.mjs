import assert from "node:assert/strict";
import test from "node:test";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  approvalChoiceFields,
  approvalChoices,
} from "../packages/picker/src/approval-choices.ts";
import {
  APPROVAL_CHOICE_QUESTION_CHECK_ACTION,
  APPROVAL_CHOICE_QUESTION_RETURN_ACTION,
  approvalChoiceQuestionCheckView,
  buildApprovalChoiceQuestions,
  compareApprovalChoicePrediction,
  findApprovalChoiceQuestion,
  readApprovalChoiceQuestionAction,
} from "../packages/picker/src/approval-choice-question-check.ts";
import { approvalChoiceRecapSection } from "../packages/picker/src/approval-choice-recap.ts";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";

function collectElements(node, predicate, out = []) {
  if (typeof node === "string") return out;
  if (predicate(node)) out.push(node);
  for (const child of node.children) collectElements(child, predicate, out);
  return out;
}

function makeScenarioData() {
  const skill = {
    target: {
      scope: "skill",
      subjectId: "skill:lint-check",
      subjectName: "Lint check",
      approvedVersion: "1.0.0",
      nextVersion: "1.1.0",
    },
    scopeLabel: "Individual skill",
    currentSetting: "one-time",
    proposedSetting: "one-time-plus-updates",
  };
  const provider = {
    target: {
      scope: "provider",
      subjectId: "provider:acme-tools",
      subjectName: "Acme tools",
      approvedVersion: "2.0.0",
      nextVersion: "2.1.0",
      siblingItemId: "provider:acme-tools:helper",
      siblingItemName: "new helper",
    },
    scopeLabel: "Tool provider",
    currentSetting: "one-time",
    proposedSetting: "never-ask",
  };
  const recapEntries = [
    {
      scope: skill.target.scope,
      scopeLabel: skill.scopeLabel,
      subjectName: skill.target.subjectName,
      setting: skill.proposedSetting,
    },
    {
      scope: provider.target.scope,
      scopeLabel: provider.scopeLabel,
      subjectName: provider.target.subjectName,
      setting: provider.proposedSetting,
    },
  ];
  return { skill, provider, recapEntries };
}

test("comprehension checks beside populated recap leave proposed choices, current settings, and available options unchanged", () => {
  const data = makeScenarioData();
  const initialSnapshot = structuredClone(data);
  const initialSkillChoices = structuredClone(approvalChoices("skill"));
  const initialProviderChoices = structuredClone(approvalChoices("provider"));

  const initialRecapHtml = renderNodes([
    approvalChoiceRecapSection(data.recapEntries),
  ]);
  const initialSkillFieldsHtml = renderNodes([
    approvalChoiceFields("skill", data.skill.currentSetting, {
      idPrefix: "current-skill",
      subjectName: data.skill.target.subjectName,
    }),
  ]);
  const initialProviderFieldsHtml = renderNodes([
    approvalChoiceFields("provider", data.provider.currentSetting, {
      idPrefix: "current-provider",
      subjectName: data.provider.target.subjectName,
    }),
  ]);

  assert.match(initialRecapHtml, /Individual skill: Lint check/);
  assert.match(initialRecapHtml, /One time plus updates/);
  assert.match(initialRecapHtml, /Tool provider: Acme tools/);
  assert.match(initialRecapHtml, /Never ask/);
  assert.match(
    initialRecapHtml,
    /downloads and loads new items from this provider/i,
  );
  assert.doesNotMatch(
    initialRecapHtml,
    /<form\b|<button\b|<input\b|<select\b|<a\b/i,
  );

  const runs = [
    {
      subject: data.skill,
      questionId: "update",
      correctPrediction: "loads-with-warning",
      incorrectPrediction: "asks-first",
    },
    {
      subject: data.provider,
      questionId: "update",
      correctPrediction: "loads-with-warning",
      incorrectPrediction: "asks-first",
    },
    {
      subject: data.provider,
      questionId: "new-sibling",
      correctPrediction: "downloads-and-loads-without-asking",
      incorrectPrediction: "asks-first",
    },
  ];

  for (const run of runs) {
    const question = findApprovalChoiceQuestion(
      run.subject.target,
      run.subject.proposedSetting,
      run.questionId,
    );

    const promptView = approvalChoiceQuestionCheckView(
      run.subject.target,
      run.subject.proposedSetting,
      run.questionId,
      { returnToChoicesLabel: "Return to choice recap" },
    );
    assert.deepEqual(accessibilityProblems(promptView), []);
    const promptHtml = renderNodes(promptView.body);
    assert.match(promptHtml, /collects no responses/i);
    assert.match(promptHtml, /grants no approval/i);
    assert.match(promptHtml, /no claim about actual user comprehension/i);
    assert.doesNotMatch(promptHtml, /name="setting"|set-approval-choice/);
    renderPage(promptView);

    for (const [prediction, expectedMatched] of [
      [run.correctPrediction, true],
      [run.incorrectPrediction, false],
    ]) {
      const comparison = compareApprovalChoicePrediction(question, prediction);
      assert.equal(comparison.matched, expectedMatched);

      const revealAction = readApprovalChoiceQuestionAction(
        {
          action: [APPROVAL_CHOICE_QUESTION_CHECK_ACTION],
          subject: [run.subject.target.subjectId],
          choice: [run.subject.proposedSetting],
          question: [run.questionId],
          prediction: [prediction],
        },
        run.subject.target,
      );
      assert.deepEqual(revealAction, {
        ok: true,
        kind: "reveal",
        subjectId: run.subject.target.subjectId,
        setting: run.subject.proposedSetting,
        questionId: run.questionId,
        prediction,
      });

      const revealedView = approvalChoiceQuestionCheckView(
        run.subject.target,
        revealAction.setting,
        revealAction.questionId,
        {
          revealed: true,
          prediction: revealAction.prediction,
          returnToChoicesLabel: "Return to choice recap",
        },
      );
      assert.deepEqual(accessibilityProblems(revealedView), []);
      const revealedHtml = renderNodes(revealedView.body);
      assert.match(
        revealedHtml,
        expectedMatched
          ? /Your prediction matches the documented outcome\./
          : /Your prediction differs from the documented outcome\./,
      );
      assert.ok(revealedHtml.includes(question.expectedLabel));
      assert.match(revealedHtml, /Return to choice recap/);
      assert.doesNotMatch(revealedHtml, /name="setting"|set-approval-choice/);

      const returnAction = readApprovalChoiceQuestionAction(
        {
          action: [APPROVAL_CHOICE_QUESTION_RETURN_ACTION],
          subject: [run.subject.target.subjectId],
          choice: [run.subject.proposedSetting],
          question: [run.questionId],
        },
        run.subject.target,
      );
      assert.deepEqual(returnAction, {
        ok: true,
        kind: "return",
        subjectId: run.subject.target.subjectId,
        setting: run.subject.proposedSetting,
        questionId: run.questionId,
      });

      // After returning to the recap, the in-memory data and rendered views remain identical.
      assert.deepEqual(data, initialSnapshot);
      assert.deepEqual(approvalChoices("skill"), initialSkillChoices);
      assert.deepEqual(approvalChoices("provider"), initialProviderChoices);
      assert.equal(
        renderNodes([approvalChoiceRecapSection(data.recapEntries)]),
        initialRecapHtml,
      );
      assert.equal(
        renderNodes([
          approvalChoiceFields("skill", data.skill.currentSetting, {
            idPrefix: "current-skill",
            subjectName: data.skill.target.subjectName,
          }),
        ]),
        initialSkillFieldsHtml,
      );
      assert.equal(
        renderNodes([
          approvalChoiceFields("provider", data.provider.currentSetting, {
            idPrefix: "current-provider",
            subjectName: data.provider.target.subjectName,
          }),
        ]),
        initialProviderFieldsHtml,
      );
    }
  }
});

test("skill offers two options while provider explains new-item downloads without preselecting never ask", () => {
  const { skill, provider } = makeScenarioData();

  const skillChoices = approvalChoices("skill");
  assert.deepEqual(
    skillChoices.map((choice) => choice.setting),
    ["one-time", "one-time-plus-updates"],
  );
  const skillQuestions = buildApprovalChoiceQuestions(skill.target);
  assert.deepEqual(
    [...new Set(skillQuestions.map((question) => question.choice.setting))],
    ["one-time", "one-time-plus-updates"],
  );
  assert.throws(
    () =>
      findApprovalChoiceQuestion(
        skill.target,
        "one-time-plus-updates",
        "new-sibling",
      ),
    TypeError,
  );
  const skillFieldset = approvalChoiceFields("skill", skill.currentSetting, {
    subjectName: skill.target.subjectName,
  });
  const skillRadios = collectElements(
    skillFieldset,
    (node) => node.tag === "input" && node.attrs.type === "radio",
  );
  assert.equal(skillRadios.length, 2);
  assert.deepEqual(
    skillRadios.map((radio) => radio.attrs.value),
    ["one-time", "one-time-plus-updates"],
  );
  const skillQuestionView = approvalChoiceQuestionCheckView(
    skill.target,
    skill.proposedSetting,
    "update",
  );
  const skillQuestionHtml = renderNodes(skillQuestionView.body);
  assert.match(skillQuestionHtml, /only two choices/i);
  assert.doesNotMatch(skillQuestionHtml, /Never ask/);

  const providerChoices = approvalChoices("provider");
  assert.deepEqual(
    providerChoices.map((choice) => choice.setting),
    ["one-time", "one-time-plus-updates", "never-ask"],
  );
  const providerNeverAsk = providerChoices.find(
    (choice) => choice.setting === "never-ask",
  );
  assert.ok(providerNeverAsk);
  assert.match(
    providerNeverAsk.sentence,
    /downloads and loads new items from this provider/i,
  );

  for (const current of [null, "one-time", "never-ask"]) {
    const providerFieldset = approvalChoiceFields("provider", current, {
      subjectName: provider.target.subjectName,
    });
    const providerRadios = collectElements(
      providerFieldset,
      (node) => node.tag === "input" && node.attrs.type === "radio",
    );
    assert.equal(providerRadios.length, 3);
    const neverAskRadio = providerRadios.find(
      (radio) => radio.attrs.value === "never-ask",
    );
    assert.ok(neverAskRadio);
    assert.equal(neverAskRadio.attrs.checked, undefined);
  }

  const providerQuestionView = approvalChoiceQuestionCheckView(
    provider.target,
    provider.proposedSetting,
    "new-sibling",
  );
  const providerQuestionRoot = {
    tag: "root",
    attrs: {},
    children: providerQuestionView.body,
  };
  const preselected = collectElements(
    providerQuestionRoot,
    (node) => node.attrs.checked === true || node.attrs.selected === true,
  );
  assert.deepEqual(preselected, []);
  const providerQuestionHtml = renderNodes(providerQuestionView.body);
  assert.match(
    providerQuestionHtml,
    /Only Never ask includes downloading and loading new items/i,
  );
  assert.match(
    providerQuestionHtml,
    /downloads and loads new items from this provider/i,
  );
});

test("question action reader validates independently of recap rendering", () => {
  const { skill, provider } = makeScenarioData();

  assert.deepEqual(
    readApprovalChoiceQuestionAction(
      {
        action: [APPROVAL_CHOICE_QUESTION_CHECK_ACTION],
        subject: [provider.target.subjectId],
        choice: ["never-ask"],
        question: ["new-sibling"],
        prediction: ["downloads-and-loads-without-asking"],
      },
      provider.target,
    ),
    {
      ok: true,
      kind: "reveal",
      subjectId: provider.target.subjectId,
      setting: "never-ask",
      questionId: "new-sibling",
      prediction: "downloads-and-loads-without-asking",
    },
  );

  assert.deepEqual(
    readApprovalChoiceQuestionAction(
      {
        action: [APPROVAL_CHOICE_QUESTION_RETURN_ACTION],
        subject: [skill.target.subjectId],
        choice: ["one-time-plus-updates"],
        question: ["update"],
      },
      skill.target,
    ),
    {
      ok: true,
      kind: "return",
      subjectId: skill.target.subjectId,
      setting: "one-time-plus-updates",
      questionId: "update",
    },
  );

  const rejectedInputs = [
    [
      {
        action: [APPROVAL_CHOICE_QUESTION_CHECK_ACTION],
        subject: [provider.target.subjectId],
        choice: ["never-ask"],
        question: ["new-sibling"],
        prediction: ["downloads-and-loads-without-asking"],
        setting: ["never-ask"],
      },
      provider.target,
    ],
    [
      {
        action: [APPROVAL_CHOICE_QUESTION_CHECK_ACTION],
        subject: [skill.target.subjectId],
        choice: ["never-ask"],
        question: ["update"],
        prediction: ["loads-without-asking"],
      },
      skill.target,
    ],
    [
      {
        action: [APPROVAL_CHOICE_QUESTION_CHECK_ACTION],
        subject: [skill.target.subjectId],
        choice: ["one-time-plus-updates"],
        question: ["new-sibling"],
        prediction: ["asks-first"],
      },
      skill.target,
    ],
    [
      {
        action: [APPROVAL_CHOICE_QUESTION_CHECK_ACTION],
        subject: [provider.target.subjectId],
        choice: ["never-ask"],
        question: ["new-sibling"],
        prediction: ["never-ask"],
      },
      provider.target,
    ],
    [
      {
        action: [APPROVAL_CHOICE_QUESTION_CHECK_ACTION],
        subject: [skill.target.subjectId],
        choice: ["one-time-plus-updates"],
        question: ["update"],
        prediction: ["asks-first"],
      },
      provider.target,
    ],
    [
      {
        action: ["set-approval-choice"],
        subject: [provider.target.subjectId],
        choice: ["never-ask"],
        question: ["update"],
      },
      provider.target,
    ],
  ];

  for (const [values, target] of rejectedInputs) {
    assert.equal(readApprovalChoiceQuestionAction(values, target).ok, false);
  }
});
