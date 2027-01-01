import assert from "node:assert/strict";
import test from "node:test";
import { approvalChoiceRecapWithTargetLabels } from "../packages/picker/src/choice-recap-target-labels.ts";
import {
  approvalTargetKey,
  buildApprovalChoiceDisambiguation,
} from "../packages/picker/src/approval-choice-subject-disambiguation.ts";
import {
  buildChoiceDownloadVersusUse,
  choiceDownloadVersusUseView,
} from "../packages/picker/src/choice-download-versus-use.ts";
import {
  approvalChoiceFields,
  approvalChoices,
} from "../packages/picker/src/approval-choices.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function collect(node, predicate, out = []) {
  if (typeof node === "string") return out;
  if (predicate(node)) out.push(node);
  for (const child of node.children) collect(child, predicate, out);
  return out;
}

function textOf(node) {
  if (typeof node === "string") return node;
  return node.children.map(textOf).join("");
}

function assertReadOnlyView(view, label) {
  const interactive = collect(
    view,
    (node) =>
      node.tag === "form" || node.tag === "button" || node.tag === "input",
  );
  assert.deepEqual(
    interactive,
    [],
    `${label} must not render form, button, or input controls`,
  );
  const html = renderNodes([view]);
  assert.doesNotMatch(html, /type="submit"/i, `${label} must not submit`);
}

function recapRow(target, setting) {
  return {
    targetKey: approvalTargetKey(target),
    scope: target.scope,
    scopeLabel: target.scope[0].toUpperCase() + target.scope.slice(1),
    subjectName: target.subjectName,
    subjectId: target.subjectId,
    setting,
  };
}

function buildOperationExplanation(target, operationState) {
  return buildChoiceDownloadVersusUse({
    scope: target.scope,
    scopeId: target.subjectId,
    subjectName: target.subjectName,
    downloadSetting: operationState.downloadSetting,
    loadSetting: operationState.loadSetting,
  });
}

function expectedRecapSentence(scope, setting) {
  if (setting === null) {
    return "No choice yet. This entry is unanswered.";
  }
  const choice = approvalChoices(scope).find(
    (candidate) => candidate.setting === setting,
  );
  assert.ok(choice, `expected valid choice ${setting} for ${scope}`);
  return `${choice.label}. ${choice.sentence}`;
}

function assertRecapMatchesExample(
  itemNode,
  target,
  operation,
  explanation,
  rawSetting,
) {
  const heading = textOf(collect(itemNode, (node) => node.tag === "strong")[0]);
  const sentence = textOf(collect(itemNode, (node) => node.tag === "p")[0]);
  const scopeLabel = target.scope[0].toUpperCase() + target.scope.slice(1);
  assert.equal(
    heading,
    `${scopeLabel}: ${target.subjectName} (${target.subjectId})`,
  );

  const update = explanation.choices.find(
    (scenario) => scenario.scenario === "existing-member-update",
  );
  assert.ok(update, `${target.subjectId} has existing-member update scenario`);
  const updateOp = update[operation];
  const added = explanation.choices.find(
    (scenario) => scenario.scenario === "new-member",
  );

  assert.equal(
    sentence,
    expectedRecapSentence(target.scope, rawSetting),
    `${target.subjectId} ${operation} recap sentence matches choice copy`,
  );

  if (rawSetting === null) {
    assert.equal(updateOp.wasUnset, true);
    assert.equal(updateOp.setting, "one-time");
    assert.equal(updateOp.decision.outcome, "approval-required");
    assert.match(sentence, /No choice yet\. This entry is unanswered\./);
    assert.match(
      updateOp.summary,
      operation === "download"
        ? /Asks before downloading\./
        : /Asks before loading\./,
    );
    return;
  }

  assert.equal(updateOp.wasUnset, false);
  assert.equal(updateOp.setting, rawSetting);

  if (rawSetting === "one-time") {
    assert.equal(updateOp.decision.outcome, "approval-required");
    assert.match(
      updateOp.summary,
      operation === "download"
        ? /Asks before downloading\./
        : /Asks before loading\./,
    );
    assert.match(sentence, /asks again/i);
  } else if (rawSetting === "one-time-plus-updates") {
    assert.equal(updateOp.decision.outcome, "soft-warning");
    assert.match(
      updateOp.summary,
      operation === "download"
        ? /Downloads with a warning, without asking again\./
        : /Loads with a warning, without asking again\./,
    );
    assert.match(sentence, /load with a warning/i);
    if (target.scope !== "skill") {
      assert.ok(added, `${target.subjectId} includes new-member scenario`);
      assert.equal(added[operation].decision.outcome, "approval-required");
      assert.match(sentence, /asks before anything new/i);
    }
  } else if (rawSetting === "never-ask") {
    assert.notEqual(target.scope, "skill");
    assert.ok(added, `${target.subjectId} includes new-member scenario`);
    assert.equal(updateOp.decision.outcome, "soft-warning");
    assert.equal(added[operation].decision.outcome, "allowed");
    assert.match(
      updateOp.summary,
      operation === "download"
        ? /Downloads with a warning, without asking again\./
        : /Loads with a warning, without asking again\./,
    );
    assert.match(
      added[operation].summary,
      operation === "download"
        ? /Downloads without asking again\./
        : /Loads without asking again\./,
    );
    assert.match(
      sentence,
      new RegExp(`downloads and loads new items from this ${target.scope}\\.`),
    );
  }
}

