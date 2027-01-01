import test from "node:test";
import assert from "node:assert/strict";
import { buildApprovalChoiceQuestions } from "../packages/picker/src/approval-choice-question-check.ts";
import {
  checkDisplayedDefaultNeverSelectsNeverAsk,
  evaluateApprovalChoiceReadingCheck,
} from "../experiments/approval-choice-reading-check.ts";

const ALL_SCOPES = ["skill", "belt", "provider", "source", "organization"];

function subjectFor(scope, suffix = "example") {
  return {
    scope,
    subjectId: `${scope}:${suffix}`,
    subjectName: `Synthetic ${scope} ${suffix}`,
    approvedVersion: "1.0.0",
    nextVersion: "1.1.0",
  };
}

function perfectAnswersFor(subjects) {
  const answers = [];
  for (const subject of subjects) {
    for (const q of buildApprovalChoiceQuestions(subject)) {
      answers.push({
        subjectId: q.subjectId,
        setting: q.choice.setting,
        questionId: q.id,
        prediction: q.expectedPrediction,
      });
    }
  }
  return answers;
}

test("checkDisplayedDefaultNeverSelectsNeverAsk passes for every scope", () => {
  for (const scope of ALL_SCOPES) {
    const check = checkDisplayedDefaultNeverSelectsNeverAsk(scope);
    assert.ok(Object.isFrozen(check));
    assert.equal(check.scope, scope);
    assert.equal(check.neverAskOffered, scope !== "skill");
    assert.equal(check.defaultSelectedSetting, "one-time");
    assert.equal(check.neverAskSelectedByDefault, false);
    assert.equal(check.neverAskSelectedForAnyCurrent, false);
    assert.equal(check.passed, true);
  }
});

test("rejects invalid subjects and responses arguments", () => {
  assert.throws(() => evaluateApprovalChoiceReadingCheck(null, []), TypeError);
  assert.throws(() => evaluateApprovalChoiceReadingCheck([], null), TypeError);
  assert.throws(
    () =>
      evaluateApprovalChoiceReadingCheck(
        [subjectFor("skill", "dup"), subjectFor("skill", "dup")],
        [],
      ),
    TypeError,
  );
});

test("handles empty responses and empty subjects without errors or division by zero", () => {
  const emptyAll = evaluateApprovalChoiceReadingCheck([], []);
  assert.ok(Object.isFrozen(emptyAll));
  assert.equal(
    emptyAll.claimStatus,
    "supplied-answers-only-no-comprehension-claim",
  );
  assert.equal(emptyAll.responseCount, 0);
  assert.equal(emptyAll.answeredCount, 0);
  assert.equal(emptyAll.unansweredCount, 0);
  assert.equal(emptyAll.accuracy, null);
  assert.equal(emptyAll.settingPairConfusions.length, 0);
  assert.equal(emptyAll.defaultSelectionChecks.length, 5);
  assert.equal(emptyAll.allDefaultsNeverSelectNeverAsk, true);
  assert.equal(
    emptyAll.collections.updateVsNewDownload
      .distinguishesUpdatesFromNewDownloads,
    null,
  );

  const subjects = ALL_SCOPES.map((scope) => subjectFor(scope));
  const noResponses = evaluateApprovalChoiceReadingCheck(subjects, []);
  assert.equal(noResponses.responseCount, 0);
  assert.equal(noResponses.acceptedResponseCount, 0);
  assert.equal(noResponses.singleSkill.questionCount, 6);
  assert.equal(noResponses.collections.questionCount, 4 * 12);
  assert.equal(noResponses.singleSkill.newMembersPossible, false);
  assert.equal(noResponses.collections.newMembersPossible, true);
  assert.equal(noResponses.singleSkill.updateVsNewDownload, null);
  assert.equal(
    noResponses.collections.updateVsNewDownload.updateAccuracy,
    null,
  );
  assert.equal(
    noResponses.collections.updateVsNewDownload.newDownloadAccuracy,
    null,
  );
  assert.equal(noResponses.allDefaultsNeverSelectNeverAsk, true);
});

