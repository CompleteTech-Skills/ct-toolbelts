import {
  approvalChoiceExamplesView,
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

export const CHOICE_SCENARIO_READING_ACTION = "show-approval-scenario";

export type ApprovalScenarioName = ApprovalScenarioExample["scenario"];

export type ChoiceScenarioReadingAction =
  | {
      readonly ok: true;
      readonly subjectId: string;
      readonly reviewId?: string;
      readonly scope: ApprovalChoiceExampleTarget["scope"];
      readonly scenario: ApprovalScenarioName;
    }
  | { readonly ok: false; readonly message: string };

function uniqueTargets(
  targets: readonly ApprovalChoiceExampleTarget[],
): readonly ApprovalChoiceExampleTarget[] {
  if (!Array.isArray(targets) || targets.length === 0) {
    throw new TypeError("At least one approval example target is required");
  }
  const ids = new Set<string>();
  for (const target of targets) {
    const example = buildApprovalChoiceExamples(target);
    const key = targetKey(target);
    if (ids.has(key)) {
      throw new TypeError("Approval example subject IDs must be unique");
    }
    ids.add(key);
  }
  return targets;
}

function targetKey(target: ApprovalChoiceExampleTarget): string {
  if (target.reviewId === undefined) return target.subjectId;
  return JSON.stringify([target.reviewId, target.scope, target.subjectId]);
}

function selectedScenario(
  available: readonly ApprovalScenarioExample[],
  requested: ApprovalScenarioName,
): ApprovalScenarioExample {
  return (
    available.find((entry) => entry.scenario === requested) ?? available[0]!
  );
}

function scenarioControl(
  targets: readonly ApprovalChoiceExampleTarget[],
  selectedTargetKey: string,
  scenario: ApprovalScenarioExample,
): ViewElement {
  const targetOptions = targets.map((target) =>
    el(
      "option",
      {
        value: targetKey(target),
        ...(targetKey(target) === selectedTargetKey ? { selected: true } : {}),
      },
      `${target.subjectName}${target.reviewId ? ` — ${target.scope}, ${target.subjectId}, review ${target.reviewId}` : ""}`,
    ),
  );
  const activeExample = buildApprovalChoiceExamples(
    targets.find((target) => targetKey(target) === selectedTargetKey)!,
  );
  const scenarioOptions = activeExample.rows[0]!.scenarios.map((entry) =>
    el(
      "option",
      {
        value: entry.scenario,
        ...(entry.scenario === scenario.scenario ? { selected: true } : {}),
      },
      entry.label,
    ),
  );

  return actionForm(
    CHOICE_SCENARIO_READING_ACTION,
    {},
    el(
      "div",
      {},
      el("label", { for: "approval-example-subject" }, "Example to read"),
      el(
        "select",
        { id: "approval-example-subject", name: "subject", required: true },
        ...targetOptions,
      ),
    ),
    el(
      "div",
      {},
      el("label", { for: "approval-example-scenario" }, "Scenario"),
      el(
        "select",
        { id: "approval-example-scenario", name: "scenario", required: true },
        ...scenarioOptions,
      ),
    ),
    el("button", { type: "submit" }, "Show example"),
  );
}

/** Render one next-use scenario with all approval choices side by side. */
export function choiceScenarioReadingView(
  inputTargets: readonly ApprovalChoiceExampleTarget[],
  subjectKey: string,
  requestedScenario: ApprovalScenarioName = "same-version",
): PickerView {
  const targets = uniqueTargets(inputTargets);
  const target = targets.find((entry) => targetKey(entry) === subjectKey);
  if (!target) throw new TypeError("Unknown approval example subject");

  const examples = buildApprovalChoiceExamples(target);
  const scenario = selectedScenario(
    examples.rows[0]!.scenarios,
    requestedScenario,
  );
  const scenarioRows = examples.rows.map((row) => {
    const entry = row.scenarios.find(
      (candidate) => candidate.scenario === scenario.scenario,
    )!;
    return el(
      "tr",
      {},
      el(
        "th",
        { scope: "row" },
        el("strong", {}, row.label),
        " ",
        row.sentence,
      ),
      el("td", {}, entry.summary),
    );
  });
  const examplesView = approvalChoiceExamplesView(target, { headingLevel: 3 });
  const failedNote = examplesView.children.at(-1)!;

  return {
    title: "Read approval choices",
    body: [
      el("h2", {}, "Approval choices, one scenario at a time"),
      scenarioControl(targets, subjectKey, scenario),
      el(
        "section",
        {},
        el("h3", {}, `What happens for ${scenario.label}`),
        el(
          "p",
          {},
          `These examples use ${examples.subjectName}: version ${examples.approvedVersion} and an update to ${examples.nextVersion} for this ${examples.scope}.`,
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
          el("tbody", {}, ...scenarioRows),
        ),
        el("p", {}, examples.downloadNote),
        failedNote,
      ),
    ],
    announcement: `Showing ${scenario.label} for ${examples.subjectName}.`,
  };
}

/** Read subject and scenario navigation without accepting or changing approval. */
export function readChoiceScenarioReadingAction(
  values: ActionValues,
  inputTargets: readonly ApprovalChoiceExampleTarget[],
): ChoiceScenarioReadingAction {
  const targets = uniqueTargets(inputTargets);
  const one = (key: string): string | null => {
    const raw = Object.hasOwn(values, key) ? values[key] : undefined;
    return Array.isArray(raw) && raw.length === 1 && raw[0]!.trim() !== ""
      ? raw[0]!
      : null;
  };
  if (one("action") !== CHOICE_SCENARIO_READING_ACTION) {
    return { ok: false, message: "Choose an example to read." };
  }
  const subjectKey = one("subject");
  const requested = one("scenario");
  const keyedTarget = targets.find((entry) => targetKey(entry) === subjectKey);
  const legacyMatches = targets.filter(
    (entry) => entry.subjectId === subjectKey,
  );
  const target =
    keyedTarget ?? (legacyMatches.length === 1 ? legacyMatches[0] : undefined);
  if (!target || requested === null) {
    return { ok: false, message: "Choose one available example and scenario." };
  }
  if (
    requested !== "same-version" &&
    requested !== "update" &&
    requested !== "new-sibling"
  ) {
    return { ok: false, message: "Choose an available scenario." };
  }
  const available = buildApprovalChoiceExamples(target).rows[0]!.scenarios;
  const scenario = available.find((entry) => entry.scenario === requested);
  return {
    ok: true,
    subjectId: target.subjectId,
    ...(target.reviewId !== undefined ? { reviewId: target.reviewId } : {}),
    scope: target.scope,
    // A new-item scenario does not apply to a single skill; show its first example.
    scenario: scenario?.scenario ?? available[0]!.scenario,
  };
}
