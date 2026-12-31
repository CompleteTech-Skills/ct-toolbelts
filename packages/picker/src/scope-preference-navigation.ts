/** Carry a trust-scope subject and its proposed choice through the approval form. */

import type {
  ApprovalScope,
  ApprovalSetting,
} from "../../core/src/approval-decisions.ts";
import {
  approvalScopeFormView as renderApprovalScopeForm,
  submitApprovalScopeForm as readApprovalScopeForm,
  type ApprovalScopeFormState,
  type ApprovalScopeFormSubmission,
  type ApprovalScopeTarget,
} from "./approval-scope-form.ts";
import {
  readTrustScopeSelection as readSelection,
  type TrustScopeReviewTarget,
  type TrustScopeSelectionResult,
} from "./trust-scope-review.ts";
import type { ActionValues, PickerView } from "./picker-view.ts";

export type ScopePreferenceNavigation = {
  readonly review: TrustScopeReviewTarget;
  readonly subject: ApprovalScopeTarget;
  readonly choices: Readonly<Record<string, ApprovalSetting>>;
};

export type ScopePreferenceSelectionResult =
  | {
      readonly status: "proposed";
      readonly selection: TrustScopeSelectionResult & {
        readonly status: "proposed";
      };
      readonly navigation: ScopePreferenceNavigation;
    }
  | Extract<TrustScopeSelectionResult, { readonly status: "invalid" }>;

export type ScopePreferenceFormSubmission = ApprovalScopeFormSubmission & {
  readonly navigation: ScopePreferenceNavigation;
};

function choiceKey(scope: ApprovalScope, subjectId: string): string {
  return JSON.stringify([scope, subjectId]);
}

function scopeForSelection(scope: string): ApprovalScope {
  if (scope === "skill" || scope === "provider" || scope === "source") {
    return scope;
  }
  throw new TypeError(`Unsupported trust approval scope: ${scope}`);
}

/** Read the trust selection and restore only the choice for that exact subject. */
export function readTrustScopeSelection(
  values: ActionValues,
  review: TrustScopeReviewTarget,
  choices: Readonly<Record<string, ApprovalSetting>> = {},
): ScopePreferenceSelectionResult {
  const selection = readSelection(values, review);
  if (selection.status !== "proposed") return selection;

  const { proposal } = selection;
  const scope = scopeForSelection(proposal.scope);
  const current = choices[choiceKey(scope, proposal.subjectId)] ?? null;
  const subject: ApprovalScopeTarget = Object.freeze({
    reviewId: proposal.reviewId,
    scope,
    subjectId: proposal.subjectId,
    subjectName: proposal.subjectName,
    current,
  });
  return {
    status: "proposed",
    selection,
    navigation: Object.freeze({
      review,
      subject,
      choices: Object.freeze({ ...choices }),
    }),
  };
}

/** Render the existing approval form for the currently selected trust subject. */
export function approvalScopeFormView(
  navigation: ScopePreferenceNavigation,
  state: ApprovalScopeFormState = {},
): PickerView {
  return renderApprovalScopeForm(navigation.subject, state);
}

/** Keep edits local to the selected subject and return a proposed preference only. */
export function submitApprovalScopeForm(
  values: ActionValues,
  navigation: ScopePreferenceNavigation,
): ScopePreferenceFormSubmission {
  const result = readApprovalScopeForm(values, navigation.subject);
  if (result.status !== "proposed") return { ...result, navigation };

  const subject = Object.freeze({
    ...navigation.subject,
    current: result.proposal.setting,
  });
  const choices = Object.freeze({
    ...navigation.choices,
    [choiceKey(subject.scope, subject.subjectId)]: result.proposal.setting,
  });
  return {
    ...result,
    navigation: Object.freeze({ ...navigation, subject, choices }),
    view: approvalScopeFormView(
      { ...navigation, subject, choices },
      { message: result.message },
    ),
  };
}
