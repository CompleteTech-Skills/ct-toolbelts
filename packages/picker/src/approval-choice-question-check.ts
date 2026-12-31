/** Optional read-only comprehension check for approval choice wording. */

import type {
  ApprovalOutcome,
  ApprovalScope,
  ApprovalSetting,
} from "../../core/src/approval-decisions.ts";
import {
  buildApprovalChoiceExamples,
  type ApprovalChoiceExampleTarget,
  type ApprovalScenarioExample,
} from "./approval-choice-examples.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewElement,
} from "./picker-view.ts";

export const APPROVAL_CHOICE_QUESTION_CHECK_ACTION =
  "check-approval-choice-question";
export const APPROVAL_CHOICE_QUESTION_RETURN_ACTION =
  "return-to-approval-choices";

export type ApprovalQuestionId =
  "same-version" | "update" | "new-sibling" | "failed-check";

export type ApprovalPredictionId =
  | "loads-without-asking"
  | "loads-with-warning"
  | "asks-first"
  | "downloads-and-loads-without-asking"
  | "pauses-for-review";

export type ApprovalPredictionOption = {
  readonly id: ApprovalPredictionId;
  readonly label: string;
};

export type ApprovalQuestionChoiceContext = {
  readonly setting: ApprovalSetting;
  readonly label: string;
  readonly sentence: string;
};

export type ApprovalChoiceQuestion = {
  readonly id: ApprovalQuestionId;
  readonly scope: ApprovalScope;
  readonly subjectId: string;
  readonly subjectName: string;
  readonly choice: ApprovalQuestionChoiceContext;
  readonly prompt: string;
  readonly options: readonly ApprovalPredictionOption[];
  readonly expectedPrediction: ApprovalPredictionId;
  readonly expectedLabel: string;
  readonly outcome: ApprovalOutcome;
  readonly requiresHumanApproval: boolean;
  readonly explanation: string;
  readonly reason: string;
  readonly downloadIncluded: boolean;
  readonly isFailedCheckException: boolean;
};

export type ApprovalChoiceQuestionResult = {
  readonly matched: boolean;
  readonly prediction: ApprovalPredictionId;
  readonly predictionLabel: string;
  readonly expectedPrediction: ApprovalPredictionId;
  readonly expectedLabel: string;
  readonly outcome: ApprovalOutcome;
  readonly explanation: string;
  readonly reason: string;
  readonly isFailedCheckException: boolean;
};

export type ApprovalChoiceQuestionViewOptions = {
  readonly headingLevel?: 2 | 3;
  readonly revealed?: boolean;
  readonly prediction?: ApprovalPredictionId | null;
  readonly returnToChoicesLabel?: string;
  readonly errorMessage?: string | null;
};

export type ApprovalChoiceQuestionAction =
  | {
      readonly ok: true;
      readonly kind: "reveal";
      readonly subjectId: string;
      readonly setting: ApprovalSetting;
      readonly questionId: ApprovalQuestionId;
      readonly prediction: ApprovalPredictionId;
    }
  | {
      readonly ok: true;
      readonly kind: "return";
      readonly subjectId: string;
      readonly setting: ApprovalSetting;
      readonly questionId: ApprovalQuestionId;
    }
  | {
      readonly ok: false;
      readonly message: string;
    };

const BASE_LOAD_OPTIONS: readonly ApprovalPredictionOption[] = Object.freeze([
  Object.freeze({
    id: "loads-without-asking",
    label: "Loads without asking again",
  }),
  Object.freeze({
    id: "loads-with-warning",
    label: "Loads with a warning, without asking again",
  }),
  Object.freeze({
    id: "asks-first",
    label: "Asks you to approve first",
  }),
  Object.freeze({
    id: "pauses-for-review",
    label: "Paused until reviewed",
  }),
]);

