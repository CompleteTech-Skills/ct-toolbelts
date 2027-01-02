/**
 * Offline evaluator for supplied approval-choice reading-check responses.
 *
 * Uses the actual choices offered by `approvalChoices`, checks the default
 * selection rendered by `approvalChoiceFields`, and derives expected next-use
 * outcomes from the settled decision rules via `buildApprovalChoiceQuestions`.
 *
 * Pure and read-only: collects no data, recruits no participants, stores no
 * responses, changes no approval behavior, and makes no claim about real user
 * comprehension.
 */

import type {
  ApprovalScope,
  ApprovalSetting,
} from "../packages/core/src/approval-decisions.ts";
import {
  approvalChoiceFields,
  approvalChoices,
} from "../packages/picker/src/approval-choices.ts";
import type { ApprovalChoiceExampleTarget } from "../packages/picker/src/approval-choice-examples.ts";
import {
  buildApprovalChoiceQuestions,
  type ApprovalChoiceQuestion,
  type ApprovalPredictionId,
  type ApprovalQuestionId,
} from "../packages/picker/src/approval-choice-question-check.ts";
import type {
  ViewElement,
  ViewNode,
} from "../packages/picker/src/picker-view.ts";

export type ReadingCheckSubject = ApprovalChoiceExampleTarget;

export type ReadingCheckAnswer = {
  readonly subjectId: string;
  readonly setting: ApprovalSetting;
  readonly questionId: ApprovalQuestionId;
  readonly prediction?: ApprovalPredictionId | null;
};

export type ReadingCheckResponse = {
  readonly responseId: string;
  readonly answers: readonly ReadingCheckAnswer[];
};

export type ReadingCheckRejectionReason =
  | "duplicate-response"
  | "invalid-response"
  | "invalid-answer"
  | "unknown-subject"
  | "unavailable-setting"
  | "unavailable-question"
  | "unavailable-prediction";

export type ReadingCheckRejection = {
  readonly responseId: string | null;
  readonly reason: ReadingCheckRejectionReason;
  readonly subjectId: string | null;
  readonly setting: string | null;
  readonly questionId: string | null;
  readonly prediction: string | null;
  readonly message: string;
};

export type DuplicateAnswerRecord = {
  readonly responseId: string;
  readonly subjectId: string;
  readonly setting: ApprovalSetting;
  readonly questionId: ApprovalQuestionId;
  readonly count: number;
  readonly conflicting: boolean;
};

export type SettingPairConfusion = {
  readonly presentedSetting: ApprovalSetting;
  readonly confusedWithSetting: ApprovalSetting;
  readonly count: number;
  readonly questionIds: readonly ApprovalQuestionId[];
};

export type QuestionAccuracySummary = {
  readonly questionId: ApprovalQuestionId;
  readonly totalPresented: number;
  readonly answeredCount: number;
  readonly correctCount: number;
  readonly incorrectCount: number;
  readonly unansweredCount: number;
  readonly accuracy: number | null;
};

export type UpdateVsNewDownloadSummary = {
  readonly updateAnsweredCount: number;
  readonly updateCorrectCount: number;
  readonly updateUnansweredCount: number;
  readonly updateAccuracy: number | null;
  readonly newDownloadAnsweredCount: number;
  readonly newDownloadCorrectCount: number;
  readonly newDownloadUnansweredCount: number;
  readonly newDownloadAccuracy: number | null;
  /**
   * Count of `one-time-plus-updates` new-member questions mistakenly predicted
   * to download and load without asking (confusing updates with new downloads).
   */
  readonly updatesMistakenForNewDownloadsCount: number;
  /**
   * Count of `never-ask` new-member questions mistakenly predicted to ask first
   * (missing that Never ask includes downloading new items).
   */
  readonly neverAskNewDownloadsMissedCount: number;
  /**
   * Count of `one-time` update questions mistakenly predicted to load with a
   * warning (confusing One time with One time plus updates / Never ask).
   */
  readonly oneTimeMistakenForUpdatesCount: number;
  /**
   * True only when both update and new-download questions have at least one
   * answered entry and every answered one in both categories is correct.
   * Null when either category has no answered entries.
   */
  readonly distinguishesUpdatesFromNewDownloads: boolean | null;
};

