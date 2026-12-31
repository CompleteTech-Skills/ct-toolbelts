import test from "node:test";
import assert from "node:assert/strict";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { approvalChoices } from "../packages/picker/src/approval-choices.ts";
import { buildApprovalChoiceExamples } from "../packages/picker/src/approval-choice-examples.ts";
import {
  APPROVAL_CHOICE_QUESTION_CHECK_ACTION,
  APPROVAL_CHOICE_QUESTION_RETURN_ACTION,
  approvalChoiceQuestionCheckView,
  buildApprovalChoiceQuestions,
  compareApprovalChoicePrediction,
  findApprovalChoiceQuestion,
  readApprovalChoiceQuestionAction,
} from "../packages/picker/src/approval-choice-question-check.ts";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";

const allScopes = ["skill", "belt", "provider", "source", "organization"];
const broadScopes = ["belt", "provider", "source", "organization"];

function collectElements(node, predicate, out = []) {
  if (typeof node === "string") return out;
  if (predicate(node)) out.push(node);
  for (const child of node.children) collectElements(child, predicate, out);
  return out;
}

function targetFor(scope, overrides = {}) {
  return {
    scope,
    subjectId: `${scope}:example-target`,
    subjectName: `Example ${scope}`,
    approvedVersion: "1.0.0",
    nextVersion: "1.1.0",
    ...overrides,
  };
}

test("rejects invalid targets and unavailable scope combinations", () => {
  for (const bad of [null, undefined, [], "skill", targetFor("unknown")]) {
    assert.throws(() => buildApprovalChoiceQuestions(bad), TypeError);
  }

  const skillTarget = targetFor("skill");
  assert.throws(
    () => findApprovalChoiceQuestion(skillTarget, "never-ask", "same-version"),
    TypeError,
  );
  assert.throws(
    () => findApprovalChoiceQuestion(skillTarget, "one-time", "new-sibling"),
    TypeError,
  );
  assert.throws(
    () =>
      approvalChoiceQuestionCheckView(skillTarget, "never-ask", "same-version"),
    TypeError,
  );
  assert.throws(
    () =>
      approvalChoiceQuestionCheckView(skillTarget, "one-time", "new-sibling"),
    TypeError,
  );
});

test("single skill has only two choices, no third choice, no new-sibling question, and covers same-version, update, and failed-check", () => {
  const target = targetFor("skill", {
    subjectId: "skill:site-check",
    subjectName: "Site check",
  });
  const questions = buildApprovalChoiceQuestions(target);
  assert.ok(Object.isFrozen(questions));

  const distinctSettings = [...new Set(questions.map((q) => q.choice.setting))];
  assert.deepEqual(distinctSettings, ["one-time", "one-time-plus-updates"]);
  assert.equal(distinctSettings.includes("never-ask"), false);

  const distinctIds = [...new Set(questions.map((q) => q.id))];
  assert.deepEqual(distinctIds, ["same-version", "update", "failed-check"]);
  assert.equal(questions.length, 6);

  const expectedChoices = new Map(
    approvalChoices("skill").map((choice) => [choice.setting, choice]),
  );
  for (const question of questions) {
    assert.ok(Object.isFrozen(question));
    assert.deepEqual(
      question.choice,
      expectedChoices.get(question.choice.setting),
    );
    assert.equal(question.downloadIncluded, false);
  }

  const oneTimeSame = findApprovalChoiceQuestion(
    target,
    "one-time",
    "same-version",
  );
  assert.equal(oneTimeSame.expectedPrediction, "loads-without-asking");

  const oneTimeUpdate = findApprovalChoiceQuestion(
    target,
    "one-time",
    "update",
  );
  assert.equal(oneTimeUpdate.expectedPrediction, "asks-first");

  const updatesSame = findApprovalChoiceQuestion(
    target,
    "one-time-plus-updates",
    "same-version",
  );
  assert.equal(updatesSame.expectedPrediction, "loads-without-asking");

  const updatesUpdate = findApprovalChoiceQuestion(
    target,
    "one-time-plus-updates",
    "update",
  );
  assert.equal(updatesUpdate.expectedPrediction, "loads-with-warning");

  for (const setting of ["one-time", "one-time-plus-updates"]) {
    const failed = findApprovalChoiceQuestion(target, setting, "failed-check");
    assert.equal(failed.expectedPrediction, "pauses-for-review");
    assert.equal(failed.outcome, "paused");
    assert.equal(failed.requiresHumanApproval, true);
    assert.equal(failed.isFailedCheckException, true);
  }
});

