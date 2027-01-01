/** Person-facing picker form that composes approval choices for one named target. */

import type {
  ApprovalScope,
  ApprovalSetting,
} from "../../core/src/approval-decisions.ts";
import {
  approvalChoiceFields,
  approvalChoices,
  readApprovalChoice,
} from "./approval-choices.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

export const APPROVAL_SCOPE_SUBMIT_ACTION = "set-approval-choice";
export const APPROVAL_SCOPE_CANCEL_ACTION = "cancel-approval-choice";

export type ApprovalScopeTarget = {
  readonly reviewId: string;
  readonly scope: ApprovalScope;
  readonly subjectId: string;
  readonly subjectName: string;
  readonly current: ApprovalSetting | null;
};

export type ApprovalScopeFormState = {
  readonly message?: string | null;
  readonly error?: boolean;
  readonly selected?: ApprovalSetting;
  readonly formId?: string;
};

export type ProposedApprovalPreference = {
  readonly reviewId: string;
  readonly scope: ApprovalScope;
  readonly subjectId: string;
  readonly subjectName: string;
  readonly previous: ApprovalSetting | null;
  readonly setting: ApprovalSetting;
};

export type ApprovalScopeFormSubmission =
  | {
      readonly status: "proposed";
      readonly proposal: ProposedApprovalPreference;
      readonly message: string;
      readonly view: PickerView;
    }
  | {
      readonly status: "cancelled";
      readonly message: string;
      readonly view: PickerView;
    }
  | {
      readonly status: "invalid";
      readonly message: string;
      readonly view: PickerView;
    }
  | {
      readonly status: "stale";
      readonly message: string;
      readonly view: PickerView;
    };

const validSettings = new Set<string>([
  "one-time",
  "one-time-plus-updates",
  "never-ask",
]);

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function assertNonBlank(
  value: unknown,
  field: string,
): asserts value is string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new TypeError(`Approval target ${field} must be a non-empty string`);
  }
}

function assertTarget(target: ApprovalScopeTarget): void {
  if (target === null || typeof target !== "object" || Array.isArray(target)) {
    throw new TypeError("Approval target must be an object");
  }
  // Validates scope via approvalChoices and reuses its TypeError contract.
  approvalChoices(target.scope);
  assertNonBlank(target.reviewId, "reviewId");
  assertNonBlank(target.subjectId, "subjectId");
  assertNonBlank(target.subjectName, "subjectName");
  if (
    target.current !== null &&
    (typeof target.current !== "string" || !validSettings.has(target.current))
  ) {
    throw new TypeError(
      `Unknown current approval setting: ${String(target.current)}`,
    );
  }
}

function singleValue(values: ActionValues, key: string): string | null {
  if (!Object.hasOwn(values, key)) return null;
  const entry = values[key];
  if (!Array.isArray(entry) || entry.length !== 1) return null;
  return typeof entry[0] === "string" ? entry[0] : null;
}

function bindingFields(
  target: ApprovalScopeTarget,
): Readonly<Record<string, string>> {
  return {
    reviewId: target.reviewId,
    scope: target.scope,
    subjectId: target.subjectId,
  };
}

function matchesBinding(
  values: ActionValues,
  target: ApprovalScopeTarget,
): boolean {
  return (
    singleValue(values, "reviewId") === target.reviewId &&
    singleValue(values, "scope") === target.scope &&
    singleValue(values, "subjectId") === target.subjectId
  );
}

function settingLabel(scope: ApprovalScope, setting: ApprovalSetting): string {
  return (
    approvalChoices(scope).find((choice) => choice.setting === setting)
      ?.label ??
    approvalChoices("belt").find((choice) => choice.setting === setting)
      ?.label ??
    setting
  );
}

