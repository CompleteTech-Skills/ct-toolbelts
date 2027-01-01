import assert from "node:assert/strict";
import test from "node:test";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { approvalChoices } from "../packages/picker/src/approval-choices.ts";
import {
  APPROVAL_SCOPE_CANCEL_ACTION as cancel,
  APPROVAL_SCOPE_SUBMIT_ACTION as propose,
} from "../packages/picker/src/approval-scope-form.ts";
import {
  CHOICE_NEW_MEMBER_OPEN_ACTION as compare,
  CHOICE_NEW_MEMBER_RETURN_ACTION as back,
  choiceNewMemberDraftReturnView,
  handleChoiceNewMemberDraftAction,
} from "../packages/picker/src/choice-new-member-draft-return.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const belt = Object.freeze({
  reviewId: "review-a",
  scope: "belt",
  subjectId: "belt:release",
  subjectName: "Release tools",
  current: null,
});

function elements(nodes, tag) {
  return nodes.flatMap((node) =>
    typeof node === "string"
      ? []
      : [...(node.tag === tag ? [node] : []), ...elements(node.children, tag)],
  );
}

function visibleText(nodes) {
  return nodes
    .map((node) =>
      typeof node === "string" ? node : visibleText(node.children),
    )
    .join(" ");
}

// Use the form's binding and only the clicked submitter, as the picker does.
function fields(page, action, choice) {
  for (const form of elements(page.view.body, "form")) {
    const inputs = elements(form.children, "input");
    const hidden = inputs.filter((input) => input.attrs.type === "hidden");
    const button = elements(form.children, "button").find(({ attrs }) =>
      attrs.name === "action"
        ? attrs.value === action
        : hidden.some(
            ({ attrs }) => attrs.name === "action" && attrs.value === action,
          ),
    );
    if (!button) continue;
    const values = {};
    for (const { attrs } of [...inputs, button]) {
      if (!attrs.name) continue;
      if (
        attrs.type === "radio" &&
        !(choice === undefined ? attrs.checked : attrs.value === choice)
      )
        continue;
      (values[attrs.name] ??= []).push(attrs.value);
    }
    if (action === compare) assert.equal(button.attrs.formnovalidate, true);
    assert.deepEqual(values.action, [action]);
    return values;
  }
  assert.fail(`Missing action ${action}`);
}

function navigate(page, action, choice) {
  const result = handleChoiceNewMemberDraftAction(
    page.state,
    fields(page, action, choice),
  );
  assert.deepEqual(accessibilityProblems(result.view), []);
  assert.equal(result.proposal, null);
  return result;
}

function checkForm(page, target, checked) {
  assert.equal(page.state.mode, "form");
  assert.deepEqual(accessibilityProblems(page.view), []);
  const radios = elements(page.view.body, "input").filter(
    ({ attrs }) => attrs.type === "radio",
  );
  const choices = approvalChoices(target.scope);
  assert.deepEqual(
    radios.map(({ attrs }) => attrs.value),
    choices.map(({ setting }) => setting),
  );
  assert.deepEqual(
    radios.filter(({ attrs }) => attrs.checked).map(({ attrs }) => attrs.value),
    checked,
  );
  for (const [index, radio] of radios.entries()) {
    const label = elements(page.view.body, "label").find(
      ({ attrs }) => attrs.for === radio.attrs.id,
    );
    assert.equal(label.children.join(""), choices[index].label);
    assert.ok(renderNodes(page.view.body).includes(choices[index].sentence));
  }
  for (const action of [compare, propose, cancel]) {
    const values = fields(page, action);
    for (const key of ["reviewId", "scope", "subjectId"])
      assert.deepEqual(values[key], [target[key]]);
  }
}

