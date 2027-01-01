import assert from "node:assert/strict";
import test from "node:test";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  approvalChoiceOperationCopy,
  buildApprovalChoiceOperationCopy,
} from "../packages/picker/src/approval-choice-operation-copy.ts";
import { approvalChoiceRecapSection } from "../packages/picker/src/approval-choice-recap.ts";
import {
  approvalTargetKey,
  buildApprovalChoiceDisambiguation,
} from "../packages/picker/src/approval-choice-subject-disambiguation.ts";
import {
  CHOICE_EXPLANATION_OPEN_ACTION,
  CHOICE_EXPLANATION_RETURN_ACTION,
  createChoiceExplanationState,
  handleChoiceExplanationAction,
  renderChoiceExplanationPage,
} from "../packages/picker/src/choice-explanation-page.ts";
import { approvalChoiceRecapWithTargetLabels } from "../packages/picker/src/choice-recap-target-labels.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const SHARED_NAME = "Shared Atlas";
const REVIEW_ID = "review-namesake-scope-switch";

function makeTargets() {
  return {
    skill: {
      reviewId: REVIEW_ID,
      scope: "skill",
      subjectId: "skill:atlas",
      subjectName: SHARED_NAME,
      current: null,
    },
    provider: {
      reviewId: REVIEW_ID,
      scope: "provider",
      subjectId: "provider:atlas",
      subjectName: SHARED_NAME,
      current: null,
    },
    belt: {
      reviewId: REVIEW_ID,
      scope: "belt",
      subjectId: "belt:atlas",
      subjectName: SHARED_NAME,
      current: null,
    },
  };
}

function collectElements(node, predicate, out = []) {
  if (typeof node === "string") return out;
  if (predicate(node)) out.push(node);
  for (const child of node.children) collectElements(child, predicate, out);
  return out;
}

function textOf(node) {
  if (typeof node === "string") return node;
  return node.children.map(textOf).join("");
}

function rootOf(nodes) {
  return { tag: "root", attrs: {}, children: nodes };
}

function inspectRadioChoices(view) {
  const root = rootOf(view.body);
  const radios = collectElements(
    root,
    (node) => node.tag === "input" && node.attrs.type === "radio",
  );
  const labels = collectElements(root, (node) => node.tag === "label");
  const byId = new Map(
    collectElements(root, (node) => typeof node.attrs.id === "string").map(
      (node) => [node.attrs.id, node],
    ),
  );

  return radios.map((radio) => {
    const id = String(radio.attrs.id);
    const label = labels.find((candidate) => candidate.attrs.for === id);
    const describedBy =
      typeof radio.attrs["aria-describedby"] === "string"
        ? radio.attrs["aria-describedby"]
        : undefined;
    const descriptionNode = describedBy ? byId.get(describedBy) : undefined;
    return {
      id,
      value: radio.attrs.value,
      checked: radio.attrs.checked === true,
      label: label ? textOf(label).trim() : "",
      description: descriptionNode ? textOf(descriptionNode).trim() : "",
    };
  });
}

function inspectFieldsetLegend(view) {
  const legend = collectElements(
    rootOf(view.body),
    (node) => node.tag === "legend",
  )[0];
  return legend ? textOf(legend).trim() : "";
}

function assertReadOnlyResult(result) {
  assert.equal(result.neverAskPreselected, false);
  assert.equal(result.savesSettings, false);
  assert.equal(result.submitsApprovals, false);
  assert.equal(result.permissionWrites, 0);
}

function assertNoInteractiveControls(nodes) {
  const forbidden = collectElements(rootOf(nodes), (node) =>
    ["form", "button", "input", "select", "a"].includes(node.tag.toLowerCase()),
  );
  assert.deepEqual(forbidden, []);
}