test("scores perfect responses separately for single skill and collections", () => {
  const subjects = [subjectFor("skill"), subjectFor("belt")];
  const responses = [
    { responseId: "anon-1", answers: perfectAnswersFor(subjects) },
  ];
  const result = evaluateApprovalChoiceReadingCheck(subjects, responses);

  assert.equal(result.responseCount, 1);
  assert.equal(result.acceptedResponseCount, 1);
  assert.equal(result.rejectedResponseCount, 0);
  assert.equal(result.answeredCount, 18);
  assert.equal(result.correctCount, 18);
  assert.equal(result.incorrectCount, 0);
  assert.equal(result.unansweredCount, 0);
  assert.equal(result.duplicateCount, 0);
  assert.equal(result.rejectedAnswerCount, 0);
  assert.equal(result.accuracy, 1);
  assert.equal(result.settingPairConfusions.length, 0);

  // Single skill stays separate and never lists never-ask or new-sibling.
  assert.equal(result.singleSkill.answeredCount, 6);
  assert.equal(result.singleSkill.correctCount, 6);
  assert.equal(result.singleSkill.accuracy, 1);
  assert.deepEqual(result.singleSkill.offeredSettings, [
    "one-time",
    "one-time-plus-updates",
  ]);
  assert.deepEqual(
    result.singleSkill.questionBreakdown.map((q) => q.questionId),
    ["same-version", "update", "failed-check"],
  );
  assert.equal(result.singleSkill.updateVsNewDownload, null);

  // Collections include never-ask and new-sibling.
  assert.equal(result.collections.answeredCount, 12);
  assert.equal(result.collections.correctCount, 12);
  assert.equal(result.collections.accuracy, 1);
  assert.deepEqual(result.collections.offeredSettings, [
    "never-ask",
    "one-time",
    "one-time-plus-updates",
  ]);
  const uvn = result.collections.updateVsNewDownload;
  assert.equal(uvn.updateAnsweredCount, 3);
  assert.equal(uvn.updateCorrectCount, 3);
  assert.equal(uvn.newDownloadAnsweredCount, 3);
  assert.equal(uvn.newDownloadCorrectCount, 3);
  assert.equal(uvn.updatesMistakenForNewDownloadsCount, 0);
  assert.equal(uvn.neverAskNewDownloadsMissedCount, 0);
  assert.equal(uvn.oneTimeMistakenForUpdatesCount, 0);
  assert.equal(uvn.distinguishesUpdatesFromNewDownloads, true);
});

