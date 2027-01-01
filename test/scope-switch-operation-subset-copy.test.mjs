import assert from "node:assert/strict";
import test from "node:test";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  approvalChoiceOperationCopy,
  buildApprovalChoiceOperationCopy,
} from "../packages/picker/src/approval-choice-operation-copy.ts";
import { approvalChoiceScopeSwitchView } from "../packages/picker/src/approval-choice-scope-switch.ts";
import { approvalChoices } from "../packages/picker/src/approval-choices.ts";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";

const REVIEW_ID = "review-subset-switch-1";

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

function assertNeverAskNeverPreselected(view, transition) {
  assert.equal(transition.neverAskPreselected, false);
  const neverAskRadios = radioInputs(view).filter(
    (input) => input.attrs.value === "never-ask",
  );
  for (const radio of neverAskRadios) {
    assert.notEqual(
      radio.attrs.checked,
      true,
      "Never ask must never be preselected",
    );
  }
}

function composeStepView(previousTarget, nextTarget, operations, options = {}) {
  const switchResult = approvalChoiceScopeSwitchView(
    previousTarget,
    nextTarget,
    options,
  );
  const operationInput = {
    target: {
      scope: nextTarget.scope,
      subjectId: nextTarget.subjectId,
      subjectName: nextTarget.subjectName,
      approvedVersion: options.examples?.approvedVersion ?? "1.0.0",
      nextVersion: options.examples?.nextVersion ?? "1.1.0",
      itemId: options.examples?.itemId,
    },
    operations,
  };
  const operationCopy = buildApprovalChoiceOperationCopy(operationInput);
  const operationSection = approvalChoiceOperationCopy(operationInput);
  const composedView = {
    title: switchResult.view.title,
    body: [...switchResult.view.body, operationSection],
    announcement: switchResult.view.announcement,
  };
  return { switchResult, operationCopy, operationSection, composedView };
}

function target(scope, subjectId, subjectName, current = null) {
  return {
    reviewId: REVIEW_ID,
    scope,
    subjectId,
    subjectName,
    current,
  };
}

function rowFor(operationCopy, setting) {
  const row = operationCopy.rows.find((entry) => entry.setting === setting);
  assert.ok(row, `expected row for ${setting}`);
  return row;
}

function scenarioFor(row, id) {
  const scenario = row.scenarios.find((entry) => entry.id === id);
  assert.ok(scenario, `expected scenario ${id} for ${row.setting}`);
  return scenario;
}

function assertOnlyOperationsMentioned(operationCopy, allowedOperations) {
  const allowed = new Set(allowedOperations);
  const omitted = ["search", "download", "load"].filter(
    (op) => !allowed.has(op),
  );
  for (const row of operationCopy.rows) {
    for (const scenario of row.scenarios) {
      for (const action of scenario.actions) {
        assert.ok(
          allowed.has(action.operation),
          `${row.setting}/${scenario.id} must not claim omitted operation "${action.operation}"`,
        );
      }
      for (const op of omitted) {
        assert.doesNotMatch(
          scenario.summary,
          new RegExp(`\\b${op}\\b`, "i"),
          `${row.setting}/${scenario.id} summary must not mention omitted operation "${op}"`,
        );
      }
    }
  }
}

function assertNoControlsInOperationSection(operationSection) {
  const html = renderNodes([operationSection]);
  assert.doesNotMatch(html, /<(input|button|form|select|textarea)\b/i);
}