test("every broad scope covers all three choices, unchanged item, update, new member download, and failed-check exception", () => {
  for (const scope of broadScopes) {
    const target = targetFor(scope, {
      siblingItemId: `${scope}:new-member`,
      siblingItemName: "new helper",
    });
    const examples = buildApprovalChoiceExamples(target);
    const questions = buildApprovalChoiceQuestions(target);

    assert.equal(questions.length, 12);
    assert.deepEqual(
      [...new Set(questions.map((q) => q.choice.setting))],
      ["one-time", "one-time-plus-updates", "never-ask"],
    );
    assert.deepEqual(
      [...new Set(questions.map((q) => q.id))],
      ["same-version", "update", "new-sibling", "failed-check"],
    );

    const bySetting = new Map(examples.rows.map((row) => [row.setting, row]));

    for (const setting of ["one-time", "one-time-plus-updates", "never-ask"]) {
      const row = bySetting.get(setting);
      const same = findApprovalChoiceQuestion(target, setting, "same-version");
      assert.equal(same.outcome, row.scenarios[0].outcome);
      assert.equal(same.explanation, row.scenarios[0].summary);
      assert.equal(same.expectedPrediction, "loads-without-asking");

      const update = findApprovalChoiceQuestion(target, setting, "update");
      assert.equal(update.outcome, row.scenarios[1].outcome);
      assert.equal(update.explanation, row.scenarios[1].summary);

      const newMember = findApprovalChoiceQuestion(
        target,
        setting,
        "new-sibling",
      );
      assert.equal(newMember.outcome, row.scenarios[2].outcome);
      assert.equal(newMember.explanation, row.scenarios[2].summary);
      assert.equal(newMember.downloadIncluded, setting === "never-ask");
      assert.equal(
        newMember.expectedPrediction,
        setting === "never-ask"
          ? "downloads-and-loads-without-asking"
          : "asks-first",
      );

      const failed = findApprovalChoiceQuestion(
        target,
        setting,
        "failed-check",
      );
      assert.equal(failed.outcome, examples.failedCheck.outcome);
      assert.equal(failed.explanation, examples.failedCheck.summary);
      assert.equal(failed.isFailedCheckException, true);
      assert.equal(failed.expectedPrediction, "pauses-for-review");
    }
  }
});

