import test from "node:test";
import assert from "node:assert/strict";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  APPROVAL_SCOPE_CANCEL_ACTION,
  APPROVAL_SCOPE_SUBMIT_ACTION,
} from "../packages/picker/src/approval-scope-form.ts";
import { CHOICE_SCENARIO_READING_ACTION } from "../packages/picker/src/choice-scenario-reading-view.ts";
import {
  CHOICE_EXPLANATION_OPEN_ACTION,
  CHOICE_EXPLANATION_RETURN_ACTION,
  createChoiceExplanationState,
  handleChoiceExplanationAction,
  renderChoiceExplanationPage,
} from "../packages/picker/src/choice-explanation-page.ts";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";

function collectElements(node, predicate, out = []) {
  if (typeof node === "string") return out;
  if (predicate(node)) out.push(node);
  for (const child of node.children) collectElements(child, predicate, out);
  return out;
}

function radioInputs(view) {
  return collectElements(
    { tag: "root", attrs: {}, children: view.body },
    (node) => node.tag === "input" && node.attrs.type === "radio",
  );
}

function assertNeverAskUnselected(view) {
  const neverAsk = radioInputs(view).filter(
    (input) => input.attrs.value === "never-ask",
  );
  for (const input of neverAsk) {
    assert.notEqual(
      input.attrs.checked,
      true,
      "Never ask must never be preselected",
    );
  }
}

function assertNoPermissionWrites(result) {
  assert.equal(result.neverAskPreselected, false);
  assert.equal(result.savesSettings, false);
  assert.equal(result.submitsApprovals, false);
  assert.equal(result.permissionWrites, 0);
}

function target(
  scope,
  subjectId,
  subjectName,
  current = null,
  reviewId = "rev-1",
) {
  return { reviewId, scope, subjectId, subjectName, current };
}

function binding(t) {
  return {
    reviewId: [t.reviewId],
    scope: [t.scope],
    subjectId: [t.subjectId],
  };
}

function submitRenderedForm(view, action, selectedSetting, selectedScenario) {
  const forms = collectElements(
    { tag: "root", attrs: {}, children: view.body },
    (node) => node.tag === "form",
  );
  const form = forms.find(
    (candidate) =>
      collectElements(
        candidate,
        (node) =>
          node.tag === "button" &&
          node.attrs.name === "choiceAction" &&
          node.attrs.value === action,
      ).length > 0,
  );
  assert.ok(form, `rendered form for ${action} exists`);
  const values = {};
  for (const input of collectElements(form, (node) => node.tag === "input")) {
    if (input.attrs.type === "radio") {
      if (
        selectedSetting !== undefined &&
        input.attrs.value === selectedSetting
      ) {
        (values[input.attrs.name] ??= []).push(input.attrs.value);
      } else if (
        selectedSetting === undefined &&
        input.attrs.checked === true
      ) {
        (values[input.attrs.name] ??= []).push(input.attrs.value);
      }
    } else if (input.attrs.name) {
      (values[input.attrs.name] ??= []).push(input.attrs.value);
    }
  }
  for (const select of collectElements(form, (node) => node.tag === "select")) {
    const options = collectElements(select, (node) => node.tag === "option");
    const selected =
      options.find((option) => option.attrs.value === selectedScenario) ??
      options.find((option) => option.attrs.selected === true);
    if (selected) (values[select.attrs.name] ??= []).push(selected.attrs.value);
  }
  const submitter = collectElements(
    form,
    (node) =>
      node.tag === "button" &&
      node.attrs.name === "choiceAction" &&
      node.attrs.value === action,
  )[0];
  if (submitter) {
    (values[submitter.attrs.name] ??= []).push(submitter.attrs.value);
  }
  return values;
}