function makeTargets() {
  const skill = {
    reviewId: "review-crossed-1",
    scope: "skill",
    subjectId: "skills/shared-check/SKILL.md",
    subjectName: "Shared Check",
    current: null,
  };
  const belt = {
    reviewId: "review-crossed-1",
    scope: "belt",
    subjectId: "belt:release-kit",
    subjectName: "Release Kit",
    current: null,
  };
  const providerAlpha = {
    reviewId: "review-crossed-1",
    scope: "provider",
    subjectId: "provider:shared-alpha",
    subjectName: "Shared Provider",
    current: null,
  };
  const providerBeta = {
    reviewId: "review-crossed-1",
    scope: "provider",
    subjectId: "provider:shared-beta",
    subjectName: "Shared Provider",
    current: null,
  };
  return { skill, belt, providerAlpha, providerBeta };
}

function crossCheckOrder(targets, stateById, operation, label) {
  const disambiguation = buildApprovalChoiceDisambiguation(targets);
  assert.equal(disambiguation.readOnly, true);
  assert.equal(disambiguation.allowsBulkApproval, false);
  assert.equal(disambiguation.savesPreferences, false);
  assert.equal(disambiguation.changesPermissions, false);
  assert.equal(disambiguation.neverAskPreselected, false);
  assert.equal(disambiguation.hasSharedDisplayNames, true);

  const sharedProviders = disambiguation.entries.filter(
    (entry) => entry.subjectName === "Shared Provider",
  );
  assert.equal(sharedProviders.length, 2);
  for (const entry of sharedProviders) {
    assert.equal(entry.collisionKind, "same-name-same-scope");
    assert.equal(entry.sharesDisplayName, true);
  }

  const settingKey =
    operation === "download" ? "downloadSetting" : "loadSetting";
  const rows = targets.map((target) =>
    recapRow(target, stateById.get(target.subjectId)[settingKey]),
  );
  const recapView = approvalChoiceRecapWithTargetLabels(disambiguation, rows);
  assertReadOnlyView(recapView, `${label} recap (${operation})`);

  const items = collect(recapView, (node) => node.tag === "li");
  assert.equal(items.length, targets.length);

  for (let index = 0; index < targets.length; index += 1) {
    const target = targets[index];
    const state = stateById.get(target.subjectId);
    const explanation = buildOperationExplanation(target, state);
    assertRecapMatchesExample(
      items[index],
      target,
      operation,
      explanation,
      state[settingKey],
    );

    const comparisonView = choiceDownloadVersusUseView({
      scope: target.scope,
      scopeId: target.subjectId,
      subjectName: target.subjectName,
      downloadSetting: state.downloadSetting,
      loadSetting: state.loadSetting,
    });
    assertReadOnlyView(
      comparisonView,
      `${label} download-vs-use view (${target.subjectId})`,
    );
    const comparisonText = textOf(comparisonView);
    if (target.scope === "skill") {
      assert.equal(explanation.includesNewMember, false);
      assert.match(comparisonText, /One time and One time plus updates/);
      assert.doesNotMatch(comparisonText, /Never ask/);
    } else {
      assert.equal(explanation.includesNewMember, true);
      assert.match(
        comparisonText,
        new RegExp(
          `Never ask also includes downloading new items from this ${target.scope}\\.`,
        ),
      );
    }
  }
}

