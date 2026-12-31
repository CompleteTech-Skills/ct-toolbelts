import test from "node:test";
import assert from "node:assert/strict";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { approvalChoices } from "../packages/picker/src/approval-choices.ts";
import {
  APPROVAL_SCOPE_CANCEL_ACTION,
  APPROVAL_SCOPE_SUBMIT_ACTION,
} from "../packages/picker/src/approval-scope-form.ts";
import {
  approvalChoiceScopeSwitchView,
  describeApprovalScopeSwitch,
  submitApprovalChoiceAfterScopeSwitch,
} from "../packages/picker/src/approval-choice-scope-switch.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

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

function assertNeverAskUnselected(view) {
  const neverAsk = radioInputs(view).filter(
    (input) => input.attrs.value === "never-ask",
  );
  for (const input of neverAsk) {
    assert.notEqual(
      input.attrs.checked,
      true,
      "Never ask must never be preselected",
    );
  }
}

function target(
  scope,
  subjectId,
  subjectName,
  current = null,
  reviewId = "rev-1",
) {
  return { reviewId, scope, subjectId, subjectName, current };
}

test("rejects invalid previous/next targets and invalid drafts", () => {
  const valid = target("belt", "belt:one", "One");
  for (const bad of [
    null,
    {},
    target("unknown", "x:1", "X"),
    target("skill", "", "X"),
    target("skill", "skill:1", "   "),
    target("belt", "belt:1", "One", "always-allow"),
    target("belt", "belt:1", "One", null, ""),
  ]) {
    assert.throws(() => describeApprovalScopeSwitch(bad, valid), TypeError);
    assert.throws(() => describeApprovalScopeSwitch(valid, bad), TypeError);
    assert.throws(() => approvalChoiceScopeSwitchView(bad, valid), TypeError);
  }

  for (const badDraft of [
    {},
    {
      reviewId: "",
      scope: "belt",
      subjectId: "belt:one",
      subjectName: "One",
      setting: "one-time",
    },
    {
      reviewId: "rev-1",
      scope: "unknown",
      subjectId: "belt:one",
      subjectName: "One",
      setting: "one-time",
    },
    {
      reviewId: "rev-1",
      scope: "belt",
      subjectId: "belt:one",
      subjectName: "One",
      setting: "allow-forever",
    },
  ]) {
    assert.throws(
      () => describeApprovalScopeSwitch(valid, valid, { draft: badDraft }),
      TypeError,
    );
  }
});

test("organization to skill hides Never ask, explains why, clears previous draft, and announces the skill", () => {
  const org = target("organization", "org:acme", "Acme Org", "never-ask");
  const skill = target("skill", "skill:lint", "Lint Helper", "never-ask");
  const draft = {
    reviewId: org.reviewId,
    scope: org.scope,
    subjectId: org.subjectId,
    subjectName: org.subjectName,
    setting: "never-ask",
  };
  const snapshot = structuredClone({ org, skill, draft });

  const { transition, view } = approvalChoiceScopeSwitchView(org, skill, {
    draft,
  });

  assert.deepEqual({ org, skill, draft }, snapshot);
  assert.deepEqual(accessibilityProblems(view), []);
  assertNeverAskUnselected(view);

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
  assert.match(transition.reason, /draft.*cleared/i);
  assert.match(view.announcement ?? "", /skill: Lint Helper/i);
  assert.match(view.announcement ?? "", /skill:lint/);
  assert.match(view.announcement ?? "", /Never ask is no longer available/i);
  assert.match(view.announcement ?? "", /Previous draft cleared/i);

  const page = renderPage(view);
  assert.match(page, /What changed when switching targets/);
  assert.match(page, /What happens next time for Lint Helper/);
  assert.match(page, /One time plus updates/);
  assert.match(page, /A failed security scan still pauses the item\./);
  assert.match(page, /never saves settings/i);

  const radios = radioInputs(view).map((input) => input.attrs.value);
  assert.deepEqual(radios, ["one-time", "one-time-plus-updates"]);
});

test("belt and provider to skill also explain disappeared Never ask", () => {
  for (const broader of ["belt", "provider"]) {
    const prev = target(broader, `${broader}:alpha`, "Alpha", "never-ask");
    const next = target("skill", "skill:beta", "Beta", null);
    const { transition, view } = approvalChoiceScopeSwitchView(prev, next);

    assert.deepEqual(accessibilityProblems(view), []);
    assertNeverAskUnselected(view);
    assert.deepEqual(transition.disappearedSettings, ["never-ask"]);
    assert.deepEqual(transition.addedSettings, []);
    assert.match(transition.reason, /Never ask disappeared/i);
    assert.match(view.announcement ?? "", /skill: Beta/i);
  }
});