test("supports all approval scopes with plain download consequences and accessibility", async (t) => {
  const scopes = [
    ["skill", "skill:lint", "Lint helper"],
    ["belt", "belt:release", "Release belt"],
    ["provider", "provider:acme", "Acme Provider"],
    ["source", "source:docs", "Docs Source"],
    ["organization", "org:example", "Example Org"],
  ];

  for (const [scope, subjectId, subjectName] of scopes) {
    await t.test(`scope: ${scope}`, () => {
      const subject = target(scope, subjectId, subjectName, null);
      const state = createChoiceExplanationState(subject);
      const result = renderChoiceExplanationPage(state);

      assertNoPermissionWrites(result);
      assert.equal(result.status, "viewing-form");
      assert.deepEqual(accessibilityProblems(result.view), []);
      assertNeverAskUnselected(result.view);

      const radios = radioInputs(result.view);
      const offered = [...new Set(radios.map((input) => input.attrs.value))];
      const html = renderPage(result.view);

      if (scope === "skill") {
        assert.deepEqual(offered, ["one-time", "one-time-plus-updates"]);
        assert.match(
          result.downloadConsequencesForNewMembers,
          /cannot gain new members/i,
        );
        assert.match(html, /cannot gain new members/i);
      } else {
        assert.deepEqual(offered, [
          "one-time",
          "one-time-plus-updates",
          "never-ask",
        ]);
        assert.match(
          result.downloadConsequencesForNewMembers,
          /downloads and loads new items/i,
        );
        assert.match(html, /Download consequences for new members/);
        assert.match(html, /asks? before downloading new items/i);
      }

      // Also verify examples mode for each scope
      const opened = handleChoiceExplanationAction(state, {
        action: [CHOICE_EXPLANATION_OPEN_ACTION],
        ...binding(subject),
        scenario: [scope === "skill" ? "same-version" : "new-sibling"],
      });
      assertNoPermissionWrites(opened);
      assert.equal(opened.status, "viewing-examples");
      assert.deepEqual(accessibilityProblems(opened.view), []);
      assertNeverAskUnselected(opened.view);
      assert.equal(radioInputs(opened.view).length, 0);
    });
  }
});

test("keeps an unsent draft when inspecting scenarios and returning to the form", () => {
  const belt = target("belt", "belt:check", "Check belt", null);
  const initial = createChoiceExplanationState(belt);
  const initialPage = renderChoiceExplanationPage(initial);

  const openValues = submitRenderedForm(
    initialPage.view,
    CHOICE_EXPLANATION_OPEN_ACTION,
    "one-time-plus-updates",
    "new-sibling",
  );
  assert.deepEqual(openValues.setting, ["one-time-plus-updates"]);
  assert.deepEqual(openValues.reviewId, [belt.reviewId]);
  assert.deepEqual(openValues.action, ["set-approval-choice"]);
  assert.deepEqual(openValues.choiceAction, [CHOICE_EXPLANATION_OPEN_ACTION]);
  const opened = handleChoiceExplanationAction(initial, openValues);
  assertNoPermissionWrites(opened);
  assert.equal(opened.status, "viewing-examples");
  assert.equal(opened.state.mode, "examples");
  assert.equal(opened.state.draft?.setting, "one-time-plus-updates");
  assert.equal(opened.state.scenario, "new-sibling");
  assert.deepEqual(accessibilityProblems(opened.view), []);
  assert.match(renderNodes(opened.view.body), /One time plus updates/);
  assert.match(renderNodes(opened.view.body), /New item from this belt/);

  const changedScenario = handleChoiceExplanationAction(opened.state, {
    action: [CHOICE_SCENARIO_READING_ACTION],
    subject: [belt.subjectId],
    scenario: ["update"],
  });
  assertNoPermissionWrites(changedScenario);
  assert.equal(changedScenario.status, "viewing-examples");
  assert.equal(changedScenario.state.scenario, "update");
  assert.equal(changedScenario.state.draft?.setting, "one-time-plus-updates");

  const returned = handleChoiceExplanationAction(changedScenario.state, {
    action: [CHOICE_EXPLANATION_RETURN_ACTION],
    ...binding(belt),
  });
  assertNoPermissionWrites(returned);
  assert.equal(returned.status, "returned");
  assert.equal(returned.state.mode, "form");
  assert.equal(returned.state.draft?.setting, "one-time-plus-updates");
  assert.deepEqual(accessibilityProblems(returned.view), []);
  assertNeverAskUnselected(returned.view);

  const checked = radioInputs(returned.view).filter(
    (input) => input.attrs.checked === true,
  );
  assert.ok(checked.length >= 1);
  assert.ok(
    checked.every((input) => input.attrs.value === "one-time-plus-updates"),
  );
});

