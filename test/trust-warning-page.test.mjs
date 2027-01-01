import test from "node:test";
import assert from "node:assert/strict";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  TRUST_SCOPE_REVIEW_ACTION,
  trustWarningPage,
  renderTrustWarningPage,
  submitTrustWarningPage,
} from "../packages/picker/src/trust-warning-page.ts";
import { TRUST_CHOICE_BACK_ACTION } from "../packages/picker/src/trust-choice-handoff.ts";
import {
  APPROVAL_SCOPE_CANCEL_ACTION,
  APPROVAL_SCOPE_SUBMIT_ACTION,
} from "../packages/picker/src/approval-scope-form.ts";

function nodes(view) {
  const result = [];
  function visit(items) {
    for (const item of items) {
      if (typeof item === "string") continue;
      result.push(item);
      visit(item.children);
    }
  }
  visit(view.body);
  return result;
}

function target(overrides = {}) {
  return {
    reviewId: "trust-walk-1",
    skillId: "github.com/acme/tools:skills/lint/SKILL.md",
    skillName: "Lint helper",
    repo: "github.com/acme/tools",
    path: "skills/lint",
    provider: { status: "verified", id: "acme", name: "Acme" },
    sources: ["skills.sh", "skillsmp"],
    ...overrides,
  };
}

function sourceSubmission(source) {
  return {
    action: [TRUST_SCOPE_REVIEW_ACTION],
    reviewId: ["trust-walk-1"],
    scope: ["source"],
    source: [source],
  };
}

test("walks a merged listing through source choices with the strong warning on each", () => {
  const state = trustWarningPage(target());
  const view = renderTrustWarningPage(state);
  const page = renderPage(view);
  assert.match(page, /Lint helper/);
  assert.match(page, /Verified provider identity: acme/);
  assert.match(page, /Trust this listing source: skills\.sh/);
  assert.match(page, /Trust this listing source: skillsmp/);
  assert.equal((page.match(/Anyone can be listed on/g) ?? []).length, 2);
  assert.deepEqual(accessibilityProblems(view), []);

  const selected = submitTrustWarningPage(state, sourceSubmission("skillsmp"));
  assert.equal(selected.status, "awaiting-approval");
  assert.match(renderPage(selected.view), /Anyone can be listed on skillsmp\./);
  assert.match(renderPage(selected.view), /does not change permissions/);
  assert.match(
    renderPage(selected.view),
    /failed security scan still pauses the item/,
  );
  assert.equal(selected.proposal, null);
});

test("unreadable submissions remain invalid", () => {
  const state = trustWarningPage(target());

  for (const values of [null, undefined]) {
    const result = submitTrustWarningPage(state, values);
    assert.equal(result.status, "invalid");
  }
});

test("missing publisher evidence leaves provider unavailable while skill scope remains selectable", () => {
  const state = trustWarningPage(target({ provider: { status: "unknown" } }));
  const page = renderPage(renderTrustWarningPage(state));
  assert.match(page, /Provider attribution is missing/);
  assert.match(page, /name="scope" value="provider" disabled/);
  assert.match(page, /Anyone can be listed on skills\.sh\./);

  const result = submitTrustWarningPage(state, {
    action: [TRUST_SCOPE_REVIEW_ACTION],
    reviewId: ["trust-walk-1"],
    scope: ["skill"],
  });
  assert.equal(result.status, "awaiting-approval");
  assert.match(
    renderPage(result.view),
    /Choose approval for skill: Lint helper/,
  );
  assert.equal(result.state.handoff.selection.scope, "skill");
});

test("changed provider refreshes the page and discards the old selection", () => {
  const state = trustWarningPage(target());
  const result = submitTrustWarningPage(
    state,
    {
      action: [TRUST_SCOPE_REVIEW_ACTION],
      reviewId: ["trust-walk-1"],
      scope: ["provider"],
    },
    target({ provider: { status: "verified", id: "new", name: "New Co" } }),
  );
  assert.equal(result.status, "refreshed");
  assert.equal(result.state.handoff.stage, "review");
  assert.match(renderPage(result.view), /Trust verified provider New Co/);
  assert.equal(result.state.handoff.selection, undefined);
});

test("a disappeared selected source refreshes choices and drops the obsolete draft", () => {
  const state = trustWarningPage(target());
  const result = submitTrustWarningPage(
    state,
    sourceSubmission("skillsmp"),
    target({ sources: ["skills.sh"] }),
  );
  assert.equal(result.status, "refreshed");
  assert.equal(result.state.handoff.stage, "review");
  const page = renderPage(result.view);
  assert.match(page, /Trust this listing source: skills\.sh/);
  assert.doesNotMatch(page, /Trust this listing source: skillsmp/);
  assert.match(page, /Anyone can be listed on skills\.sh\./);
  assert.equal(result.proposal, null);
});

test("the approval back action returns to scope review where skill can be chosen", () => {
  const state = trustWarningPage(target());
  const approval = submitTrustWarningPage(state, sourceSubmission("skills.sh"));
  const returned = submitTrustWarningPage(approval.state, {
    action: [TRUST_CHOICE_BACK_ACTION],
    reviewId: ["trust-walk-1"],
    scope: ["source"],
    subjectId: ["skills.sh"],
  });
  assert.equal(returned.status, "review");
  const skill = submitTrustWarningPage(returned.state, {
    action: [TRUST_SCOPE_REVIEW_ACTION],
    reviewId: ["trust-walk-1"],
    scope: ["skill"],
  });
  assert.equal(skill.status, "awaiting-approval");
  assert.equal(skill.state.handoff.selection.scope, "skill");
});

test("approval submissions with listings stay in the approval handoff", () => {
  for (const scope of ["skill", "provider"]) {
    const state = trustWarningPage(target());
    const approval = submitTrustWarningPage(state, {
      action: [TRUST_SCOPE_REVIEW_ACTION],
      reviewId: ["trust-walk-1"],
      scope: [scope],
    });
    assert.equal(approval.status, "awaiting-approval");

    const proposed = submitTrustWarningPage(
      approval.state,
      {
        action: [APPROVAL_SCOPE_SUBMIT_ACTION],
        reviewId: ["trust-walk-1"],
        scope: [scope],
        subjectId: [approval.state.handoff.selection.subjectId],
        setting: ["one-time"],
      },
      approval.state.target,
      [],
    );
    assert.equal(proposed.status, "proposed");

    const cancelled = submitTrustWarningPage(
      approval.state,
      {
        action: [APPROVAL_SCOPE_CANCEL_ACTION],
        reviewId: ["trust-walk-1"],
        scope: [scope],
        subjectId: [approval.state.handoff.selection.subjectId],
      },
      approval.state.target,
      [],
    );
    assert.equal(cancelled.status, "cancelled");

    const returned = submitTrustWarningPage(
      approval.state,
      {
        action: [TRUST_CHOICE_BACK_ACTION],
        reviewId: ["trust-walk-1"],
        scope: [scope],
        subjectId: [approval.state.handoff.selection.subjectId],
      },
      approval.state.target,
      [],
    );
    assert.equal(returned.status, "review");
    assert.equal(returned.state.handoff.stage, "review");
  }
});
