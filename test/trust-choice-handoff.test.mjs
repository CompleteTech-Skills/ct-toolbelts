import test from "node:test";
import assert from "node:assert/strict";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { approvalChoices } from "../packages/picker/src/approval-choices.ts";
import {
  APPROVAL_SCOPE_CANCEL_ACTION,
  APPROVAL_SCOPE_SUBMIT_ACTION,
} from "../packages/picker/src/approval-scope-form.ts";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";
import { TRUST_SCOPE_REVIEW_ACTION } from "../packages/picker/src/trust-scope-review.ts";
import {
  TRUST_CHOICE_BACK_ACTION,
  TRUST_CHOICE_CANCEL_REVIEW_ACTION,
  createTrustChoiceHandoff,
  handoffTrustSelectionToApproval,
  renderTrustChoiceHandoffView,
  submitTrustChoiceHandoff,
} from "../packages/picker/src/trust-choice-handoff.ts";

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
    (n) => n.tag === "input" && n.attrs.type === "hidden",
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
    (n) => n.tag === "form",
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
    (n) => n.tag === "input" && n.attrs.type === "radio",
  );
}

function checkedRadios(view) {
  return radioInputs(view).filter((r) => r.attrs.checked === true);
}

const verifiedTarget = {
  reviewId: "review-handoff-1",
  skillId: "github.com/acme/tools:skills/lint/SKILL.md",
  skillName: "Lint helper",
  repo: "github.com/acme/tools",
  path: "skills/lint",
  provider: { status: "verified", id: "acme", name: "Acme" },
  sources: ["skills.sh", "skills.sh\u200e"],
};

test("verified provider handoff displays exact subject, all three choices, never-ask download explanation, and never preselects never-ask", () => {
  const start = createTrustChoiceHandoff(verifiedTarget);
  assert.equal(start.stage, "review");

  const startView = renderTrustChoiceHandoffView(start);
  assert.deepEqual(accessibilityProblems(startView), []);
  const startHtml = renderPage(startView);
  assert.match(startHtml, /review-handoff-1/);

  const reviewForm = formsByAction(startView).get(TRUST_SCOPE_REVIEW_ACTION);
  assert.ok(reviewForm);
  assert.deepEqual(reviewForm.hidden.reviewId, ["review-handoff-1"]);

  const selected = submitTrustChoiceHandoff(start, {
    ...reviewForm.hidden,
    scope: ["provider"],
  });
  assert.equal(selected.status, "awaiting-approval");
  assert.equal(selected.proposal, null);
  assert.equal(selected.state.stage, "approval");
  assert.equal(selected.state.target.reviewId, "review-handoff-1");
  assert.deepEqual(selected.state.approvalTarget, {
    reviewId: "review-handoff-1",
    scope: "provider",
    subjectId: "acme",
    subjectName: "Acme",
    current: null,
  });

  const view = selected.view;
  assert.deepEqual(accessibilityProblems(view), []);
  const page = renderPage(view);
  assert.match(page, /review-handoff-1/);
  assert.match(page, /Choose approval for provider: Acme/);
  assert.match(page, /Target ID: acme/);
  assert.match(page, /Confirm that you trust provider Acme\./);
  assert.match(page, /downloads and loads new items from this provider/i);
  assert.match(page, /proposed preference only/i);

  for (const choice of approvalChoices("provider")) {
    assert.ok(page.includes(choice.label));
    assert.ok(page.includes(choice.sentence));
  }

  const settingRadios = radioInputs(view).filter(
    (r) => r.attrs.name === "setting",
  );
  assert.deepEqual(
    settingRadios.map((r) => r.attrs.value),
    ["one-time", "one-time-plus-updates", "never-ask"],
  );
  assert.deepEqual(
    checkedRadios(view).map((r) => r.attrs.value),
    ["one-time"],
  );

  const forms = formsByAction(view);
  assert.ok(forms.has(APPROVAL_SCOPE_SUBMIT_ACTION));
  assert.ok(forms.has(APPROVAL_SCOPE_CANCEL_ACTION));
  assert.ok(forms.has(TRUST_CHOICE_BACK_ACTION));
  assert.ok(forms.has(TRUST_CHOICE_CANCEL_REVIEW_ACTION));

  const submitHidden = forms.get(APPROVAL_SCOPE_SUBMIT_ACTION).hidden;
  const proposed = submitTrustChoiceHandoff(selected.state, {
    ...submitHidden,
    setting: ["never-ask"],
  });
  assert.equal(proposed.status, "proposed");
  assert.deepEqual(proposed.proposal, {
    reviewId: "review-handoff-1",
    scope: "provider",
    subjectId: "acme",
    subjectName: "Acme",
    previous: null,
    setting: "never-ask",
  });
  assert.ok(Object.isFrozen(proposed.proposal));
  assert.equal(proposed.state.stage, "proposed");
  assert.equal(proposed.state.target.reviewId, "review-handoff-1");

  const proposedPage = renderPage(proposed.view);
  assert.deepEqual(accessibilityProblems(proposed.view), []);
  assert.match(proposedPage, /review-handoff-1/);
  assert.match(proposedPage, /Acme/);
  assert.match(
    proposedPage,
    /downloads and loads new items from this provider/i,
  );
  assert.match(proposedPage, /no preferences were saved/i);
});