test("never preselects Never ask even when it was noted before opening examples or is saved", () => {
  const org = target("organization", "org:acme", "Acme", "never-ask");
  const initial = createChoiceExplanationState(org);
  const initialResult = renderChoiceExplanationPage(initial);
  assertNoPermissionWrites(initialResult);
  assertNeverAskUnselected(initialResult.view);

  const opened = handleChoiceExplanationAction(initial, {
    action: [CHOICE_EXPLANATION_OPEN_ACTION],
    ...binding(org),
    setting: ["never-ask"],
    scenario: ["new-sibling"],
  });
  assertNoPermissionWrites(opened);
  assertNeverAskUnselected(opened.view);
  assert.match(
    renderNodes(opened.view.body),
    /Never ask is never preselected/i,
  );

  const returned = handleChoiceExplanationAction(opened.state, {
    action: [CHOICE_EXPLANATION_RETURN_ACTION],
    ...binding(org),
  });
  assertNoPermissionWrites(returned);
  assert.equal(returned.status, "returned");
  assertNeverAskUnselected(returned.view);
});

test("returning from an example without a selection leaves no draft and never preselects Never ask", () => {
  const source = target("source", "source:main", "Main source", null);
  const initial = createChoiceExplanationState(source);

  const opened = handleChoiceExplanationAction(initial, {
    action: [CHOICE_EXPLANATION_OPEN_ACTION],
    ...binding(source),
    scenario: ["update"],
  });
  assertNoPermissionWrites(opened);
  assert.equal(opened.status, "viewing-examples");
  assert.equal(opened.state.draft, null);
  assert.match(
    renderNodes(opened.view.body),
    /No unsent draft choice is selected yet/i,
  );

  const returned = handleChoiceExplanationAction(opened.state, {
    action: [CHOICE_EXPLANATION_RETURN_ACTION],
    ...binding(source),
  });
  assertNoPermissionWrites(returned);
  assert.equal(returned.status, "returned");
  assert.equal(returned.state.draft, null);
  assert.equal(returned.proposal, null);
  assertNeverAskUnselected(returned.view);
});

test("switching from a provider to a single skill removes Never ask, falls back scenario, and clears draft", () => {
  const provider = target("provider", "provider:one", "Provider One", null);
  const skill = target("skill", "skill:one", "Skill One", null);
  const initial = createChoiceExplanationState(provider, {
    draft: {
      reviewId: provider.reviewId,
      scope: provider.scope,
      subjectId: provider.subjectId,
      subjectName: provider.subjectName,
      setting: "one-time-plus-updates",
    },
    scenario: "new-sibling",
  });

  const switched = handleChoiceExplanationAction(
    initial,
    {},
    { suppliedTarget: skill },
  );
  assertNoPermissionWrites(switched);
  assert.equal(switched.status, "subject-changed");
  assert.equal(switched.transition.draftCleared, true);
  assert.equal(switched.state.draft, null);
  assert.deepEqual(switched.transition.disappearedSettings, ["never-ask"]);
  assert.equal(switched.state.scenario, "same-version");
  assert.deepEqual(accessibilityProblems(switched.view), []);
  assertNeverAskUnselected(switched.view);

  const offered = [
    ...new Set(radioInputs(switched.view).map((input) => input.attrs.value)),
  ];
  assert.deepEqual(offered, ["one-time", "one-time-plus-updates"]);
  assert.match(
    switched.downloadConsequencesForNewMembers,
    /cannot gain new members/i,
  );
});