const NEW_MEMBER_OPTIONS: readonly ApprovalPredictionOption[] = Object.freeze([
  Object.freeze({
    id: "downloads-and-loads-without-asking",
    label: "Downloads and loads the new item without asking again",
  }),
  Object.freeze({
    id: "asks-first",
    label: "Asks before downloading or loading the new item",
  }),
  Object.freeze({
    id: "loads-with-warning",
    label: "Loads with a warning, without asking again",
  }),
  Object.freeze({
    id: "pauses-for-review",
    label: "Paused until reviewed",
  }),
]);

function optionLabel(
  options: readonly ApprovalPredictionOption[],
  id: ApprovalPredictionId,
): string {
  const found = options.find((option) => option.id === id);
  if (!found) {
    throw new TypeError(`Unknown prediction option: ${String(id)}`);
  }
  return found.label;
}

function predictionForScenario(
  scenario: ApprovalScenarioExample,
): ApprovalPredictionId {
  if (scenario.scenario === "new-sibling") {
    return scenario.downloadIncluded && scenario.outcome === "allowed"
      ? "downloads-and-loads-without-asking"
      : "asks-first";
  }
  switch (scenario.outcome) {
    case "allowed":
      return "loads-without-asking";
    case "soft-warning":
      return "loads-with-warning";
    case "approval-required":
    case "unverified":
      return "asks-first";
    case "paused":
      return "pauses-for-review";
  }
}

function promptForScenario(
  scenario: ApprovalScenarioExample,
  scope: ApprovalScope,
  subjectName: string,
  approvedVersion: string,
  nextVersion: string,
  choiceLabel: string,
): string {
  if (scenario.scenario === "same-version") {
    return `You read "${choiceLabel}" for ${subjectName} (${scope}). Next time you load the unchanged version ${approvedVersion} and the security scan passes, what happens?`;
  }
  if (scenario.scenario === "update") {
    return `You read "${choiceLabel}" for ${subjectName} (${scope}). Next time version ${nextVersion} replaces ${approvedVersion} and the security scan passes, what happens?`;
  }
  return `You read "${choiceLabel}" for ${subjectName} (${scope}). Next time a new member is added under this ${scope} and needs to be downloaded before loading, what happens?`;
}

function oneValue(values: ActionValues, key: string): string | null {
  if (!Object.hasOwn(values, key)) return null;
  const raw = values[key];
  if (!Array.isArray(raw) || raw.length !== 1) return null;
  const value = raw[0];
  if (typeof value !== "string" || value.trim().length === 0) return null;
  return value;
}

/** Build read-only next-use comprehension questions derived from approval-choice-examples. */
export function buildApprovalChoiceQuestions(
  target: ApprovalChoiceExampleTarget,
): readonly ApprovalChoiceQuestion[] {
  const examples = buildApprovalChoiceExamples(target);
  const questions: ApprovalChoiceQuestion[] = [];

  for (const row of examples.rows) {
    const choice: ApprovalQuestionChoiceContext = Object.freeze({
      setting: row.setting,
      label: row.label,
      sentence: row.sentence,
    });

    for (const scenario of row.scenarios) {
      const options =
        scenario.scenario === "new-sibling"
          ? NEW_MEMBER_OPTIONS
          : BASE_LOAD_OPTIONS;
      const expectedPrediction = predictionForScenario(scenario);
      questions.push(
        Object.freeze({
          id: scenario.scenario,
          scope: examples.scope,
          subjectId: examples.subjectId,
          subjectName: examples.subjectName,
          choice,
          prompt: promptForScenario(
            scenario,
            examples.scope,
            examples.subjectName,
            examples.approvedVersion,
            examples.nextVersion,
            choice.label,
          ),
          options,
          expectedPrediction,
          expectedLabel: optionLabel(options, expectedPrediction),
          outcome: scenario.outcome,
          requiresHumanApproval: scenario.requiresHumanApproval,
          explanation: scenario.summary,
          reason: scenario.reason,
          downloadIncluded: scenario.downloadIncluded,
          isFailedCheckException: false,
        }),
      );
    }

    const failedExpected: ApprovalPredictionId = "pauses-for-review";
    questions.push(
      Object.freeze({
        id: "failed-check",
        scope: examples.scope,
        subjectId: examples.subjectId,
        subjectName: examples.subjectName,
        choice,
        prompt: `You read "${choice.label}" for ${examples.subjectName} (${examples.scope}). Next time a security scan fails on this item, what happens?`,
        options: BASE_LOAD_OPTIONS,
        expectedPrediction: failedExpected,
        expectedLabel: optionLabel(BASE_LOAD_OPTIONS, failedExpected),
        outcome: examples.failedCheck.outcome,
        requiresHumanApproval: examples.failedCheck.requiresHumanApproval,
        explanation: examples.failedCheck.summary,
        reason: examples.failedCheck.reason,
        downloadIncluded: false,
        isFailedCheckException: true,
      }),
    );
  }

  return Object.freeze(questions);
}