test("skill to belt adds Never ask, explains downloads for new items, and keeps Never ask unselected", () => {
  const skill = target("skill", "skill:check", "Check Site", "one-time");
  const belt = target("belt", "belt:web-qa", "Web QA", "never-ask");
  const draft = {
    reviewId: skill.reviewId,
    scope: skill.scope,
    subjectId: skill.subjectId,
    subjectName: skill.subjectName,
    setting: "one-time-plus-updates",
  };

  const { transition, view } = approvalChoiceScopeSwitchView(skill, belt, {
    draft,
    examples: {
      siblingItemId: "skill:accessibility",
      siblingItemName: "Accessibility Check",
    },
  });

  assert.deepEqual(accessibilityProblems(view), []);
  assertNeverAskUnselected(view);

  assert.deepEqual(transition.disappearedSettings, []);
  assert.deepEqual(transition.addedSettings, ["never-ask"]);
  assert.deepEqual(transition.availableSettings, [
    "one-time",
    "one-time-plus-updates",
    "never-ask",
  ]);
  assert.equal(transition.draftCleared, true);
  assert.equal(transition.activeDraft, null);

  assert.match(transition.reason, /Never ask became available/i);
  assert.match(transition.reason, /download/i);
  assert.match(transition.downloadNote, /Never ask/i);
  assert.match(transition.downloadNote, /downloading and loading new items/i);
  assert.match(view.announcement ?? "", /belt: Web QA/i);
  assert.match(view.announcement ?? "", /belt:web-qa/);
  assert.match(view.announcement ?? "", /Never ask is now available/i);
  assert.match(view.announcement ?? "", /download/i);

  const page = renderPage(view);
  assert.match(page, /What happens next time for Web QA/);
  assert.match(page, /Accessibility Check/);
  assert.match(page, /downloading and loading new items from this belt/i);

  for (const choice of approvalChoices("belt")) {
    assert.ok(page.includes(choice.label));
    assert.ok(page.includes(choice.sentence));
  }
});

test("two different providers with the same display label are distinguished and previous draft is cleared", () => {
  const providerA = target(
    "provider",
    "provider:acme-north",
    "Acme",
    "one-time-plus-updates",
  );
  const providerB = target(
    "provider",
    "provider:acme-south",
    "Acme",
    "never-ask",
  );
  const draft = {
    reviewId: providerA.reviewId,
    scope: providerA.scope,
    subjectId: providerA.subjectId,
    subjectName: providerA.subjectName,
    setting: "never-ask",
  };

  const { transition, view } = approvalChoiceScopeSwitchView(
    providerA,
    providerB,
    { draft },
  );

  assert.deepEqual(accessibilityProblems(view), []);
  assertNeverAskUnselected(view);

  assert.equal(transition.sameSubject, false);
  assert.equal(transition.sameDisplayNameDifferentSubject, true);
  assert.equal(transition.draftCleared, true);
  assert.equal(transition.activeDraft, null);
  assert.match(transition.reason, /same display name/i);
  assert.match(transition.reason, /provider:acme-north/);
  assert.match(transition.reason, /provider:acme-south/);
  assert.match(view.announcement ?? "", /provider: Acme/i);
  assert.match(view.announcement ?? "", /provider:acme-south/);
  assert.match(view.announcement ?? "", /Different target/i);
  assert.match(view.announcement ?? "", /Previous draft cleared/i);

  const page = renderPage(view);
  assert.match(page, /provider:acme-north/);
  assert.match(page, /provider:acme-south/);
  assert.match(page, /downloading and loading new items from this provider/i);
});

test("same provider ID in another review is described without claiming the ID changed", () => {
  const previous = target(
    "provider",
    "provider:acme",
    "Acme",
    null,
    "review-A",
  );
  const next = target("provider", "provider:acme", "Acme", null, "review-B");

  const { transition, view } = approvalChoiceScopeSwitchView(previous, next);

  assert.equal(transition.sameSubject, false);
  assert.equal(transition.sameDisplayNameDifferentSubject, true);
  assert.match(transition.reason, /same provider ID in another review/i);
  assert.match(transition.reason, /kept separately for each review/i);
  assert.doesNotMatch(transition.reason, /Target ID changed/i);
  assert.match(view.announcement ?? "", /same target ID in another review/i);
  assert.doesNotMatch(
    view.announcement ?? "",
    /Different target with the same display name/i,
  );
});

