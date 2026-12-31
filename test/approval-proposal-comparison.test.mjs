import test from "node:test";
import assert from "node:assert/strict";
import { approvalChoices } from "../packages/picker/src/approval-choices.ts";
import {
  APPROVAL_SCOPE_CANCEL_ACTION,
  APPROVAL_SCOPE_SUBMIT_ACTION,
  submitApprovalScopeForm,
} from "../packages/picker/src/approval-scope-form.ts";
import { approvalProposalComparison } from "../packages/picker/src/approval-proposal-comparison.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const allScopes = ["skill", "belt", "provider", "source", "organization"];

function targetFor(scope, current = null) {
  return {
    reviewId: `review-${scope}`,
    scope,
    subjectId: `${scope}:example`,
    subjectName: `Example ${scope}`,
    current,
  };
}

function submissionFor(target, setting) {
  return submitApprovalScopeForm(
    {
      action: [APPROVAL_SCOPE_SUBMIT_ACTION],
      reviewId: [target.reviewId],
      scope: [target.scope],
      subjectId: [target.subjectId],
      setting: [setting],
    },
    target,
  );
}

test("compares every offered choice with its previous state and consequences", () => {
  for (const scope of allScopes) {
    for (const previous of [null, "one-time", "one-time-plus-updates"]) {
      for (const choice of approvalChoices(scope)) {
        const target = targetFor(scope, previous);
        const submission = submissionFor(target, choice.setting);
        assert.equal(submission.status, "proposed");

        const view = approvalProposalComparison(submission);
        const rendered = renderNodes(view.body);
        assert.match(rendered, new RegExp(`Example ${scope}`));
        assert.match(rendered, new RegExp(choice.label));
        assert.ok(rendered.includes(choice.sentence));
        assert.match(rendered, /No permissions were changed\./);
        assert.match(rendered, /Next version/i);
        assert.match(rendered, /New addition/i);

        if (previous === null) {
          assert.match(rendered, /No previous choice/);
          assert.match(rendered, /sets the first choice/i);
        } else if (previous === choice.setting) {
          assert.match(rendered, /keeps your current choice/i);
          assert.doesNotMatch(rendered, /changes your current choice/i);
        } else {
          assert.match(rendered, /changes your current choice/i);
        }
      }
    }
  }
});

test("cleans the displayed subject without changing the proposal identity", () => {
  const target = {
    ...targetFor("skill"),
    subjectName: "Good\u202ename\u0007",
    subjectId: "skill:x\u202ey\u0007",
  };
  const submission = submissionFor(target, "one-time");
  assert.equal(submission.status, "proposed");

  const view = approvalProposalComparison(submission);
  const rendered = renderNodes(view.body);
  assert.doesNotMatch(rendered, /[\u202e\u0007]/u);
  assert.match(rendered, /<h2>Proposed approval for skill: Goodname<\/h2>/);
  assert.match(rendered, /<p>Subject ID: skill:xy<\/p>/);
  assert.doesNotMatch(view.announcement, /[\u202e\u0007]/u);
  assert.equal(submission.proposal.subjectName, target.subjectName);
  assert.equal(submission.proposal.subjectId, target.subjectId);
});

test("shows previous Never ask and its change to another preference", () => {
  for (const scope of allScopes) {
    const view = approvalProposalComparison(
      submissionFor(targetFor(scope, "never-ask"), "one-time-plus-updates"),
    );
    const rendered = renderNodes(view.body);
    assert.match(rendered, /Previous choice: Never ask/);
    assert.match(rendered, /changes your current choice/i);
    if (scope === "skill") {
      assert.match(rendered, /a single skill has no new additions/i);
    } else {
      assert.match(rendered, /asks before anything new/i);
    }
    assert.match(rendered, /No permissions were changed\./);
  }
});

test("does not present cancelled, stale, or invalid results as proposals", () => {
  const target = targetFor("belt");
  const cancelled = submitApprovalScopeForm(
    {
      action: [APPROVAL_SCOPE_CANCEL_ACTION],
      reviewId: [target.reviewId],
      scope: [target.scope],
      subjectId: [target.subjectId],
    },
    target,
  );
  const stale = submitApprovalScopeForm(
    {
      action: [APPROVAL_SCOPE_SUBMIT_ACTION],
      reviewId: ["old-review"],
      scope: [target.scope],
      subjectId: [target.subjectId],
      setting: ["never-ask"],
    },
    target,
  );
  const invalid = submitApprovalScopeForm(
    {
      action: [APPROVAL_SCOPE_SUBMIT_ACTION],
      reviewId: [target.reviewId],
      scope: [target.scope],
      subjectId: [target.subjectId],
      setting: ["not-a-choice"],
    },
    target,
  );

  assert.equal(cancelled.status, "cancelled");
  assert.equal(stale.status, "stale");
  assert.equal(invalid.status, "invalid");
  assert.equal(approvalProposalComparison(cancelled), null);
  assert.equal(approvalProposalComparison(stale), null);
  assert.equal(approvalProposalComparison(invalid), null);
});
