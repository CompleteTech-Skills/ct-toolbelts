import assert from "node:assert/strict";
import test from "node:test";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { approvalChoices } from "../packages/picker/src/approval-choices.ts";
import {
  APPROVAL_SCOPE_CANCEL_ACTION,
  APPROVAL_SCOPE_SUBMIT_ACTION,
  approvalScopeFormView,
  submitApprovalScopeForm,
} from "../packages/picker/src/approval-scope-form.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

function elements(nodes, predicate, found = []) {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    if (predicate(node)) found.push(node);
    elements(node.children, predicate, found);
  }
  return found;
}

function textOf(node) {
  if (typeof node === "string") return node;
  return node.children.map(textOf).join("");
}

function formFor(view, action) {
  return elements(view.body, (node) => node.tag === "form").find(
    (form) =>
      elements(
        form.children,
        (node) =>
          node.tag === "input" &&
          node.attrs.type === "hidden" &&
          node.attrs.name === "action" &&
          node.attrs.value === action,
      ).length > 0,
  );
}

function payloadFor(form, action) {
  const values = {};
  for (const input of elements(form.children, (node) => node.tag === "input")) {
    if (input.attrs.type !== "hidden" || typeof input.attrs.name !== "string") {
      continue;
    }
    values[input.attrs.name] = [input.attrs.value];
  }
  values.action = [action];
  return values;
}

function target(scope, name) {
  return {
    reviewId: `review-${scope}-keyboard`,
    scope,
    subjectId: `${scope}:synthetic-target`,
    subjectName: name,
    current: null,
  };
}

function assertKeyboardAccessibleView(view, step, expectedScope) {
  assert.deepEqual(accessibilityProblems(view), [], `${step}: accessibility`);
  const page = renderPage(view);
  const inputs = elements(
    view.body,
    (node) => node.tag === "input" && node.attrs.type === "radio",
  );
  const buttons = elements(view.body, (node) => node.tag === "button");
  const ids = new Map(
    elements(view.body, (node) => typeof node.attrs.id === "string").map(
      (node) => [node.attrs.id, node],
    ),
  );
  const fieldset = elements(view.body, (node) => node.tag === "fieldset")[0];
  const legend = elements(
    fieldset.children,
    (node) => node.tag === "legend",
  )[0];

  assert.equal(textOf(legend), `Approval for this ${expectedScope}`);
  assert.ok(
    buttons.some(
      (button) => textOf(button).trim() === "Propose approval preference",
    ),
  );
  assert.ok(buttons.some((button) => textOf(button).trim() === "Cancel"));
  assert.ok(inputs.length > 0);

  for (const radio of inputs) {
    const id = radio.attrs.id;
    const label = elements(
      view.body,
      (node) => node.tag === "label" && node.attrs.for === id,
    )[0];
    const explanation = ids.get(radio.attrs["aria-describedby"]);
    assert.ok(label, `${step}: radio ${id} has an associated label`);
    assert.ok(
      explanation,
      `${step}: radio ${id} has an associated explanation`,
    );
    assert.match(page, new RegExp(`for="${id}"`));
    assert.match(
      page,
      new RegExp(`aria-describedby="${radio.attrs["aria-describedby"]}"`),
    );
    assert.ok(
      page.includes(textOf(label).trim()),
      `${step}: rendered radio label`,
    );
    assert.ok(
      page.includes(textOf(explanation).trim()),
      `${step}: rendered explanation`,
    );
  }

  return { page, inputs, buttons };
}

test("keyboard correction from a skill to a broader approval scope remains accessible through proposal and cancellation", () => {
  const skill = target("skill", "Synthetic skill");
  const skillView = approvalScopeFormView(skill);
  const skillInitial = assertKeyboardAccessibleView(
    skillView,
    "initial skill page",
    "skill",
  );
  assert.ok(skillInitial.page.includes("Synthetic skill"));
  assert.equal(
    formFor(skillView, APPROVAL_SCOPE_SUBMIT_ACTION) !== undefined,
    true,
  );
  assert.equal(
    formFor(skillView, APPROVAL_SCOPE_CANCEL_ACTION) !== undefined,
    true,
  );

  const broader = target("belt", "Synthetic broader belt");
  const initial = approvalScopeFormView(broader);
  const initialView = assertKeyboardAccessibleView(
    initial,
    "initial broader page",
    "belt",
  );
  assert.ok(initialView.page.includes("Synthetic broader belt"));
  assert.match(
    initialView.page,
    /A failed security scan still pauses the item\./,
  );

  const submit = formFor(initial, APPROVAL_SCOPE_SUBMIT_ACTION);
  const empty = submitApprovalScopeForm(
    payloadFor(submit, APPROVAL_SCOPE_SUBMIT_ACTION),
    broader,
  );
  assert.equal(empty.status, "invalid");
  assert.equal(empty.message, "Choose an approval setting.");
  assert.equal(empty.view.announcement, empty.message);
  const errorState = assertKeyboardAccessibleView(
    empty.view,
    "empty submission error",
    "belt",
  );
  assert.match(errorState.page, /role="alert"/);
  assert.match(errorState.page, /Choose an approval setting\./);
  assert.ok(
    formFor(empty.view, APPROVAL_SCOPE_SUBMIT_ACTION),
    "retry remains keyboard reachable",
  );
  assert.ok(
    formFor(empty.view, APPROVAL_SCOPE_CANCEL_ACTION),
    "cancel remains keyboard reachable",
  );
  assert.ok(
    errorState.buttons.some(
      (button) => textOf(button).trim() === "Propose approval preference",
    ),
  );
  assert.ok(
    errorState.buttons.some((button) => textOf(button).trim() === "Cancel"),
  );

  const correctedValues = payloadFor(
    formFor(empty.view, APPROVAL_SCOPE_SUBMIT_ACTION),
    APPROVAL_SCOPE_SUBMIT_ACTION,
  );
  correctedValues.setting = [approvalChoices("belt")[1].setting];
  const proposal = submitApprovalScopeForm(correctedValues, broader);
  assert.equal(proposal.status, "proposed");
  assert.equal(proposal.proposal.setting, "one-time-plus-updates");
  assert.equal(proposal.proposal.subjectId, broader.subjectId);
  const proposalView = assertKeyboardAccessibleView(
    proposal.view,
    "corrected proposal",
    "belt",
  );
  assert.match(
    proposalView.page,
    /Proposed One time plus updates for Synthetic broader belt/,
  );
  assert.match(proposal.message, /No permissions were changed/);
  assert.ok(formFor(proposal.view, APPROVAL_SCOPE_CANCEL_ACTION));

  const cancelValues = payloadFor(
    formFor(proposal.view, APPROVAL_SCOPE_CANCEL_ACTION),
    APPROVAL_SCOPE_CANCEL_ACTION,
  );
  const cancelled = submitApprovalScopeForm(cancelValues, broader);
  assert.equal(cancelled.status, "cancelled");
  assert.equal("proposal" in cancelled, false);
  assert.equal(cancelled.view.announcement, cancelled.message);
  assert.match(cancelled.message, /No approval preference was changed/);
  assertKeyboardAccessibleView(cancelled.view, "cancellation", "belt");
});
