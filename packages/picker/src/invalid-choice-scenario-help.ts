/** Read-only navigation from an invalidated recap row to its outcome examples. */

import type { ApprovalOperation } from "../../core/src/approval-decisions.ts";
import type { ApprovalScenarioExample } from "./approval-choice-examples.ts";
import { buildApprovalChoiceOperationCopy } from "./approval-choice-operation-copy.ts";
import { approvalChoices } from "./approval-choices.ts";
import {
  compareInvalidatedChoiceRecaps,
  type InvalidatedChoiceItem,
  type InvalidatedChoicesComparison,
  type RecapSubjectEntry,
} from "./choice-recap-invalidated-selections.ts";
import {
  CHOICE_SCENARIO_BY_OUTCOME_ACTION,
  choiceScenarioByOutcomeView,
  readChoiceScenarioByOutcomeAction,
} from "./choice-scenario-by-outcome.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewElement,
  type ViewNode,
} from "./picker-view.ts";

type Operation = Extract<ApprovalOperation, "download" | "load">;
type Scenario = ApprovalScenarioExample["scenario"];

export type InvalidChoiceReview = {
  readonly previous: readonly RecapSubjectEntry[];
  readonly current: readonly RecapSubjectEntry[];
  readonly operation: Operation;
};

export type InvalidChoiceScenarioState = {
  readonly operation: Operation;
  readonly open: {
    readonly matchKey: string;
    readonly scenario: Scenario;
  } | null;
};

export type InvalidChoiceScenarioHelp = {
  readonly status: "recap" | "examples" | "returned" | "invalid" | "stale";
  readonly state: InvalidChoiceScenarioState;
  readonly view: PickerView;
  readonly focusId: string | null;
};

export const TOGGLE_INVALID_CHOICE_EXAMPLES_ACTION =
  "toggle-invalid-choice-examples";

function compare(review: InvalidChoiceReview): InvalidatedChoicesComparison {
  if (review.operation !== "load" && review.operation !== "download") {
    throw new TypeError("Expected a load or download review");
  }
  return compareInvalidatedChoiceRecaps(review.previous, review.current);
}