test("hides the explanation before reveal, keeps answers distinct from approval form values, and preselects nothing", () => {
  for (const scope of allScopes) {
    const target = targetFor(scope);
    const settings = approvalChoices(scope).map((choice) => choice.setting);
    for (const setting of settings) {
      const question = findApprovalChoiceQuestion(target, setting, "update");
      const view = approvalChoiceQuestionCheckView(target, setting, "update");
      assert.deepEqual(accessibilityProblems(view), []);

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

      const radios = collectElements(
        root,
        (node) => node.tag === "input" && node.attrs.type === "radio",
      );
      assert.ok(radios.length >= 2);
      for (const radio of radios) {
        assert.equal(radio.attrs.name, "prediction");
        assert.equal(radio.attrs.checked, undefined);
        assert.notEqual(radio.attrs.value, "one-time");
        assert.notEqual(radio.attrs.value, "one-time-plus-updates");
        assert.notEqual(radio.attrs.value, "never-ask");
      }

      const html = renderNodes(view.body);
      const escapedPrompt = question.prompt.replace(/"/g, "&quot;");
      assert.ok(html.includes(question.choice.label));
      assert.ok(html.includes(question.choice.sentence));
      assert.ok(html.includes(escapedPrompt));
      assert.ok(
        !html.includes(`Documented outcome: ${question.expectedLabel}`),
      );
      assert.doesNotMatch(html, /set-approval-choice/);
      assert.match(html, new RegExp(APPROVAL_CHOICE_QUESTION_CHECK_ACTION));
      assert.match(html, /collects no responses/i);
      assert.match(html, /grants no approval/i);
      assert.match(html, /no claim about actual user comprehension/i);

      if (scope === "skill") {
        assert.doesNotMatch(html, /Never ask/);
      }

      renderPage(view);
    }
  }
});

test("reveals explanation derived from approval-choice-examples, compares prediction, and offers return to the same choice text", () => {
  const target = targetFor("belt", {
    subjectName: "Deploy belt",
    siblingItemName: "new deploy helper",
  });
  const question = findApprovalChoiceQuestion(
    target,
    "never-ask",
    "new-sibling",
  );

  const matchResult = compareApprovalChoicePrediction(
    question,
    "downloads-and-loads-without-asking",
  );
  assert.equal(matchResult.matched, true);
  assert.equal(
    matchResult.expectedPrediction,
    "downloads-and-loads-without-asking",
  );

  const mismatchResult = compareApprovalChoicePrediction(
    question,
    "asks-first",
  );
  assert.equal(mismatchResult.matched, false);
  assert.equal(mismatchResult.prediction, "asks-first");

  const revealedMatch = approvalChoiceQuestionCheckView(
    target,
    "never-ask",
    "new-sibling",
    {
      revealed: true,
      prediction: "downloads-and-loads-without-asking",
    },
  );
  assert.deepEqual(accessibilityProblems(revealedMatch), []);
  const matchHtml = renderNodes(revealedMatch.body);
  assert.match(matchHtml, /Your prediction matches the documented outcome\./);
  assert.ok(matchHtml.includes(question.explanation));
  assert.ok(matchHtml.includes(question.choice.label));
  assert.ok(matchHtml.includes(question.choice.sentence));
  assert.match(matchHtml, new RegExp(APPROVAL_CHOICE_QUESTION_RETURN_ACTION));
  assert.match(matchHtml, /Return to choice text/);
  assert.doesNotMatch(matchHtml, /name="setting"|set-approval-choice|checked/);

  const revealedMismatch = approvalChoiceQuestionCheckView(
    target,
    "never-ask",
    "new-sibling",
    {
      revealed: true,
      prediction: "asks-first",
    },
  );
  assert.deepEqual(accessibilityProblems(revealedMismatch), []);
  const mismatchHtml = renderNodes(revealedMismatch.body);
  assert.match(
    mismatchHtml,
    /Your prediction differs from the documented outcome\./,
  );
  assert.ok(mismatchHtml.includes("Asks before downloading or loading"));
  assert.ok(mismatchHtml.includes(question.expectedLabel));

  // Return action brings the reader back to the exact same choice text and question without preselection.
  const returnAction = readApprovalChoiceQuestionAction(
    {
      action: [APPROVAL_CHOICE_QUESTION_RETURN_ACTION],
      subject: [target.subjectId],
      choice: ["never-ask"],
      question: ["new-sibling"],
    },
    target,
  );
  assert.deepEqual(returnAction, {
    ok: true,
    kind: "return",
    subjectId: target.subjectId,
    setting: "never-ask",
    questionId: "new-sibling",
  });
  const returnedView = approvalChoiceQuestionCheckView(
    target,
    returnAction.setting,
    returnAction.questionId,
  );
  const returnedHtml = renderNodes(returnedView.body);
  assert.ok(returnedHtml.includes(question.choice.label));
  assert.ok(returnedHtml.includes(question.choice.sentence));
  assert.doesNotMatch(returnedHtml, /checked|selected|Documented outcome:/);
});

test("failed-check exception pauses under every setting including Never ask", () => {
  const target = targetFor("organization", { subjectName: "Acme" });
  for (const setting of ["one-time", "one-time-plus-updates", "never-ask"]) {
    const view = approvalChoiceQuestionCheckView(
      target,
      setting,
      "failed-check",
      {
        revealed: true,
        prediction: "loads-without-asking",
      },
    );
    assert.deepEqual(accessibilityProblems(view), []);
    const html = renderNodes(view.body);
    assert.match(html, /Your prediction differs from the documented outcome\./);
    assert.match(html, /Separate from approval:/);
    assert.match(html, /failed security scan pauses the item/i);
  }
});

test("readApprovalChoiceQuestionAction accepts valid check and return forms and refuses approval-form collisions or invalid inputs", () => {
  const skillTarget = targetFor("skill");
  const validCheck = readApprovalChoiceQuestionAction(
    {
      action: [APPROVAL_CHOICE_QUESTION_CHECK_ACTION],
      subject: [skillTarget.subjectId],
      choice: ["one-time"],
      question: ["update"],
      prediction: ["asks-first"],
    },
    skillTarget,
  );
  assert.deepEqual(validCheck, {
    ok: true,
    kind: "reveal",
    subjectId: skillTarget.subjectId,
    setting: "one-time",
    questionId: "update",
    prediction: "asks-first",
  });

  const badInputs = [
    {},
    {
      action: ["set-approval-choice"],
      subject: [skillTarget.subjectId],
      setting: ["one-time"],
    },
    {
      action: [APPROVAL_CHOICE_QUESTION_CHECK_ACTION],
      subject: [skillTarget.subjectId],
      choice: ["one-time"],
      question: ["update"],
      prediction: ["asks-first"],
      setting: ["never-ask"],
    },
    {
      action: [APPROVAL_CHOICE_QUESTION_CHECK_ACTION],
      subject: [skillTarget.subjectId],
      choice: ["never-ask"],
      question: ["same-version"],
      prediction: ["loads-without-asking"],
    },
    {
      action: [APPROVAL_CHOICE_QUESTION_CHECK_ACTION],
      subject: [skillTarget.subjectId],
      choice: ["one-time"],
      question: ["new-sibling"],
      prediction: ["asks-first"],
    },
    {
      action: [APPROVAL_CHOICE_QUESTION_CHECK_ACTION],
      subject: [skillTarget.subjectId],
      choice: ["one-time"],
      question: ["update"],
      prediction: ["one-time"],
    },
    {
      action: [APPROVAL_CHOICE_QUESTION_CHECK_ACTION],
      subject: ["other:id"],
      choice: ["one-time"],
      question: ["update"],
      prediction: ["asks-first"],
    },
    {
      action: [APPROVAL_CHOICE_QUESTION_CHECK_ACTION],
      subject: [skillTarget.subjectId],
      choice: ["one-time", "one-time-plus-updates"],
      question: ["update"],
      prediction: ["asks-first"],
    },
    {
      action: [APPROVAL_CHOICE_QUESTION_CHECK_ACTION],
      subject: [skillTarget.subjectId],
      choice: ["one-time"],
      question: ["update"],
      prediction: [],
    },
  ];

  for (const input of badInputs) {
    assert.equal(
      readApprovalChoiceQuestionAction(input, skillTarget).ok,
      false,
    );
  }
});

test("escapes HTML and does not mutate target input", () => {
  const target = targetFor("provider", {
    subjectName: "Acme\u202e <script>alert(1)</script>",
    siblingItemName: "Helper\u200f <b>item</b>",
  });
  const snapshot = structuredClone(target);
  const view = approvalChoiceQuestionCheckView(
    target,
    "never-ask",
    "new-sibling",
    { revealed: true, prediction: "downloads-and-loads-without-asking" },
  );
  const html = renderNodes(view.body);

  assert.deepEqual(target, snapshot);
  assert.doesNotMatch(html, /<script>/);
  assert.doesNotMatch(html, /\u202e/);
  assert.doesNotMatch(html, /\u200f/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
});