test("explanation page switches skill -> provider -> belt -> skill for namesake subjects without preselecting never ask", () => {
  const { skill, provider, belt } = makeTargets();
  const availableTargets = [skill, provider, belt];
  const providerExample = {
    approvedVersion: "1.0.0-provider",
    nextVersion: "1.1.0-provider",
    siblingItemId: "provider:atlas-extra",
    siblingItemName: "provider-new-download-item",
  };
  const beltExample = {
    approvedVersion: "2.0.0-belt",
    nextVersion: "2.1.0-belt",
    siblingItemId: "belt:atlas-extra",
    siblingItemName: "belt-new-download-item",
  };

  // Start on the individual skill.
  const initialState = createChoiceExplanationState(skill, {
    availableTargets,
  });
  const initial = renderChoiceExplanationPage(initialState);
  assertReadOnlyResult(initial);
  assert.deepEqual(accessibilityProblems(initial.view), []);
  assert.equal(inspectFieldsetLegend(initial.view), "Approval for this skill");
  const initialRadios = inspectRadioChoices(initial.view);
  assert.deepEqual(
    initialRadios.map((radio) => radio.value),
    ["one-time", "one-time-plus-updates"],
  );
  assert.match(initialRadios[0].label, /One time/);
  assert.match(initialRadios[0].description, /when this skill changes/);
  assert.match(initialRadios[1].label, /One time plus updates/);
  assert.match(
    initialRadios[1].description,
    /Updates to this skill load with a warning/,
  );
  assert.match(
    initial.downloadConsequencesForNewMembers,
    /single skill cannot gain new members/i,
  );
  const initialText = renderNodes(initial.view.body);
  assert.match(initialText, /skill:atlas/);
  assert.match(initialText, /provider:atlas/);
  assert.match(initialText, /belt:atlas/);
  assert.doesNotMatch(
    initialText,
    /provider-new-download-item|belt-new-download-item/,
  );

  // Move to the namesake provider and open examples.
  const toProvider = handleChoiceExplanationAction(
    initial.state,
    {},
    { suppliedTarget: provider, examples: providerExample },
  );
  assertReadOnlyResult(toProvider);
  assert.equal(toProvider.status, "subject-changed");
  assert.equal(toProvider.transition.sameDisplayNameDifferentSubject, true);
  assert.deepEqual(toProvider.transition.addedSettings, ["never-ask"]);
  assert.deepEqual(accessibilityProblems(toProvider.view), []);
  assert.equal(
    inspectFieldsetLegend(toProvider.view),
    "Approval for this provider",
  );
  const providerRadios = inspectRadioChoices(toProvider.view);
  assert.deepEqual(
    providerRadios.map((radio) => radio.value),
    ["one-time", "one-time-plus-updates", "never-ask"],
  );
  assert.equal(providerRadios[2].checked, false);
  assert.match(
    providerRadios[2].description,
    /also downloads and loads new items from this provider/,
  );
  assert.match(
    toProvider.downloadConsequencesForNewMembers,
    /Never ask downloads and loads new items from this provider/,
  );
  const providerText = renderNodes(toProvider.view.body);
  assert.match(providerText, /provider-new-download-item/);
  assert.doesNotMatch(providerText, /belt-new-download-item/);

  const providerExamples = handleChoiceExplanationAction(toProvider.state, {
    choiceAction: [CHOICE_EXPLANATION_OPEN_ACTION],
    reviewId: [provider.reviewId],
    scope: [provider.scope],
    subjectId: [provider.subjectId],
    scenario: ["new-sibling"],
  });
  assertReadOnlyResult(providerExamples);
  assert.equal(providerExamples.status, "viewing-examples");
  assert.deepEqual(accessibilityProblems(providerExamples.view), []);
  assert.match(
    renderNodes(providerExamples.view.body),
    /provider-new-download-item/,
  );

  // Move from provider to namesake belt.
  const toBelt = handleChoiceExplanationAction(
    providerExamples.state,
    {},
    { suppliedTarget: belt, examples: beltExample },
  );
  assertReadOnlyResult(toBelt);
  assert.equal(toBelt.status, "subject-changed");
  assert.equal(toBelt.transition.sameDisplayNameDifferentSubject, true);
  assert.equal(toBelt.state.subjectChangedWhileOpen, true);
  assert.deepEqual(accessibilityProblems(toBelt.view), []);
  const beltText = renderNodes(toBelt.view.body);
  assert.match(beltText, /belt:atlas/);
  assert.match(beltText, /belt-new-download-item/);
  assert.doesNotMatch(beltText, /provider-new-download-item/);
  assert.match(
    toBelt.downloadConsequencesForNewMembers,
    /Never ask downloads and loads new items from this belt/,
  );

  // Return to belt form to confirm accessible radio choices and never-ask unselected.
  const beltForm = handleChoiceExplanationAction(toBelt.state, {
    action: [CHOICE_EXPLANATION_RETURN_ACTION],
    reviewId: [belt.reviewId],
    scope: [belt.scope],
    subjectId: [belt.subjectId],
  });
  assertReadOnlyResult(beltForm);
  assert.equal(beltForm.status, "returned");
  assert.deepEqual(accessibilityProblems(beltForm.view), []);
  assert.equal(inspectFieldsetLegend(beltForm.view), "Approval for this belt");
  const beltRadios = inspectRadioChoices(beltForm.view);
  assert.deepEqual(
    beltRadios.map((radio) => radio.value),
    ["one-time", "one-time-plus-updates", "never-ask"],
  );
  assert.equal(beltRadios[2].checked, false);
  assert.match(
    beltRadios[2].description,
    /also downloads and loads new items from this belt/,
  );

  // Return to the skill after viewing the broader belt choice:
  // both the extra option and its new-member example must disappear together.
  const backToSkill = handleChoiceExplanationAction(
    beltForm.state,
    {},
    { suppliedTarget: skill },
  );
  assertReadOnlyResult(backToSkill);
  assert.equal(backToSkill.status, "subject-changed");
  assert.equal(backToSkill.transition.sameDisplayNameDifferentSubject, true);
  assert.deepEqual(backToSkill.transition.disappearedSettings, ["never-ask"]);
  assert.deepEqual(accessibilityProblems(backToSkill.view), []);
  assert.equal(
    inspectFieldsetLegend(backToSkill.view),
    "Approval for this skill",
  );
  const returnedSkillRadios = inspectRadioChoices(backToSkill.view);
  assert.deepEqual(
    returnedSkillRadios.map((radio) => radio.value),
    ["one-time", "one-time-plus-updates"],
  );
  const returnedSkillText = renderNodes(backToSkill.view.body);
  assert.match(returnedSkillText, /No longer available: Never ask/);
  assert.doesNotMatch(
    returnedSkillText,
    /provider-new-download-item|belt-new-download-item/,
  );
  assert.doesNotMatch(
    returnedSkillText,
    /also downloads and loads new items from this/,
  );
  assert.equal(
    backToSkill.state.draft,
    null,
    "No selection should be recorded when switching back to skill",
  );

  // Input targets must remain untouched.
  assert.equal(skill.current, null);
  assert.equal(provider.current, null);
  assert.equal(belt.current, null);
});

