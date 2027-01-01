/** Read-only self-check flow connected to the approval scenario reader. */

import { approvalChoices } from "./approval-choices.ts";
import type { ApprovalSetting } from "../../core/src/approval-decisions.ts";
import {
  buildApprovalChoiceExamples,
  type ApprovalChoiceExampleTarget,
} from "./approval-choice-examples.ts";
import {
  approvalChoiceQuestionCheckView,
  findApprovalChoiceQuestion,
  readApprovalChoiceQuestionAction,
  type ApprovalPredictionId,
  type ApprovalQuestionId,
} from "./approval-choice-question-check.ts";
import {
  choiceScenarioReadingView,
  type ApprovalScenarioName,
} from "./choice-scenario-reading-view.ts";
import {
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

export const APPROVAL_EXPLANATION_SELF_CHECK_START =
  "start-approval-self-check";
export const APPROVAL_EXPLANATION_SELF_CHECK_RETRY =
  "retry-approval-self-check";
export const APPROVAL_EXPLANATION_SELF_CHECK_CANCEL =
  "cancel-approval-self-check";
export const APPROVAL_EXPLANATION_SELF_CHECK_SWITCH =
  "switch-self-check-example";

export type ApprovalExplanationSelfCheckState = {
  readonly subjectId: string;
  readonly scenario: ApprovalScenarioName;
  readonly setting: ApprovalSetting;
  readonly questionId: ApprovalQuestionId;
  readonly prediction?: ApprovalPredictionId;
};

export type ApprovalExplanationSelfCheckAction =
  | {
      readonly ok: true;
      readonly kind: "question";
      readonly state: ApprovalExplanationSelfCheckState;
    }
  | {
      readonly ok: true;
      readonly kind: "reading";
      readonly subjectId: string;
      readonly scenario: ApprovalScenarioName;
    }
  | { readonly ok: false; readonly message: string };

function value(values: ActionValues, key: string): string | null {
  const raw = Object.hasOwn(values, key) ? values[key] : undefined;
  return Array.isArray(raw) && raw.length === 1 && raw[0]!.trim() !== ""
    ? raw[0]!
    : null;
}

function targetFor(
  targets: readonly ApprovalChoiceExampleTarget[],
  subjectId: string,
): ApprovalChoiceExampleTarget | undefined {
  return targets.find((target) => target.subjectId === subjectId);
}

function validScenario(value: string | null): value is ApprovalScenarioName {
  return (
    value === "same-version" || value === "update" || value === "new-sibling"
  );
}

function validQuestion(value: string | null): value is ApprovalQuestionId {
  return (
    value === "same-version" ||
    value === "update" ||
    value === "new-sibling" ||
    value === "failed-check"
  );
}

function reading(
  targets: readonly ApprovalChoiceExampleTarget[],
  subjectId: string,
  scenario: ApprovalScenarioName,
): PickerView {
  const target = targetFor(targets, subjectId);
  if (!target) throw new TypeError("Unknown approval example subject");
  const base = choiceScenarioReadingView(targets, subjectId, scenario);
  const examples = buildApprovalChoiceExamples(target);
  const controls: ViewNode[] = [el("h3", {}, "Check your understanding")];
  for (const row of examples.rows) {
    const applicableScenario = row.scenarios.some(
      (entry) => entry.scenario === scenario,
    )
      ? scenario
      : row.scenarios[0]!.scenario;
    controls.push(
      el(
        "form",
        {},
        el("input", {
          type: "hidden",
          name: "action",
          value: APPROVAL_EXPLANATION_SELF_CHECK_START,
        }),
        el("input", { type: "hidden", name: "subject", value: subjectId }),
        el("input", {
          type: "hidden",
          name: "scenario",
          value: applicableScenario,
        }),
        el("input", { type: "hidden", name: "choice", value: row.setting }),
        el("button", { type: "submit" }, `Check ${row.label}`),
      ),
    );
  }
  return { ...base, body: [...base.body, el("section", {}, ...controls)] };
}

/** Render the scenario reader and its read-only approval prediction questions. */
export function approvalExplanationSelfCheckView(
  targets: readonly ApprovalChoiceExampleTarget[],
  subjectId: string,
  scenario: ApprovalScenarioName,
  state?: ApprovalExplanationSelfCheckState,
): PickerView {
  if (!state) return reading(targets, subjectId, scenario);
  const target = targetFor(targets, state.subjectId);
  if (!target) throw new TypeError("Unknown approval example subject");
  const question = findApprovalChoiceQuestion(
    target,
    state.setting,
    state.questionId,
  );
  const questionView = approvalChoiceQuestionCheckView(
    target,
    question.choice.setting,
    state.questionId,
    {
      revealed: state.prediction !== undefined,
      ...(state.prediction === undefined
        ? {}
        : { prediction: state.prediction }),
    },
  );
  const selector = el(
    "form",
    {},
    el("input", {
      type: "hidden",
      name: "action",
      value: APPROVAL_EXPLANATION_SELF_CHECK_SWITCH,
    }),
    el("input", { type: "hidden", name: "scenario", value: state.scenario }),
    el("input", {
      type: "hidden",
      name: "choice",
      value: question.choice.setting,
    }),
    el("input", { type: "hidden", name: "question", value: state.questionId }),
    el("label", { for: "self-check-subject" }, "Example to check"),
    el(
      "select",
      { id: "self-check-subject", name: "subject", required: true },
      ...targets.map((entry) =>
        el(
          "option",
          {
            value: entry.subjectId,
            ...(entry.subjectId === state.subjectId ? { selected: true } : {}),
          },
          `${entry.subjectName} (${entry.scope})`,
        ),
      ),
    ),
    el("button", { type: "submit" }, "Switch example"),
  );
  const controls: ViewNode[] = [selector];
  if (state.prediction !== undefined) {
    controls.push(
      el(
        "form",
        {},
        el("input", {
          type: "hidden",
          name: "action",
          value: APPROVAL_EXPLANATION_SELF_CHECK_RETRY,
        }),
        el("input", {
          type: "hidden",
          name: "subject",
          value: state.subjectId,
        }),
        el("input", {
          type: "hidden",
          name: "scenario",
          value: state.scenario,
        }),
        el("input", {
          type: "hidden",
          name: "choice",
          value: question.choice.setting,
        }),
        el("input", {
          type: "hidden",
          name: "question",
          value: state.questionId,
        }),
        el("button", { type: "submit" }, "Try again"),
      ),
    );
  }
  controls.push(
    el(
      "form",
      {},
      el("input", {
        type: "hidden",
        name: "action",
        value: APPROVAL_EXPLANATION_SELF_CHECK_CANCEL,
      }),
      el("input", { type: "hidden", name: "subject", value: state.subjectId }),
      el("input", { type: "hidden", name: "scenario", value: state.scenario }),
      el("button", { type: "submit" }, "Return to selected example"),
    ),
  );
  return { ...questionView, body: [...controls, ...questionView.body] };
}

/** Validate self-check actions; predictions remain transient display state only. */
export function readApprovalExplanationSelfCheckAction(
  values: ActionValues,
  targets: readonly ApprovalChoiceExampleTarget[],
): ApprovalExplanationSelfCheckAction {
  const action = value(values, "action");
  const subjectId = value(values, "subject");
  const scenarioValue = value(values, "scenario");
  const target = subjectId === null ? undefined : targetFor(targets, subjectId);
  if (!target) return { ok: false, message: "Choose an available example." };
  const selectedSubjectId = target.subjectId;
  if (action === APPROVAL_EXPLANATION_SELF_CHECK_CANCEL) {
    if (!validScenario(scenarioValue))
      return { ok: false, message: "Choose an available scenario." };
    return {
      ok: true,
      kind: "reading",
      subjectId: selectedSubjectId,
      scenario: scenarioValue,
    };
  }
  if (action === "return-to-approval-choices") {
    const returnedScenario = value(values, "question");
    return {
      ok: true,
      kind: "reading",
      subjectId: selectedSubjectId,
      scenario: validScenario(returnedScenario)
        ? returnedScenario
        : "same-version",
    };
  }
  const setting = value(values, "choice");
  const questionIdValue = value(values, "question");
  if (
    action === APPROVAL_EXPLANATION_SELF_CHECK_START ||
    action === APPROVAL_EXPLANATION_SELF_CHECK_SWITCH ||
    action === APPROVAL_EXPLANATION_SELF_CHECK_RETRY
  ) {
    if (!validScenario(scenarioValue))
      return { ok: false, message: "Choose an available scenario." };
    const selectedScenarioValue = scenarioValue;
    if (setting === null || !validQuestion(questionIdValue)) {
      if (action !== APPROVAL_EXPLANATION_SELF_CHECK_START)
        return { ok: false, message: "Choose an available question." };
    }
    const choices = approvalChoices(target.scope);
    const selectedSetting = choices.some((choice) => choice.setting === setting)
      ? (setting as ApprovalSetting)
      : choices[0]!.setting;
    const questions =
      buildApprovalChoiceExamples(target).rows.find(
        (row) => row.setting === selectedSetting,
      )?.scenarios ?? [];
    const requestedQuestion =
      action === APPROVAL_EXPLANATION_SELF_CHECK_START
        ? selectedScenarioValue
        : (questionIdValue as string);
    const selectedScenario =
      requestedQuestion === "failed-check"
        ? "failed-check"
        : questions.some((entry) => entry.scenario === requestedQuestion)
          ? requestedQuestion
          : questions[0]!.scenario;
    try {
      findApprovalChoiceQuestion(
        target,
        selectedSetting,
        selectedScenario as ApprovalQuestionId,
      );
    } catch {
      return {
        ok: false,
        message: "That question is not available for this example.",
      };
    }
    return {
      ok: true,
      kind: "question",
      state: {
        subjectId: selectedSubjectId,
        scenario:
          selectedScenario === "failed-check"
            ? selectedScenarioValue
            : (selectedScenario as ApprovalScenarioName),
        setting: selectedSetting,
        questionId: selectedScenario as ApprovalQuestionId,
      },
    };
  }
  const parsed = readApprovalChoiceQuestionAction(values, target);
  if (parsed.ok && parsed.kind === "return") {
    return {
      ok: true,
      kind: "reading",
      subjectId: selectedSubjectId,
      scenario: validScenario(parsed.questionId)
        ? parsed.questionId
        : "same-version",
    };
  }
  if (parsed.ok && parsed.kind === "reveal") {
    const preservedScenario = validScenario(scenarioValue)
      ? scenarioValue
      : parsed.questionId === "new-sibling"
        ? "new-sibling"
        : parsed.questionId === "update"
          ? "update"
          : "same-version";
    return {
      ok: true,
      kind: "question",
      state: {
        subjectId: selectedSubjectId,
        scenario: preservedScenario,
        setting: parsed.setting,
        questionId: parsed.questionId,
        prediction: parsed.prediction,
      },
    };
  }
  return {
    ok: false,
    message: parsed.ok ? "Return to the selected example." : parsed.message,
  };
}