test("handles a supplied subject change while examples are open", () => {
  const provider = target("provider", "provider:p1", "Helper Provider", null);
  const skill = target("skill", "skill:s1", "Helper Skill", null);

  const initial = createChoiceExplanationState(provider);
  const opened = handleChoiceExplanationAction(initial, {
    action: [CHOICE_EXPLANATION_OPEN_ACTION],
    ...binding(provider),
    setting: ["one-time-plus-updates"],
    scenario: ["new-sibling"],
  });
  assert.equal(opened.state.mode, "examples");
  assert.equal(opened.state.draft?.setting, "one-time-plus-updates");

  const changed = handleChoiceExplanationAction(
    opened.state,
    {},
    { suppliedTarget: skill },
  );
  assertNoPermissionWrites(changed);
  assert.equal(changed.status, "subject-changed");
  assert.equal(changed.state.mode, "examples");
  assert.equal(changed.state.subjectChangedWhileOpen, true);
  assert.equal(changed.state.draft, null);
  assert.equal(changed.state.activeTarget.subjectId, skill.subjectId);
  assert.equal(changed.state.scenario, "same-version");
  assert.match(
    changed.message ?? "",
    /subject changed while examples were open/i,
  );
  assert.match(
    renderNodes(changed.view.body),
    /previous unsent draft was cleared/i,
  );
  assert.deepEqual(accessibilityProblems(changed.view), []);
  assertNeverAskUnselected(changed.view);

  const returned = handleChoiceExplanationAction(changed.state, {
    action: [CHOICE_EXPLANATION_RETURN_ACTION],
    ...binding(skill),
  });
  assertNoPermissionWrites(returned);
  assert.equal(returned.status, "returned");
  assert.equal(returned.state.mode, "form");
  assert.equal(returned.state.draft, null);
  assertNeverAskUnselected(returned.view);
});

test("clears subject-specific example overrides on subject change unless replacements are supplied", () => {
  const provider = target("provider", "provider:p1", "Helper Provider", null);
  const skill = target("skill", "skill:s1", "Helper Skill", null);
  const initial = createChoiceExplanationState(provider, {
    mode: "examples",
    examples: { itemId: "provider-child" },
  });

  const changed = handleChoiceExplanationAction(
    initial,
    {},
    { suppliedTarget: skill },
  );
  assert.equal(changed.status, "subject-changed");
  assert.equal(changed.state.examples, undefined);
  assert.equal(Object.hasOwn(changed.state, "examples"), false);
  assert.match(renderNodes(changed.view.body), /Helper Skill/);

  const replaced = handleChoiceExplanationAction(
    initial,
    {},
    { suppliedTarget: skill, examples: { itemId: skill.subjectId } },
  );
  assert.equal(replaced.status, "subject-changed");
  assert.deepEqual(replaced.state.examples, { itemId: skill.subjectId });
  assert.match(renderNodes(replaced.view.body), /Helper Skill/);
});

test("distinguishes two subjects with identical display names and clears drafts across them", () => {
  const first = target("provider", "provider:alpha-1", "Shared Name", null);
  const second = target("provider", "provider:alpha-2", "Shared Name", null);

  const initial = createChoiceExplanationState(first, {
    availableTargets: [first, second],
    draft: {
      reviewId: first.reviewId,
      scope: first.scope,
      subjectId: first.subjectId,
      subjectName: first.subjectName,
      setting: "one-time-plus-updates",
    },
  });
  const initialPage = renderChoiceExplanationPage(initial);
  assert.deepEqual(accessibilityProblems(initialPage.view), []);
  const initialHtml = renderNodes(initialPage.view.body);
  assert.match(initialHtml, /Subjects sharing the same display name/);
  assert.match(initialHtml, /provider:alpha-1/);
  assert.match(initialHtml, /provider:alpha-2/);

  const switched = handleChoiceExplanationAction(
    initial,
    {},
    { suppliedTarget: second },
  );
  assertNoPermissionWrites(switched);
  assert.equal(switched.transition.sameDisplayNameDifferentSubject, true);
  assert.equal(switched.transition.draftCleared, true);
  assert.equal(switched.state.draft, null);
  assert.deepEqual(accessibilityProblems(switched.view), []);
  assertNeverAskUnselected(switched.view);
  assert.match(
    switched.transition.reason,
    /same display name.*provider:alpha-1.*provider:alpha-2/i,
  );
});