test("same-name belt to provider in one review does not claim another review", () => {
  const belt = target("belt", "acme", "Acme", null, "review-A");
  const provider = target("provider", "acme", "Acme", null, "review-A");

  const { transition, view } = approvalChoiceScopeSwitchView(belt, provider);

  assert.equal(transition.sameDisplayNameDifferentSubject, false);
  assert.match(transition.reason, /now applying to this provider/i);
  assert.doesNotMatch(transition.reason, /another review/i);
  assert.doesNotMatch(view.announcement ?? "", /another review/i);
});

test("returning after cancellation clears draft, announces active target, and keeps Never ask unselected", () => {
  const previous = target("belt", "belt:docs", "Docs", "never-ask");
  const draft = {
    reviewId: previous.reviewId,
    scope: previous.scope,
    subjectId: previous.subjectId,
    subjectName: previous.subjectName,
    setting: "one-time-plus-updates",
  };

  const { transition, view } = approvalChoiceScopeSwitchView(
    previous,
    previous,
    {
      draft,
      returningAfterCancel: true,
    },
  );

  assert.deepEqual(accessibilityProblems(view), []);
  assertNeverAskUnselected(view);
  assert.equal(transition.sameSubject, true);
  assert.equal(transition.draftCleared, true);
  assert.equal(transition.activeDraft, null);
  assert.match(transition.reason, /Returned after cancellation/i);
  assert.match(transition.reason, /cancelled draft was cleared/i);
  assert.match(view.announcement ?? "", /Returned after cancellation/i);
  assert.match(view.announcement ?? "", /belt: Docs/i);
  assert.match(view.announcement ?? "", /Never ask is not selected/i);
});

test("stale submission from previous subject is refused with no proposal", () => {
  const org = target("organization", "org:acme", "Acme Org", "never-ask");
  const skill = target("skill", "skill:lint", "Lint Helper", null);
  const oldView = approvalChoiceScopeSwitchView(skill, org).view;
  const oldHidden = formsByAction(oldView).get(
    APPROVAL_SCOPE_SUBMIT_ACTION,
  ).hidden;

  const result = submitApprovalChoiceAfterScopeSwitch(
    { ...oldHidden, setting: ["never-ask"] },
    org,
    skill,
    {
      draft: {
        reviewId: org.reviewId,
        scope: org.scope,
        subjectId: org.subjectId,
        subjectName: org.subjectName,
        setting: "never-ask",
      },
    },
  );

  assert.equal(result.submission.status, "stale");
  assert.equal("proposal" in result.submission, false);
  assert.equal(result.transition.draftCleared, true);
  assert.deepEqual(accessibilityProblems(result.view), []);
  assertNeverAskUnselected(result.view);
  assert.match(result.view.announcement ?? "", /out of date/i);
  assert.match(result.view.announcement ?? "", /skill: Lint Helper/i);
});

test("submitting Never ask on a skill after switching from a belt is rejected", () => {
  const belt = target("belt", "belt:qa", "QA Belt", "never-ask");
  const skill = target("skill", "skill:qa", "QA Skill", null);
  const view = approvalChoiceScopeSwitchView(belt, skill).view;
  const hidden = formsByAction(view).get(APPROVAL_SCOPE_SUBMIT_ACTION).hidden;

  const result = submitApprovalChoiceAfterScopeSwitch(
    { ...hidden, setting: ["never-ask"] },
    belt,
    skill,
  );

  assert.equal(result.submission.status, "invalid");
  assert.equal("proposal" in result.submission, false);
  assert.match(result.submission.message, /Never ask is not available/i);
  assert.deepEqual(accessibilityProblems(result.view), []);
  assertNeverAskUnselected(result.view);
});

