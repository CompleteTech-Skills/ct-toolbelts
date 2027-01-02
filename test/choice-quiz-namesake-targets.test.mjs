import test from "node:test";
import assert from "node:assert/strict";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { approvalChoices } from "../packages/picker/src/approval-choices.ts";
import {
  APPROVAL_CHOICE_QUESTION_CHECK_ACTION,
  APPROVAL_CHOICE_QUESTION_RETURN_ACTION,
  approvalChoiceQuestionCheckView,
  buildApprovalChoiceQuestions,
  compareApprovalChoicePrediction,
  findApprovalChoiceQuestion,
  readApprovalChoiceQuestionAction,
} from "../packages/picker/src/approval-choice-question-check.ts";
import {
  approvalChoiceDisambiguationView,
  buildApprovalChoiceDisambiguation,
} from "../packages/picker/src/approval-choice-subject-disambiguation.ts";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";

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

function exampleTargetFromEntry(entry) {
  const base = {
    scope: entry.scope,
    subjectId: entry.subjectId,
    subjectName: entry.subjectName,
    approvedVersion: entry.examples.approvedVersion,
    nextVersion: entry.examples.nextVersion,
  };
  if (entry.scope === "skill") {
    return base;
  }
  return {
    ...base,
    siblingItemId: entry.examples.siblingItemId,
    siblingItemName: entry.examples.siblingItemName,
  };
}

function assertNoPreselectionOrApprovalValues(view) {
  const root = { tag: "root", attrs: {}, children: view.body };
  const preselected = collectElements(
    root,
    (node) => node.attrs.checked === true || node.attrs.selected === true,
  );
  assert.deepEqual(preselected, []);

  const approvalSettingInputs = collectElements(
    root,
    (node) => node.attrs.name === "setting",
  );
  assert.deepEqual(approvalSettingInputs, []);

  const radios = collectElements(
    root,
    (node) => node.tag === "input" && node.attrs.type === "radio",
  );
  for (const radio of radios) {
    assert.equal(radio.attrs.name, "prediction");
    assert.equal(radio.attrs.checked, undefined);
    assert.notEqual(radio.attrs.value, "never-ask");
    assert.notEqual(radio.attrs.value, "one-time");
    assert.notEqual(radio.attrs.value, "one-time-plus-updates");
  }
}