export type ScopeGroupSummary = {
  readonly label: "single-skill" | "collections";
  readonly scopes: readonly ApprovalScope[];
  readonly newMembersPossible: boolean;
  readonly subjectIds: readonly string[];
  readonly offeredSettings: readonly ApprovalSetting[];
  readonly questionCount: number;
  readonly answeredCount: number;
  readonly correctCount: number;
  readonly incorrectCount: number;
  readonly unansweredCount: number;
  readonly unmappedIncorrectCount: number;
  readonly duplicateCount: number;
  readonly accuracy: number | null;
  readonly questionBreakdown: readonly QuestionAccuracySummary[];
  readonly settingPairConfusions: readonly SettingPairConfusion[];
  readonly updateVsNewDownload: UpdateVsNewDownloadSummary | null;
};

export type DefaultSelectionCheck = {
  readonly scope: ApprovalScope;
  readonly offeredSettings: readonly ApprovalSetting[];
  readonly neverAskOffered: boolean;
  readonly defaultSelectedSetting: ApprovalSetting | null;
  readonly neverAskSelectedByDefault: boolean;
  readonly neverAskSelectedForAnyCurrent: boolean;
  readonly passed: boolean;
};

export type ReadingCheckEvaluation = {
  readonly claimStatus: "supplied-answers-only-no-comprehension-claim";
  readonly responseCount: number;
  readonly acceptedResponseCount: number;
  readonly rejectedResponseCount: number;
  readonly answeredCount: number;
  readonly correctCount: number;
  readonly incorrectCount: number;
  readonly unansweredCount: number;
  readonly duplicateCount: number;
  readonly rejectedAnswerCount: number;
  readonly accuracy: number | null;
  readonly singleSkill: ScopeGroupSummary;
  readonly collections: ScopeGroupSummary;
  readonly settingPairConfusions: readonly SettingPairConfusion[];
  readonly duplicates: readonly DuplicateAnswerRecord[];
  readonly rejections: readonly ReadingCheckRejection[];
  readonly defaultSelectionChecks: readonly DefaultSelectionCheck[];
  readonly allDefaultsNeverSelectNeverAsk: boolean;
};

type SubjectCatalogEntry = {
  readonly subjectId: string;
  readonly scope: ApprovalScope;
  readonly newMembersPossible: boolean;
  readonly offeredSettings: readonly ApprovalSetting[];
  readonly questionsByKey: ReadonlyMap<string, ApprovalChoiceQuestion>;
  readonly questionsById: ReadonlyMap<
    ApprovalQuestionId,
    readonly ApprovalChoiceQuestion[]
  >;
};

type ConfusionAccumulator = {
  count: number;
  questionIds: Set<ApprovalQuestionId>;
};

type QuestionAccumulator = {
  answeredCount: number;
  correctCount: number;
  incorrectCount: number;
  unansweredCount: number;
};

type GroupAccumulator = {
  answeredCount: number;
  correctCount: number;
  incorrectCount: number;
  unansweredCount: number;
  unmappedIncorrectCount: number;
  duplicateCount: number;
  updatesMistakenForNewDownloadsCount: number;
  neverAskNewDownloadsMissedCount: number;
  oneTimeMistakenForUpdatesCount: number;
  questions: Map<ApprovalQuestionId, QuestionAccumulator>;
  confusions: Map<string, ConfusionAccumulator>;
};

const COLLECTION_SCOPES: readonly ApprovalScope[] = Object.freeze([
  "belt",
  "provider",
  "source",
  "organization",
]);

const SINGLE_SKILL_QUESTION_IDS: readonly ApprovalQuestionId[] = Object.freeze([
  "same-version",
  "update",
  "failed-check",
]);

const COLLECTION_QUESTION_IDS: readonly ApprovalQuestionId[] = Object.freeze([
  "same-version",
  "update",
  "new-sibling",
  "failed-check",
]);

const ALL_CURRENT_SETTINGS: readonly (ApprovalSetting | null)[] = Object.freeze(
  [null, "one-time", "one-time-plus-updates", "never-ask"],
);

function questionKey(
  subjectId: string,
  setting: string,
  questionId: string,
): string {
  return `${subjectId}\0${setting}\0${questionId}`;
}