test("detects reversed responses and reports exact confused setting pairs", () => {
  const skill = subjectFor("skill");
  const belt = subjectFor("belt");
  const responses = [
    {
      responseId: "anon-rev",
      answers: [
        // Single skill: swap one-time and one-time-plus-updates on update.
        {
          subjectId: skill.subjectId,
          setting: "one-time",
          questionId: "update",
          prediction: "loads-with-warning",
        },
        {
          subjectId: skill.subjectId,
          setting: "one-time-plus-updates",
          questionId: "update",
          prediction: "asks-first",
        },
        // Collection: swap one-time-plus-updates and never-ask on new-sibling.
        {
          subjectId: belt.subjectId,
          setting: "one-time-plus-updates",
          questionId: "new-sibling",
          prediction: "downloads-and-loads-without-asking",
        },
        {
          subjectId: belt.subjectId,
          setting: "never-ask",
          questionId: "new-sibling",
          prediction: "asks-first",
        },
      ],
    },
  ];

  const result = evaluateApprovalChoiceReadingCheck([skill, belt], responses);
  assert.equal(result.answeredCount, 4);
  assert.equal(result.correctCount, 0);
  assert.equal(result.incorrectCount, 4);
  assert.equal(result.accuracy, 0);

  // Single skill confusions never include never-ask.
  assert.deepEqual(result.singleSkill.settingPairConfusions, [
    {
      presentedSetting: "one-time",
      confusedWithSetting: "one-time-plus-updates",
      count: 1,
      questionIds: ["update"],
    },
    {
      presentedSetting: "one-time-plus-updates",
      confusedWithSetting: "one-time",
      count: 1,
      questionIds: ["update"],
    },
  ]);

  // Collection captures updates vs new-downloads confusion.
  const uvn = result.collections.updateVsNewDownload;
  assert.equal(uvn.updatesMistakenForNewDownloadsCount, 1);
  assert.equal(uvn.neverAskNewDownloadsMissedCount, 1);
  assert.equal(uvn.distinguishesUpdatesFromNewDownloads, null);
  assert.deepEqual(result.collections.settingPairConfusions, [
    {
      presentedSetting: "never-ask",
      confusedWithSetting: "one-time",
      count: 1,
      questionIds: ["new-sibling"],
    },
    {
      presentedSetting: "never-ask",
      confusedWithSetting: "one-time-plus-updates",
      count: 1,
      questionIds: ["new-sibling"],
    },
    {
      presentedSetting: "one-time-plus-updates",
      confusedWithSetting: "never-ask",
      count: 1,
      questionIds: ["new-sibling"],
    },
  ]);
});

test("counts unanswered questions separately from incorrect and keeps denominators honest", () => {
  const belt = subjectFor("belt");
  const responses = [
    {
      responseId: "anon-incomplete",
      answers: [
        {
          subjectId: belt.subjectId,
          setting: "one-time-plus-updates",
          questionId: "update",
          prediction: "loads-with-warning",
        },
        {
          subjectId: belt.subjectId,
          setting: "one-time-plus-updates",
          questionId: "new-sibling",
          prediction: null,
        },
        {
          subjectId: belt.subjectId,
          setting: "never-ask",
          questionId: "new-sibling",
        },
      ],
    },
  ];

  const result = evaluateApprovalChoiceReadingCheck([belt], responses);
  assert.equal(result.answeredCount, 1);
  assert.equal(result.correctCount, 1);
  assert.equal(result.incorrectCount, 0);
  assert.equal(result.unansweredCount, 2);
  assert.equal(result.accuracy, 1);
  assert.equal(result.collections.updateVsNewDownload.updateAnsweredCount, 1);
  assert.equal(
    result.collections.updateVsNewDownload.newDownloadAnsweredCount,
    0,
  );
  assert.equal(
    result.collections.updateVsNewDownload.newDownloadUnansweredCount,
    2,
  );
  assert.equal(
    result.collections.updateVsNewDownload.newDownloadAccuracy,
    null,
  );
  assert.equal(
    result.collections.updateVsNewDownload.distinguishesUpdatesFromNewDownloads,
    null,
  );
});

test("flags duplicate responses and duplicate answers without double-counting", () => {
  const belt = subjectFor("belt");
  const responses = [
    {
      responseId: "anon-dup",
      answers: [
        {
          subjectId: belt.subjectId,
          setting: "one-time",
          questionId: "update",
          prediction: "asks-first",
        },
        {
          subjectId: belt.subjectId,
          setting: "one-time",
          questionId: "update",
          prediction: "loads-with-warning",
        },
        {
          subjectId: belt.subjectId,
          setting: "never-ask",
          questionId: "same-version",
          prediction: "loads-without-asking",
        },
        {
          subjectId: belt.subjectId,
          setting: "never-ask",
          questionId: "same-version",
          prediction: "loads-without-asking",
        },
        {
          subjectId: belt.subjectId,
          setting: "never-ask",
          questionId: "new-sibling",
          prediction: "downloads-and-loads-without-asking",
        },
      ],
    },
    {
      responseId: "anon-dup",
      answers: [
        {
          subjectId: belt.subjectId,
          setting: "never-ask",
          questionId: "new-sibling",
          prediction: "downloads-and-loads-without-asking",
        },
      ],
    },
  ];

  const result = evaluateApprovalChoiceReadingCheck([belt], responses);
  assert.equal(result.responseCount, 2);
  assert.equal(result.acceptedResponseCount, 1);
  assert.equal(result.rejectedResponseCount, 1);
  // Only the unique new-sibling answer is scored.
  assert.equal(result.answeredCount, 1);
  assert.equal(result.correctCount, 1);
  assert.equal(result.duplicateCount, 3);
  assert.equal(result.collections.duplicateCount, 2);
  assert.equal(result.duplicates.length, 2);

  const conflicting = result.duplicates.find((d) => d.questionId === "update");
  assert.equal(conflicting.conflicting, true);
  assert.equal(conflicting.count, 2);

  const identical = result.duplicates.find(
    (d) => d.questionId === "same-version",
  );
  assert.equal(identical.conflicting, false);
  assert.equal(identical.count, 2);

  assert.equal(result.rejections[0].reason, "duplicate-response");
});