test("reopening a verified provider with previous never-ask leaves no radio preselected", () => {
  const start = createTrustChoiceHandoff(verifiedTarget);
  const reviewHidden = formsByAction(renderTrustChoiceHandoffView(start)).get(
    TRUST_SCOPE_REVIEW_ACTION,
  ).hidden;

  const selected = submitTrustChoiceHandoff(
    start,
    { ...reviewHidden, scope: ["provider"] },
    {
      currentSetting: (selection) =>
        selection.scope === "provider" && selection.subjectId === "acme"
          ? "never-ask"
          : null,
    },
  );
  assert.equal(selected.status, "awaiting-approval");
  assert.equal(selected.state.approvalTarget.current, "never-ask");
  assert.deepEqual(checkedRadios(selected.view), []);
  assert.match(renderNodes(selected.view.body), /Current choice: Never ask/);
  assert.match(
    renderNodes(selected.view.body),
    /downloads and loads new items from this provider/i,
  );
  assert.deepEqual(accessibilityProblems(selected.view), []);
});

test("two sources with similar display names stay strictly distinct and never carry over choices", () => {
  const similarSourcesTarget = {
    reviewId: "review-sources-2",
    skillId: "github.com/acme/tools:skills/lint/SKILL.md",
    skillName: "Lint helper",
    repo: "github.com/acme/tools",
    path: "skills/lint",
    provider: { status: "verified", id: "acme", name: "Acme" },
    sources: ["skills.sh", "skills.sh\u200e"],
  };

  const currentByExactKey = new Map([["source:skills.sh", "never-ask"]]);
  const options = {
    currentSetting: (selection) =>
      currentByExactKey.get(`${selection.scope}:${selection.subjectId}`) ??
      null,
  };

  const start = createTrustChoiceHandoff(similarSourcesTarget);
  const reviewHidden = formsByAction(renderTrustChoiceHandoffView(start)).get(
    TRUST_SCOPE_REVIEW_ACTION,
  ).hidden;

  const first = submitTrustChoiceHandoff(
    start,
    { ...reviewHidden, scope: ["source"], source: ["skills.sh"] },
    options,
  );
  assert.equal(first.status, "awaiting-approval");
  assert.equal(first.state.approvalTarget.subjectId, "skills.sh");
  assert.equal(first.state.approvalTarget.current, "never-ask");
  assert.deepEqual(checkedRadios(first.view), []);
  assert.match(
    renderNodes(first.view.body),
    /Anyone can be listed on skills\.sh\./,
  );
  assert.match(
    renderNodes(first.view.body),
    /downloads and loads new items from this source/i,
  );

  // Navigate back to trust scope review keeping reviewId.
  const firstBackHidden = formsByAction(first.view).get(
    TRUST_CHOICE_BACK_ACTION,
  ).hidden;
  assert.deepEqual(firstBackHidden.reviewId, ["review-sources-2"]);
  const backToReview = submitTrustChoiceHandoff(first.state, firstBackHidden);
  assert.equal(backToReview.status, "review");
  assert.equal(backToReview.state.stage, "review");
  assert.equal(backToReview.state.target.reviewId, "review-sources-2");

  // Select the second source whose cleaned display name matches the first.
  const second = submitTrustChoiceHandoff(
    backToReview.state,
    { ...reviewHidden, scope: ["source"], source: ["skills.sh\u200e"] },
    options,
  );
  assert.equal(second.status, "awaiting-approval");
  assert.equal(second.state.approvalTarget.subjectId, "skills.sh\u200e");
  assert.equal(second.state.approvalTarget.current, null);
  assert.doesNotMatch(
    renderNodes(second.view.body),
    /Current choice: Never ask/,
  );
  assert.deepEqual(
    checkedRadios(second.view).map((r) => r.attrs.value),
    ["one-time"],
  );
  assert.doesNotMatch(
    renderNodes(second.view.body).replace(/<input[^>]*>/g, ""),
    /\u200e/,
  );
  assert.deepEqual(
    formsByAction(second.view).get(APPROVAL_SCOPE_SUBMIT_ACTION).hidden
      .subjectId,
    ["skills.sh\u200e"],
  );

  // Stale submission from the first source must be rejected on the second source.
  const firstSubmitHidden = formsByAction(first.view).get(
    APPROVAL_SCOPE_SUBMIT_ACTION,
  ).hidden;
  const stale = submitTrustChoiceHandoff(second.state, {
    ...firstSubmitHidden,
    setting: ["never-ask"],
  });
  assert.equal(stale.status, "stale");
  assert.equal(stale.proposal, null);
  assert.equal(stale.state.approvalTarget.subjectId, "skills.sh\u200e");
  assert.deepEqual(accessibilityProblems(stale.view), []);
});

