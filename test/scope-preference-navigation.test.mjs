import test from "node:test";
import assert from "node:assert/strict";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  APPROVAL_SCOPE_CANCEL_ACTION,
  APPROVAL_SCOPE_SUBMIT_ACTION,
} from "../packages/picker/src/approval-scope-form.ts";
import {
  approvalScopeFormView,
  readTrustScopeSelection,
  submitApprovalScopeForm,
} from "../packages/picker/src/scope-preference-navigation.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const review = {
  reviewId: "review-navigation-1",
  skillId: "github.com/acme/tools:skills/lint/SKILL.md",
  skillName: "Lint helper",
  repo: "github.com/acme/tools",
  path: "skills/lint",
  provider: { status: "verified", id: "acme", name: "Acme" },
  sources: ["skills.sh", "skills.sh mirror"],
};

function select(scope, source) {
  return readTrustScopeSelection(
    {
      reviewId: [review.reviewId],
      scope: [scope],
      ...(source === undefined ? {} : { source: [source] }),
    },
    review,
  );
}

function collect(node, predicate, found = []) {
  if (typeof node === "string") return found;
  if (predicate(node)) found.push(node);
  for (const child of node.children) collect(child, predicate, found);
  return found;
}

function formFields(view, action) {
  const root = { tag: "root", attrs: {}, children: view.body };
  const form = collect(root, (node) => node.tag === "form").find((candidate) =>
    collect(candidate, (node) => node.tag === "input").some(
      (input) => input.attrs.name === "action" && input.attrs.value === action,
    ),
  );
  assert.ok(form);
  return Object.fromEntries(
    collect(
      form,
      (node) => node.tag === "input" && node.attrs.type === "hidden",
    ).map((input) => [input.attrs.name, [input.attrs.value]]),
  );
}

test("choice follows the exact selected source when returning from provider or another source", () => {
  const firstSource = select("source", "skills.sh");
  assert.equal(firstSource.status, "proposed");
  const firstView = approvalScopeFormView(firstSource.navigation);
  const firstFields = formFields(firstView, APPROVAL_SCOPE_SUBMIT_ACTION);
  const chosen = submitApprovalScopeForm(
    { ...firstFields, setting: ["never-ask"] },
    firstSource.navigation,
  );
  assert.equal(chosen.status, "proposed");

  const provider = readTrustScopeSelection(
    { reviewId: [review.reviewId], scope: ["provider"] },
    review,
    chosen.navigation.choices,
  );
  assert.equal(provider.status, "proposed");
  const providerChoice = submitApprovalScopeForm(
    {
      ...formFields(
        approvalScopeFormView(provider.navigation),
        APPROVAL_SCOPE_SUBMIT_ACTION,
      ),
      setting: ["one-time-plus-updates"],
    },
    provider.navigation,
  );
  assert.equal(providerChoice.status, "proposed");

  const secondSource = readTrustScopeSelection(
    {
      reviewId: [review.reviewId],
      scope: ["source"],
      source: ["skills.sh mirror"],
    },
    review,
    providerChoice.navigation.choices,
  );
  assert.equal(secondSource.status, "proposed");
  assert.equal(secondSource.navigation.subject.subjectName, "skills.sh mirror");
  assert.equal(secondSource.navigation.subject.current, null);
  const secondRadios = collect(
    {
      tag: "root",
      attrs: {},
      children: approvalScopeFormView(secondSource.navigation).body,
    },
    (node) => node.tag === "input" && node.attrs.type === "radio",
  );
  assert.equal(secondRadios.filter((radio) => radio.attrs.checked).length, 1);
  assert.equal(
    secondRadios.find((radio) => radio.attrs.value === "one-time").attrs
      .checked,
    true,
  );

  const backToFirst = readTrustScopeSelection(
    {
      reviewId: [review.reviewId],
      scope: ["source"],
      source: ["skills.sh"],
    },
    review,
    providerChoice.navigation.choices,
  );
  assert.equal(backToFirst.status, "proposed");
  assert.equal(backToFirst.navigation.subject.current, "never-ask");
  const firstRadios = collect(
    {
      tag: "root",
      attrs: {},
      children: approvalScopeFormView(backToFirst.navigation).body,
    },
    (node) => node.tag === "input" && node.attrs.type === "radio",
  );
  assert.equal(
    firstRadios.find((radio) => radio.attrs.value === "never-ask").attrs
      .checked,
    undefined,
  );
  assert.equal(
    firstRadios.some((radio) => radio.attrs.checked === true),
    false,
  );
  assert.match(
    renderNodes(approvalScopeFormView(backToFirst.navigation).body),
    /Current choice: Never ask/,
  );
  assert.deepEqual(
    accessibilityProblems(approvalScopeFormView(backToFirst.navigation)),
    [],
  );
});

