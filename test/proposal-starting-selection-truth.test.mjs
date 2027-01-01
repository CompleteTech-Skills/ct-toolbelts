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

function elements(node, predicate, found = []) {
  if (typeof node === "string") return found;
  if (predicate(node)) found.push(node);
  for (const child of node.children) elements(child, predicate, found);
  return found;
}

function target(scope) {
  return {
    reviewId: `review-${scope}`,
    scope,
    subjectId: `${scope}:example`,
    subjectName: `Example ${scope}`,
    current: null,
  };
}

function forms(view) {
  const result = new Map();
  for (const form of elements(
    { tag: "root", attrs: {}, children: view.body },
    (node) => node.tag === "form",
  )) {
    const inputs = elements(
      form,
      (node) => node.tag === "input" && node.attrs.type === "hidden",
    );
    const fields = {};
    for (const input of inputs) {
      fields[input.attrs.name] ??= [];
      fields[input.attrs.name].push(input.attrs.value);
    }
    result.set(fields.action?.[0], fields);
  }
  return result;
}

function radios(view) {
  return elements(
    { tag: "root", attrs: {}, children: view.body },
    (node) => node.tag === "input" && node.attrs.type === "radio",
  );
}

function assertChecked(view, expected) {
  assert.deepEqual(
    radios(view)
      .filter((input) => input.attrs.checked === true)
      .map((input) => input.attrs.value),
    expected,
  );
  assert.ok(
    radios(view)
      .filter((input) => input.attrs.value === "never-ask")
      .every((input) => input.attrs.checked !== true),
  );
}

test("draft status matches checked radios through display, recovery, and cancel", async (t) => {
  for (const scope of scopes) {
    await t.test(scope, () => {
      const activeTarget = target(scope);
      for (const formId of [undefined, "proposal-review"]) {
        const initial = approvalScopeFormView(activeTarget, {
          selected: "never-ask",
          ...(formId === undefined ? {} : { formId }),
        });
        const text = renderNodes(initial.body);
        assert.match(text, /No saved preference/);
        assert.match(text, /Previous draft: Never ask/);
        assert.match(text, /No choice is selected/);
        assert.match(text, /fresh explicit choice/);
        assertChecked(initial, []);

        if (formId !== undefined) {
          const ids = radios(initial).map((input) => input.attrs.id);
          assert.ok(
            ids.every((id) => id.startsWith(`approval-${formId}-${scope}-`)),
          );
        }

        const choices = approvalChoices(scope);
        assert.equal(choices.length, scope === "skill" ? 2 : 3);
        const explanations = choices.map((choice) => choice.sentence).join(" ");
        if (scope === "skill") {
          assert.doesNotMatch(explanations, /Never ask/);
        } else {
          assert.match(explanations, /downloads and loads new items/);
        }

        const hidden = forms(initial).get(APPROVAL_SCOPE_SUBMIT_ACTION);
        const invalid = submitApprovalScopeForm(hidden, activeTarget);
        assert.equal(invalid.status, "invalid");
        assertChecked(invalid.view, ["one-time"]);
        assert.match(renderNodes(invalid.view.body), /No saved preference/);

        const cancelFields = forms(initial).get(APPROVAL_SCOPE_CANCEL_ACTION);
        const cancelled = submitApprovalScopeForm(cancelFields, activeTarget);
        assert.equal(cancelled.status, "cancelled");
        assertChecked(cancelled.view, ["one-time"]);
        assert.match(
          renderNodes(cancelled.view.body),
          /No approval preference was changed/,
        );
      }
    });
  }
});

test("saved preference, prior draft, and current selection remain distinct", () => {
  const activeTarget = { ...target("belt"), current: "one-time-plus-updates" };
  const view = approvalScopeFormView(activeTarget, { selected: "never-ask" });
  const text = renderNodes(view.body);
  assert.match(text, /Saved preference: One time plus updates/);
  assertChecked(view, []);
});