test("returning from a broader choice to the skill form shows only two choices and rejects never-ask", () => {
  const start = createTrustChoiceHandoff(verifiedTarget);
  const reviewHidden = formsByAction(renderTrustChoiceHandoffView(start)).get(
    TRUST_SCOPE_REVIEW_ACTION,
  ).hidden;

  // First propose never-ask on the provider.
  const onProvider = submitTrustChoiceHandoff(start, {
    ...reviewHidden,
    scope: ["provider"],
  });
  const providerSubmit = formsByAction(onProvider.view).get(
    APPROVAL_SCOPE_SUBMIT_ACTION,
  ).hidden;
  const proposedProvider = submitTrustChoiceHandoff(onProvider.state, {
    ...providerSubmit,
    setting: ["never-ask"],
  });
  assert.equal(proposedProvider.status, "proposed");
  assert.equal(proposedProvider.proposal.setting, "never-ask");

  // Go back from proposed provider to trust scope review.
  const backHidden = formsByAction(proposedProvider.view).get(
    TRUST_CHOICE_BACK_ACTION,
  ).hidden;
  assert.deepEqual(backHidden.reviewId, ["review-handoff-1"]);
  const returned = submitTrustChoiceHandoff(proposedProvider.state, backHidden);
  assert.equal(returned.status, "review");
  assert.equal(returned.proposal, null);
  assert.equal(returned.state.target.reviewId, "review-handoff-1");

  // Switch to the single skill; the broader choice must not carry over.
  const onSkill = submitTrustChoiceHandoff(
    returned.state,
    { ...reviewHidden, scope: ["skill"] },
    {
      currentSetting: (selection) =>
        selection.scope === "provider" ? "never-ask" : null,
    },
  );
  assert.equal(onSkill.status, "awaiting-approval");
  assert.equal(onSkill.state.approvalTarget.scope, "skill");
  assert.equal(onSkill.state.approvalTarget.subjectId, verifiedTarget.skillId);
  assert.equal(onSkill.state.approvalTarget.current, null);

  const skillRadios = radioInputs(onSkill.view).filter(
    (r) => r.attrs.name === "setting",
  );
  assert.deepEqual(
    skillRadios.map((r) => r.attrs.value),
    ["one-time", "one-time-plus-updates"],
  );
  const skillHtml = renderNodes(onSkill.view.body);
  assert.doesNotMatch(skillHtml, /value="never-ask"/);
  assert.match(skillHtml, /review-handoff-1/);
  assert.match(skillHtml, /Tool Belts asks again when this skill changes\./);
  assert.match(
    skillHtml,
    /Updates to this skill load with a warning, without asking again\./,
  );
  assert.deepEqual(accessibilityProblems(onSkill.view), []);

  // Attempting to force never-ask onto the skill form fails without side effects.
  const skillSubmit = formsByAction(onSkill.view).get(
    APPROVAL_SCOPE_SUBMIT_ACTION,
  ).hidden;
  const refused = submitTrustChoiceHandoff(onSkill.state, {
    ...skillSubmit,
    setting: ["never-ask"],
  });
  assert.equal(refused.status, "invalid");
  assert.equal(refused.proposal, null);
  assert.equal(refused.state.stage, "approval");
  assert.match(refused.message, /never ask/i);

  // Valid two-choice skill proposal succeeds.
  const skillProposed = submitTrustChoiceHandoff(onSkill.state, {
    ...skillSubmit,
    setting: ["one-time-plus-updates"],
  });
  assert.equal(skillProposed.status, "proposed");
  assert.deepEqual(skillProposed.proposal, {
    reviewId: "review-handoff-1",
    scope: "skill",
    subjectId: verifiedTarget.skillId,
    subjectName: verifiedTarget.skillName,
    previous: null,
    setting: "one-time-plus-updates",
  });
});

