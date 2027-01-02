import test from "node:test";
import assert from "node:assert/strict";
import { APPROVAL_SCOPE_CANCEL_ACTION } from "../packages/picker/src/approval-scope-form.ts";
import {
  CHOICE_OPERATION_COMPARISON_ACTION,
  CHOICE_EXPLANATION_RETURN_ACTION,
  createChoiceExplanationState,
  handleChoiceExplanationAction,
  renderChoiceExplanationPage,
} from "../packages/picker/src/choice-explanation-page.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function target(scope, subjectId, subjectName, current = null) {
  return { reviewId: "review-1", scope, subjectId, subjectName, current };
}

function binding(value) {
  return {
    reviewId: [value.reviewId],
    scope: [value.scope],
    subjectId: [value.subjectId],
  };
}

function noWrites(result) {
  assert.equal(result.neverAskPreselected, false);
  assert.equal(result.savesSettings, false);
  assert.equal(result.submitsApprovals, false);
  assert.equal(result.permissionWrites, 0);
}

function elements(nodes, tag, found = []) {
  for (const node of nodes) {
    if (typeof node !== "string") {
      if (node.tag === tag) found.push(node);
      elements(node.children, tag, found);
    }
  }
  return found;
}

test("comparison is available from the form and explains next operations", async (t) => {
  for (const scope of ["skill", "provider"]) {
    await t.test(scope, () => {
      const subject = target(scope, `${scope}:same-name`, "Helper");
      const initial = renderChoiceExplanationPage(
        createChoiceExplanationState(subject),
      );
      noWrites(initial);
      assert.deepEqual(accessibilityProblems(initial.view), []);
      const offered =
        initial.transition.nextTarget.scope === "skill"
          ? ["one-time", "one-time-plus-updates"]
          : ["one-time", "one-time-plus-updates", "never-ask"];
      assert.deepEqual(
        [
          ...new Set(
            elements(initial.view.body, "input")
              .filter((node) => node.attrs.type === "radio")
              .map((node) => node.attrs.value),
          ),
        ],
        offered,
      );

      const compared = handleChoiceExplanationAction(initial.state, {
        ...binding(subject),
        choiceAction: [CHOICE_OPERATION_COMPARISON_ACTION],
        setting: ["one-time-plus-updates"],
      });
      noWrites(compared);
      assert.equal(compared.status, "viewing-comparison");
      assert.equal(compared.state.draft?.setting, "one-time-plus-updates");
      const text = renderNodes(compared.view.body);
      assert.match(text, /Current version/);
      assert.match(text, /Update/);
      assert.match(text, /does not .* grant permission/i);
      assert.deepEqual(accessibilityProblems(compared.view), []);
      if (scope === "skill") {
        assert.doesNotMatch(text, /New member/);
        assert.doesNotMatch(text, /Never ask/);
        assert.match(text, /cannot gain new members/i);
      } else {
        assert.match(text, /New member/);
        assert.match(text, /downloads and loads new items/i);
      }
    });
  }
});

test("same display name provider and skill remain distinct; returning keeps the draft", () => {
  const provider = target("provider", "provider:helper", "Helper");
  const skill = target("skill", "skill:helper", "Helper");
  const initial = createChoiceExplanationState(provider, {
    availableTargets: [skill],
    draft: {
      reviewId: provider.reviewId,
      scope: provider.scope,
      subjectId: provider.subjectId,
      subjectName: provider.subjectName,
      setting: "one-time-plus-updates",
    },
  });
  const opened = handleChoiceExplanationAction(initial, {
    ...binding(provider),
    choiceAction: [CHOICE_OPERATION_COMPARISON_ACTION],
  });
  assert.equal(opened.state.draft?.subjectId, provider.subjectId);
  const returned = handleChoiceExplanationAction(opened.state, {
    ...binding(provider),
    action: [CHOICE_EXPLANATION_RETURN_ACTION],
  });
  noWrites(returned);
  assert.equal(returned.status, "returned");
  assert.equal(returned.state.draft?.subjectId, provider.subjectId);
  assert.match(
    renderNodes(returned.view.body),
    /provider, ID: provider:helper/,
  );
  assert.match(renderNodes(returned.view.body), /skill, ID: skill:helper/);

  const switched = handleChoiceExplanationAction(
    returned.state,
    {},
    {
      suppliedTarget: skill,
    },
  );
  noWrites(switched);
  assert.equal(switched.status, "subject-changed");
  assert.equal(switched.state.activeTarget.scope, "skill");
  assert.equal(switched.state.draft, null);
  assert.equal(
    switched.downloadConsequencesForNewMembers.includes(
      "cannot gain new members",
    ),
    true,
  );
});

test("invalid comparison draft and cancellation do not grant permission", () => {
  const subject = target("belt", "belt:tools", "Tools");
  const state = createChoiceExplanationState(subject);
  const invalid = handleChoiceExplanationAction(state, {
    ...binding(subject),
    choiceAction: [CHOICE_OPERATION_COMPARISON_ACTION],
    setting: ["bogus"],
  });
  noWrites(invalid);
  assert.equal(invalid.status, "invalid");
  assert.equal(invalid.state.draft, null);
  assert.match(invalid.message, /offered for this scope/i);

  const opened = handleChoiceExplanationAction(state, {
    ...binding(subject),
    choiceAction: [CHOICE_OPERATION_COMPARISON_ACTION],
    setting: ["never-ask"],
  });
  const cancelled = handleChoiceExplanationAction(opened.state, {
    ...binding(subject),
    action: [APPROVAL_SCOPE_CANCEL_ACTION],
  });
  noWrites(cancelled);
  assert.equal(cancelled.status, "cancelled");
  assert.equal(cancelled.state.draft, null);
  assert.match(
    renderNodes(cancelled.view.body),
    /No unsent draft is held after cancellation/,
  );
  assert.doesNotMatch(
    renderNodes(cancelled.view.body),
    /value="never-ask" checked/,
  );
});