function confusionKey(
  presentedSetting: ApprovalSetting,
  confusedWithSetting: ApprovalSetting,
): string {
  return `${presentedSetting}\0${confusedWithSetting}`;
}

function ratio(numerator: number, denominator: number): number | null {
  if (denominator === 0) return null;
  return numerator / denominator;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function nonBlankString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function collectSettingRadios(
  node: ViewNode,
  out: ViewElement[] = [],
): ViewElement[] {
  if (typeof node === "string") return out;
  if (
    node.tag === "input" &&
    node.attrs.type === "radio" &&
    node.attrs.name === "setting"
  ) {
    out.push(node);
  }
  for (const child of node.children) {
    collectSettingRadios(child, out);
  }
  return out;
}

/** Verify that the rendered approval choice fields never preselect Never ask. */
export function checkDisplayedDefaultNeverSelectsNeverAsk(
  scope: ApprovalScope,
): DefaultSelectionCheck {
  const choices = approvalChoices(scope);
  const offeredSettings = Object.freeze(choices.map((c) => c.setting));
  const neverAskOffered = offeredSettings.includes("never-ask");

  const defaultRadios = collectSettingRadios(approvalChoiceFields(scope, null));
  const checkedDefaults = defaultRadios.filter(
    (radio) => radio.attrs.checked === true,
  );
  const defaultSelectedSetting =
    checkedDefaults.length === 1 &&
    typeof checkedDefaults[0]!.attrs.value === "string"
      ? (checkedDefaults[0]!.attrs.value as ApprovalSetting)
      : null;
  const neverAskSelectedByDefault = defaultRadios.some(
    (radio) =>
      radio.attrs.value === "never-ask" && radio.attrs.checked === true,
  );

  let neverAskSelectedForAnyCurrent = false;
  for (const current of ALL_CURRENT_SETTINGS) {
    if (scope === "skill" && current === "never-ask") {
      continue;
    }
    const radios = collectSettingRadios(approvalChoiceFields(scope, current));
    if (
      radios.some(
        (radio) =>
          radio.attrs.value === "never-ask" && radio.attrs.checked === true,
      )
    ) {
      neverAskSelectedForAnyCurrent = true;
    }
  }

  return Object.freeze({
    scope,
    offeredSettings,
    neverAskOffered,
    defaultSelectedSetting,
    neverAskSelectedByDefault,
    neverAskSelectedForAnyCurrent,
    passed: !neverAskSelectedByDefault && !neverAskSelectedForAnyCurrent,
  });
}

function buildCatalog(
  subjects: readonly ReadingCheckSubject[],
): Map<string, SubjectCatalogEntry> {
  if (!Array.isArray(subjects)) {
    throw new TypeError("Reading check subjects must be an array");
  }
  const catalog = new Map<string, SubjectCatalogEntry>();
  for (const subject of subjects) {
    const questions = buildApprovalChoiceQuestions(subject);
    if (catalog.has(subject.subjectId)) {
      throw new TypeError(
        `Duplicate reading check subjectId: ${subject.subjectId}`,
      );
    }
    const offeredSettings = Object.freeze(
      approvalChoices(subject.scope).map((c) => c.setting),
    );
    const questionsByKey = new Map<string, ApprovalChoiceQuestion>();
    const questionsById = new Map<
      ApprovalQuestionId,
      ApprovalChoiceQuestion[]
    >();
    for (const question of questions) {
      questionsByKey.set(
        questionKey(question.subjectId, question.choice.setting, question.id),
        question,
      );
      const list = questionsById.get(question.id) ?? [];
      list.push(question);
      questionsById.set(question.id, list);
    }
    const frozenById = new Map<
      ApprovalQuestionId,
      readonly ApprovalChoiceQuestion[]
    >();
    for (const [id, list] of questionsById.entries()) {
      frozenById.set(id, Object.freeze(list));
    }
    catalog.set(
      subject.subjectId,
      Object.freeze({
        subjectId: subject.subjectId,
        scope: subject.scope,
        newMembersPossible: subject.scope !== "skill",
        offeredSettings,
        questionsByKey,
        questionsById: frozenById,
      }),
    );
  }
  return catalog;
}

function createGroupAccumulator(
  questionIds: readonly ApprovalQuestionId[],
): GroupAccumulator {
  const questions = new Map<ApprovalQuestionId, QuestionAccumulator>();
  for (const questionId of questionIds) {
    questions.set(questionId, {
      answeredCount: 0,
      correctCount: 0,
      incorrectCount: 0,
      unansweredCount: 0,
    });
  }
  return {
    answeredCount: 0,
    correctCount: 0,
    incorrectCount: 0,
    unansweredCount: 0,
    unmappedIncorrectCount: 0,
    duplicateCount: 0,
    updatesMistakenForNewDownloadsCount: 0,
    neverAskNewDownloadsMissedCount: 0,
    oneTimeMistakenForUpdatesCount: 0,
    questions,
    confusions: new Map<string, ConfusionAccumulator>(),
  };
}

function recordConfusion(
  target: Map<string, ConfusionAccumulator>,
  presentedSetting: ApprovalSetting,
  confusedWithSetting: ApprovalSetting,
  questionId: ApprovalQuestionId,
): void {
  const key = confusionKey(presentedSetting, confusedWithSetting);
  let entry = target.get(key);
  if (!entry) {
    entry = { count: 0, questionIds: new Set<ApprovalQuestionId>() };
    target.set(key, entry);
  }
  entry.count += 1;
  entry.questionIds.add(questionId);
}

function freezeConfusions(
  map: Map<string, ConfusionAccumulator>,
): readonly SettingPairConfusion[] {
  const entries: SettingPairConfusion[] = [];
  for (const [key, acc] of map.entries()) {
    const [presentedSetting, confusedWithSetting] = key.split("\0") as [
      ApprovalSetting,
      ApprovalSetting,
    ];
    entries.push(
      Object.freeze({
        presentedSetting,
        confusedWithSetting,
        count: acc.count,
        questionIds: Object.freeze([...acc.questionIds].sort()),
      }),
    );
  }
  entries.sort((a, b) => {
    if (b.count !== a.count) return b.count - a.count;
    if (a.presentedSetting !== b.presentedSetting) {
      return a.presentedSetting.localeCompare(b.presentedSetting);
    }
    return a.confusedWithSetting.localeCompare(b.confusedWithSetting);
  });
  return Object.freeze(entries);
}

function finalizeGroup(
  label: "single-skill" | "collections",
  entries: readonly SubjectCatalogEntry[],
  questionIds: readonly ApprovalQuestionId[],
  acc: GroupAccumulator,
): ScopeGroupSummary {
  const scopes = Object.freeze(
    [...new Set(entries.map((entry) => entry.scope))].sort(),
  );
  const offeredSettings = Object.freeze(
    [...new Set(entries.flatMap((entry) => entry.offeredSettings))].sort(),
  );
  const questionCount = entries.reduce(
    (sum, entry) => sum + entry.questionsByKey.size,
    0,
  );
  const questionBreakdown = Object.freeze(
    questionIds.map((questionId) => {
      const q = acc.questions.get(questionId)!;
      const totalPresented = q.answeredCount + q.unansweredCount;
      return Object.freeze({
        questionId,
        totalPresented,
        answeredCount: q.answeredCount,
        correctCount: q.correctCount,
        incorrectCount: q.incorrectCount,
        unansweredCount: q.unansweredCount,
        accuracy: ratio(q.correctCount, q.answeredCount),
      });
    }),
  );

  let updateVsNewDownload: UpdateVsNewDownloadSummary | null = null;
  if (label === "collections") {
    const updateStats = acc.questions.get("update")!;
    const newStats = acc.questions.get("new-sibling")!;
    const distinguishes =
      updateStats.answeredCount === 0 || newStats.answeredCount === 0
        ? null
        : updateStats.correctCount === updateStats.answeredCount &&
          newStats.correctCount === newStats.answeredCount;
    updateVsNewDownload = Object.freeze({
      updateAnsweredCount: updateStats.answeredCount,
      updateCorrectCount: updateStats.correctCount,
      updateUnansweredCount: updateStats.unansweredCount,
      updateAccuracy: ratio(
        updateStats.correctCount,
        updateStats.answeredCount,
      ),
      newDownloadAnsweredCount: newStats.answeredCount,
      newDownloadCorrectCount: newStats.correctCount,
      newDownloadUnansweredCount: newStats.unansweredCount,
      newDownloadAccuracy: ratio(newStats.correctCount, newStats.answeredCount),
      updatesMistakenForNewDownloadsCount:
        acc.updatesMistakenForNewDownloadsCount,
      neverAskNewDownloadsMissedCount: acc.neverAskNewDownloadsMissedCount,
      oneTimeMistakenForUpdatesCount: acc.oneTimeMistakenForUpdatesCount,
      distinguishesUpdatesFromNewDownloads: distinguishes,
    });
  }

  return Object.freeze({
    label,
    scopes,
    newMembersPossible: label === "collections",
    subjectIds: Object.freeze(entries.map((entry) => entry.subjectId)),
    offeredSettings,
    questionCount,
    answeredCount: acc.answeredCount,
    correctCount: acc.correctCount,
    incorrectCount: acc.incorrectCount,
    unansweredCount: acc.unansweredCount,
    unmappedIncorrectCount: acc.unmappedIncorrectCount,
    duplicateCount: acc.duplicateCount,
    accuracy: ratio(acc.correctCount, acc.answeredCount),
    questionBreakdown,
    settingPairConfusions: freezeConfusions(acc.confusions),
    updateVsNewDownload,
  });
}

function asNullableString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/**
 * Evaluate supplied anonymous comprehension responses against the actual
 * choices offered for each subject and the settled approval decision rules.
 *
 * Duplicate answer keys within one response are excluded from scored counts
 * and reported in `duplicates` so repeated or conflicting answers cannot bias
 * accuracy or double-count responses.
 */
export function evaluateApprovalChoiceReadingCheck(
  subjects: readonly ReadingCheckSubject[],
  responses: readonly ReadingCheckResponse[],
): ReadingCheckEvaluation {
  const catalog = buildCatalog(subjects);
  if (!Array.isArray(responses)) {
    throw new TypeError("Reading check responses must be an array");
  }

  const skillEntries: SubjectCatalogEntry[] = [];
  const collectionEntries: SubjectCatalogEntry[] = [];
  for (const entry of catalog.values()) {
    if (entry.scope === "skill") {
      skillEntries.push(entry);
    } else {
      collectionEntries.push(entry);
    }
  }

  const skillAcc = createGroupAccumulator(SINGLE_SKILL_QUESTION_IDS);
  const collectionAcc = createGroupAccumulator(COLLECTION_QUESTION_IDS);
  const combinedConfusions = new Map<string, ConfusionAccumulator>();

  const seenResponseIds = new Set<string>();
  const rejections: ReadingCheckRejection[] = [];
  const duplicates: DuplicateAnswerRecord[] = [];
  let acceptedResponseCount = 0;
  let rejectedResponseCount = 0;
  let rejectedAnswerCount = 0;
  let duplicateCount = 0;

  for (let i = 0; i < responses.length; i += 1) {
    const response = responses[i];
    if (
      !isRecord(response) ||
      !nonBlankString(response.responseId) ||
      !Array.isArray(response.answers)
    ) {
      rejectedResponseCount += 1;
      rejections.push(
        Object.freeze({
          responseId: isRecord(response)
            ? asNullableString(response.responseId)
            : null,
          reason: "invalid-response",
          subjectId: null,
          setting: null,
          questionId: null,
          prediction: null,
          message: `Response at index ${i} must have a non-empty responseId and an answers array.`,
        }),
      );
      continue;
    }

    const responseId = response.responseId;
    if (seenResponseIds.has(responseId)) {
      rejectedResponseCount += 1;
      duplicateCount += 1;
      rejections.push(
        Object.freeze({
          responseId,
          reason: "duplicate-response",
          subjectId: null,
          setting: null,
          questionId: null,
          prediction: null,
          message: `Duplicate responseId "${responseId}" ignored.`,
        }),
      );
      continue;
    }
    seenResponseIds.add(responseId);
    acceptedResponseCount += 1;

    // Validate answers and detect duplicates within this response first.
    const groupedByKey = new Map<
      string,
      {
        entry: SubjectCatalogEntry;
        question: ApprovalChoiceQuestion;
        predictions: (ApprovalPredictionId | null)[];
      }
    >();

    for (let j = 0; j < response.answers.length; j += 1) {
      const answer = response.answers[j];
      if (!isRecord(answer)) {
        rejectedAnswerCount += 1;
        rejections.push(
          Object.freeze({
            responseId,
            reason: "invalid-answer",
            subjectId: null,
            setting: null,
            questionId: null,
            prediction: null,
            message: `Answer at index ${j} in response "${responseId}" must be an object.`,
          }),
        );
        continue;
      }

      const rawSubjectId = answer.subjectId;
      const rawSetting = answer.setting;
      const rawQuestionId = answer.questionId;
      const rawPrediction = answer.prediction;

      if (
        !nonBlankString(rawSubjectId) ||
        !nonBlankString(rawSetting) ||
        !nonBlankString(rawQuestionId)
      ) {
        rejectedAnswerCount += 1;
        rejections.push(
          Object.freeze({
            responseId,
            reason: "invalid-answer",
            subjectId: asNullableString(rawSubjectId),
            setting: asNullableString(rawSetting),
            questionId: asNullableString(rawQuestionId),
            prediction: asNullableString(rawPrediction),
            message: `Answer at index ${j} in response "${responseId}" is missing subjectId, setting, or questionId.`,
          }),
        );
        continue;
      }

      const entry = catalog.get(rawSubjectId);
      if (!entry) {
        rejectedAnswerCount += 1;
        rejections.push(
          Object.freeze({
            responseId,
            reason: "unknown-subject",
            subjectId: rawSubjectId,
            setting: rawSetting,
            questionId: rawQuestionId,
            prediction: asNullableString(rawPrediction),
            message: `Subject "${rawSubjectId}" is not in the reading check catalog.`,
          }),
        );
        continue;
      }

      if (!entry.offeredSettings.includes(rawSetting as ApprovalSetting)) {
        rejectedAnswerCount += 1;
        rejections.push(
          Object.freeze({
            responseId,
            reason: "unavailable-setting",
            subjectId: rawSubjectId,
            setting: rawSetting,
            questionId: rawQuestionId,
            prediction: asNullableString(rawPrediction),
            message: `Setting "${rawSetting}" is not offered for ${entry.scope} "${rawSubjectId}".`,
          }),
        );
        continue;
      }

      const key = questionKey(rawSubjectId, rawSetting, rawQuestionId);
      const question = entry.questionsByKey.get(key);
      if (!question) {
        rejectedAnswerCount += 1;
        rejections.push(
          Object.freeze({
            responseId,
            reason: "unavailable-question",
            subjectId: rawSubjectId,
            setting: rawSetting,
            questionId: rawQuestionId,
            prediction: asNullableString(rawPrediction),
            message: `Question "${rawQuestionId}" is not available for ${entry.scope} "${rawSubjectId}" and setting "${rawSetting}".`,
          }),
        );
        continue;
      }

      let normalizedPrediction: ApprovalPredictionId | null;
      if (rawPrediction === undefined || rawPrediction === null) {
        normalizedPrediction = null;
      } else if (
        typeof rawPrediction === "string" &&
        question.options.some((opt) => opt.id === rawPrediction)
      ) {
        normalizedPrediction = rawPrediction as ApprovalPredictionId;
      } else {
        rejectedAnswerCount += 1;
        rejections.push(
          Object.freeze({
            responseId,
            reason: "unavailable-prediction",
            subjectId: rawSubjectId,
            setting: rawSetting,
            questionId: rawQuestionId,
            prediction: asNullableString(rawPrediction),
            message: `Prediction "${String(rawPrediction)}" is not an option for question "${rawQuestionId}".`,
          }),
        );
        continue;
      }

      let bucket = groupedByKey.get(key);
      if (!bucket) {
        bucket = { entry, question, predictions: [] };
        groupedByKey.set(key, bucket);
      }
      bucket.predictions.push(normalizedPrediction);
    }

    for (const bucket of groupedByKey.values()) {
      const { entry, question, predictions } = bucket;
      const groupAcc = entry.scope === "skill" ? skillAcc : collectionAcc;
      if (predictions.length > 1) {
        const distinct = new Set(predictions);
        duplicateCount += predictions.length - 1;
        groupAcc.duplicateCount += predictions.length - 1;
        duplicates.push(
          Object.freeze({
            responseId,
            subjectId: entry.subjectId,
            setting: question.choice.setting,
            questionId: question.id,
            count: predictions.length,
            conflicting: distinct.size > 1,
          }),
        );
        continue;
      }

      const prediction = predictions[0]!;
      const qAcc = groupAcc.questions.get(question.id)!;
      if (prediction === null) {
        groupAcc.unansweredCount += 1;
        qAcc.unansweredCount += 1;
        continue;
      }

      groupAcc.answeredCount += 1;
      qAcc.answeredCount += 1;

      if (prediction === question.expectedPrediction) {
        groupAcc.correctCount += 1;
        qAcc.correctCount += 1;
        continue;
      }

      groupAcc.incorrectCount += 1;
      qAcc.incorrectCount += 1;

      if (
        entry.scope !== "skill" &&
        question.id === "new-sibling" &&
        question.choice.setting === "one-time-plus-updates" &&
        prediction === "downloads-and-loads-without-asking"
      ) {
        groupAcc.updatesMistakenForNewDownloadsCount += 1;
      }
      if (
        entry.scope !== "skill" &&
        question.id === "new-sibling" &&
        question.choice.setting === "never-ask" &&
        prediction === "asks-first"
      ) {
        groupAcc.neverAskNewDownloadsMissedCount += 1;
      }
      if (
        question.id === "update" &&
        question.choice.setting === "one-time" &&
        prediction === "loads-with-warning"
      ) {
        groupAcc.oneTimeMistakenForUpdatesCount += 1;
      }

      const siblingQuestions = entry.questionsById.get(question.id) ?? [];
      const matchingOtherSettings = siblingQuestions
        .filter(
          (other) =>
            other.choice.setting !== question.choice.setting &&
            other.expectedPrediction === prediction,
        )
        .map((other) => other.choice.setting);

      if (matchingOtherSettings.length === 0) {
        groupAcc.unmappedIncorrectCount += 1;
      } else {
        for (const confusedWithSetting of matchingOtherSettings) {
          recordConfusion(
            groupAcc.confusions,
            question.choice.setting,
            confusedWithSetting,
            question.id,
          );
          recordConfusion(
            combinedConfusions,
            question.choice.setting,
            confusedWithSetting,
            question.id,
          );
        }
      }
    }
  }

  const singleSkill = finalizeGroup(
    "single-skill",
    skillEntries,
    SINGLE_SKILL_QUESTION_IDS,
    skillAcc,
  );
  const collections = finalizeGroup(
    "collections",
    collectionEntries,
    COLLECTION_QUESTION_IDS,
    collectionAcc,
  );

  const scopesToCheck: readonly ApprovalScope[] =
    catalog.size === 0
      ? (["skill", ...COLLECTION_SCOPES] as const)
      : ([
          ...new Set([...catalog.values()].map((entry) => entry.scope)),
        ].sort() as ApprovalScope[]);
  const defaultSelectionChecks = Object.freeze(
    scopesToCheck.map((scope) =>
      checkDisplayedDefaultNeverSelectsNeverAsk(scope),
    ),
  );
  const allDefaultsNeverSelectNeverAsk = defaultSelectionChecks.every(
    (check) => check.passed,
  );

  const answeredCount = singleSkill.answeredCount + collections.answeredCount;
  const correctCount = singleSkill.correctCount + collections.correctCount;
  const incorrectCount =
    singleSkill.incorrectCount + collections.incorrectCount;
  const unansweredCount =
    singleSkill.unansweredCount + collections.unansweredCount;

  return Object.freeze({
    claimStatus: "supplied-answers-only-no-comprehension-claim",
    responseCount: responses.length,
    acceptedResponseCount,
    rejectedResponseCount,
    answeredCount,
    correctCount,
    incorrectCount,
    unansweredCount,
    duplicateCount,
    rejectedAnswerCount,
    accuracy: ratio(correctCount, answeredCount),
    singleSkill,
    collections,
    settingPairConfusions: freezeConfusions(combinedConfusions),
    duplicates: Object.freeze(duplicates),
    rejections: Object.freeze(rejections),
    defaultSelectionChecks,
    allDefaultsNeverSelectNeverAsk,
  });
}