/** Find one question for a target, choice setting, and scenario id. */
export function findApprovalChoiceQuestion(
  target: ApprovalChoiceExampleTarget,
  setting: ApprovalSetting,
  questionId: ApprovalQuestionId,
): ApprovalChoiceQuestion {
  const questions = buildApprovalChoiceQuestions(target);
  const found = questions.find(
    (entry) => entry.choice.setting === setting && entry.id === questionId,
  );
  if (!found) {
    throw new TypeError(
      `Approval choice question is not available for setting "${String(setting)}" and scenario "${String(questionId)}"`,
    );
  }
  return found;
}

/** Compare a reader's prediction with the documented outcome without storing anything. */
export function compareApprovalChoicePrediction(
  question: ApprovalChoiceQuestion,
  prediction: ApprovalPredictionId,
): ApprovalChoiceQuestionResult {
  const predictionLabel = optionLabel(question.options, prediction);
  return Object.freeze({
    matched: prediction === question.expectedPrediction,
    prediction,
    predictionLabel,
    expectedPrediction: question.expectedPrediction,
    expectedLabel: question.expectedLabel,
    outcome: question.outcome,
    explanation: question.explanation,
    reason: question.reason,
    isFailedCheckException: question.isFailedCheckException,
  });
}

function choiceContextSection(
  question: ApprovalChoiceQuestion,
  subHeadingTag: "h3" | "h4",
): ViewElement {
  const scopeNote =
    question.scope === "skill"
      ? "A single skill offers only two choices: One time and One time plus updates."
      : `A ${question.scope} offers three choices: One time, One time plus updates, and Never ask. Only Never ask includes downloading and loading new items.`;

  return el(
    "section",
    {},
    el(
      subHeadingTag,
      {},
      `Choice wording under review: ${question.choice.label}`,
    ),
    el("p", {}, question.choice.sentence),
    el("p", {}, scopeNote),
  );
}

