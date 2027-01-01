import test from "node:test";
import assert from "node:assert/strict";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { approvalChoices } from "../packages/picker/src/approval-choices.ts";
import { APPROVAL_SCOPE_SUBMIT_ACTION } from "../packages/picker/src/approval-scope-form.ts";
import {
  choiceScopeExampleReturnView,
  submitChoiceScopeExampleReturn,
} from "../packages/picker/src/choice-scope-example-return.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function target(scope, subjectId, subjectName, current = null) {
  return { reviewId: "review-local", scope, subjectId, subjectName, current };
}

function elements(node, predicate, result = []) {
  if (typeof node === "string") return result;
  if (predicate(node)) result.push(node);
  for (const child of node.children) elements(child, predicate, result);
  return result;
}

function radioValues(view) {
  return elements(
    { tag: "root", attrs: {}, children: view.body },
    (node) => node.tag === "input" && node.attrs.type === "radio",
  ).map((input) => input.attrs.value);
}

function submittedFields(view, setting) {
  const form = elements(
    { tag: "root", attrs: {}, children: view.body },
    (node) => node.tag === "form",
  ).find((entry) =>
    entry.children.some(
      (node) =>
        node.tag === "input" &&
        node.attrs.value === APPROVAL_SCOPE_SUBMIT_ACTION,
    ),
  );
  const fields = {};
  for (const input of elements(form, (node) => node.tag === "input")) {
    const name = input.attrs.name;
    if (typeof name === "string") fields[name] = [String(input.attrs.value)];
  }
  fields.setting = [setting];
  return fields;
}

test("returning from an example refreshes same-name belt and skill choices, focus, and draft binding", () => {
  const belt = target("belt", "belt:review", "Review", "one-time");
  const skill = target("skill", "skill:review", "Review", null);

  const toBelt = choiceScopeExampleReturnView(belt, belt, "update");
  assert.deepEqual(accessibilityProblems(toBelt.view), []);
  assert.match(renderNodes(toBelt.view.body), /These examples use Review/);
  assert.deepEqual(radioValues(toBelt.view), [
    "one-time",
    "one-time-plus-updates",
    "never-ask",
  ]);
  assert.equal(toBelt.focusId, "approval-belt-one-time");

  const overridden = choiceScopeExampleReturnView(belt, skill, "new-sibling", {
    examples: { approvedVersion: "2.3.0", nextVersion: "2.4.0" },
  });
  const overriddenHtml = renderNodes(overridden.view.body);
  assert.match(overriddenHtml, /version 2\.3\.0 and an update to 2\.4\.0/);

  const toSkill = choiceScopeExampleReturnView(belt, skill, "new-sibling", {
    draft: {
      reviewId: belt.reviewId,
      scope: belt.scope,
      subjectId: belt.subjectId,
      subjectName: belt.subjectName,
      setting: "one-time-plus-updates",
    },
  });
  const skillHtml = renderNodes(toSkill.view.body);
  assert.match(skillHtml, /These examples use Review/);
  assert.match(skillHtml, /Same version/);
  const scenarioSection = elements(
    { tag: "root", attrs: {}, children: toSkill.view.body },
    (node) => node.tag === "section",
  )[0];
  assert.doesNotMatch(
    renderNodes([scenarioSection]),
    /New item from this skill|Never ask/,
  );
  assert.deepEqual(radioValues(toSkill.view), [
    "one-time",
    "one-time-plus-updates",
  ]);
  assert.equal(toSkill.transition.draftCleared, true);
  assert.equal(toSkill.transition.activeDraft, null);
  assert.equal(toSkill.focusId, "approval-skill-one-time");
  assert.match(skillHtml, /label for="approval-example-subject"/);
  assert.match(skillHtml, /label for="approval-example-scenario"/);
  assert.equal(
    elements(
      { tag: "root", attrs: {}, children: toSkill.view.body },
      (node) => node.tag === "input" && node.attrs.type === "radio",
    ).some((input) => input.attrs.value === "never-ask"),
    false,
  );

  const submitted = submitChoiceScopeExampleReturn(
    submittedFields(toSkill.view, "one-time-plus-updates"),
    belt,
    skill,
  );
  assert.equal(submitted.submission.status, "proposed");
  assert.deepEqual(submitted.submission.proposal, {
    reviewId: skill.reviewId,
    scope: "skill",
    subjectId: "skill:review",
    subjectName: "Review",
    previous: null,
    setting: "one-time-plus-updates",
  });

  const backToBelt = choiceScopeExampleReturnView(skill, belt, "new-sibling");
  const beltHtml = renderNodes(backToBelt.view.body);
  assert.match(beltHtml, /These examples use Review/);
  assert.match(beltHtml, /new item from this belt/i);
  assert.deepEqual(radioValues(backToBelt.view), [
    "one-time",
    "one-time-plus-updates",
    "never-ask",
  ]);
  assert.equal(backToBelt.focusId, "approval-belt-one-time");
});

test("returning to organization describes new downloads and never preselects Never ask", () => {
  const belt = target("belt", "belt:review", "Review");
  const org = target("organization", "org:review", "Review");
  const returned = choiceScopeExampleReturnView(belt, org, "new-sibling");
  const html = renderNodes(returned.view.body);
  assert.deepEqual(
    radioValues(returned.view),
    approvalChoices("organization").map((choice) => choice.setting),
  );
  assert.match(html, /downloads and loads new items from this organization/i);
  assert.match(
    html,
    /downloads a new item from this organization without asking again/i,
  );
  assert.equal(returned.transition.neverAskPreselected, false);
  assert.equal(returned.focusId, "approval-organization-one-time");
  assert.deepEqual(accessibilityProblems(returned.view), []);
});

test("active target wins shared IDs and receives example overrides", () => {
  const belt = target("belt", "shared", "Shared Belt");
  const skill = target("skill", "shared", "Shared Skill");
  const collision = choiceScopeExampleReturnView(belt, skill, "new-sibling");
  const collisionHtml = renderNodes(collision.view.body);
  assert.match(collisionHtml, /These examples use Shared Skill/);
  const scenarioSection = elements(
    { tag: "root", attrs: {}, children: collision.view.body },
    (node) => node.tag === "section",
  )[0];
  assert.doesNotMatch(
    renderNodes([scenarioSection]),
    /Never ask|new item from this belt/i,
  );

  const previousSkill = target("skill", "skill:shared", "Previous Skill");
  const activeBelt = target("belt", "belt:shared", "Active Belt");
  const overridden = choiceScopeExampleReturnView(
    previousSkill,
    activeBelt,
    "same-version",
    {
      examples: {
        itemId: "item-1",
        approvedVersion: "2.0.0",
        nextVersion: "2.1.0",
      },
    },
  );
  const overriddenHtml = renderNodes(overridden.view.body);
  assert.match(overriddenHtml, /These examples use Active Belt/);
  assert.match(overriddenHtml, /version 2\.0\.0 and an update to 2\.1\.0/);
  assert.match(overriddenHtml, /Previous Skill/);
});
