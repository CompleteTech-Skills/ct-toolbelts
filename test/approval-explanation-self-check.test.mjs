import test from "node:test";
import assert from "node:assert/strict";
import {
  approvalExplanationSelfCheckView,
  readApprovalExplanationSelfCheckAction,
  APPROVAL_EXPLANATION_SELF_CHECK_CANCEL,
  APPROVAL_EXPLANATION_SELF_CHECK_RETRY,
  APPROVAL_EXPLANATION_SELF_CHECK_START,
  APPROVAL_EXPLANATION_SELF_CHECK_SWITCH,
} from "../packages/picker/src/approval-explanation-self-check.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const targets = [
  {
    scope: "belt",
    subjectId: "belt:build",
    subjectName: "Build belt",
    siblingItemName: "new compiler",
  },
  { scope: "skill", subjectId: "skill:lint", subjectName: "Lint skill" },
];

function values(action, fields = {}) {
  return Object.fromEntries(
    Object.entries({ action, ...fields }).map(([key, value]) => [key, [value]]),
  );
}

test("connects each applicable scenario choice to a read-only question without selecting Never ask", () => {
  const beltHtml = renderNodes(
    approvalExplanationSelfCheckView(targets, "belt:build", "new-sibling").body,
  );
  assert.match(beltHtml, /Check One time/);
  assert.match(beltHtml, /Check One time plus updates/);
  assert.match(beltHtml, /Check Never ask/);
  assert.match(beltHtml, /start-approval-self-check/);
  assert.match(beltHtml, /includes downloading and loading new items/);
  assert.doesNotMatch(beltHtml, /checked|name="setting"/);

  const started = readApprovalExplanationSelfCheckAction(
    values(APPROVAL_EXPLANATION_SELF_CHECK_START, {
      subject: "belt:build",
      scenario: "new-sibling",
      choice: "never-ask",
    }),
    targets,
  );
  assert.equal(started.ok, true);
  assert.equal(started.kind, "question");
  if (!started.ok || started.kind !== "question") return;
  const questionHtml = renderNodes(
    approvalExplanationSelfCheckView(
      targets,
      "belt:build",
      "new-sibling",
      started.state,
    ).body,
  );
  assert.match(questionHtml, /needs to be downloaded before loading/);
  assert.match(
    questionHtml,
    /Downloads and loads the new item without asking again/,
  );
  assert.match(questionHtml, /grants no approval/);
});

test("shows mismatch explanation, supports retry and return, and changing belt to skill revalidates scope", () => {
  const started = readApprovalExplanationSelfCheckAction(
    values(APPROVAL_EXPLANATION_SELF_CHECK_START, {
      subject: "belt:build",
      scenario: "new-sibling",
      choice: "never-ask",
    }),
    targets,
  );
  assert.equal(started.ok, true);
  if (!started.ok || started.kind !== "question") return;

  const answer = readApprovalExplanationSelfCheckAction(
    values("check-approval-choice-question", {
      subject: "belt:build",
      choice: "never-ask",
      question: "new-sibling",
      prediction: "asks-first",
    }),
    targets,
  );
  assert.equal(answer.ok, true);
  if (!answer.ok || answer.kind !== "question") return;
  const mismatch = renderNodes(
    approvalExplanationSelfCheckView(
      targets,
      "belt:build",
      "new-sibling",
      answer.state,
    ).body,
  );
  assert.match(mismatch, /prediction differs from the documented outcome/i);
  assert.match(
    mismatch,
    /Your prediction: Asks before downloading or loading the new item/,
  );
  assert.match(mismatch, /Try again/);

  const retry = readApprovalExplanationSelfCheckAction(
    values(APPROVAL_EXPLANATION_SELF_CHECK_RETRY, {
      subject: "belt:build",
      scenario: "new-sibling",
      choice: "never-ask",
      question: "new-sibling",
    }),
    targets,
  );
  assert.equal(retry.ok, true);
  if (!retry.ok || retry.kind !== "question") return;
  assert.equal(retry.state.prediction, undefined);

  const switched = readApprovalExplanationSelfCheckAction(
    values(APPROVAL_EXPLANATION_SELF_CHECK_SWITCH, {
      subject: "skill:lint",
      scenario: "new-sibling",
      choice: "never-ask",
      question: "new-sibling",
    }),
    targets,
  );
  assert.equal(switched.ok, true);
  if (!switched.ok || switched.kind !== "question") return;
  assert.equal(switched.state.setting, "one-time");
  assert.equal(switched.state.scenario, "same-version");
  assert.equal(switched.state.questionId, "same-version");
  const skillHtml = renderNodes(
    approvalExplanationSelfCheckView(
      targets,
      "skill:lint",
      "same-version",
      switched.state,
    ).body,
  );
  assert.doesNotMatch(skillHtml, /Never ask|new item/);

  const cancelled = readApprovalExplanationSelfCheckAction(
    values(APPROVAL_EXPLANATION_SELF_CHECK_CANCEL, {
      subject: "skill:lint",
      scenario: "same-version",
    }),
    targets,
  );
  assert.deepEqual(cancelled, {
    ok: true,
    kind: "reading",
    subjectId: "skill:lint",
    scenario: "same-version",
  });
});

test("question controls cannot submit approval settings or turn predictions into permissions", () => {
  const result = readApprovalExplanationSelfCheckAction(
    values("check-approval-choice-question", {
      subject: "belt:build",
      scenario: "update",
      choice: "one-time",
      question: "update",
      prediction: "loads-without-asking",
      setting: "never-ask",
    }),
    targets,
  );
  assert.equal(result.ok, false);

  const standalone = readApprovalExplanationSelfCheckAction(
    values("check-approval-choice-question", {
      subject: "belt:build",
      scenario: "update",
      choice: "one-time",
      question: "update",
      prediction: "loads-without-asking",
    }),
    targets,
  );
  assert.equal(standalone.ok, true);
  if (standalone.ok && standalone.kind === "question") {
    assert.equal(standalone.state.setting, "one-time");
    assert.equal(standalone.state.prediction, "loads-without-asking");
    assert.doesNotMatch(
      renderNodes(
        approvalExplanationSelfCheckView(
          targets,
          "belt:build",
          "update",
          standalone.state,
        ).body,
      ),
      /name="setting"|checked/,
    );
  }
});