/** Render an optional read-only comprehension check that keeps answers distinct from approval form values. */
export function approvalChoiceQuestionCheckView(
  target: ApprovalChoiceExampleTarget,
  setting: ApprovalSetting,
  questionId: ApprovalQuestionId,
  options: ApprovalChoiceQuestionViewOptions = {},
): PickerView {
  const question = findApprovalChoiceQuestion(target, setting, questionId);
  const headingTag = options.headingLevel === 3 ? "h3" : "h2";
  const subHeadingTag = headingTag === "h2" ? "h3" : "h4";
  const revealed = options.revealed === true;
  const returnLabel = options.returnToChoicesLabel ?? "Return to choice text";

  const body: ViewElement[] = [
    el(headingTag, {}, `Check wording for ${question.subjectName}`),
    el(
      "p",
      {},
      "Optional read-only check. It collects no responses or analytics, grants no approval, and makes no claim about actual user comprehension.",
    ),
    choiceContextSection(question, subHeadingTag),
  ];

  if (options.errorMessage) {
    body.push(el("p", { class: "error", role: "alert" }, options.errorMessage));
  }

  let announcement: string;
  if (!revealed) {
    const optionNodes = question.options.map((option) => {
      const id = `question-check-${question.scope}-${question.id}-${option.id}`;
      return el(
        "div",
        {},
        el("input", {
          type: "radio",
          id,
          name: "prediction",
          value: option.id,
          required: true,
        }),
        " ",
        el("label", { for: id }, option.label),
      );
    });

    body.push(
      el(
        "section",
        {},
        el(subHeadingTag, {}, "Next-use question"),
        el("p", {}, question.prompt),
        actionForm(
          APPROVAL_CHOICE_QUESTION_CHECK_ACTION,
          {
            subject: question.subjectId,
            choice: question.choice.setting,
            question: question.id,
          },
          el(
            "fieldset",
            {},
            el("legend", {}, "What do you expect to happen next time?"),
            ...optionNodes,
          ),
          el("button", { type: "submit" }, "Compare prediction"),
        ),
      ),
    );
    announcement = `Question ready for ${question.subjectName}. Choose a prediction to compare with the documented outcome.`;
  } else {
    const result =
      options.prediction != null
        ? compareApprovalChoicePrediction(question, options.prediction)
        : null;

    const comparisonNodes: ViewElement[] = [];
    if (result) {
      comparisonNodes.push(
        el(
          "p",
          {},
          result.matched
            ? "Your prediction matches the documented outcome."
            : "Your prediction differs from the documented outcome.",
        ),
        el("p", {}, `Your prediction: ${result.predictionLabel}.`),
      );
    }

    body.push(
      el(
        "section",
        {},
        el(subHeadingTag, {}, "Documented outcome"),
        el("p", {}, question.prompt),
        ...comparisonNodes,
        el("p", {}, `Documented outcome: ${question.expectedLabel}.`),
        el("p", {}, question.explanation),
        el("p", {}, question.reason),
        actionForm(
          APPROVAL_CHOICE_QUESTION_RETURN_ACTION,
          {
            subject: question.subjectId,
            choice: question.choice.setting,
            question: question.id,
          },
          el("button", { type: "submit" }, returnLabel),
        ),
      ),
    );
    announcement = result
      ? result.matched
        ? "Your prediction matches the documented outcome."
        : "Your prediction differs from the documented outcome."
      : `Showing documented outcome for ${question.subjectName}.`;
  }

  return {
    title: "Approval choice wording check",
    body,
    announcement,
  };
}

/** Parse check and return form values without accepting approval form submissions. */
export function readApprovalChoiceQuestionAction(
  values: ActionValues,
  target: ApprovalChoiceExampleTarget,
): ApprovalChoiceQuestionAction {
  if (Object.hasOwn(values, "setting")) {
    return {
      ok: false,
      message:
        "This read-only check does not accept approval form setting values.",
    };
  }

  const action = oneValue(values, "action");
  if (
    action !== APPROVAL_CHOICE_QUESTION_CHECK_ACTION &&
    action !== APPROVAL_CHOICE_QUESTION_RETURN_ACTION
  ) {
    return { ok: false, message: "Choose a wording check action." };
  }

  const subjectId = oneValue(values, "subject");
  const setting = oneValue(values, "choice");
  const questionId = oneValue(values, "question");
  if (subjectId === null || setting === null || questionId === null) {
    return {
      ok: false,
      message: "Choose one subject, choice wording, and question.",
    };
  }

  const questions = buildApprovalChoiceQuestions(target);
  const question = questions.find(
    (entry) =>
      entry.subjectId === subjectId &&
      entry.choice.setting === setting &&
      entry.id === questionId,
  );
  if (!question) {
    return {
      ok: false,
      message: "That wording check question is not available for this scope.",
    };
  }

  if (action === APPROVAL_CHOICE_QUESTION_RETURN_ACTION) {
    return {
      ok: true,
      kind: "return",
      subjectId: question.subjectId,
      setting: question.choice.setting,
      questionId: question.id,
    };
  }

  const prediction = oneValue(values, "prediction");
  const validPrediction = question.options.find(
    (option) => option.id === prediction,
  );
  if (!validPrediction) {
    return {
      ok: false,
      message: "Choose one prediction option before comparing.",
    };
  }

  return {
    ok: true,
    kind: "reveal",
    subjectId: question.subjectId,
    setting: question.choice.setting,
    questionId: question.id,
    prediction: validPrediction.id,
  };
}