test("cross-checks target-labeled recap against download-vs-use across reorder, single download edit, and return to original order", () => {
  const { skill, belt, providerAlpha, providerBeta } = makeTargets();
  const originalOrder = [skill, belt, providerAlpha, providerBeta];
  const reordered = [providerBeta, skill, providerAlpha, belt];

  const stateById = new Map([
    [
      skill.subjectId,
      { downloadSetting: "one-time", loadSetting: "one-time-plus-updates" },
    ],
    [
      belt.subjectId,
      { downloadSetting: "never-ask", loadSetting: "one-time-plus-updates" },
    ],
    // Opposite operations left unset across the two providers sharing a visible label.
    [
      providerAlpha.subjectId,
      { downloadSetting: null, loadSetting: "one-time-plus-updates" },
    ],
    [
      providerBeta.subjectId,
      { downloadSetting: "never-ask", loadSetting: null },
    ],
  ]);

  // 1. Original order: confirm both providers keep opposite unset defaults local.
  crossCheckOrder(originalOrder, stateById, "download", "original order");
  crossCheckOrder(originalOrder, stateById, "load", "original order");

  // 2. Reorder questions before editing and verify every recap sentence stays paired.
  crossCheckOrder(reordered, stateById, "download", "reordered");
  crossCheckOrder(reordered, stateById, "load", "reordered");

  const alphaBefore = buildOperationExplanation(
    providerAlpha,
    stateById.get(providerAlpha.subjectId),
  );
  assert.equal(alphaBefore.choices[0].download.wasUnset, true);
  assert.equal(alphaBefore.choices[0].download.setting, "one-time");
  assert.equal(alphaBefore.choices[0].load.wasUnset, false);
  assert.equal(alphaBefore.choices[0].load.setting, "one-time-plus-updates");

  const betaBefore = buildOperationExplanation(
    providerBeta,
    stateById.get(providerBeta.subjectId),
  );
  assert.equal(betaBefore.choices[0].download.wasUnset, false);
  assert.equal(betaBefore.choices[0].download.setting, "never-ask");
  assert.equal(betaBefore.choices[0].load.wasUnset, true);
  assert.equal(betaBefore.choices[0].load.setting, "one-time");

  // 3. Change only the download choice for providerAlpha while reordered.
  const updatedStateById = new Map(stateById);
  updatedStateById.set(providerAlpha.subjectId, {
    ...stateById.get(providerAlpha.subjectId),
    downloadSetting: "never-ask",
  });

  crossCheckOrder(
    reordered,
    updatedStateById,
    "download",
    "reordered after download edit",
  );
  crossCheckOrder(
    reordered,
    updatedStateById,
    "load",
    "reordered after download edit",
  );

  // 4. Return to the original order and confirm the edit stayed on providerAlpha only.
  crossCheckOrder(
    originalOrder,
    updatedStateById,
    "download",
    "returned to original order",
  );
  crossCheckOrder(
    originalOrder,
    updatedStateById,
    "load",
    "returned to original order",
  );

  const alphaAfter = buildOperationExplanation(
    providerAlpha,
    updatedStateById.get(providerAlpha.subjectId),
  );
  assert.equal(alphaAfter.choices[0].download.wasUnset, false);
  assert.equal(alphaAfter.choices[0].download.setting, "never-ask");
  assert.equal(alphaAfter.choices[1].download.decision.outcome, "allowed");
  assert.match(
    alphaAfter.choices[1].download.summary,
    /Downloads without asking again\./,
  );
  assert.equal(alphaAfter.choices[0].load.wasUnset, false);
  assert.equal(alphaAfter.choices[0].load.setting, "one-time-plus-updates");
  assert.equal(
    alphaAfter.choices[1].load.decision.outcome,
    "approval-required",
  );

  const betaAfter = buildOperationExplanation(
    providerBeta,
    updatedStateById.get(providerBeta.subjectId),
  );
  assert.equal(betaAfter.choices[0].download.wasUnset, false);
  assert.equal(betaAfter.choices[0].download.setting, "never-ask");
  assert.equal(betaAfter.choices[0].load.wasUnset, true);
  assert.equal(betaAfter.choices[0].load.setting, "one-time");
  assert.equal(betaAfter.choices[0].load.decision.outcome, "approval-required");
  assert.equal(betaAfter.choices[1].load.decision.outcome, "approval-required");

  // Confirm the omitted-choice view explicitly ties the one-time default to the unset operation.
  const alphaUnsetHtml = renderNodes([
    choiceDownloadVersusUseView({
      scope: providerAlpha.scope,
      scopeId: providerAlpha.subjectId,
      subjectName: providerAlpha.subjectName,
      downloadSetting: null,
      loadSetting: "one-time-plus-updates",
    }),
  ]);
  assert.match(alphaUnsetHtml, /Unset, so One time is used by default\./);
  assert.match(alphaUnsetHtml, /Current setting: One time plus updates\./);
  assert.match(
    alphaUnsetHtml,
    /Never ask also includes downloading new items from this provider\./,
  );
  assert.match(alphaUnsetHtml, /does not approve or start either operation\./);
});