test("keeps same-ID subjects from separate reviews available for example reading", () => {
  const first = target("provider", "provider:acme", "Acme", null, "rev-1");
  const second = target("provider", "provider:acme", "Acme", null, "rev-2");
  const initial = createChoiceExplanationState(first, {
    availableTargets: [first, second],
  });

  assert.equal(initial.availableTargets.length, 2);
  const html = renderNodes(renderChoiceExplanationPage(initial).view.body);
  assert.match(html, /Subjects sharing the same display name/);
  assert.match(html, /review: rev-1/);
  assert.match(html, /review: rev-2/);

  const opened = handleChoiceExplanationAction(initial, {
    action: [CHOICE_EXPLANATION_OPEN_ACTION],
    ...binding(first),
  });
  const selectorHtml = renderNodes(opened.view.body);
  assert.match(selectorHtml, /review rev-1/);
  assert.match(selectorHtml, /review rev-2/);

  const selectedSecond = handleChoiceExplanationAction(opened.state, {
    action: [CHOICE_SCENARIO_READING_ACTION],
    subject: [
      JSON.stringify([second.reviewId, second.scope, second.subjectId]),
    ],
    scenario: ["same-version"],
  });
  assert.equal(
    selectedSecond.state.exampleTargetId,
    JSON.stringify([second.reviewId, second.scope, second.subjectId]),
  );
  assert.match(selectedSecond.view.announcement, /Showing.*Acme/);
});

test("selects the requested scope when example targets share review and subject IDs", () => {
  const skill = target("skill", "shared:x", "Skill X");
  const provider = target("provider", "shared:x", "Provider X");
  const initial = createChoiceExplanationState(provider, {
    availableTargets: [skill, provider],
  });
  const opened = handleChoiceExplanationAction(initial, {
    action: [CHOICE_EXPLANATION_OPEN_ACTION],
    ...binding(provider),
  });

  const selectedSkill = handleChoiceExplanationAction(opened.state, {
    action: [CHOICE_SCENARIO_READING_ACTION],
    subject: [JSON.stringify([skill.reviewId, skill.scope, skill.subjectId])],
    scenario: ["same-version"],
  });

  assert.equal(
    selectedSkill.state.exampleTargetId,
    JSON.stringify([skill.reviewId, skill.scope, skill.subjectId]),
  );
  assert.match(selectedSkill.view.announcement, /Showing.*Skill X/);
});

test("cancellation from form or examples clears draft with no permission writes", () => {
  const belt = target("belt", "belt:cancel", "Cancel belt", null);
  const initial = createChoiceExplanationState(belt, {
    draft: {
      reviewId: belt.reviewId,
      scope: belt.scope,
      subjectId: belt.subjectId,
      subjectName: belt.subjectName,
      setting: "one-time-plus-updates",
    },
  });

  const cancelledFromForm = handleChoiceExplanationAction(initial, {
    action: [APPROVAL_SCOPE_CANCEL_ACTION],
    ...binding(belt),
  });
  assertNoPermissionWrites(cancelledFromForm);
  assert.equal(cancelledFromForm.status, "cancelled");
  assert.equal(cancelledFromForm.state.draft, null);
  assert.equal(cancelledFromForm.state.returningAfterCancel, true);
  assert.equal(cancelledFromForm.proposal, null);
  assertNeverAskUnselected(cancelledFromForm.view);

  const opened = handleChoiceExplanationAction(initial, {
    action: [CHOICE_EXPLANATION_OPEN_ACTION],
    ...binding(belt),
    setting: ["one-time-plus-updates"],
  });
  const cancelledFromExamples = handleChoiceExplanationAction(opened.state, {
    action: [APPROVAL_SCOPE_CANCEL_ACTION],
    ...binding(belt),
  });
  assertNoPermissionWrites(cancelledFromExamples);
  assert.equal(cancelledFromExamples.status, "cancelled");
  assert.equal(cancelledFromExamples.state.mode, "form");
  assert.equal(cancelledFromExamples.state.draft, null);
  assert.equal(cancelledFromExamples.proposal, null);
  assertNeverAskUnselected(cancelledFromExamples.view);
});