test("switching belt (download+load) to skill (load) to provider (download) in one review updates wording and clears drafts", () => {
  const belt = target("belt", "belt:qa-pack", "QA Pack", "never-ask");
  const skill = target("skill", "skill:link-check", "Link Check", "never-ask");
  const provider = target(
    "provider",
    "provider:acme-tools",
    "Acme Tools",
    "never-ask",
  );

  const beltDraft = {
    reviewId: REVIEW_ID,
    scope: belt.scope,
    subjectId: belt.subjectId,
    subjectName: belt.subjectName,
    setting: "never-ask",
  };
  const skillDraft = {
    reviewId: REVIEW_ID,
    scope: skill.scope,
    subjectId: skill.subjectId,
    subjectName: skill.subjectName,
    setting: "one-time-plus-updates",
  };

  const step1Ops = ["download", "load"];
  const step2Ops = ["load"];
  const step3Ops = ["download"];
  const inputSnapshot = structuredClone({
    belt,
    skill,
    provider,
    beltDraft,
    skillDraft,
    step1Ops,
    step2Ops,
    step3Ops,
  });

  // Step 1: broad belt choice covering download and load.
  const step1 = composeStepView(belt, belt, step1Ops, {
    examples: {
      approvedVersion: "1.0.0",
      nextVersion: "1.1.0",
      itemId: "skill:link-check",
      siblingItemId: "skill:contrast-check",
      siblingItemName: "Contrast Check",
    },
  });
  const step1Transition = step1.switchResult.transition;
  const step1Page = renderPage(step1.composedView);

  assert.deepEqual(accessibilityProblems(step1.composedView), []);
  assertNeverAskNeverPreselected(step1.composedView, step1Transition);
  assertNoControlsInOperationSection(step1.operationSection);
  assert.equal(step1Transition.sameSubject, true);
  assert.equal(step1Transition.draftCleared, false);
  assert.equal(step1Transition.activeDraft, null);
  assert.equal(step1Transition.savesSettings, false);
  assert.equal(step1Transition.submitsApprovals, false);
  assert.deepEqual(step1Transition.availableSettings, [
    "one-time",
    "one-time-plus-updates",
    "never-ask",
  ]);
  assert.deepEqual(
    radioInputs(step1.composedView).map((input) => input.attrs.value),
    ["one-time", "one-time-plus-updates", "never-ask"],
  );
  assert.deepEqual(
    step1.operationCopy.rows.map((row) => row.setting),
    approvalChoices("belt").map((choice) => choice.setting),
  );
  assert.deepEqual(step1.operationCopy.operations, ["download", "load"]);
  assertOnlyOperationsMentioned(step1.operationCopy, ["download", "load"]);

  const beltNeverAskNew = scenarioFor(
    rowFor(step1.operationCopy, "never-ask"),
    "new-member",
  );
  assert.deepEqual(
    beltNeverAskNew.actions.map((action) => [
      action.operation,
      action.requiresQuestion,
    ]),
    [
      ["download", false],
      ["load", false],
    ],
  );
  assert.match(step1Transition.downloadNote, /Never ask/i);
  assert.match(step1Transition.downloadNote, /downloading and loading new/i);
  assert.match(step1Page, /What happens next time for QA Pack/);
  assert.match(step1Page, /Contrast Check/);
  assert.match(step1Page, /Previewing only: download, load\./);
  assert.match(step1Page, /No choice is saved or permission granted\./);
  assert.doesNotMatch(
    renderNodes([step1.operationSection]),
    /Previewing only:.*search/i,
  );
  assert.equal(
    radioInputs(step1.composedView).filter((r) => r.attrs.checked === true)
      .length,
    0,
  );

  // Step 2: move to a single skill for load only, clearing the belt draft.
  const step2 = composeStepView(belt, skill, step2Ops, {
    draft: beltDraft,
    examples: {
      approvedVersion: "1.0.0",
      nextVersion: "1.2.0",
      itemId: "skill:link-check",
    },
  });
  const step2Transition = step2.switchResult.transition;
  const step2Page = renderPage(step2.composedView);

  assert.deepEqual(accessibilityProblems(step2.composedView), []);
  assertNeverAskNeverPreselected(step2.composedView, step2Transition);
  assertNoControlsInOperationSection(step2.operationSection);
  assert.equal(step2Transition.sameSubject, false);
  assert.equal(step2Transition.draftCleared, true);
  assert.equal(step2Transition.activeDraft, null);
  assert.equal(step2Transition.savesSettings, false);
  assert.equal(step2Transition.submitsApprovals, false);
  assert.deepEqual(step2Transition.disappearedSettings, ["never-ask"]);
  assert.deepEqual(step2Transition.addedSettings, []);
  assert.deepEqual(step2Transition.availableSettings, [
    "one-time",
    "one-time-plus-updates",
  ]);
  assert.deepEqual(
    radioInputs(step2.composedView).map((input) => input.attrs.value),
    ["one-time", "one-time-plus-updates"],
  );
  assert.deepEqual(
    step2.operationCopy.rows.map((row) => row.setting),
    ["one-time", "one-time-plus-updates"],
  );
  assert.deepEqual(step2.operationCopy.operations, ["load"]);
  assertOnlyOperationsMentioned(step2.operationCopy, ["load"]);

  const skillOneTimeUpdate = scenarioFor(
    rowFor(step2.operationCopy, "one-time"),
    "update",
  );
  assert.equal(skillOneTimeUpdate.actions[0].requiresQuestion, true);
  const skillUpdatesUpdate = scenarioFor(
    rowFor(step2.operationCopy, "one-time-plus-updates"),
    "update",
  );
  assert.equal(skillUpdatesUpdate.actions[0].requiresQuestion, false);
  assert.match(step2Transition.reason, /Never ask disappeared/i);
  assert.match(step2Transition.reason, /draft.*cleared/i);
  assert.match(
    step2.composedView.announcement ?? "",
    /Never ask is no longer available/i,
  );
  assert.match(
    step2.composedView.announcement ?? "",
    /Previous draft cleared/i,
  );
  assert.match(step2Page, /What happens next time for Link Check/);
  assert.match(step2Page, /Previewing only: load\./);
  assert.doesNotMatch(renderNodes([step2.operationSection]), /Never ask/);
  const step2Cells = collectElements(
    step2.operationSection,
    (n) => n.tag === "td",
  ).map((td) => renderNodes([td]));
  for (const cell of step2Cells) {
    assert.doesNotMatch(cell, /\b(download|search)\b/i);
  }

  // Step 3: return to a provider for download only, clearing the skill draft.
  const step3 = composeStepView(skill, provider, step3Ops, {
    draft: skillDraft,
    examples: {
      approvedVersion: "2.0.0",
      nextVersion: "2.1.0",
      itemId: "skill:acme-fetch",
      siblingItemId: "skill:acme-parse",
      siblingItemName: "Acme Parse",
    },
  });
  const step3Transition = step3.switchResult.transition;
  const step3Page = renderPage(step3.composedView);

  assert.deepEqual(accessibilityProblems(step3.composedView), []);
  assertNeverAskNeverPreselected(step3.composedView, step3Transition);
  assertNoControlsInOperationSection(step3.operationSection);
  assert.equal(step3Transition.sameSubject, false);
  assert.equal(step3Transition.draftCleared, true);
  assert.equal(step3Transition.activeDraft, null);
  assert.equal(step3Transition.savesSettings, false);
  assert.equal(step3Transition.submitsApprovals, false);
  assert.deepEqual(step3Transition.disappearedSettings, []);
  assert.deepEqual(step3Transition.addedSettings, ["never-ask"]);
  assert.deepEqual(step3Transition.availableSettings, [
    "one-time",
    "one-time-plus-updates",
    "never-ask",
  ]);
  assert.deepEqual(
    radioInputs(step3.composedView).map((input) => input.attrs.value),
    ["one-time", "one-time-plus-updates", "never-ask"],
  );
  assert.deepEqual(
    step3.operationCopy.rows.map((row) => row.setting),
    ["one-time", "one-time-plus-updates", "never-ask"],
  );
  assert.deepEqual(step3.operationCopy.operations, ["download"]);
  assertOnlyOperationsMentioned(step3.operationCopy, ["download"]);

  const providerOneTimeNew = scenarioFor(
    rowFor(step3.operationCopy, "one-time"),
    "new-member",
  );
  assert.equal(providerOneTimeNew.actions[0].requiresQuestion, true);
  const providerNeverAskNew = scenarioFor(
    rowFor(step3.operationCopy, "never-ask"),
    "new-member",
  );
  assert.deepEqual(
    providerNeverAskNew.actions.map((action) => [
      action.operation,
      action.requiresQuestion,
    ]),
    [["download", false]],
  );
  assert.match(step3Transition.reason, /Never ask became available/i);
  assert.match(step3Transition.reason, /downloads and loads new items/i);
  assert.match(step3Transition.reason, /draft.*cleared/i);
  assert.match(
    step3.composedView.announcement ?? "",
    /Never ask is now available and includes downloading new items/i,
  );
  assert.match(
    step3.composedView.announcement ?? "",
    /Previous draft cleared/i,
  );
  assert.match(
    step3.composedView.announcement ?? "",
    /Never ask is not selected/i,
  );
  assert.match(step3Page, /What happens next time for Acme Tools/);
  assert.match(step3Page, /Acme Parse/);
  assert.match(step3Page, /Previewing only: download\./);
  assert.match(
    step3Page,
    /downloading and loading new items from this provider/i,
  );
  const step3Cells = collectElements(
    step3.operationSection,
    (n) => n.tag === "td",
  ).map((td) => renderNodes([td]));
  for (const cell of step3Cells) {
    assert.doesNotMatch(cell, /\b(load|search)\b/i);
  }
  assert.equal(
    radioInputs(step3.composedView).filter((r) => r.attrs.checked === true)
      .length,
    0,
  );

  // View inspection must leave all caller inputs untouched.
  assert.deepEqual(
    {
      belt,
      skill,
      provider,
      beltDraft,
      skillDraft,
      step1Ops,
      step2Ops,
      step3Ops,
    },
    inputSnapshot,
  );
});