test("skill never offers a third option while broad scopes explicitly describe new downloads", () => {
  assert.deepEqual(
    approvalChoices("skill").map((choice) => choice.setting),
    ["one-time", "one-time-plus-updates"],
  );
  const skillFields = approvalChoiceFields("skill", null, {
    subjectName: "Shared Check",
  });
  const skillRadios = collect(
    skillFields,
    (node) => node.tag === "input" && node.attrs.type === "radio",
  );
  assert.deepEqual(
    skillRadios.map((radio) => radio.attrs.value),
    ["one-time", "one-time-plus-updates"],
  );
  assert.doesNotMatch(textOf(skillFields), /Never ask/);

  const skillExplanation = buildChoiceDownloadVersusUse({
    scope: "skill",
    scopeId: "skills/shared-check/SKILL.md",
    subjectName: "Shared Check",
    downloadSetting: null,
    loadSetting: "one-time-plus-updates",
  });
  assert.deepEqual(
    skillExplanation.choices.map((choice) => choice.scenario),
    ["existing-member-update"],
  );
  assert.equal(skillExplanation.includesNewMember, false);

  for (const [scope, scopeId, subjectName] of [
    ["belt", "belt:release-kit", "Release Kit"],
    ["provider", "provider:shared-alpha", "Shared Provider"],
    ["provider", "provider:shared-beta", "Shared Provider"],
  ]) {
    const neverAsk = approvalChoices(scope).find(
      (choice) => choice.setting === "never-ask",
    );
    assert.ok(neverAsk, `${scope} offers never-ask`);
    assert.match(
      neverAsk.sentence,
      new RegExp(`downloads and loads new items from this ${scope}\\.`),
    );

    const view = choiceDownloadVersusUseView({
      scope,
      scopeId,
      subjectName,
      downloadSetting: "never-ask",
      loadSetting: "one-time",
    });
    assertReadOnlyView(view, `${scope} ${scopeId}`);
    assert.match(
      textOf(view),
      new RegExp(
        `Never ask also includes downloading new items from this ${scope}\\.`,
      ),
    );
  }
});