test("returns at most a draft proposal for review and refuses invalid or stale actions without side effects", () => {
  const skill = target("skill", "skill:safe", "Safe skill", null);
  const initial = createChoiceExplanationState(skill, {
    draft: {
      reviewId: skill.reviewId,
      scope: skill.scope,
      subjectId: skill.subjectId,
      subjectName: skill.subjectName,
      setting: "one-time",
    },
  });

  // Never ask refused for a single skill
  const refusedNeverAsk = handleChoiceExplanationAction(initial, {
    action: [APPROVAL_SCOPE_SUBMIT_ACTION],
    ...binding(skill),
    setting: ["never-ask"],
  });
  assertNoPermissionWrites(refusedNeverAsk);
  assert.equal(refusedNeverAsk.status, "invalid");
  assert.equal(refusedNeverAsk.proposal, null);
  assert.equal(refusedNeverAsk.state.draft?.setting, "one-time");

  // Stale target refused
  const stale = handleChoiceExplanationAction(initial, {
    action: [CHOICE_EXPLANATION_OPEN_ACTION],
    reviewId: ["rev-other"],
    scope: [skill.scope],
    subjectId: [skill.subjectId],
  });
  assertNoPermissionWrites(stale);
  assert.equal(stale.status, "stale");
  assert.equal(stale.state.mode, "form");
  assert.equal(stale.state.draft?.setting, "one-time");

  // Unknown action refused without clearing draft
  const unknown = handleChoiceExplanationAction(initial, {
    action: ["not-a-real-action"],
  });
  assertNoPermissionWrites(unknown);
  assert.equal(unknown.status, "invalid");
  assert.equal(unknown.state.draft?.setting, "one-time");

  // Valid proposal returns a review draft only
  const proposed = handleChoiceExplanationAction(initial, {
    action: [APPROVAL_SCOPE_SUBMIT_ACTION],
    ...binding(skill),
    setting: ["one-time-plus-updates"],
  });
  assertNoPermissionWrites(proposed);
  assert.equal(proposed.status, "proposed");
  assert.deepEqual(proposed.proposal, {
    reviewId: "rev-1",
    scope: "skill",
    subjectId: "skill:safe",
    subjectName: "Safe skill",
    previous: null,
    setting: "one-time-plus-updates",
  });
});

test("rejects invalid targets, drafts, and scenarios", () => {
  const valid = target("belt", "belt:ok", "OK belt");
  assert.throws(() => createChoiceExplanationState(null), TypeError);
  assert.throws(
    () =>
      createChoiceExplanationState(target("unknown", "x:1", "Unknown scope")),
    TypeError,
  );
  assert.throws(
    () =>
      createChoiceExplanationState(valid, {
        scenario: "not-a-scenario",
      }),
    TypeError,
  );
  assert.throws(
    () =>
      createChoiceExplanationState(valid, {
        draft: {
          reviewId: "rev-1",
          scope: "belt",
          subjectId: "belt:ok",
          subjectName: "OK belt",
          setting: "allow-forever",
        },
      }),
    TypeError,
  );
});