test("builds disambiguation view first, then question checks for equally named subjects across scopes", () => {
  const targets = [
    {
      reviewId: "rev-namesake",
      scope: "skill",
      subjectId: "skill:toolkit",
      subjectName: "Toolkit",
      current: "one-time",
    },
    {
      reviewId: "rev-namesake",
      scope: "belt",
      subjectId: "belt:toolkit",
      subjectName: "Toolkit",
      current: "one-time-plus-updates",
    },
    {
      reviewId: "rev-namesake",
      scope: "provider",
      subjectId: "provider:toolkit",
      subjectName: "Toolkit",
      current: "never-ask",
    },
    {
      reviewId: "rev-namesake",
      scope: "source",
      subjectId: "source:toolkit",
      subjectName: "Toolkit",
      current: null,
    },
  ];
  const snapshot = structuredClone(targets);

  const comparison = buildApprovalChoiceDisambiguation(targets);
  assert.deepEqual(targets, snapshot);
  assert.equal(comparison.readOnly, true);
  assert.equal(comparison.allowsBulkApproval, false);
  assert.equal(comparison.savesPreferences, false);
  assert.equal(comparison.changesPermissions, false);
  assert.equal(comparison.neverAskPreselected, false);
  assert.equal(comparison.hasSharedDisplayNames, true);
  assert.equal(comparison.entryCount, 4);

  const disambiguationView = approvalChoiceDisambiguationView(targets);
  assert.deepEqual(accessibilityProblems(disambiguationView), []);
  assertNoPreselectionOrApprovalValues(disambiguationView);
  const disambiguationRoot = {
    tag: "root",
    attrs: {},
    children: disambiguationView.body,
  };
  assert.deepEqual(
    collectElements(disambiguationRoot, (node) =>
      ["form", "input", "select", "option", "textarea", "button"].includes(
        node.tag,
      ),
    ),
    [],
  );

  const seenKeys = new Set();
  const seenHeadingIds = new Set();
  const seenSentenceIds = new Set();

  for (const entry of comparison.entries) {
    assert.equal(entry.sharesDisplayName, true);
    assert.equal(entry.sameNameCount, 4);
    assert.equal(entry.collisionKind, "same-name-different-scope");
    assert.equal(entry.neverAskPreselected, false);
    assert.equal(entry.preselectedSetting, null);
    assert.equal(seenKeys.has(entry.targetKey), false);
    assert.equal(seenHeadingIds.has(entry.headingId), false);
    seenKeys.add(entry.targetKey);
    seenHeadingIds.add(entry.headingId);

    const exampleTarget = exampleTargetFromEntry(entry);
    const questions = buildApprovalChoiceQuestions(exampleTarget);
    const offeredChoices = approvalChoices(entry.scope);
    assert.equal(entry.choiceCount, offeredChoices.length);

    if (entry.scope === "skill") {
      assert.equal(entry.choiceCount, 2);
      assert.equal(entry.neverAskAvailable, false);
      assert.equal(questions.length, 6);
      assert.deepEqual(
        [...new Set(questions.map((q) => q.choice.setting))],
        ["one-time", "one-time-plus-updates"],
      );
      assert.deepEqual(
        [...new Set(questions.map((q) => q.id))],
        ["same-version", "update", "failed-check"],
      );
      assert.throws(
        () =>
          findApprovalChoiceQuestion(
            exampleTarget,
            "never-ask",
            "same-version",
          ),
        TypeError,
      );
      assert.throws(
        () =>
          findApprovalChoiceQuestion(exampleTarget, "one-time", "new-sibling"),
        TypeError,
      );
    } else {
      assert.equal(entry.choiceCount, 3);
      assert.equal(entry.neverAskAvailable, true);
      assert.equal(questions.length, 12);
      assert.deepEqual(
        [...new Set(questions.map((q) => q.choice.setting))],
        ["one-time", "one-time-plus-updates", "never-ask"],
      );
      assert.deepEqual(
        [...new Set(questions.map((q) => q.id))],
        ["same-version", "update", "new-sibling", "failed-check"],
      );
    }

    for (const choice of offeredChoices) {
      const sentenceId = entry.choiceSentenceIds[choice.setting];
      assert.equal(seenSentenceIds.has(sentenceId), false);
      seenSentenceIds.add(sentenceId);

      const sentenceNodes = collectElements(
        disambiguationRoot,
        (node) => node.attrs.id === sentenceId,
      );
      assert.equal(sentenceNodes.length, 1);
      assert.equal(textOf(sentenceNodes[0]), choice.sentence);
    }

    for (const question of questions) {
      assert.equal(question.scope, entry.scope);
      assert.equal(question.subjectId, entry.subjectId);
      assert.equal(question.subjectName, entry.subjectName);
    }

    const sampleQuestionView = approvalChoiceQuestionCheckView(
      exampleTarget,
      "one-time",
      "update",
    );
    assert.deepEqual(accessibilityProblems(sampleQuestionView), []);
    assertNoPreselectionOrApprovalValues(sampleQuestionView);
    const html = renderPage(sampleQuestionView);
    assert.match(html, /collects no responses/i);
    assert.match(html, /grants no approval/i);
    assert.match(html, /no claim about actual user comprehension/i);
  }
});