test("operation copy switches between download and load across namesake skill, provider, and belt", () => {
  const { skill, provider, belt } = makeTargets();
  const sequence = [
    { target: skill, operation: "download" },
    { target: provider, operation: "download" },
    { target: provider, operation: "load" },
    { target: belt, operation: "download" },
    { target: belt, operation: "load" },
    { target: skill, operation: "load" },
  ];

  for (const step of sequence) {
    const copy = buildApprovalChoiceOperationCopy({
      target: step.target,
      operations: [step.operation],
    });
    const section = approvalChoiceOperationCopy({
      target: step.target,
      operations: [step.operation],
    });
    const wrappedView = {
      title: "Operation preview",
      body: [section],
      announcement: null,
    };
    assert.deepEqual(accessibilityProblems(wrappedView), []);
    assertNoInteractiveControls([section]);
    assert.equal(copy.scope, step.target.scope);
    assert.equal(copy.subjectName, SHARED_NAME);
    assert.deepEqual(copy.operations, [step.operation]);

    const rendered = renderNodes([section]);
    assert.match(
      rendered,
      new RegExp(`What these choices mean for ${SHARED_NAME}`),
    );
    assert.match(rendered, new RegExp(`Previewing only: ${step.operation}\\.`));
    assert.match(rendered, /No choice is saved or permission granted\./);

    if (step.target.scope === "skill") {
      assert.deepEqual(
        copy.rows.map((row) => row.setting),
        ["one-time", "one-time-plus-updates"],
      );
      assert.doesNotMatch(rendered, /Never ask/);
      assert.doesNotMatch(
        rendered,
        /new member is downloaded without asking again/,
      );
      assert.doesNotMatch(rendered, /also downloads and loads new items/);
    } else {
      assert.deepEqual(
        copy.rows.map((row) => row.setting),
        ["one-time", "one-time-plus-updates", "never-ask"],
      );
      const neverAskRow = copy.rows.find((row) => row.setting === "never-ask");
      assert.ok(neverAskRow);
      assert.match(
        neverAskRow.sentence,
        new RegExp(
          `also downloads and loads new items from this ${step.target.scope}`,
        ),
      );
      const newMember = neverAskRow.scenarios.find(
        (scenario) => scenario.id === "new-member",
      );
      assert.ok(newMember);
      if (step.operation === "load") {
        assert.match(
          newMember.summary,
          /download is also covered: a new member is downloaded without asking again/,
        );
      } else {
        assert.match(
          newMember.summary,
          /download continues without another question/,
        );
      }
      const oneTimeNewMember = copy.rows[0].scenarios.find(
        (scenario) => scenario.id === "new-member",
      );
      assert.equal(
        oneTimeNewMember.actions.every((action) => action.requiresQuestion),
        true,
      );
    }
  }
});