function displayId(value: string): string {
  // Keep invisible differences visible, including literal escape sequences.
  const escape = (character: string) =>
    `\\u{${character.codePointAt(0)!.toString(16)}}`;
  const escaped = JSON.stringify(value)
    .slice(1, -1)
    .replace(/[\s\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/gu, escape);
  return escaped === escaped.normalize("NFC")
    ? escaped
    : escaped.replace(/\P{ASCII}/gu, escape);
}

function label(item: InvalidatedChoiceItem): string {
  const review =
    item.reviewId === null
      ? "no review ID"
      : `review ID ${displayId(item.reviewId)}`;
  return `${item.scopeLabel} ${item.subjectName} (${displayId(item.subjectId)}), ${review}`;
}

function buttonId(item: InvalidatedChoiceItem, operation: Operation): string {
  return `choice-help-${operation}-${Buffer.from(item.matchKey).toString("hex")}`;
}

// The picker restores focus when both the control ID and form identity match.
// Keep the same toggle in the recap row and the reader, even after a reorder.
function toggle(
  item: InvalidatedChoiceItem,
  operation: Operation,
  open: boolean,
): ViewElement {
  return actionForm(
    TOGGLE_INVALID_CHOICE_EXAMPLES_ACTION,
    { matchKey: item.matchKey, operation },
    el(
      "button",
      { type: "submit", id: buttonId(item, operation) },
      open
        ? `Return to the recap for ${label(item)}`
        : `See examples for ${label(item)}`,
    ),
  );
}

function recap(
  comparison: InvalidatedChoicesComparison,
  operation: Operation,
  status: InvalidChoiceScenarioHelp["status"] = "recap",
  message?: string,
  returned?: InvalidatedChoiceItem,
): InvalidChoiceScenarioHelp {
  const body: ViewNode[] = [
    el("h2", {}, `Review approval choices for this ${operation}`),
    el(
      "p",
      {},
      "Reading examples leaves your choices unchanged. Nothing is approved here.",
    ),
  ];
  if (message) body.push(el("p", { role: "status" }, message));

  function row(item: InvalidatedChoiceItem): ViewElement {
    const choice = approvalChoices(item.scope).find(
      (entry) => entry.setting === item.currentSetting,
    );
    const children: ViewNode[] = [el("strong", {}, label(item))];
    if (choice)
      children.push(el("p", {}, `${choice.label}. ${choice.sentence}`));
    children.push(el("p", {}, item.reason));
    if (item.sharedIdentityNote)
      children.push(el("p", {}, item.sharedIdentityNote));
    if (item.kind === "newly-unanswered" || item.kind === "unavailable") {
      if (item.downloadNote && choice?.setting !== "never-ask")
        children.push(el("p", {}, item.downloadNote));
      children.push(toggle(item, operation, false));
    }
    return el(
      "li",
      item === returned ? { "aria-current": "true" } : {},
      ...children,
    );
  }

  for (const [heading, items] of [
    ["Newly unanswered choices", comparison.newlyUnanswered],
    ["Unavailable choices", comparison.unavailable],
    ["Removed choices", comparison.removed],
    ["Unchanged proposals", comparison.unchanged],
  ] as const) {
    if (items.length)
      body.push(el("h3", {}, heading), el("ul", {}, ...items.map(row)));
  }
  const count = comparison.needsReconsiderationCount;
  const summary =
    count === 1 ? "One choice needs review." : `${count} choices need review.`;
  if (!count) body.push(el("p", {}, summary));
  return {
    status,
    state: Object.freeze({ operation, open: null }),
    focusId: returned ? buttonId(returned, operation) : null,
    view: {
      title: "Reopened review choice recap",
      body,
      announcement: message ?? summary,
    },
  };
}

function exampleTarget(item: InvalidatedChoiceItem) {
  return {
    scope: item.scope,
    subjectId: item.subjectId,
    subjectName: item.subjectName.trim() || item.scopeLabel,
    reviewId: item.reviewId ?? undefined,
  };
}

// The shared scenario reader describes loads. For a download review use the
// existing operation preview for the selected scenario's outcome column.
function downloadTable(
  item: InvalidatedChoiceItem,
  scenario: Scenario,
): ViewElement {
  const { rows } = buildApprovalChoiceOperationCopy({
    target: exampleTarget(item),
    operations: ["download"],
  });
  const id = (
    {
      "same-version": "existing-version",
      update: "update",
      "new-sibling": "new-member",
    } as const
  )[scenario];
  return el(
    "table",
    {},
    el(
      "thead",
      {},
      el(
        "tr",
        {},
        el("th", { scope: "col" }, "Approval choice"),
        el("th", { scope: "col" }, "Download outcome"),
      ),
    ),
    el(
      "tbody",
      {},
      ...rows.map((row) =>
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
            row.scenarios.find((example) => example.id === id)!.summary,
          ),
        ),
      ),
    ),
  );
}

