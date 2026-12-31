import assert from "node:assert/strict";
import test from "node:test";
import { discloseApprovalOperations } from "../packages/core/src/approval-operation-disclosure.ts";
import { approvalChoiceRecapSection } from "../packages/picker/src/approval-choice-recap.ts";
import { APPROVAL_SCOPE_SUBMIT_ACTION } from "../packages/picker/src/approval-scope-form.ts";
import {
  approvalChoiceScopeSwitchView,
  submitApprovalChoiceAfterScopeSwitch,
} from "../packages/picker/src/approval-choice-scope-switch.ts";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";

function elements(node, predicate, found = []) {
  if (typeof node === "string") return found;
  if (predicate(node)) found.push(node);
  for (const child of node.children) elements(child, predicate, found);
  return found;
}

function formValues(view) {
  const form = elements(
    { tag: "root", attrs: {}, children: view.body },
    (node) =>
      node.tag === "form" &&
      elements(
        node,
        (child) => child.tag === "input" && child.attrs.name === "action",
      ).some((input) => input.attrs.value === APPROVAL_SCOPE_SUBMIT_ACTION),
  )[0];
  assert.ok(form, "rendered submit form exists");
  const values = {};
  for (const input of elements(form, (node) => node.tag === "input")) {
    if (typeof input.attrs.name !== "string") continue;
    if (input.attrs.type === "hidden") {
      values[input.attrs.name] = [String(input.attrs.value)];
    }
    if (input.attrs.type === "radio" && input.attrs.checked === true) {
      values[input.attrs.name] = [String(input.attrs.value)];
    }
  }
  return { form, values };
}

function radios(view) {
  return elements(
    { tag: "root", attrs: {}, children: view.body },
    (node) => node.tag === "input" && node.attrs.type === "radio",
  );
}

function target(scope, subjectId, subjectName, current = null) {
  return {
    reviewId: "review-walkthrough",
    scope,
    subjectId,
    subjectName,
    current,
  };
}

function hypothetical(scope, setting, operation, scenario) {
  const isNewItem = scenario === "new-member";
  const itemId = isNewItem ? "skill:new-member" : "skill:existing-member";
  const approvedItemId = "skill:existing-member";
  const scopeId = scope === "skill" ? itemId : `${scope}:team-tools`;
  const broad = setting === "never-ask";
  const currentVersion = scenario === "later-version" ? "v2" : "v1";
  return discloseApprovalOperations({
    [operation]: {
      operation,
      scope,
      scopeId,
      setting,
      itemId,
      currentVersion,
      isNewItem,
      scan: "passed",
      evidence: {
        valid: true,
        scope,
        scopeId,
        setting,
        operations: broad ? ["load"] : ["download", "load"],
        ...(broad
          ? { observedVersions: [{ itemId: approvedItemId, version: "v1" }] }
          : { itemId: approvedItemId, approvedVersion: "v1" }),
      },
    },
  }).find((row) => row.operation === operation);
}

test("walks rendered approval form, examples, decisions, and recap across scope switches", () => {
  const belt = target("belt", "belt:team-tools", "Team tools");
  const firstMember = target("skill", "skill:existing-member", "Writer");
  const sameNameMember = target("skill", "skill:other-writer", "Writer");

  const firstBeltView = approvalChoiceScopeSwitchView(belt, belt);
  const { values: initialValues } = formValues(firstBeltView.view);
  assert.equal(initialValues.setting[0], "one-time");
  assert.deepEqual(
    radios(firstBeltView.view).map((radio) => radio.attrs.value),
    ["one-time", "one-time-plus-updates", "never-ask"],
  );
  const beltCopy = renderPage(firstBeltView.view);
  assert.match(beltCopy, /also downloads and loads new items from this belt/i);
  assert.match(beltCopy, /New item from this belt/i);

  const memberForm = approvalChoiceScopeSwitchView(belt, firstMember);
  const { values: memberValues } = formValues(memberForm.view);
  const chosenMemberValues = {
    ...memberValues,
    setting: ["one-time-plus-updates"],
  };
  const switchedToMember = submitApprovalChoiceAfterScopeSwitch(
    chosenMemberValues,
    belt,
    firstMember,
  );
  assert.equal(switchedToMember.submission.status, "proposed");
  assert.equal(
    switchedToMember.submission.proposal.setting,
    "one-time-plus-updates",
  );
  const memberPage = renderPage(switchedToMember.view);
  assert.match(memberPage, /One time plus updates/);
  assert.equal(
    radios(switchedToMember.view).some(
      (radio) => radio.attrs.value === "never-ask",
    ),
    false,
  );
  assert.deepEqual(
    radios(switchedToMember.view).map((radio) => radio.attrs.value),
    ["one-time", "one-time-plus-updates"],
  );

  for (const [setting, expected] of [
    ["one-time", ["allowed", "approval-required", "approval-required"]],
    [
      "one-time-plus-updates",
      ["allowed", "update-warning", "approval-required"],
    ],
    ["never-ask", ["allowed", "update-warning", "allowed"]],
  ]) {
    const outcomes = [
      hypothetical("belt", setting, "download", "current-version").status,
      hypothetical("belt", setting, "download", "later-version").status,
      hypothetical("belt", setting, "download", "new-member").status,
    ];
    assert.deepEqual(
      outcomes,
      expected,
      `${setting}: current, later, new member`,
    );
  }

  const recap = renderNodes([
    approvalChoiceRecapSection([
      {
        scope: "belt",
        scopeLabel: "Belt · Team tools",
        subjectName: "Writer",
        setting: "never-ask",
      },
      {
        scope: "skill",
        scopeLabel: "Individual skill · existing-member",
        subjectName: "Writer",
        setting: switchedToMember.submission.proposal.setting,
      },
      {
        scope: "skill",
        scopeLabel: "Individual skill · other-writer",
        subjectName: "Writer",
        setting: null,
      },
    ]),
  ]);
  assert.match(recap, /Belt · Team tools: Writer/);
  assert.match(recap, /Individual skill · existing-member: Writer/);
  assert.match(recap, /Individual skill · other-writer: Writer/);
  assert.match(recap, /No choice yet\. This entry is unanswered\./);
  assert.doesNotMatch(recap, /<form\b|<button\b|<input\b/i);

  const returned = approvalChoiceScopeSwitchView(belt, belt, {
    returningAfterCancel: true,
  });
  const { values: returnedValues } = formValues(returned.view);
  assert.equal(returnedValues.setting[0], "one-time");
  assert.equal(
    radios(returned.view).some(
      (radio) =>
        radio.attrs.value === "never-ask" && radio.attrs.checked === true,
    ),
    false,
  );
  assert.match(renderPage(returned.view), /Never ask is not selected/i);

  const sameNameView = approvalChoiceScopeSwitchView(
    firstMember,
    sameNameMember,
  );
  assert.match(
    renderPage(sameNameView.view),
    /different skill with the same display name/i,
  );
  assert.equal(sameNameView.transition.sameDisplayNameDifferentSubject, true);
});
