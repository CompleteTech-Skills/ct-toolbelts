import test from "node:test";
import assert from "node:assert/strict";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { approvalTargetKey } from "../packages/picker/src/approval-choice-subject-disambiguation.ts";
import {
  APPROVAL_SCOPE_CANCEL_ACTION,
  APPROVAL_SCOPE_SUBMIT_ACTION,
} from "../packages/picker/src/approval-scope-form.ts";
import {
  buildNamesakeApprovalScopeSwitch,
  submitNamesakeApprovalScopeSwitch,
} from "../packages/picker/src/namesake-approval-scope-switch.ts";

function collectElements(node, predicate, out = []) {
  if (typeof node === "string") return out;
  if (predicate(node)) out.push(node);
  for (const child of node.children) collectElements(child, predicate, out);
  return out;
}

function collectText(node) {
  if (typeof node === "string") return node;
  return node.children.map(collectText).join(" ");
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
  return Object.freeze({ reviewId, scope, subjectId, subjectName, current });
}

test("belt, provider, and single skill sharing one display label keep question and examples bound to the active target", () => {
  const belt = target("belt", "belt:docs", "Docs Helper", "never-ask");
  const provider = target("provider", "provider:docs", "Docs Helper", null);
  const skill = target("skill", "skill:docs", "Docs Helper", null);
  const targets = Object.freeze([belt, provider, skill]);

  const toProvider = buildNamesakeApprovalScopeSwitch(targets, belt, provider);
  assert.equal(toProvider.readOnly, true);
  assert.equal(toProvider.savesSettings, false);
  assert.equal(toProvider.submitsApprovals, false);
  assert.equal(toProvider.changesPermissions, false);
  assert.equal(toProvider.neverAskPreselected, false);
  assert.equal(toProvider.question.collisionKind, "same-name-different-scope");
  assert.equal(toProvider.question.sharesDisplayName, true);
  assert.equal(toProvider.question.scope, "provider");
  assert.equal(toProvider.question.subjectId, "provider:docs");
  assert.equal(toProvider.question.choiceCount, 3);
  assert.equal(toProvider.question.neverAskAvailable, true);
  assert.match(
    toProvider.question.prompt,
    /Provider: Docs Helper \(provider:docs\)/,
  );
  assert.match(
    toProvider.question.updatesVsDownloadNote,
    /updates to items you already approved.*asks before downloading.*Never ask.*downloading and loading new members/i,
  );
  assert.equal(toProvider.hypotheticalChoices.length, 3);
  assert.equal(toProvider.activeEntry.examples.subjectId, "provider:docs");
  assertNeverAskUnselected(toProvider.view);
  assert.deepEqual(accessibilityProblems(toProvider.view), []);

  const toSkill = buildNamesakeApprovalScopeSwitch(targets, provider, skill, {
    draft: {
      reviewId: provider.reviewId,
      scope: provider.scope,
      subjectId: provider.subjectId,
      subjectName: provider.subjectName,
      setting: "never-ask",
    },
  });
  assert.equal(toSkill.question.scope, "skill");
  assert.equal(toSkill.question.subjectId, "skill:docs");
  assert.equal(toSkill.question.choiceCount, 2);
  assert.equal(toSkill.question.neverAskAvailable, false);
  assert.deepEqual(toSkill.transition.disappearedSettings, ["never-ask"]);
  assert.deepEqual(toSkill.transition.availableSettings, [
    "one-time",
    "one-time-plus-updates",
  ]);
  assert.equal(toSkill.transition.draftCleared, true);
  assert.equal(toSkill.transition.activeDraft, null);
  assert.match(toSkill.question.prompt, /Skill: Docs Helper \(skill:docs\)/);
  assert.match(
    toSkill.question.updatesVsDownloadNote,
    /One time plus updates.*covers updates to this skill.*Never ask.*unavailable/i,
  );
  const skillValues = radioInputs(toSkill.view).map((r) => r.attrs.value);
  assert.deepEqual(skillValues, ["one-time", "one-time-plus-updates"]);
  assert.equal(toSkill.hypotheticalChoices.length, 2);
  assert.equal(toSkill.activeEntry.examples.subjectId, "skill:docs");
  assert.deepEqual(accessibilityProblems(toSkill.view), []);

  const backToBelt = buildNamesakeApprovalScopeSwitch(targets, skill, belt, {
    draft: {
      reviewId: belt.reviewId,
      scope: belt.scope,
      subjectId: belt.subjectId,
      subjectName: belt.subjectName,
      setting: "never-ask",
    },
  });
  assert.equal(backToBelt.question.scope, "belt");
  assert.equal(backToBelt.question.subjectId, "belt:docs");
  assert.equal(backToBelt.question.choiceCount, 3);
  assert.deepEqual(backToBelt.transition.addedSettings, ["never-ask"]);
  assert.equal(backToBelt.neverAskPreselected, false);
  assert.equal(backToBelt.question.neverAskPreselected, false);
  assert.equal(backToBelt.transition.neverAskPreselected, false);
  assertNeverAskUnselected(backToBelt.view);
  assert.match(backToBelt.question.prompt, /Belt: Docs Helper \(belt:docs\)/);
  assert.match(
    backToBelt.view.announcement ?? "",
    /Never ask is now available and includes downloading new items/i,
  );
  assert.deepEqual(accessibilityProblems(backToBelt.view), []);
});

