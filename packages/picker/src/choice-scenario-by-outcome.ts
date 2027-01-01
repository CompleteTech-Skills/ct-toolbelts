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

export const CHOICE_SCENARIO_BY_OUTCOME_ACTION = "read-choice-outcome-scenario";
export const RETURN_TO_APPROVAL_CHOICE_FORM_ACTION =
  "return-to-approval-choice-form";

export type ChoiceScenarioByOutcomeAction =
  | {
      readonly ok: true;
      readonly scenario: ApprovalScenarioExample["scenario"];
    }
  | { readonly ok: false; readonly message: string };

function scenarioSelect(
  scenarios: readonly ApprovalScenarioExample[],
  selected: ApprovalScenarioExample["scenario"],
): ViewElement {
  return actionForm(
    CHOICE_SCENARIO_BY_OUTCOME_ACTION,
    {},
    el("label", { for: "approval-outcome-scenario" }, "Example scenario"),
    el(
      "select",
      { id: "approval-outcome-scenario", name: "scenario", required: true },
      ...scenarios.map((scenario) =>
        el(
          "option",
          {
            value: scenario.scenario,
            ...(scenario.scenario === selected ? { selected: true } : {}),
          },
          scenario.label,
        ),
      ),
    ),
    el("button", { type: "submit" }, "Show outcomes"),
  );
}

/** Show the available approval choices side by side for one concrete scenario. */
export function choiceScenarioByOutcomeView(
  target: ApprovalChoiceExampleTarget,
  requested: ApprovalScenarioExample["scenario"] = "same-version",
): PickerView {
  const examples = buildApprovalChoiceExamples(target);
  const available = examples.rows[0]!.scenarios;
  const scenario =
    available.find((entry) => entry.scenario === requested) ?? available[0]!;
  const returnForm = actionForm(
    RETURN_TO_APPROVAL_CHOICE_FORM_ACTION,
    { scope: examples.scope, subjectId: examples.subjectId },
    el("button", { type: "submit" }, "Return to approval choices"),
  );

  return {
    title: "Compare approval outcomes",
    body: [
      el("h2", {}, `Compare approval choices for ${examples.subjectName}`),
      scenarioSelect(available, scenario.scenario),
      el(
        "p",
        {},
        `For ${scenario.label.toLowerCase()} of ${examples.subjectName}, these are the outcomes for each available choice.`,
      ),
      el(
        "table",
        {},
        el(
          "thead",
          {},
          el(
            "tr",
            {},
            el("th", { scope: "col" }, "Approval choice"),
            el("th", { scope: "col" }, scenario.label),
          ),
        ),
        el(
          "tbody",
          {},
          ...examples.rows.map((row) =>
            el(
              "tr",
              {},
              el(
                "th",
                { scope: "row" },
                el("strong", {}, row.label),
                " ",
                row.sentence,
              ),
              el(
                "td",
                {},
                row.scenarios.find(
                  (entry) => entry.scenario === scenario.scenario,
                )!.summary,
              ),
            ),
          ),
        ),
      ),
      el("p", {}, examples.downloadNote),
      el("div", { role: "note" }, el("p", {}, examples.failedCheck.summary)),
      returnForm,
    ],
    announcement: `Showing ${scenario.label} outcomes for ${examples.subjectName}.`,
  };
}

/** Read the scenario control without choosing or changing an approval setting. */
export function readChoiceScenarioByOutcomeAction(
  values: ActionValues,
  target: ApprovalChoiceExampleTarget,
): ChoiceScenarioByOutcomeAction {
  if (values === null || typeof values !== "object" || Array.isArray(values)) {
    return { ok: false, message: "Choose an example scenario." };
  }
  const action = values.action;
  const scenario = values.scenario;
  if (
    !Array.isArray(action) ||
    action.length !== 1 ||
    action[0] !== CHOICE_SCENARIO_BY_OUTCOME_ACTION ||
    !Array.isArray(scenario) ||
    scenario.length !== 1
  ) {
    return { ok: false, message: "Choose one available example scenario." };
  }
  const available = buildApprovalChoiceExamples(target).rows[0]!.scenarios;
  const selected = available.find((entry) => entry.scenario === scenario[0]);
  return selected
    ? { ok: true, scenario: selected.scenario }
    : {
        ok: false,
        message: "That scenario is not available for this choice scope.",
      };
}