test("one skill omits Never ask and retains the current choice as unselected", () => {
  const skill = readTrustScopeSelection(
    { reviewId: [review.reviewId], scope: ["skill"] },
    review,
    { '["skill","github.com/acme/tools:skills/lint/SKILL.md"]': "never-ask" },
  );
  assert.equal(skill.status, "proposed");
  assert.equal(skill.navigation.subject.current, "never-ask");
  const view = approvalScopeFormView(skill.navigation);
  const radios = collect(
    { tag: "root", attrs: {}, children: view.body },
    (node) => node.tag === "input" && node.attrs.type === "radio",
  );
  assert.deepEqual(
    radios.map((radio) => radio.attrs.value),
    ["one-time", "one-time-plus-updates"],
  );
  assert.equal(
    radios.some((radio) => radio.attrs.checked === true),
    false,
  );
  assert.match(renderNodes(view.body), /Current choice: Never ask/);
  assert.deepEqual(accessibilityProblems(view), []);
});

test("cancellation returns no proposal and leaves the selected subject and choices intact", () => {
  const selected = select("provider");
  assert.equal(selected.status, "proposed");
  const fields = formFields(
    approvalScopeFormView(selected.navigation),
    APPROVAL_SCOPE_CANCEL_ACTION,
  );
  const cancelled = submitApprovalScopeForm(fields, selected.navigation);
  assert.equal(cancelled.status, "cancelled");
  assert.equal("proposal" in cancelled, false);
  assert.equal(cancelled.navigation.subject.subjectId, "acme");
  assert.deepEqual(cancelled.navigation.choices, {});
});

test("stale previous-step form cannot propose for the newly selected skill", () => {
  const source = select("source", "skills.sh");
  assert.equal(source.status, "proposed");
  const oldFields = {
    ...formFields(
      approvalScopeFormView(source.navigation),
      APPROVAL_SCOPE_SUBMIT_ACTION,
    ),
    setting: ["never-ask"],
  };
  const skill = readTrustScopeSelection(
    { reviewId: [review.reviewId], scope: ["skill"] },
    review,
    source.navigation.choices,
  );
  assert.equal(skill.status, "proposed");
  const stale = submitApprovalScopeForm(oldFields, skill.navigation);
  assert.equal(stale.status, "stale");
  assert.equal(stale.navigation.subject.scope, "skill");
  assert.deepEqual(stale.navigation.choices, source.navigation.choices);
  assert.deepEqual(accessibilityProblems(stale.view), []);
});

test("empty choice can be corrected and returns the final proposed preference", () => {
  const selected = select("source", "skills.sh");
  assert.equal(selected.status, "proposed");
  const fields = formFields(
    approvalScopeFormView(selected.navigation),
    APPROVAL_SCOPE_SUBMIT_ACTION,
  );
  const empty = submitApprovalScopeForm(fields, selected.navigation);
  assert.equal(empty.status, "invalid");
  assert.equal(empty.message, "Choose an approval setting.");
  assert.deepEqual(empty.navigation.choices, {});
  assert.deepEqual(accessibilityProblems(empty.view), []);

  const corrected = submitApprovalScopeForm(
    {
      ...formFields(empty.view, APPROVAL_SCOPE_SUBMIT_ACTION),
      setting: ["one-time-plus-updates"],
    },
    empty.navigation,
  );
  assert.equal(corrected.status, "proposed");
  assert.deepEqual(corrected.proposal, {
    reviewId: review.reviewId,
    scope: "source",
    subjectId: "skills.sh",
    subjectName: "skills.sh",
    previous: null,
    setting: "one-time-plus-updates",
  });
  assert.equal(corrected.navigation.subject.current, "one-time-plus-updates");
  assert.equal(
    corrected.navigation.choices['["source","skills.sh"]'],
    "one-time-plus-updates",
  );
  assert.match(
    corrected.message,
    /proposed One time plus updates for skills\.sh/i,
  );
  const correctedRadios = collect(
    { tag: "root", attrs: {}, children: corrected.view.body },
    (node) => node.tag === "input" && node.attrs.type === "radio",
  );
  assert.equal(
    correctedRadios.find(
      (radio) => radio.attrs.value === "one-time-plus-updates",
    ).attrs.checked,
    true,
  );
  assert.equal(
    correctedRadios.find((radio) => radio.attrs.value === "one-time").attrs
      .checked,
    undefined,
  );
  const resubmitted = submitApprovalScopeForm(
    {
      ...formFields(corrected.view, APPROVAL_SCOPE_SUBMIT_ACTION),
      setting: [
        correctedRadios.find((radio) => radio.attrs.checked).attrs.value,
      ],
    },
    corrected.navigation,
  );
  assert.equal(resubmitted.proposal.setting, "one-time-plus-updates");
  assert.deepEqual(accessibilityProblems(corrected.view), []);
});