test("reordering a skill and belt with the same label keeps identity and choice count intact", () => {
  const skill = {
    reviewId: "rev-order",
    scope: "skill",
    subjectId: "skill:release-check",
    subjectName: "Release check",
    current: "one-time",
  };
  const belt = {
    reviewId: "rev-order",
    scope: "belt",
    subjectId: "belt:release-check",
    subjectName: "Release check",
    current: "never-ask",
  };

  const firstOrder = [skill, belt];
  const reversedOrder = [belt, skill];

  const comparisonA = buildApprovalChoiceDisambiguation(firstOrder);
  const comparisonB = buildApprovalChoiceDisambiguation(reversedOrder);

  const byKeyA = new Map(comparisonA.entries.map((e) => [e.targetKey, e]));
  const byKeyB = new Map(comparisonB.entries.map((e) => [e.targetKey, e]));

  assert.deepEqual([...byKeyA.keys()].sort(), [...byKeyB.keys()].sort());

  for (const [key, entryA] of byKeyA.entries()) {
    const entryB = byKeyB.get(key);
    assert.ok(entryB);
    assert.equal(entryB.scope, entryA.scope);
    assert.equal(entryB.subjectId, entryA.subjectId);
    assert.equal(entryB.subjectName, entryA.subjectName);
    assert.equal(entryB.heading, entryA.heading);
    assert.equal(entryB.headingId, entryA.headingId);
    assert.equal(entryB.choiceCount, entryA.choiceCount);
    assert.equal(entryB.choiceCount, entryA.scope === "skill" ? 2 : 3);
    assert.equal(entryB.neverAskAvailable, entryA.scope === "belt");
    assert.equal(entryB.collisionKind, "same-name-different-scope");
    assert.deepEqual(entryB.choiceSentenceIds, entryA.choiceSentenceIds);

    const questionsA = buildApprovalChoiceQuestions(
      exampleTargetFromEntry(entryA),
    );
    const questionsB = buildApprovalChoiceQuestions(
      exampleTargetFromEntry(entryB),
    );
    assert.deepEqual(questionsB, questionsA);
  }

  for (const order of [firstOrder, reversedOrder]) {
    const view = approvalChoiceDisambiguationView(order);
    assert.deepEqual(accessibilityProblems(view), []);
    const sections = collectElements(
      { tag: "root", attrs: {}, children: view.body },
      (node) =>
        node.tag === "section" && typeof node.attrs["data-scope"] === "string",
    );
    assert.deepEqual(
      sections.map((section) => [
        section.attrs["data-scope"],
        section.attrs["data-subject-id"],
      ]),
      order.map((item) => [item.scope, item.subjectId]),
    );
  }
});