test("two distinct providers sharing a label are disambiguated by target ID and clear cross-target drafts", () => {
  const providerA = target("provider", "provider:alpha", "Shared Tools", null);
  const providerB = target("provider", "provider:beta", "Shared Tools", null);
  const targets = Object.freeze([providerA, providerB]);

  const keyB = approvalTargetKey(providerB);
  const state = buildNamesakeApprovalScopeSwitch(
    targets,
    providerA,
    providerB,
    {
      draft: {
        reviewId: providerA.reviewId,
        scope: providerA.scope,
        subjectId: providerA.subjectId,
        subjectName: providerA.subjectName,
        setting: "one-time-plus-updates",
      },
      examplesByTargetKey: {
        [keyB]: {
          approvedVersion: "2.0.0",
          nextVersion: "2.1.0",
          siblingItemName: "beta-new-skill",
        },
      },
    },
  );

  assert.equal(state.question.collisionKind, "same-name-same-scope");
  assert.equal(state.question.sharesDisplayName, true);
  assert.equal(state.transition.sameDisplayNameDifferentSubject, true);
  assert.equal(state.transition.draftCleared, true);
  assert.equal(state.transition.activeDraft, null);
  assert.match(
    state.question.prompt,
    /Provider: Shared Tools \(provider:beta\)/,
  );
  assert.equal(state.activeEntry.examples.approvedVersion, "2.0.0");
  assert.equal(state.activeEntry.examples.nextVersion, "2.1.0");
  const bodyText = collectText({
    tag: "root",
    attrs: {},
    children: state.view.body,
  });
  assert.match(bodyText, /provider:beta/);
  assert.match(bodyText, /provider:alpha\) \(not active — unchanged\)/);
  assert.match(bodyText, /provider:beta\) \(active target\)/);
  assert.match(bodyText, /2\.1\.0/);
  assert.match(bodyText, /beta-new-skill/);

  const submitForm = formsByAction(state.view).get(
    APPROVAL_SCOPE_SUBMIT_ACTION,
  );
  assert.ok(submitForm);
  assert.deepEqual(submitForm.hidden.subjectId, ["provider:beta"]);
  assert.deepEqual(submitForm.hidden.scope, ["provider"]);
  assertNeverAskUnselected(state.view);
  assert.deepEqual(accessibilityProblems(state.view), []);
});