/** Render the approval choice form bound to one named target. */
export function approvalScopeFormView(
  target: ApprovalScopeTarget,
  state: ApprovalScopeFormState = {},
): PickerView {
  assertTarget(target);

  const displayName = cleanText(target.subjectName);
  const displayId = cleanText(target.subjectId);
  const cleanMessage =
    typeof state.message === "string" && state.message.trim().length > 0
      ? cleanText(state.message.trim())
      : null;

  const body: ViewNode[] = [
    el("h2", {}, `Choose approval for ${target.scope}: ${displayName}`),
    el("p", {}, `Target ID: ${displayId}`),
    el(
      "p",
      {},
      "Submitting this form returns a proposed preference only and does not change permissions.",
    ),
  ];

  if (cleanMessage !== null) {
    body.push(
      el(
        "p",
        state.error ? { class: "error", role: "alert" } : { role: "status" },
        cleanMessage,
      ),
    );
  }

  const binding = bindingFields(target);
  const selected =
    state.selected === undefined ? target.current : state.selected;
  const preferenceStatus =
    target.current === null
      ? selected === "never-ask"
        ? "No saved preference. Previous draft: Never ask. No choice is selected; choose an available setting to make a fresh explicit choice."
        : `No saved preference. ${settingLabel(target.scope, selected ?? "one-time")} is selected as a starting point; submit to propose it.`
      : target.scope === "skill" && target.current === "never-ask"
        ? `Saved preference: ${settingLabel(target.scope, target.current)}. This choice is unavailable for a single skill; choose an available setting to propose a change.`
        : `Saved preference: ${settingLabel(target.scope, target.current)}.`;
  const choiceFields =
    state.formId === undefined
      ? approvalChoiceFields(target.scope, selected)
      : approvalChoiceFields(target.scope, selected, {
          idPrefix: state.formId,
          subjectName: `${displayName} (${displayId})`,
        });

  body.push(
    el("p", {}, preferenceStatus),
    actionForm(
      APPROVAL_SCOPE_SUBMIT_ACTION,
      binding,
      choiceFields,
      el("button", { type: "submit" }, "Propose approval preference"),
    ),
    actionForm(
      APPROVAL_SCOPE_CANCEL_ACTION,
      binding,
      el("button", { type: "submit" }, "Cancel"),
    ),
  );

  return {
    title: "Approval choices",
    body,
    announcement: cleanMessage,
  };
}

/** Validate a form submission against the active target and return a proposed preference only. */
export function submitApprovalScopeForm(
  values: ActionValues,
  activeTarget: ApprovalScopeTarget,
): ApprovalScopeFormSubmission {
  assertTarget(activeTarget);

  if (values === null || typeof values !== "object" || Array.isArray(values)) {
    const message = "The approval form could not be read. Try again.";
    return {
      status: "invalid",
      message,
      view: approvalScopeFormView(activeTarget, { message, error: true }),
    };
  }

  const action = singleValue(values, "action");
  if (
    action !== APPROVAL_SCOPE_SUBMIT_ACTION &&
    action !== APPROVAL_SCOPE_CANCEL_ACTION
  ) {
    const message = "Choose a valid approval form action.";
    return {
      status: "invalid",
      message,
      view: approvalScopeFormView(activeTarget, { message, error: true }),
    };
  }

  if (!matchesBinding(values, activeTarget)) {
    const message =
      "This approval form is out of date for the active target. Review the current target and try again.";
    return {
      status: "stale",
      message,
      view: approvalScopeFormView(activeTarget, { message, error: true }),
    };
  }

  if (action === APPROVAL_SCOPE_CANCEL_ACTION) {
    const message = "Cancelled. No approval preference was changed.";
    return {
      status: "cancelled",
      message,
      view: approvalScopeFormView(activeTarget, { message }),
    };
  }

  const choice = readApprovalChoice(values, activeTarget.scope);
  if (!choice.ok) {
    return {
      status: "invalid",
      message: choice.message,
      view: approvalScopeFormView(activeTarget, {
        message: choice.message,
        error: true,
      }),
    };
  }

  const label = settingLabel(activeTarget.scope, choice.setting);
  const message = `Proposed ${label} for ${cleanText(activeTarget.subjectName)}. No permissions were changed.`;
  return {
    status: "proposed",
    proposal: Object.freeze({
      reviewId: activeTarget.reviewId,
      scope: activeTarget.scope,
      subjectId: activeTarget.subjectId,
      subjectName: activeTarget.subjectName,
      previous: activeTarget.current,
      setting: choice.setting,
    }),
    message,
    view: approvalScopeFormView(activeTarget, { message }),
  };
}