function examples(
  item: InvalidatedChoiceItem,
  operation: Operation,
  scenario: Scenario,
  error?: string,
): InvalidChoiceScenarioHelp {
  const reader = choiceScenarioByOutcomeView(exampleTarget(item), scenario);
  const body: ViewNode[] = [
    toggle(item, operation, true),
    el(
      "p",
      {},
      `You are reviewing a ${operation}. Reading these examples leaves your choice open.`,
    ),
  ];
  if (error) body.push(el("p", { role: "alert" }, error));
  for (const node of reader.body) {
    if (typeof node !== "string" && node.tag === "form") {
      // Keep only the scenario selector. The reader's normal return goes to
      // an approval form, which is outside this read-only navigation.
      const controls = node.children.filter(
        (child): child is ViewElement =>
          typeof child !== "string" && child.tag !== "input",
      );
      if (
        controls.some(
          (child) => child.tag === "select" && child.attrs.name === "scenario",
        )
      ) {
        body.push(
          actionForm(
            CHOICE_SCENARIO_BY_OUTCOME_ACTION,
            { matchKey: item.matchKey, operation },
            ...controls,
          ),
        );
      }
    } else if (
      operation === "download" &&
      typeof node !== "string" &&
      node.tag === "table"
    ) {
      body.push(downloadTable(item, scenario));
    } else {
      body.push(node);
    }
  }
  return {
    status: error ? "invalid" : "examples",
    state: Object.freeze({
      operation,
      open: Object.freeze({ matchKey: item.matchKey, scenario }),
    }),
    focusId: buttonId(item, operation),
    view: {
      title: reader.title,
      body,
      announcement:
        error ??
        `${reader.announcement} Reviewing ${operation} for ${label(item)}.`,
    },
  };
}

/** Start with the same rows that the reopened review marks for reconsideration. */
export function invalidChoiceScenarioHelpView(
  review: InvalidChoiceReview,
): InvalidChoiceScenarioHelp {
  return recap(compare(review), review.operation);
}

function one(values: ActionValues, key: string): string | null {
  if (!Object.hasOwn(values, key)) return null;
  const field = values[key];
  return Array.isArray(field) &&
    field.length === 1 &&
    Object.hasOwn(field, 0) &&
    typeof field[0] === "string"
    ? field[0]
    : null;
}

/** Supply the latest review on every action. Navigation state never contains a setting. */
export function handleInvalidChoiceScenarioAction(
  state: InvalidChoiceScenarioState,
  values: ActionValues,
  review: InvalidChoiceReview,
): InvalidChoiceScenarioHelp {
  const comparison = compare(review);
  const { operation } = review;
  const pending = [...comparison.newlyUnanswered, ...comparison.unavailable];
  if (state.operation !== operation) {
    return recap(
      comparison,
      operation,
      "stale",
      `The operation changed to ${operation}. Review the current choices again.`,
    );
  }
  const stale = () =>
    recap(
      comparison,
      operation,
      "stale",
      "This subject is no longer waiting for that choice. Review the current recap.",
    );
  const active = pending.find((row) => row.matchKey === state.open?.matchKey);
  if (state.open && !active) return stale();

  const invalid = (message = "Use the controls for the current review.") =>
    active && state.open
      ? examples(active, operation, state.open.scenario, message)
      : recap(comparison, operation, "invalid", message);
  if (!values || typeof values !== "object" || Array.isArray(values)) {
    return invalid();
  }
  const action = one(values, "action");
  const key = one(values, "matchKey");
  const allowed = ["action", "matchKey", "operation"];
  if (action === CHOICE_SCENARIO_BY_OUTCOME_ACTION) allowed.push("scenario");
  if (
    !key ||
    one(values, "operation") !== operation ||
    (active && key !== active.matchKey) ||
    Object.getOwnPropertyNames(values).some((name) => !allowed.includes(name))
  ) {
    return invalid();
  }
  if (action === CHOICE_SCENARIO_BY_OUTCOME_ACTION) {
    if (!active || !one(values, "scenario")) return invalid();
    const selected = readChoiceScenarioByOutcomeAction(
      values,
      exampleTarget(active),
    );
    return selected.ok
      ? examples(active, operation, selected.scenario)
      : invalid(selected.message);
  }
  if (action !== TOGGLE_INVALID_CHOICE_EXAMPLES_ACTION) return invalid();
  if (active) {
    return recap(
      comparison,
      operation,
      "returned",
      `Returned to ${label(active)}. No choice was made here.`,
      active,
    );
  }
  const item = pending.find((row) => row.matchKey === key);
  return item ? examples(item, operation, "same-version") : stale();
}