test("obsolete form values from a namesake target cannot propose or alter the active target", () => {
  const providerA = target("provider", "provider:alpha", "Shared Tools", null);
  const providerB = target("provider", "provider:beta", "Shared Tools", null);
  const skill = target("skill", "skill:alpha", "Shared Tools", null);
  const targets = Object.freeze([providerA, providerB, skill]);

  const onProviderA = buildNamesakeApprovalScopeSwitch(
    targets,
    providerB,
    providerA,
  );
  const staleProviderAForm = formsByAction(onProviderA.view).get(
    APPROVAL_SCOPE_SUBMIT_ACTION,
  );
  assert.ok(staleProviderAForm);

  // Submit Provider A's old hidden fields after switching to Provider B.
  const staleSameScope = submitNamesakeApprovalScopeSwitch(
    { ...staleProviderAForm.hidden, setting: ["never-ask"] },
    targets,
    providerA,
    providerB,
  );
  assert.equal(staleSameScope.submission.status, "stale");
  assert.equal("proposal" in staleSameScope.submission, false);
  assert.equal(staleSameScope.state.question.subjectId, "provider:beta");
  assert.equal(staleSameScope.state.neverAskPreselected, false);
  assert.equal(staleSameScope.state.savesSettings, false);
  assert.equal(staleSameScope.state.changesPermissions, false);
  assertNeverAskUnselected(staleSameScope.state.view);
  assert.deepEqual(accessibilityProblems(staleSameScope.state.view), []);

  // Submit Provider A's old hidden fields after switching to the same-named single skill.
  const staleCrossScope = submitNamesakeApprovalScopeSwitch(
    { ...staleProviderAForm.hidden, setting: ["never-ask"] },
    targets,
    providerA,
    skill,
  );
  assert.equal(staleCrossScope.submission.status, "stale");
  assert.equal("proposal" in staleCrossScope.submission, false);
  assert.equal(staleCrossScope.state.question.scope, "skill");
  assert.equal(staleCrossScope.state.question.subjectId, "skill:alpha");
  assert.deepEqual(
    radioInputs(staleCrossScope.state.view).map((r) => r.attrs.value),
    ["one-time", "one-time-plus-updates"],
  );
  assert.deepEqual(accessibilityProblems(staleCrossScope.state.view), []);

  // Cancel on the active target clears draft and keeps display-only invariants.
  const cancelForm = formsByAction(staleSameScope.state.view).get(
    APPROVAL_SCOPE_CANCEL_ACTION,
  );
  assert.ok(cancelForm);
  const cancelled = submitNamesakeApprovalScopeSwitch(
    cancelForm.hidden,
    targets,
    providerA,
    providerB,
    {
      draft: {
        reviewId: providerB.reviewId,
        scope: providerB.scope,
        subjectId: providerB.subjectId,
        subjectName: providerB.subjectName,
        setting: "one-time-plus-updates",
      },
    },
  );
  assert.equal(cancelled.submission.status, "cancelled");
  assert.equal(cancelled.state.transition.draftCleared, true);
  assert.equal(cancelled.state.transition.activeDraft, null);

  // Valid submission for Provider B returns a hypothetical proposal only.
  const freshProviderBForm = formsByAction(staleSameScope.state.view).get(
    APPROVAL_SCOPE_SUBMIT_ACTION,
  );
  assert.ok(freshProviderBForm);
  const proposed = submitNamesakeApprovalScopeSwitch(
    { ...freshProviderBForm.hidden, setting: ["one-time-plus-updates"] },
    targets,
    providerA,
    providerB,
  );
  assert.equal(proposed.submission.status, "proposed");
  assert.equal(proposed.submission.proposal.subjectId, "provider:beta");
  assert.equal(proposed.submission.proposal.setting, "one-time-plus-updates");
  assert.equal(proposed.state.savesSettings, false);
  assert.equal(proposed.state.submitsApprovals, false);
  assert.equal(proposed.state.changesPermissions, false);
  assert.equal(providerB.current, null);
  assert.equal(providerA.current, null);
});

test("rejects missing, duplicate, or mismatched targets", () => {
  const belt = target("belt", "belt:one", "One");
  const skill = target("skill", "skill:one", "One");
  const other = target("provider", "provider:other", "One");

  assert.throws(
    () => buildNamesakeApprovalScopeSwitch([belt, skill], other, skill),
    TypeError,
  );
  assert.throws(
    () => buildNamesakeApprovalScopeSwitch([belt, skill], belt, other),
    TypeError,
  );
  assert.throws(
    () => buildNamesakeApprovalScopeSwitch([belt, belt], belt, belt),
    TypeError,
  );
  assert.throws(
    () =>
      buildNamesakeApprovalScopeSwitch(
        [belt, skill],
        belt,
        target("skill", "skill:one", "Different Name"),
      ),
    TypeError,
  );
  assert.throws(
    () =>
      buildNamesakeApprovalScopeSwitch(
        [belt, skill],
        belt,
        target("skill", "skill:one", "One", "one-time"),
      ),
    TypeError,
  );
});
