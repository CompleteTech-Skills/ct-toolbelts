/** Read-only plain language previews for a supplied approval operation subset. */

import {
  decideApproval,
  type ApprovalDecision,
  type ApprovalOperation,
  type ApprovalScope,
  type ApprovalSetting,
} from "../../core/src/approval-decisions.ts";
import { approvalChoices } from "./approval-choices.ts";
import { el, type ViewElement } from "./picker-view.ts";

export type ApprovalChoiceOperationCopyTarget = {
  readonly scope: ApprovalScope;
  readonly subjectId: string;
  readonly subjectName: string;
  readonly approvedVersion?: string;
  readonly nextVersion?: string;
  readonly itemId?: string;
};

export type ApprovalChoiceOperationCopyInput = {
  readonly target: ApprovalChoiceOperationCopyTarget;
  readonly operations: readonly ApprovalOperation[];
};

export type ApprovalOperationActionCopy = {
  readonly operation: ApprovalOperation;
  readonly requiresQuestion: boolean;
  readonly outcome: ApprovalDecision["outcome"];
  readonly wording: string;
};

export type ApprovalChoiceOperationScenarioCopy = {
  readonly id: "existing-version" | "update" | "new-member";
  readonly label: string;
  readonly actions: readonly ApprovalOperationActionCopy[];
  readonly summary: string;
};

export type ApprovalChoiceOperationRow = {
  readonly setting: ApprovalSetting;
  readonly label: string;
  readonly sentence: string;
  readonly scenarios: readonly ApprovalChoiceOperationScenarioCopy[];
  readonly summary: string;
};

export type ApprovalChoiceOperationCopy = {
  readonly scope: ApprovalScope;
  readonly subjectName: string;
  readonly operations: readonly ApprovalOperation[];
  readonly rows: readonly ApprovalChoiceOperationRow[];
};

const validOperations = new Set<ApprovalOperation>([
  "search",
  "download",
  "load",
]);
type ScenarioDefinition = {
  readonly id: "existing-version" | "update" | "new-member";
  readonly label: string;
  readonly version: string;
  readonly isNewItem: boolean;
};

const scenarioDefinitions: readonly ScenarioDefinition[] = [
  {
    id: "existing-version",
    label: "Existing version",
    version: "1.0.0",
    isNewItem: false,
  },
  { id: "update", label: "Update", version: "1.1.0", isNewItem: false },
  { id: "new-member", label: "New member", version: "1.0.0", isNewItem: true },
] as const;

function cleanText(value: string): string {
  return value.replace(
    /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu,
    "",
  );
}

function assertText(value: unknown, label: string): asserts value is string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new TypeError(`${label} must be a non-empty string`);
  }
}

function normalizeOperations(
  rawOperations: unknown,
): readonly ApprovalOperation[] {
  if (!Array.isArray(rawOperations) || rawOperations.length === 0) {
    throw new TypeError("Supply one or more valid approval operations");
  }
  const seen = new Set<ApprovalOperation>();
  const dense: ApprovalOperation[] = [];
  for (let index = 0; index < rawOperations.length; index += 1) {
    if (!Object.hasOwn(rawOperations, index)) {
      throw new TypeError("Supply one or more valid approval operations");
    }
    const op = rawOperations[index];
    if (
      typeof op !== "string" ||
      !validOperations.has(op as ApprovalOperation)
    ) {
      throw new TypeError("Supply one or more valid approval operations");
    }
    const validOp = op as ApprovalOperation;
    if (seen.has(validOp)) {
      throw new TypeError("Approval operations must not contain duplicates");
    }
    seen.add(validOp);
    dense.push(validOp);
  }
  return Object.freeze(dense);
}

function actionWording(
  operation: ApprovalOperation,
  decision: ApprovalDecision,
): string {
  if (decision.requiresHumanApproval) {
    return `${operation} still requires a question.`;
  }
  if (decision.outcome === "soft-warning") {
    return `${operation} continues with a warning, without another question.`;
  }
  return `${operation} continues without another question.`;
}

function decisionFor(
  input: ApprovalChoiceOperationCopyInput,
  setting: ApprovalSetting,
  operation: ApprovalOperation,
  itemId: string,
  version: string,
  isNewItem: boolean,
): ApprovalDecision {
  const evidence = {
    valid: true,
    scope: input.target.scope,
    scopeId: input.target.subjectId,
    setting,
    operations: input.operations,
    ...(setting === "never-ask"
      ? {
          observedVersions: [
            {
              itemId:
                input.target.itemId ?? `${input.target.scope}:example-item`,
              version: input.target.approvedVersion ?? "1.0.0",
            },
          ],
        }
      : {
          itemId: input.target.itemId ?? `${input.target.scope}:example-item`,
          approvedVersion: input.target.approvedVersion ?? "1.0.0",
        }),
  } as const;
  if (operation === "search") {
    return decideApproval({
      operation,
      scope: input.target.scope,
      scopeId: input.target.subjectId,
      setting,
      evidence,
    });
  }
  return decideApproval({
    operation,
    scope: input.target.scope,
    scopeId: input.target.subjectId,
    setting,
    itemId,
    currentVersion: version,
    isNewItem,
    scan: operation === "download" ? "missing" : "passed",
    evidence,
  });
}