test("a belt draft survives comparing an existing item, an update and a new member", () => {
  const initial = choiceNewMemberDraftReturnView(belt);
  checkForm(initial, belt, ["one-time"]);
  const reading = navigate(initial, compare, "one-time-plus-updates");
  assert.equal(reading.state.mode, "examples");
  assert.equal(reading.state.draft.setting, "one-time-plus-updates");
  assert.equal(initial.state.draft, null);
  const html = renderNodes(reading.view.body);
  assert.match(html, /hypothetical/i);
  assert.match(html, /same version/i);
  assert.match(html, /loads without asking again/i);
  assert.match(html, /changelog-check/);
  assert.match(html, /1\.2\.0/);
  assert.match(html, /1\.3\.0/);
  assert.match(html, /commit-summary/);
  assert.match(html, /2\.0\.0/);
  assert.match(html, /failed security (check|scan).*paus/i);
  assert.match(
    html,
    /Never ask includes downloading and loading new items from this belt/,
  );
  assert.doesNotMatch(html, /type="radio"|name="setting"|set-approval-choice/);
  const rows = elements(reading.view.body, "li");
  const choices = approvalChoices("belt");
  assert.equal(rows.length, choices.length);
  for (const [index, choice] of choices.entries()) {
    const row = rows[index];
    assert.equal(
      elements(row.children, "strong")[0].children.join(""),
      choice.label,
    );
    const text = visibleText(row.children);
    assert.ok(text.includes(choice.sentence));
    assert.match(
      text,
      choice.setting === "one-time"
        ? /1\.3\.0.*asks before loading/
        : /1\.3\.0.*loads with a warning/,
    );
    assert.match(
      text,
      choice.setting === "never-ask"
        ? /Download: downloads without asking again.*Load: loads without asking again/
        : /Download: asks before downloading.*Load: asks before loading/,
    );
  }

  const returned = navigate(reading, back);
  assert.equal(returned.status, "returned");
  assert.deepEqual(returned.state.draft, reading.state.draft);
  assert.match(returned.view.announcement, /One time plus updates/);
  checkForm(returned, belt, ["one-time-plus-updates"]);
  const explicit = handleChoiceNewMemberDraftAction(
    returned.state,
    fields(returned, propose),
  );
  assert.equal(explicit.status, "proposed");
  assert.equal(explicit.proposal.subjectId, belt.subjectId);
  assert.equal(explicit.proposal.setting, "one-time-plus-updates");
  assert.equal(belt.current, null);
});

test("a belt becoming a single skill rebuilds the open examples and drops Never ask", () => {
  const reading = navigate(
    choiceNewMemberDraftReturnView(belt),
    compare,
    "never-ask",
  );
  const skill = { ...belt, scope: "skill", subjectName: "Site helper" };
  const changed = handleChoiceNewMemberDraftAction(
    reading.state,
    fields(reading, back),
    skill,
  );
  assert.equal(changed.status, "subject-changed");
  assert.equal(changed.state.mode, "examples");
  assert.equal(changed.state.draft, null);
  assert.equal(changed.proposal, null);
  assert.deepEqual(accessibilityProblems(changed.view), []);
  const html = renderNodes(changed.view.body);
  assert.match(html, /Site helper/);
  assert.match(html, /site-check/);
  assert.match(html, /single skill cannot/i);
  assert.doesNotMatch(
    html,
    /commit-summary|changelog-check|downloads and loads new items|never-ask/i,
  );
  const returned = navigate(changed, back);
  checkForm(returned, skill, ["one-time"]);
  for (const action of [compare, propose]) {
    const invalid = handleChoiceNewMemberDraftAction(returned.state, {
      ...fields(returned, action),
      setting: ["never-ask"],
    });
    assert.equal(invalid.status, "invalid");
    assert.equal(invalid.proposal, null);
    assert.equal(invalid.state.draft, null);
  }
});

test("a draft cannot follow a display name to another belt or review", () => {
  const reading = navigate(
    choiceNewMemberDraftReturnView(belt),
    compare,
    "one-time-plus-updates",
  );
  for (const next of [
    { ...belt, subjectId: "belt:second" },
    { ...belt, reviewId: "review-b" },
  ]) {
    const switched = handleChoiceNewMemberDraftAction(reading.state, {}, next);
    assert.equal(switched.state.draft, null);
    assert.equal(switched.state.mode, "examples");
    assert.match(
      renderNodes(switched.view.body),
      /same display name|another review/i,
    );
    for (const key of ["subjectId", "reviewId"]) {
      assert.ok(visibleText(switched.view.body).includes(next[key]));
      assert.deepEqual(fields(switched, back)[key], [next[key]]);
    }
    for (const action of [back, cancel]) {
      const stale = handleChoiceNewMemberDraftAction(
        switched.state,
        fields(reading, action),
      );
      assert.equal(stale.status, "stale");
      assert.equal(stale.state.mode, "examples");
      assert.equal(stale.proposal, null);
    }
    checkForm(navigate(switched, back), next, ["one-time"]);
  }
});