test("broad load-only preview mentions downloading new members without implying search is covered", () => {
  const skill = target("skill", "skill:alpha", "Alpha Skill", null);
  const provider = target("provider", "provider:beta", "Beta Provider", null);

  const { switchResult, operationCopy, operationSection, composedView } =
    composeStepView(skill, provider, ["load"], {
      draft: {
        reviewId: REVIEW_ID,
        scope: skill.scope,
        subjectId: skill.subjectId,
        subjectName: skill.subjectName,
        setting: "one-time",
      },
    });

  assert.deepEqual(accessibilityProblems(composedView), []);
  assertNeverAskNeverPreselected(composedView, switchResult.transition);
  assertNoControlsInOperationSection(operationSection);
  assert.equal(switchResult.transition.draftCleared, true);
  assert.equal(switchResult.transition.activeDraft, null);

  const neverAsk = rowFor(operationCopy, "never-ask");
  const newcomer = scenarioFor(neverAsk, "new-member");
  assert.deepEqual(
    newcomer.actions.map((action) => [
      action.operation,
      action.requiresQuestion,
    ]),
    [
      ["load", false],
      ["download", false],
    ],
  );
  assert.match(newcomer.summary, /new member is downloaded/i);

  for (const row of operationCopy.rows) {
    for (const scenario of row.scenarios) {
      assert.doesNotMatch(
        scenario.summary,
        /\bsearch\b/i,
        `${row.setting}/${scenario.id} must not imply search is covered`,
      );
      assert.ok(
        scenario.actions.every((action) => action.operation !== "search"),
      );
    }
  }
});

test("broad search-only preview never claims download or load is covered", () => {
  const belt = target("belt", "belt:search-only", "Search Pack", null);
  const { switchResult, operationCopy, operationSection, composedView } =
    composeStepView(belt, belt, ["search"]);

  assert.deepEqual(accessibilityProblems(composedView), []);
  assertNeverAskNeverPreselected(composedView, switchResult.transition);
  assertNoControlsInOperationSection(operationSection);
  assertOnlyOperationsMentioned(operationCopy, ["search"]);
});