test("recap helpers keep namesake skill, provider, and belt distinct with accessible headings and no controls", () => {
  const { skill, provider, belt } = makeTargets();
  const targets = [skill, provider, belt];
  const disambiguation = buildApprovalChoiceDisambiguation(targets);

  const combinedSection = approvalChoiceRecapWithTargetLabels(disambiguation, [
    {
      scope: "skill",
      scopeLabel: "Skill",
      subjectName: SHARED_NAME,
      subjectId: skill.subjectId,
      targetKey: approvalTargetKey(skill),
      setting: "one-time",
    },
    {
      scope: "provider",
      scopeLabel: "Provider",
      subjectName: SHARED_NAME,
      subjectId: provider.subjectId,
      targetKey: approvalTargetKey(provider),
      setting: "never-ask",
    },
    {
      scope: "belt",
      scopeLabel: "Belt",
      subjectName: SHARED_NAME,
      subjectId: belt.subjectId,
      targetKey: approvalTargetKey(belt),
      setting: "never-ask",
    },
  ]);

  assert.deepEqual(
    accessibilityProblems({
      title: "Approval recap",
      body: [combinedSection],
      announcement: null,
    }),
    [],
  );
  assertNoInteractiveControls([combinedSection]);
  assert.equal(
    combinedSection.attrs["aria-labelledby"],
    "approval-choice-recap-heading",
  );
  const heading = collectElements(
    combinedSection,
    (node) => node.tag === "h2",
  )[0];
  assert.equal(heading.attrs.id, "approval-choice-recap-heading");

  const combinedText = renderNodes([combinedSection]);
  assert.match(combinedText, /Skill: Shared Atlas \(skill:atlas\)/);
  assert.match(combinedText, /Provider: Shared Atlas \(provider:atlas\)/);
  assert.match(combinedText, /Belt: Shared Atlas \(belt:atlas\)/);
  assert.match(
    combinedText,
    /downloads and loads new items from this provider/,
  );
  assert.match(combinedText, /downloads and loads new items from this belt/);
  assert.match(
    combinedText,
    /Skill: Shared Atlas \(skill:atlas\)<\/strong><p>One time\. Tool Belts asks again when this skill changes\./,
  );

  // Recap a stale never-ask entry on a skill alongside valid single-scope transitions back to skill.
  const skillStaleSection = approvalChoiceRecapSection(
    [
      {
        scope: "skill",
        scopeLabel: "Individual skill",
        subjectName: SHARED_NAME,
        setting: "never-ask",
      },
    ],
    { idPrefix: "skill-return", heading: "Skill recap after return" },
  );
  assert.deepEqual(
    accessibilityProblems({
      title: "Skill recap",
      body: [skillStaleSection],
      announcement: null,
    }),
    [],
  );
  assertNoInteractiveControls([skillStaleSection]);
  assert.equal(
    skillStaleSection.attrs["aria-labelledby"],
    "approval-choice-recap-skill-return-heading",
  );
  const staleText = renderNodes([skillStaleSection]);
  assert.match(staleText, /Individual skill: Shared Atlas/);
  assert.match(staleText, /Never ask is unavailable for an individual skill/);
  assert.doesNotMatch(staleText, /downloads and loads new items/);

  // Input targets remain unmodified.
  assert.equal(skill.current, null);
  assert.equal(provider.current, null);
  assert.equal(belt.current, null);
});