test("cancelling the review or approval choice carries reviewId and blocks later submissions", () => {
  const start = createTrustChoiceHandoff(verifiedTarget);
  const startForms = formsByAction(renderTrustChoiceHandoffView(start));
  const reviewHidden = startForms.get(TRUST_SCOPE_REVIEW_ACTION).hidden;
  const cancelReviewHidden = startForms.get(
    TRUST_CHOICE_CANCEL_REVIEW_ACTION,
  ).hidden;

  // Cancel directly from review stage.
  const cancelledFromReview = submitTrustChoiceHandoff(
    start,
    cancelReviewHidden,
  );
  assert.equal(cancelledFromReview.status, "cancelled");
  assert.equal(cancelledFromReview.proposal, null);
  assert.equal(cancelledFromReview.state.stage, "cancelled");
  assert.equal(cancelledFromReview.state.reason, "review-cancelled");
  assert.equal(cancelledFromReview.state.target.reviewId, "review-handoff-1");
  assert.equal(cancelledFromReview.state.lastSelection, null);
  assert.match(renderPage(cancelledFromReview.view), /review-handoff-1/);
  assert.deepEqual(accessibilityProblems(cancelledFromReview.view), []);

  // Reusing the review form after cancellation is rejected as stale.
  const afterCancel = submitTrustChoiceHandoff(cancelledFromReview.state, {
    ...reviewHidden,
    scope: ["provider"],
  });
  assert.equal(afterCancel.status, "stale");
  assert.equal(afterCancel.proposal, null);
  assert.equal(afterCancel.state.stage, "cancelled");

  // Cancel from the approval form carries reviewId and lastSelection.
  const onSource = submitTrustChoiceHandoff(start, {
    ...reviewHidden,
    scope: ["source"],
    source: ["skills.sh"],
  });
  const sourceForms = formsByAction(onSource.view);
  const sourceSubmitHidden = sourceForms.get(
    APPROVAL_SCOPE_SUBMIT_ACTION,
  ).hidden;
  const sourceCancelHidden = sourceForms.get(
    APPROVAL_SCOPE_CANCEL_ACTION,
  ).hidden;
  assert.deepEqual(sourceCancelHidden.reviewId, ["review-handoff-1"]);

  const cancelledChoice = submitTrustChoiceHandoff(
    onSource.state,
    sourceCancelHidden,
  );
  assert.equal(cancelledChoice.status, "cancelled");
  assert.equal(cancelledChoice.proposal, null);
  assert.equal(cancelledChoice.state.stage, "cancelled");
  assert.equal(cancelledChoice.state.reason, "choice-cancelled");
  assert.equal(cancelledChoice.state.target.reviewId, "review-handoff-1");
  assert.equal(cancelledChoice.state.lastSelection.subjectId, "skills.sh");
  assert.match(renderPage(cancelledChoice.view), /review-handoff-1/);
  assert.match(renderPage(cancelledChoice.view), /skills\.sh/);
  assert.deepEqual(accessibilityProblems(cancelledChoice.view), []);

  // Replaying the approval submission after cancel is rejected as stale.
  const replay = submitTrustChoiceHandoff(cancelledChoice.state, {
    ...sourceSubmitHidden,
    setting: ["never-ask"],
  });
  assert.equal(replay.status, "stale");
  assert.equal(replay.proposal, null);
  assert.equal(replay.state.stage, "cancelled");
});

test("handoffTrustSelectionToApproval rejects mismatched reviewId, unknown provider, forged subjects, and skill never-ask", () => {
  const unknownTarget = {
    ...verifiedTarget,
    provider: { status: "unknown" },
  };
  assert.throws(
    () =>
      handoffTrustSelectionToApproval(
        {
          reviewId: "other-review",
          scope: "skill",
          subjectId: verifiedTarget.skillId,
          subjectName: verifiedTarget.skillName,
        },
        verifiedTarget,
      ),
    TypeError,
  );
  assert.throws(
    () =>
      handoffTrustSelectionToApproval(
        {
          reviewId: unknownTarget.reviewId,
          scope: "provider",
          subjectId: "acme",
          subjectName: "Acme",
        },
        unknownTarget,
      ),
    TypeError,
  );
  assert.throws(
    () =>
      handoffTrustSelectionToApproval(
        {
          reviewId: verifiedTarget.reviewId,
          scope: "source",
          subjectId: "unlisted.example",
          subjectName: "unlisted.example",
        },
        verifiedTarget,
      ),
    TypeError,
  );
  assert.throws(
    () =>
      handoffTrustSelectionToApproval(
        {
          reviewId: verifiedTarget.reviewId,
          scope: "skill",
          subjectId: verifiedTarget.skillId,
          subjectName: verifiedTarget.skillName,
        },
        verifiedTarget,
        "never-ask",
      ),
    TypeError,
  );
});