test("compares predicted consequences for updates and new downloads with displayed sentences", () => {
  const targets = [
    {
      reviewId: "rev-copy",
      scope: "skill",
      subjectId: "skill:runner",
      subjectName: "Runner",
      current: null,
    },
    {
      reviewId: "rev-copy",
      scope: "belt",
      subjectId: "belt:runner",
      subjectName: "Runner",
      current: null,
    },
    {
      reviewId: "rev-copy",
      scope: "provider",
      subjectId: "provider:runner",
      subjectName: "Runner",
      current: null,
    },
    {
      reviewId: "rev-copy",
      scope: "source",
      subjectId: "source:runner",
      subjectName: "Runner",
      current: null,
    },
  ];

  const comparison = buildApprovalChoiceDisambiguation(targets);
  const disambiguationRoot = {
    tag: "root",
    attrs: {},
    children: approvalChoiceDisambiguationView(targets).body,
  };

  for (const entry of comparison.entries) {
    const exampleTarget = exampleTargetFromEntry(entry);
    const offeredChoices = approvalChoices(entry.scope);

    for (const choice of offeredChoices) {
      const sentenceNode = collectElements(
        disambiguationRoot,
        (node) => node.attrs.id === entry.choiceSentenceIds[choice.setting],
      )[0];
      assert.equal(textOf(sentenceNode), choice.sentence);

      const row = entry.examples.rows.find(
        (candidate) => candidate.setting === choice.setting,
      );
      assert.ok(row);
      const updateScenario = row.scenarios.find(
        (scenario) => scenario.scenario === "update",
      );
      assert.ok(updateScenario);

      // Update scenario check.
      const updateQuestion = findApprovalChoiceQuestion(
        exampleTarget,
        choice.setting,
        "update",
      );
      assert.equal(updateQuestion.choice.sentence, choice.sentence);
      assert.equal(updateQuestion.outcome, updateScenario.outcome);
      assert.equal(updateQuestion.explanation, updateScenario.summary);

      const expectedUpdatePrediction =
        choice.setting === "one-time" ? "asks-first" : "loads-with-warning";
      assert.equal(updateQuestion.expectedPrediction, expectedUpdatePrediction);

      const updateMatch = compareApprovalChoicePrediction(
        updateQuestion,
        expectedUpdatePrediction,
      );
      assert.equal(updateMatch.matched, true);

      const updateView = approvalChoiceQuestionCheckView(
        exampleTarget,
        choice.setting,
        "update",
        { revealed: true, prediction: expectedUpdatePrediction },
      );
      assert.deepEqual(accessibilityProblems(updateView), []);
      const updateHtml = renderNodes(updateView.body);
      assert.ok(updateHtml.includes(choice.sentence));
      assert.ok(updateHtml.includes(updateQuestion.explanation));
      assert.match(
        updateHtml,
        /Your prediction matches the documented outcome\./,
      );

      if (choice.setting === "one-time-plus-updates") {
        assert.match(choice.sentence, /load with a warning/i);
        assert.match(updateQuestion.explanation, /warning/i);
      }

      // New download scenario check for broad scopes.
      if (entry.scope !== "skill") {
        const downloadQuestion = findApprovalChoiceQuestion(
          exampleTarget,
          choice.setting,
          "new-sibling",
        );
        const expectedDownload =
          choice.setting === "never-ask"
            ? "downloads-and-loads-without-asking"
            : "asks-first";
        assert.equal(
          downloadQuestion.downloadIncluded,
          choice.setting === "never-ask",
        );
        assert.equal(downloadQuestion.expectedPrediction, expectedDownload);

        const wrongPrediction =
          choice.setting === "never-ask"
            ? "asks-first"
            : "downloads-and-loads-without-asking";
        const mismatch = compareApprovalChoicePrediction(
          downloadQuestion,
          wrongPrediction,
        );
        assert.equal(mismatch.matched, false);

        const downloadView = approvalChoiceQuestionCheckView(
          exampleTarget,
          choice.setting,
          "new-sibling",
          { revealed: true, prediction: wrongPrediction },
        );
        assert.deepEqual(accessibilityProblems(downloadView), []);
        const downloadHtml = renderNodes(downloadView.body);
        assert.ok(downloadHtml.includes(choice.sentence));
        assert.ok(downloadHtml.includes(downloadQuestion.explanation));
        assert.match(
          downloadHtml,
          /Your prediction differs from the documented outcome\./,
        );

        if (choice.setting === "never-ask") {
          assert.match(
            choice.sentence,
            new RegExp(
              `downloads and loads new items from this ${entry.scope}`,
              "i",
            ),
          );
        }
      }

      // Failed security check always pauses, even under Never ask.
      const failedQuestion = findApprovalChoiceQuestion(
        exampleTarget,
        choice.setting,
        "failed-check",
      );
      assert.equal(failedQuestion.expectedPrediction, "pauses-for-review");
      const failedView = approvalChoiceQuestionCheckView(
        exampleTarget,
        choice.setting,
        "failed-check",
        { revealed: true, prediction: "loads-without-asking" },
      );
      assert.deepEqual(accessibilityProblems(failedView), []);
      assert.match(
        renderNodes(failedView.body),
        /failed security scan pauses the item/i,
      );
    }
  }
});

