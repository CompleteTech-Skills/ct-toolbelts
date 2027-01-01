import test from "node:test";
import assert from "node:assert/strict";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { approvalChoices } from "../packages/picker/src/approval-choices.ts";
import {
  APPROVAL_SCOPE_CANCEL_ACTION,
  APPROVAL_SCOPE_SUBMIT_ACTION,
  approvalScopeFormView,
  submitApprovalScopeForm,
} from "../packages/picker/src/approval-scope-form.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const broadScopes = ["belt", "organization", "provider", "source"];

function collect(node, predicate, found = []) {
  if (typeof node === "string") return found;
  if (predicate(node)) found.push(node);
  for (const child of node.children) collect(child, predicate, found);
  return found;
}

function fields(view, action) {
  const form = collect(
    { tag: "root", attrs: {}, children: view.body },
    (node) => node.tag === "form",
  ).find((candidate) =>
    collect(candidate, (node) => node.tag === "input").some(
      (input) => input.attrs.name === "action" && input.attrs.value === action,
    ),
  );
  assert.ok(form, `missing form for ${action}`);
  return Object.fromEntries(
    collect(
      form,
      (node) => node.tag === "input" && node.attrs.type === "hidden",
    ).map((input) => [input.attrs.name, [input.attrs.value]]),
  );
}

function radios(view) {
  return collect(
    { tag: "root", attrs: {}, children: view.body },
    (node) => node.tag === "input" && node.attrs.type === "radio",
  );
}

function savedTarget(scope, overrides = {}) {
  return {
    reviewId: `review-${scope}-return`,
    scope,
    subjectId: `${scope}:shared-subject`,
    subjectName: "Shared subject",
    current: "never-ask",
    ...overrides,
  };
}

test("returning to each broader subject keeps Never ask visible, unselected, and unchanged until a proposal", () => {
  for (const scope of broadScopes) {
    const target = savedTarget(scope);
    const initial = approvalScopeFormView(target);
    const initialHtml = renderNodes(initial.body);

    assert.deepEqual(accessibilityProblems(initial), [], scope);
    assert.equal(
      radios(initial).some((radio) => radio.attrs.checked),
      false,
    );
    assert.match(initialHtml, /Current choice: Never ask/);
    assert.match(initialHtml, /Never ask/);
    assert.match(initialHtml, /downloads and loads new items/);

    const submitFields = fields(initial, APPROVAL_SCOPE_SUBMIT_ACTION);
    const missing = submitApprovalScopeForm(submitFields, target);
    assert.equal(missing.status, "invalid", scope);
    assert.equal(missing.message, "Choose an approval setting.");
    assert.deepEqual(accessibilityProblems(missing.view), [], scope);
    assert.equal(
      radios(missing.view).some((radio) => radio.attrs.checked),
      false,
    );

    const correction = submitApprovalScopeForm(
      {
        ...fields(missing.view, APPROVAL_SCOPE_SUBMIT_ACTION),
        setting: ["one-time-plus-updates"],
      },
      target,
    );
    assert.equal(correction.status, "proposed", scope);
    assert.deepEqual(correction.proposal, {
      reviewId: target.reviewId,
      scope,
      subjectId: target.subjectId,
      subjectName: target.subjectName,
      previous: "never-ask",
      setting: "one-time-plus-updates",
    });
    assert.match(correction.message, /No permissions were changed/);
    assert.deepEqual(accessibilityProblems(correction.view), [], scope);

    const cancelled = submitApprovalScopeForm(
      fields(initial, APPROVAL_SCOPE_CANCEL_ACTION),
      target,
    );
    assert.equal(cancelled.status, "cancelled", scope);
    assert.equal("proposal" in cancelled, false);
    assert.deepEqual(accessibilityProblems(cancelled.view), [], scope);

    const reopened = approvalScopeFormView(target);
    assert.deepEqual(target, savedTarget(scope));
    assert.equal(
      radios(reopened).some((radio) => radio.attrs.checked),
      false,
    );
    assert.match(renderNodes(reopened.body), /Current choice: Never ask/);
    assert.deepEqual(accessibilityProblems(reopened), [], scope);
  }
});

test("same label remains bound to distinct review identifiers", () => {
  const first = savedTarget("provider", { reviewId: "review-north" });
  const second = savedTarget("provider", { reviewId: "review-south" });
  assert.equal(first.subjectName, second.subjectName);
  assert.notEqual(first.reviewId, second.reviewId);

  for (const target of [first, second]) {
    const view = approvalScopeFormView(target);
    const hidden = fields(view, APPROVAL_SCOPE_SUBMIT_ACTION);
    assert.deepEqual(hidden.reviewId, [target.reviewId]);
    assert.deepEqual(hidden.subjectId, [target.subjectId]);

    const result = submitApprovalScopeForm(
      { ...hidden, setting: ["one-time"] },
      target,
    );
    assert.equal(result.status, "proposed");
    assert.equal(result.proposal.reviewId, target.reviewId);
    assert.equal(result.proposal.subjectName, "Shared subject");
    assert.equal(result.proposal.previous, "never-ask");
  }
});

test("a single skill offers only its two applicable choices when current is Never ask", () => {
  const target = savedTarget("skill");
  const view = approvalScopeFormView(target);
  const choices = approvalChoices("skill");

  assert.deepEqual(
    radios(view).map((radio) => radio.attrs.value),
    ["one-time", "one-time-plus-updates"],
  );
  assert.deepEqual(
    choices.map((choice) => choice.setting),
    ["one-time", "one-time-plus-updates"],
  );
  assert.equal(
    radios(view).some((radio) => radio.attrs.checked),
    false,
  );
  assert.match(renderNodes(view.body), /Current choice: Never ask/);
  assert.doesNotMatch(renderNodes(view.body), /downloads and loads new items/);
  assert.deepEqual(accessibilityProblems(view), []);
});