function scenarioCopy(
  input: ApprovalChoiceOperationCopyInput,
  setting: ApprovalSetting,
  itemId: string,
  definition: ScenarioDefinition,
): ApprovalChoiceOperationScenarioCopy {
  const actions = input.operations.map((operation) => {
    const decision = decisionFor(
      input,
      setting,
      operation,
      definition.isNewItem ? `${itemId}:new` : itemId,
      definition.version,
      definition.isNewItem,
    );
    return Object.freeze({
      operation,
      requiresQuestion: decision.requiresHumanApproval,
      outcome: decision.outcome,
      wording: actionWording(operation, decision),
    });
  });
  if (
    definition.id === "new-member" &&
    input.target.scope !== "skill" &&
    setting === "never-ask" &&
    input.operations.includes("load") &&
    !input.operations.includes("download")
  ) {
    const decision = decisionFor(
      input,
      setting,
      "download",
      `${itemId}:new`,
      definition.version,
      true,
    );
    actions.push(
      Object.freeze({
        operation: "download",
        requiresQuestion: decision.requiresHumanApproval,
        outcome: decision.outcome,
        wording:
          "download is also covered: a new member is downloaded without asking again.",
      }),
    );
  }
  const frozenActions = Object.freeze(actions);
  const summary =
    frozenActions.length === 0
      ? "No operations were supplied for this preview."
      : frozenActions.map((action) => action.wording).join(" ");
  return Object.freeze({
    id: definition.id,
    label: definition.label,
    actions: frozenActions,
    summary,
  });
}

/** Compare each offered choice for exactly the supplied operation subset. */
export function buildApprovalChoiceOperationCopy(
  input: ApprovalChoiceOperationCopyInput,
): ApprovalChoiceOperationCopy {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError("Approval operation preview input must be an object");
  }
  const rawTarget = input.target;
  const rawOperations = input.operations;
  if (
    rawTarget === null ||
    typeof rawTarget !== "object" ||
    Array.isArray(rawTarget)
  ) {
    throw new TypeError("Approval operation preview target must be an object");
  }
  const scope = rawTarget.scope;
  const subjectId = rawTarget.subjectId;
  const rawSubjectName = rawTarget.subjectName;
  const approvedVersion = rawTarget.approvedVersion ?? "1.0.0";
  const nextVersion = rawTarget.nextVersion ?? "1.1.0";
  const rawItemId = rawTarget.itemId;

  const choices = approvalChoices(scope);
  assertText(subjectId, "subjectId");
  assertText(rawSubjectName, "subjectName");
  const subjectName = cleanText(rawSubjectName);
  assertText(subjectName, "subjectName");
  assertText(approvedVersion, "approvedVersion");
  assertText(nextVersion, "nextVersion");
  if (cleanText(approvedVersion) !== approvedVersion) {
    throw new TypeError("approvedVersion must not contain control characters");
  }
  if (cleanText(nextVersion) !== nextVersion) {
    throw new TypeError("nextVersion must not contain control characters");
  }
  if (approvedVersion === nextVersion)
    throw new TypeError("Versions must differ");
  const operations = normalizeOperations(rawOperations);
  const itemId =
    scope === "skill" ? subjectId : (rawItemId ?? `${scope}:example-item`);
  assertText(itemId, "itemId");
  const normalizedTarget: ApprovalChoiceOperationCopyTarget = Object.freeze({
    scope,
    subjectId,
    subjectName,
    approvedVersion,
    nextVersion,
    itemId,
  });
  const normalized: ApprovalChoiceOperationCopyInput = Object.freeze({
    target: normalizedTarget,
    operations,
  });
  const rows = choices.map((choice) => {
    const scenarios = scenarioDefinitions.map((definition) =>
      scenarioCopy(
        normalized,
        choice.setting,
        itemId,
        definition.id === "update"
          ? { ...definition, version: nextVersion }
          : definition.id === "existing-version"
            ? { ...definition, version: approvedVersion }
            : definition,
      ),
    );
    return Object.freeze({
      setting: choice.setting,
      label: choice.label,
      sentence: choice.sentence,
      scenarios: Object.freeze(scenarios),
      summary: scenarios
        .map((scenario) => `${scenario.label}: ${scenario.summary}`)
        .join(" "),
    });
  });
  return Object.freeze({
    scope,
    subjectName,
    operations,
    rows: Object.freeze(rows),
  });
}

/** Render a read-only preview; it contains no controls and proposes no saved choice. */
export function approvalChoiceOperationCopy(
  input: ApprovalChoiceOperationCopyInput,
): ViewElement {
  const preview = buildApprovalChoiceOperationCopy(input);
  return el(
    "section",
    {},
    el("h2", {}, `What these choices mean for ${preview.subjectName}`),
    el(
      "p",
      {},
      `Previewing only: ${preview.operations.join(", ")}. No choice is saved or permission granted.`,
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
          el("th", { scope: "col" }, "Choice"),
          ...scenarioDefinitions.map((scenario) =>
            el("th", { scope: "col" }, scenario.label),
          ),
        ),
      ),
      el(
        "tbody",
        {},
        ...preview.rows.map((row) =>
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
            ...row.scenarios.map((scenario) => el("td", {}, scenario.summary)),
          ),
        ),
      ),
    ),
  );
}