test("distinguishes a provider and a source sharing the same display label", () => {
  const provider = {
    reviewId: "rev-prov-src",
    scope: "provider",
    subjectId: "provider:acme-catalog",
    subjectName: "Acme Catalog",
    current: "never-ask",
  };
  const source = {
    reviewId: "rev-prov-src",
    scope: "source",
    subjectId: "source:acme-catalog",
    subjectName: "Acme Catalog",
    current: null,
  };

  const comparison = buildApprovalChoiceDisambiguation([provider, source]);
  assert.equal(comparison.hasSharedDisplayNames, true);
  assert.equal(comparison.entryCount, 2);

  const [providerEntry, sourceEntry] = comparison.entries;
  assert.notEqual(providerEntry.targetKey, sourceEntry.targetKey);
  assert.notEqual(providerEntry.headingId, sourceEntry.headingId);
  assert.equal(
    providerEntry.heading,
    "Provider: Acme Catalog (provider:acme-catalog)",
  );
  assert.equal(
    sourceEntry.heading,
    "Source: Acme Catalog (source:acme-catalog)",
  );
  assert.equal(providerEntry.collisionKind, "same-name-different-scope");
  assert.equal(sourceEntry.collisionKind, "same-name-different-scope");
  assert.equal(providerEntry.neverAskPreselected, false);
  assert.equal(sourceEntry.neverAskPreselected, false);

  const providerTarget = exampleTargetFromEntry(providerEntry);
  const sourceTarget = exampleTargetFromEntry(sourceEntry);

  const providerNever = findApprovalChoiceQuestion(
    providerTarget,
    "never-ask",
    "new-sibling",
  );
  const sourceNever = findApprovalChoiceQuestion(
    sourceTarget,
    "never-ask",
    "new-sibling",
  );
  assert.match(providerNever.choice.sentence, /from this provider\./);
  assert.match(sourceNever.choice.sentence, /from this source\./);
  assert.notEqual(providerNever.choice.sentence, sourceNever.choice.sentence);

  // Submitting provider's subject ID against source's target must be rejected.
  const crossTarget = readApprovalChoiceQuestionAction(
    {
      action: [APPROVAL_CHOICE_QUESTION_CHECK_ACTION],
      subject: [providerTarget.subjectId],
      choice: ["never-ask"],
      question: ["new-sibling"],
      prediction: ["downloads-and-loads-without-asking"],
    },
    sourceTarget,
  );
  assert.equal(crossTarget.ok, false);

  const disambiguationView = approvalChoiceDisambiguationView([
    provider,
    source,
  ]);
  assert.deepEqual(accessibilityProblems(disambiguationView), []);
  const html = renderPage(disambiguationView);
  assert.match(html, /provider:acme-catalog/);
  assert.match(html, /source:acme-catalog/);
});

test("no question or return path preselects Never ask or accepts approval form values", () => {
  const targets = [
    {
      reviewId: "rev-return",
      scope: "skill",
      subjectId: "skill:audit",
      subjectName: "Audit",
      current: "one-time",
    },
    {
      reviewId: "rev-return",
      scope: "belt",
      subjectId: "belt:audit",
      subjectName: "Audit",
      current: "never-ask",
    },
    {
      reviewId: "rev-return",
      scope: "provider",
      subjectId: "provider:audit",
      subjectName: "Audit",
      current: "never-ask",
    },
    {
      reviewId: "rev-return",
      scope: "source",
      subjectId: "source:audit",
      subjectName: "Audit",
      current: "never-ask",
    },
  ];

  const comparison = buildApprovalChoiceDisambiguation(targets);
  for (const entry of comparison.entries) {
    const target = exampleTargetFromEntry(entry);
    const questions = buildApprovalChoiceQuestions(target);

    for (const question of questions) {
      const initialView = approvalChoiceQuestionCheckView(
        target,
        question.choice.setting,
        question.id,
      );
      assertNoPreselectionOrApprovalValues(initialView);

      const revealedView = approvalChoiceQuestionCheckView(
        target,
        question.choice.setting,
        question.id,
        { revealed: true, prediction: question.expectedPrediction },
      );
      assertNoPreselectionOrApprovalValues(revealedView);
      const revealedHtml = renderNodes(revealedView.body);
      assert.match(
        revealedHtml,
        new RegExp(APPROVAL_CHOICE_QUESTION_RETURN_ACTION),
      );

      const returnResult = readApprovalChoiceQuestionAction(
        {
          action: [APPROVAL_CHOICE_QUESTION_RETURN_ACTION],
          subject: [target.subjectId],
          choice: [question.choice.setting],
          question: [question.id],
        },
        target,
      );
      assert.deepEqual(returnResult, {
        ok: true,
        kind: "return",
        subjectId: target.subjectId,
        setting: question.choice.setting,
        questionId: question.id,
      });

      const returnedView = approvalChoiceQuestionCheckView(
        target,
        returnResult.setting,
        returnResult.questionId,
      );
      assertNoPreselectionOrApprovalValues(returnedView);
      const returnedHtml = renderNodes(returnedView.body);
      assert.ok(!returnedHtml.includes("Documented outcome:"));

      const injectedSetting = readApprovalChoiceQuestionAction(
        {
          action: [APPROVAL_CHOICE_QUESTION_RETURN_ACTION],
          subject: [target.subjectId],
          choice: [question.choice.setting],
          question: [question.id],
          setting: ["never-ask"],
        },
        target,
      );
      assert.equal(injectedSetting.ok, false);
    }
  }
});
