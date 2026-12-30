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
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";

const allScopes = ["skill", "belt", "provider", "source", "organization"];
const broadScopes = ["belt", "provider", "source", "organization"];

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

function targetFor(scope, overrides = {}) {
  return {
    reviewId: `review-${scope}-1`,
    scope,
    subjectId: `${scope}:example-id`,
    subjectName: `Example ${scope}`,
    current: null,
    ...overrides,
  };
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

test("approvalScopeFormView rejects invalid targets", () => {
  for (const bad of [
    null,
    {},
    targetFor("unknown"),
    targetFor("skill", { reviewId: "" }),
    targetFor("skill", { reviewId: "   " }),
    targetFor("skill", { subjectId: "" }),
    targetFor("skill", { subjectName: "   " }),
    targetFor("belt", { current: "always-allow" }),
  ]) {
    assert.throws(() => approvalScopeFormView(bad), TypeError);
    assert.throws(() => submitApprovalScopeForm({}, bad), TypeError);
  }
});

test("renders accessible bound form with explanations and cancel path across all five scopes", () => {
  for (const scope of allScopes) {
    const target = targetFor(scope);
    const view = approvalScopeFormView(target);
    assert.deepEqual(accessibilityProblems(view), []);

    const page = renderPage(view);
    assert.match(page, new RegExp(`Example ${scope}`));
    assert.match(page, new RegExp(`${scope}:example-id`));
    assert.match(page, /A failed security scan still pauses the item\./);
    assert.match(page, /proposed preference only/i);

    for (const choice of approvalChoices(scope)) {
      assert.ok(
        page.includes(choice.label),
        `missing label ${choice.label} for ${scope}`,
      );
      assert.ok(
        page.includes(choice.sentence),
        `missing sentence for ${scope}/${choice.setting}`,
      );
    }

    const forms = formsByAction(view);
    assert.ok(forms.has(APPROVAL_SCOPE_SUBMIT_ACTION));
    assert.ok(forms.has(APPROVAL_SCOPE_CANCEL_ACTION));

    for (const { hidden } of forms.values()) {
      assert.deepEqual(hidden.reviewId, [target.reviewId]);
      assert.deepEqual(hidden.scope, [target.scope]);
      assert.deepEqual(hidden.subjectId, [target.subjectId]);
    }
  }
});

test("exercises rendered form and submission together across all five scopes", () => {
  for (const scope of allScopes) {
    const target = targetFor(scope);
    const view = approvalScopeFormView(target);
    const { hidden } = formsByAction(view).get(APPROVAL_SCOPE_SUBMIT_ACTION);

    for (const choice of approvalChoices(scope)) {
      const submitted = { ...hidden, setting: [choice.setting] };
      const snapshot = structuredClone(submitted);
      const result = submitApprovalScopeForm(submitted, target);

      assert.equal(result.status, "proposed");
      assert.deepEqual(result.proposal, {
        reviewId: target.reviewId,
        scope: target.scope,
        subjectId: target.subjectId,
        subjectName: target.subjectName,
        previous: null,
        setting: choice.setting,
      });
      assert.ok(Object.isFrozen(result.proposal));
      assert.match(result.message, /no permissions were changed/i);
      assert.deepEqual(accessibilityProblems(result.view), []);
      assert.deepEqual(submitted, snapshot);
    }
  }
});

test("never-ask is refused for skill and never preselected when reopening previous Never ask", () => {
  const skillTarget = targetFor("skill");
  const skillForm = approvalScopeFormView(skillTarget);
  const { hidden: skillHidden } = formsByAction(skillForm).get(
    APPROVAL_SCOPE_SUBMIT_ACTION,
  );
  const refused = submitApprovalScopeForm(
    { ...skillHidden, setting: ["never-ask"] },
    skillTarget,
  );
  assert.equal(refused.status, "invalid");
  assert.match(refused.message, /never ask/i);
  assert.equal(refused.view.announcement, refused.message);
  assert.match(renderNodes(refused.view.body), /Never ask is not available/);
  assert.deepEqual(accessibilityProblems(refused.view), []);

  for (const scope of broadScopes) {
    const reopened = targetFor(scope, { current: "never-ask" });
    const view = approvalScopeFormView(reopened);
    const radios = collectElements(
      { tag: "root", attrs: {}, children: view.body },
      (n) => n.tag === "input" && n.attrs.type === "radio",
    );
    const checked = radios.filter((r) => r.attrs.checked === true);
    assert.equal(checked.length, 0);

    const html = renderNodes(view.body);
    assert.match(html, /Current choice: Never ask/);

    const { hidden } = formsByAction(view).get(APPROVAL_SCOPE_SUBMIT_ACTION);
    const missing = submitApprovalScopeForm(hidden, reopened);
    assert.equal(missing.status, "invalid");
    assert.equal(missing.message, "Choose an approval setting.");
    assert.equal(missing.view.announcement, "Choose an approval setting.");

    const updated = submitApprovalScopeForm(
      { ...hidden, setting: ["one-time"] },
      reopened,
    );
    assert.equal(updated.status, "proposed");
    assert.equal(updated.proposal.previous, "never-ask");
    assert.equal(updated.proposal.setting, "one-time");
  }
});

test("switching from a belt to a skill rejects stale submissions and cancellations from the belt screen", () => {
  const beltTarget = targetFor("belt", {
    reviewId: "review-belt-10",
    subjectId: "belt:web-check",
    subjectName: "Web check",
    current: "never-ask",
  });
  const beltView = approvalScopeFormView(beltTarget);
  const beltForms = formsByAction(beltView);
  const beltSubmit = {
    ...beltForms.get(APPROVAL_SCOPE_SUBMIT_ACTION).hidden,
    setting: ["never-ask"],
  };
  const beltCancel = {
    ...beltForms.get(APPROVAL_SCOPE_CANCEL_ACTION).hidden,
  };

  const skillTarget = targetFor("skill", {
    reviewId: "review-skill-11",
    subjectId: "skill:site-check",
    subjectName: "Site check",
    current: null,
  });

  for (const stalePayload of [beltSubmit, beltCancel]) {
    const result = submitApprovalScopeForm(stalePayload, skillTarget);
    assert.equal(result.status, "stale");
    assert.match(result.message, /out of date/i);
    assert.equal(result.view.announcement, result.message);
    assert.match(renderNodes(result.view.body), /Site check/);
    assert.doesNotMatch(renderNodes(result.view.body), /Web check/);
    assert.deepEqual(accessibilityProblems(result.view), []);
  }

  // Mismatched scope or subjectId alone also fails even if reviewId matches.
  const mismatchedScope = submitApprovalScopeForm(
    {
      action: [APPROVAL_SCOPE_SUBMIT_ACTION],
      reviewId: [skillTarget.reviewId],
      scope: ["belt"],
      subjectId: [skillTarget.subjectId],
      setting: ["one-time"],
    },
    skillTarget,
  );
  assert.equal(mismatchedScope.status, "stale");

  const mismatchedSubject = submitApprovalScopeForm(
    {
      action: [APPROVAL_SCOPE_SUBMIT_ACTION],
      reviewId: [skillTarget.reviewId],
      scope: [skillTarget.scope],
      subjectId: ["skill:other-skill"],
      setting: ["one-time"],
    },
    skillTarget,
  );
  assert.equal(mismatchedSubject.status, "stale");
});

test("explicit cancellation succeeds only for the active target and proposes nothing", () => {
  const target = targetFor("provider", { current: "one-time-plus-updates" });
  const view = approvalScopeFormView(target);
  const cancelHidden = formsByAction(view).get(
    APPROVAL_SCOPE_CANCEL_ACTION,
  ).hidden;

  const result = submitApprovalScopeForm(cancelHidden, target);
  assert.equal(result.status, "cancelled");
  assert.equal("proposal" in result, false);
  assert.match(result.message, /no approval preference was changed/i);
  assert.equal(result.view.announcement, result.message);
  assert.deepEqual(accessibilityProblems(result.view), []);
});

test("missing, repeated, or unsupported selections and actions return readable validation messages", () => {
  const target = targetFor("source");
  const { hidden } = formsByAction(approvalScopeFormView(target)).get(
    APPROVAL_SCOPE_SUBMIT_ACTION,
  );

  for (const payload of [
    hidden,
    { ...hidden, setting: [] },
    { ...hidden, setting: ["one-time", "never-ask"] },
    { ...hidden, setting: ["always-allow"] },
    { ...hidden, action: ["unknown-action"], setting: ["one-time"] },
    { ...hidden, action: [], setting: ["one-time"] },
    null,
    [],
  ]) {
    const result = submitApprovalScopeForm(payload, target);
    assert.equal(result.status, "invalid");
    assert.ok(result.message.length > 0);
    assert.equal(result.view.announcement, result.message);
    assert.deepEqual(accessibilityProblems(result.view), []);
  }
});

test("escapes HTML and strips control characters from display text without altering binding", () => {
  const target = targetFor("organization", {
    subjectName: "Acme\u202e <script>alert(1)</script>",
    subjectId: "org:acme",
  });
  const view = approvalScopeFormView(target);
  const html = renderNodes(view.body);
  assert.doesNotMatch(html, /<script>/);
  assert.doesNotMatch(html, /\u202e/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.deepEqual(accessibilityProblems(view), []);

  const { hidden } = formsByAction(view).get(APPROVAL_SCOPE_SUBMIT_ACTION);
  const result = submitApprovalScopeForm(
    { ...hidden, setting: ["one-time"] },
    target,
  );
  assert.equal(result.status, "proposed");
  assert.equal(result.proposal.subjectId, target.subjectId);
});
