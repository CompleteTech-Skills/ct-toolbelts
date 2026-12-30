import test from "node:test";
import assert from "node:assert/strict";
import { approvalChoices } from "../packages/picker/src/approval-choices.ts";
import {
  APPROVAL_SCOPE_CANCEL_ACTION,
  APPROVAL_SCOPE_SUBMIT_ACTION,
  approvalScopeFormView,
  submitApprovalScopeForm,
} from "../packages/picker/src/approval-scope-form.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const scopes = ["skill", "belt", "provider", "source", "organization"];

function collect(node, predicate, result = []) {
  if (typeof node === "string") return result;
  if (predicate(node)) result.push(node);
  for (const child of node.children) collect(child, predicate, result);
  return result;
}

function targetFor(scope, current = null) {
  return {
    reviewId: `review-${scope}`,
    scope,
    subjectId: `${scope}:sample`,
    subjectName: `Sample ${scope}`,
    current,
  };
}

function formFields(view, action) {
  const forms = collect(
    { tag: "root", attrs: {}, children: view.body },
    (node) => node.tag === "form",
  );
  const form = forms.find((candidate) =>
    collect(candidate, (node) => node.tag === "input").some(
      (input) => input.attrs.name === "action" && input.attrs.value === action,
    ),
  );
  assert.ok(form);
  const fields = {};
  for (const input of collect(form, (node) => node.tag === "input")) {
    if (typeof input.attrs.name !== "string") continue;
    fields[input.attrs.name] ??= [];
    fields[input.attrs.name].push(String(input.attrs.value ?? ""));
  }
  return fields;
}

test("fresh and returning targets distinguish a default from a saved approval across every scope", () => {
  for (const scope of scopes) {
    const choices = approvalChoices(scope);
    const fresh = targetFor(scope);
    const freshView = approvalScopeFormView(fresh);
    const freshHtml = renderNodes(freshView.body);
    assert.match(freshHtml, /No saved preference/i);
    assert.match(
      freshHtml,
      new RegExp(`${choices[0].label}.*starting point`, "i"),
    );

    const freshRadios = collect(
      { tag: "root", attrs: {}, children: freshView.body },
      (node) => node.tag === "input" && node.attrs.type === "radio",
    );
    assert.deepEqual(
      freshRadios
        .filter((radio) => radio.attrs.checked)
        .map((radio) => radio.attrs.value),
      ["one-time"],
    );

    for (const choice of choices) {
      const returning = targetFor(scope, choice.setting);
      const returningView = approvalScopeFormView(returning);
      const returningHtml = renderNodes(returningView.body);
      assert.match(
        returningHtml,
        new RegExp(`Saved preference: ${choice.label}`, "i"),
      );
      if (scope === "skill" && choice.setting === "never-ask") {
        assert.match(returningHtml, /unavailable for a single skill/i);
      }
      const radios = collect(
        { tag: "root", attrs: {}, children: returningView.body },
        (node) => node.tag === "input" && node.attrs.type === "radio",
      );
      const checked = radios.filter((radio) => radio.attrs.checked);
      assert.deepEqual(
        checked.map((radio) => radio.attrs.value),
        choice.setting === "never-ask" ? [] : [choice.setting],
      );
    }
  }

  const unavailableSkill = approvalScopeFormView(
    targetFor("skill", "never-ask"),
  );
  assert.match(
    renderNodes(unavailableSkill.body),
    /Saved preference: Never ask\. This choice is unavailable for a single skill/i,
  );
  const unavailableRadios = collect(
    { tag: "root", attrs: {}, children: unavailableSkill.body },
    (node) => node.tag === "input" && node.attrs.type === "radio",
  );
  assert.equal(
    unavailableRadios.some((radio) => radio.attrs.checked),
    false,
  );
});

test("Never ask stays unselected and its download explanation remains visible", () => {
  for (const scope of scopes.slice(1)) {
    const view = approvalScopeFormView(targetFor(scope));
    const html = renderNodes(view.body);
    assert.match(html, /Never ask/);
    assert.match(html, /downloads and loads new items/i);
    const radios = collect(
      { tag: "root", attrs: {}, children: view.body },
      (node) => node.tag === "input" && node.attrs.type === "radio",
    );
    assert.equal(
      radios.find((radio) => radio.attrs.value === "never-ask").attrs.checked,
      undefined,
    );
  }
});

test("invalid submission and cancellation do not change a saved preference", () => {
  const target = targetFor("provider", "one-time-plus-updates");
  const before = structuredClone(target);
  const view = approvalScopeFormView(target);
  const submit = formFields(view, APPROVAL_SCOPE_SUBMIT_ACTION);
  const cancel = formFields(view, APPROVAL_SCOPE_CANCEL_ACTION);

  const invalid = submitApprovalScopeForm(
    { ...submit, setting: ["never-ask", "one-time"] },
    target,
  );
  assert.equal(invalid.status, "invalid");
  assert.equal("proposal" in invalid, false);
  assert.deepEqual(target, before);

  const cancelled = submitApprovalScopeForm(cancel, target);
  assert.equal(cancelled.status, "cancelled");
  assert.equal("proposal" in cancelled, false);
  assert.deepEqual(target, before);
});