test("cancel action after switch returns cancelled status with no saved setting", () => {
  const belt = target("belt", "belt:qa", "QA Belt", "never-ask");
  const skill = target("skill", "skill:qa", "QA Skill", null);
  const view = approvalChoiceScopeSwitchView(belt, skill).view;
  const cancelHidden = formsByAction(view).get(
    APPROVAL_SCOPE_CANCEL_ACTION,
  ).hidden;

  const result = submitApprovalChoiceAfterScopeSwitch(
    cancelHidden,
    belt,
    skill,
    {
      draft: {
        reviewId: skill.reviewId,
        scope: skill.scope,
        subjectId: skill.subjectId,
        subjectName: skill.subjectName,
        setting: "one-time-plus-updates",
      },
    },
  );

  assert.equal(result.submission.status, "cancelled");
  assert.equal("proposal" in result.submission, false);
  assert.equal(result.transition.draftCleared, true);
  assert.equal(result.transition.activeDraft, null);
  assert.deepEqual(accessibilityProblems(result.view), []);
  assertNeverAskUnselected(result.view);
});

test("valid choice on the new subject returns a proposal only and preserves accessibility", () => {
  const org = target("organization", "org:acme", "Acme Org", "never-ask");
  const skill = target("skill", "skill:qa", "QA Skill", null);
  const view = approvalChoiceScopeSwitchView(org, skill).view;
  const hidden = formsByAction(view).get(APPROVAL_SCOPE_SUBMIT_ACTION).hidden;

  const result = submitApprovalChoiceAfterScopeSwitch(
    { ...hidden, setting: ["one-time-plus-updates"] },
    org,
    skill,
  );

  assert.equal(result.submission.status, "proposed");
  assert.equal(result.submission.proposal.scope, "skill");
  assert.equal(result.submission.proposal.subjectId, "skill:qa");
  assert.equal(result.submission.proposal.setting, "one-time-plus-updates");
  assert.equal(result.transition.savesSettings, false);
  assert.equal(result.transition.submitsApprovals, false);
  assert.deepEqual(accessibilityProblems(result.view), []);
  assertNeverAskUnselected(result.view);
});

test("retains a draft only when it matches the active target and is valid for its scope", () => {
  const belt = target("belt", "belt:docs", "Docs", null);
  const draft = {
    reviewId: belt.reviewId,
    scope: belt.scope,
    subjectId: belt.subjectId,
    subjectName: belt.subjectName,
    setting: "one-time-plus-updates",
  };

  const transition = describeApprovalScopeSwitch(belt, belt, { draft });
  assert.equal(transition.draftCleared, false);
  assert.deepEqual(transition.activeDraft, draft);
});

test("renders the retained draft choice as selected when no saved choice exists", () => {
  const belt = target("belt", "belt:docs", "Docs", null);
  const draft = {
    reviewId: belt.reviewId,
    scope: belt.scope,
    subjectId: belt.subjectId,
    subjectName: belt.subjectName,
    setting: "one-time-plus-updates",
  };

  const { transition, view } = approvalChoiceScopeSwitchView(belt, belt, {
    draft,
  });
  const selected = radioInputs(view).filter(
    (input) => input.attrs.checked === true,
  );

  assert.deepEqual(
    selected.map((input) => input.attrs.value),
    ["one-time-plus-updates"],
  );
  assert.match(
    renderPage(view),
    /No saved preference\. One time plus updates is selected as a starting point; submit to propose it\./,
  );
  assert.equal(transition.activeDraft?.setting, "one-time-plus-updates");
  assertNeverAskUnselected(view);
});

test("invalid submission retry keeps the retained draft selected", () => {
  const belt = target("belt", "belt:docs", "Docs", null);
  const draft = {
    reviewId: belt.reviewId,
    scope: belt.scope,
    subjectId: belt.subjectId,
    subjectName: belt.subjectName,
    setting: "one-time-plus-updates",
  };
  const initial = approvalChoiceScopeSwitchView(belt, belt, { draft }).view;
  const hidden = formsByAction(initial).get(
    APPROVAL_SCOPE_SUBMIT_ACTION,
  ).hidden;

  const result = submitApprovalChoiceAfterScopeSwitch(hidden, belt, belt, {
    draft,
  });

  assert.equal(result.submission.status, "invalid");
  assert.equal(result.transition.activeDraft?.setting, "one-time-plus-updates");
  assert.deepEqual(
    radioInputs(result.view)
      .filter((input) => input.attrs.checked === true)
      .map((input) => input.attrs.value),
    ["one-time-plus-updates"],
  );
  assert.match(
    renderPage(result.view),
    /No saved preference\. One time plus updates is selected as a starting point; submit to propose it\./,
  );
  assertNeverAskUnselected(result.view);
});