test("rejects unavailable choices, unknown subjects, invalid predictions, and malformed entries", () => {
  const skill = subjectFor("skill");
  const belt = subjectFor("belt");
  const responses = [
    null,
    { responseId: "", answers: [] },
    {
      responseId: "anon-invalid",
      answers: [
        null,
        { subjectId: "", setting: "one-time", questionId: "update" },
        {
          subjectId: "skill:missing",
          setting: "one-time",
          questionId: "update",
          prediction: "asks-first",
        },
        {
          subjectId: skill.subjectId,
          setting: "never-ask",
          questionId: "update",
          prediction: "loads-with-warning",
        },
        {
          subjectId: skill.subjectId,
          setting: "one-time",
          questionId: "new-sibling",
          prediction: "asks-first",
        },
        {
          subjectId: belt.subjectId,
          setting: "one-time",
          questionId: "same-version",
          prediction: "downloads-and-loads-without-asking",
        },
      ],
    },
  ];

  const result = evaluateApprovalChoiceReadingCheck([skill, belt], responses);
  assert.equal(result.acceptedResponseCount, 1);
  assert.equal(result.rejectedResponseCount, 2);
  assert.equal(result.rejectedAnswerCount, 6);
  assert.equal(result.answeredCount, 0);
  assert.equal(result.accuracy, null);
  assert.deepEqual(
    result.rejections.map((r) => r.reason),
    [
      "invalid-response",
      "invalid-response",
      "invalid-answer",
      "invalid-answer",
      "unknown-subject",
      "unavailable-setting",
      "unavailable-question",
      "unavailable-prediction",
    ],
  );
});

test("tracks unmapped incorrect answers without fabricating setting confusions", () => {
  const skill = subjectFor("skill");
  const responses = [
    {
      responseId: "anon-unmapped",
      answers: [
        {
          subjectId: skill.subjectId,
          setting: "one-time",
          questionId: "same-version",
          prediction: "pauses-for-review",
        },
      ],
    },
  ];

  const result = evaluateApprovalChoiceReadingCheck([skill], responses);
  assert.equal(result.incorrectCount, 1);
  assert.equal(result.singleSkill.unmappedIncorrectCount, 1);
  assert.equal(result.settingPairConfusions.length, 0);
});

test("does not mutate supplied subjects or responses", () => {
  const subjects = [subjectFor("skill"), subjectFor("provider")];
  const responses = [
    { responseId: "anon-pure", answers: perfectAnswersFor(subjects) },
  ];
  const beforeSubjects = JSON.stringify(subjects);
  const beforeResponses = JSON.stringify(responses);

  const result = evaluateApprovalChoiceReadingCheck(subjects, responses);
  assert.equal(result.accuracy, 1);
  assert.equal(JSON.stringify(subjects), beforeSubjects);
  assert.equal(JSON.stringify(responses), beforeResponses);
});