test("opening an existing draft checks its binding and keeps the saved preference separate", () => {
  const target = { ...belt, current: "one-time-plus-updates" };
  const draft = Object.freeze({ ...belt, setting: "one-time" });
  const initial = choiceNewMemberDraftReturnView(target, draft);
  checkForm(initial, target, ["one-time"]);
  const reading = navigate(initial, compare);
  assert.ok(
    visibleText(reading.view.body).includes("Your unsent draft is “One time”."),
  );
  const returned = navigate(reading, back);
  checkForm(returned, target, ["one-time"]);
  assert.match(
    visibleText(returned.view.body),
    /Saved preference: One time plus updates/,
  );
  const stale = choiceNewMemberDraftReturnView(target, {
    ...draft,
    subjectId: "belt:other",
  });
  assert.equal(stale.state.draft, null);
  checkForm(stale, target, ["one-time-plus-updates"]);
});

test("reading with no initial choice never creates an unsent draft", () => {
  for (const current of [null, "never-ask"]) {
    const target = { ...belt, current };
    const initial = choiceNewMemberDraftReturnView(target);
    const reading = navigate(
      initial,
      compare,
      current === null ? null : undefined,
    );
    assert.equal(reading.state.draft, null);
    assert.match(renderNodes(reading.view.body), /no (draft )?choice/i);
    const returned = navigate(reading, back);
    assert.equal(returned.state.draft, null);
    assert.match(returned.view.announcement, /without a draft/i);
    checkForm(returned, target, current === null ? ["one-time"] : []);
  }
});

test("Never ask remains a draft only and requires a fresh choice on return", () => {
  for (const scope of ["belt", "provider", "source", "organization"]) {
    const target = { ...belt, scope, subjectId: scope + ":docs" };
    const reading = navigate(
      choiceNewMemberDraftReturnView(target),
      compare,
      "never-ask",
    );
    assert.match(
      renderNodes(reading.view.body),
      new RegExp(
        `Never ask includes downloading and loading new items from this ${scope}`,
      ),
    );
    const returned = navigate(reading, back);
    assert.equal(returned.state.draft.setting, "never-ask");
    checkForm(returned, target, []);
    const missing = handleChoiceNewMemberDraftAction(
      returned.state,
      fields(returned, propose),
    );
    assert.equal(missing.status, "invalid");
    assert.equal(missing.proposal, null);
  }
});

test("cancelling from the walkthrough or the form clears the draft only", () => {
  const target = Object.freeze({ ...belt, current: "one-time" });
  const reading = navigate(
    choiceNewMemberDraftReturnView(target),
    compare,
    "one-time-plus-updates",
  );
  for (const page of [reading, navigate(reading, back)]) {
    const cancelled = navigate(page, cancel);
    assert.equal(cancelled.status, "cancelled");
    assert.equal(cancelled.state.draft, null);
    checkForm(cancelled, target, ["one-time"]);
    assert.equal(target.current, "one-time");
  }
});

test("malformed or out-of-date actions cannot replace a draft or propose from examples", () => {
  const initial = choiceNewMemberDraftReturnView(belt);
  const reading = navigate(initial, compare, "one-time-plus-updates");
  const returned = navigate(reading, back);
  const open = fields(returned, compare);
  for (const values of [
    { ...open, setting: ["one-time", "never-ask"] },
    { ...open, action: [compare, propose] },
    { ...open, reviewId: [] },
    { ...open, subjectId: [belt.subjectId, belt.subjectId] },
    { ...open, scope: ["skill"] },
    { ...fields(returned, propose), subjectId: ["belt:other"] },
  ]) {
    const result = handleChoiceNewMemberDraftAction(returned.state, values);
    assert.ok(["invalid", "stale"].includes(result.status));
    assert.deepEqual(result.state.draft, returned.state.draft);
    assert.equal(result.proposal, null);
  }
  const rejected = handleChoiceNewMemberDraftAction(
    reading.state,
    fields(returned, propose),
  );
  assert.equal(rejected.status, "invalid");
  assert.equal(rejected.proposal, null);
  assert.deepEqual(rejected.state, reading.state);
});
