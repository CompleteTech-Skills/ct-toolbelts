/** Connect a proposed trust-scope selection to the approval scope form (proposal-only). */

import type { ApprovalSetting } from "../../core/src/approval-decisions.ts";
import { trustWarning } from "../../core/src/trust-levels.ts";
import { approvalChoices } from "./approval-choices.ts";
import {
  APPROVAL_SCOPE_CANCEL_ACTION,
  APPROVAL_SCOPE_SUBMIT_ACTION,
  approvalScopeFormView,
  submitApprovalScopeForm,
  type ApprovalScopeFormState,
  type ApprovalScopeTarget,
  type ProposedApprovalPreference,
} from "./approval-scope-form.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";
import {
  TRUST_SCOPE_REVIEW_ACTION,
  readTrustScopeSelection,
  trustScopeReviewView,
  type ProposedTrustSelection,
  type TrustScopeReviewTarget,
} from "./trust-scope-review.ts";

export const TRUST_CHOICE_BACK_ACTION = "back-to-trust-scope";
export const TRUST_CHOICE_CANCEL_REVIEW_ACTION = "cancel-trust-review";

export type TrustChoiceHandoffState =
  | {
      readonly stage: "review";
      readonly target: TrustScopeReviewTarget;
    }
  | {
      readonly stage: "approval";
      readonly target: TrustScopeReviewTarget;
      readonly selection: ProposedTrustSelection;
      readonly approvalTarget: ApprovalScopeTarget;
    }
  | {
      readonly stage: "proposed";
      readonly target: TrustScopeReviewTarget;
      readonly selection: ProposedTrustSelection;
      readonly approvalTarget: ApprovalScopeTarget;
      readonly proposal: ProposedApprovalPreference;
    }
  | {
      readonly stage: "cancelled";
      readonly target: TrustScopeReviewTarget;
      readonly reason: "review-cancelled" | "choice-cancelled";
      readonly lastSelection: ProposedTrustSelection | null;
    };

export type TrustChoiceHandoffOptions = {
  /** Optional lookup for the existing setting of this exact (scope, subjectId) only. */
  readonly currentSetting?: (
    selection: ProposedTrustSelection,
  ) => ApprovalSetting | null;
};

export type TrustChoiceHandoffResult = {
  readonly status:
    | "review"
    | "awaiting-approval"
    | "proposed"
    | "cancelled"
    | "invalid"
    | "stale";
  readonly state: TrustChoiceHandoffState;
  readonly view: PickerView;
  readonly message: string | null;
  readonly proposal: ProposedApprovalPreference | null;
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

function singleValue(values: ActionValues, key: string): string | null {
  if (!Object.hasOwn(values, key)) return null;
  const entry = values[key];
  return Array.isArray(entry) &&
    entry.length === 1 &&
    typeof entry[0] === "string"
    ? entry[0]
    : null;
}

function assertSelectionMatchesTarget(
  selection: ProposedTrustSelection,
  target: TrustScopeReviewTarget,
): void {
  if (
    selection === null ||
    typeof selection !== "object" ||
    Array.isArray(selection)
  ) {
    throw new TypeError("Proposed trust selection must be an object");
  }
  if (selection.reviewId !== target.reviewId) {
    throw new TypeError(
      "Proposed trust selection reviewId does not match this review target",
    );
  }
  if (selection.scope === "skill") {
    if (
      selection.subjectId !== target.skillId ||
      selection.subjectName !== target.skillName
    ) {
      throw new TypeError(
        "Proposed skill selection does not match this review target",
      );
    }
    return;
  }
  if (selection.scope === "provider") {
    if (
      target.provider.status !== "verified" ||
      selection.subjectId !== target.provider.id ||
      selection.subjectName !== target.provider.name
    ) {
      throw new TypeError(
        "Proposed provider selection is unavailable or does not match this review target",
      );
    }
    return;
  }
  if (selection.scope === "source") {
    if (
      !target.sources.includes(selection.subjectId) ||
      selection.subjectName !== selection.subjectId
    ) {
      throw new TypeError(
        "Proposed source selection does not match a listing source in this review target",
      );
    }
    return;
  }
  throw new TypeError(
    `Unknown proposed trust scope: ${String(selection.scope)}`,
  );
}

/** Validate a trust-scope proposal against its review target and build a bound approval target. */
export function handoffTrustSelectionToApproval(
  selection: ProposedTrustSelection,
  target: TrustScopeReviewTarget,
  currentForExactSubject: ApprovalSetting | null = null,
): ApprovalScopeTarget {
  // Reuses trustScopeReviewView's target validation contract.
  trustScopeReviewView(target);
  assertSelectionMatchesTarget(selection, target);
  if (
    currentForExactSubject !== null &&
    (typeof currentForExactSubject !== "string" ||
      !validSettings.has(currentForExactSubject))
  ) {
    throw new TypeError(
      `Unknown current approval setting: ${String(currentForExactSubject)}`,
    );
  }
  if (selection.scope === "skill" && currentForExactSubject === "never-ask") {
    throw new TypeError("Never ask is not available for a skill");
  }
  return Object.freeze({
    reviewId: target.reviewId,
    scope: selection.scope,
    subjectId: selection.subjectId,
    subjectName: selection.subjectName,
    current: currentForExactSubject,
  });
}

/** Create the initial review state for one trust-choice handoff. */
export function createTrustChoiceHandoff(
  target: TrustScopeReviewTarget,
): TrustChoiceHandoffState {
  trustScopeReviewView(target);
  return Object.freeze({
    stage: "review",
    target,
  });
}

function messageNode(message: string | null, error = false): ViewNode[] {
  if (message === null || message.trim().length === 0) return [];
  return [
    el(
      "p",
      error ? { class: "error", role: "alert" } : { role: "status" },
      cleanText(message.trim()),
    ),
  ];
}

function reviewContextNode(target: TrustScopeReviewTarget): ViewNode {
  return el("p", {}, `Review ID: ${cleanText(target.reviewId)}`);
}

function cancelReviewForm(target: TrustScopeReviewTarget): ViewNode {
  return actionForm(
    TRUST_CHOICE_CANCEL_REVIEW_ACTION,
    { reviewId: target.reviewId },
    el("button", { type: "submit" }, "Cancel review"),
  );
}

function backToScopeForm(approvalTarget: ApprovalScopeTarget): ViewNode {
  return actionForm(
    TRUST_CHOICE_BACK_ACTION,
    {
      reviewId: approvalTarget.reviewId,
      scope: approvalTarget.scope,
      subjectId: approvalTarget.subjectId,
    },
    el("button", { type: "submit" }, "Back to trust scope"),
  );
}

function renderApprovalView(
  target: TrustScopeReviewTarget,
  approvalTarget: ApprovalScopeTarget,
  formState: ApprovalScopeFormState = {},
  baseView?: PickerView,
): PickerView {
  const rendered = baseView ?? approvalScopeFormView(approvalTarget, formState);
  const warning = trustWarning(
    approvalTarget.scope as "skill" | "provider" | "source",
    cleanText(approvalTarget.subjectName),
  );
  const extraContext: ViewNode[] = [
    reviewContextNode(target),
    ...(warning.text !== null
      ? [el("p", { class: "error" }, el("strong", {}, warning.text))]
      : []),
  ];
  return {
    title: rendered.title,
    body: [
      ...extraContext,
      ...rendered.body,
      backToScopeForm(approvalTarget),
      cancelReviewForm(target),
    ],
    announcement: rendered.announcement,
  };
}

/** Render the current handoff stage while keeping review identity visible and bound. */
export function renderTrustChoiceHandoffView(
  state: TrustChoiceHandoffState,
  options: { readonly message?: string | null; readonly error?: boolean } = {},
): PickerView {
  const message = options.message ?? null;
  const error = options.error ?? false;

  if (state.stage === "review") {
    const base = trustScopeReviewView(state.target);
    return {
      title: base.title,
      body: [
        reviewContextNode(state.target),
        ...messageNode(message, error),
        ...base.body,
        cancelReviewForm(state.target),
      ],
      announcement: message ?? base.announcement,
    };
  }

  if (state.stage === "approval") {
    return renderApprovalView(state.target, state.approvalTarget, {
      message,
      error,
    });
  }

  if (state.stage === "proposed") {
    const choice = approvalChoices(state.proposal.scope).find(
      (item) => item.setting === state.proposal.setting,
    );
    const label = choice?.label ?? state.proposal.setting;
    const explanation = choice?.sentence ?? "";
    const statusText =
      message ??
      `Proposed ${label} for ${cleanText(state.proposal.subjectName)}. No preferences were saved and no permissions were changed.`;
    return {
      title: "Proposed approval preference",
      body: [
        reviewContextNode(state.target),
        el("h2", {}, "Proposed approval preference"),
        ...messageNode(statusText, error),
        el(
          "p",
          {},
          `Subject: ${state.proposal.scope}: ${cleanText(state.proposal.subjectName)} (${cleanText(state.proposal.subjectId)})`,
        ),
        el("p", {}, `Choice: ${label}`),
        ...(explanation.length > 0 ? [el("p", {}, explanation)] : []),
        el(
          "p",
          {},
          "No preferences were saved and no permissions were changed.",
        ),
        backToScopeForm(state.approvalTarget),
        cancelReviewForm(state.target),
      ],
      announcement: statusText,
    };
  }

  const cancelledMessage =
    message ??
    (state.reason === "choice-cancelled" && state.lastSelection !== null
      ? `Cancelled approval choice for ${state.lastSelection.scope}: ${cleanText(state.lastSelection.subjectName)}. No preferences were saved.`
      : "Review cancelled. No preferences were saved.");
  const body: ViewNode[] = [
    reviewContextNode(state.target),
    el("h2", {}, "Review cancelled"),
    ...messageNode(cancelledMessage, error),
  ];
  if (state.lastSelection !== null) {
    body.push(
      el(
        "p",
        {},
        `Last subject reviewed: ${state.lastSelection.scope}: ${cleanText(state.lastSelection.subjectName)} (${cleanText(state.lastSelection.subjectId)})`,
      ),
    );
  }
  return {
    title: "Review cancelled",
    body,
    announcement: cancelledMessage,
  };
}

function matchesApprovalBinding(
  values: ActionValues,
  approvalTarget: ApprovalScopeTarget,
): boolean {
  return (
    singleValue(values, "reviewId") === approvalTarget.reviewId &&
    singleValue(values, "scope") === approvalTarget.scope &&
    singleValue(values, "subjectId") === approvalTarget.subjectId
  );
}

/** Process one form submission for the active handoff state without mutating state or writing preferences. */
export function submitTrustChoiceHandoff(
  state: TrustChoiceHandoffState,
  values: ActionValues,
  options: TrustChoiceHandoffOptions = {},
): TrustChoiceHandoffResult {
  if (values === null || typeof values !== "object" || Array.isArray(values)) {
    const message = "The submitted form could not be read. Try again.";
    return {
      status: "invalid",
      state,
      view: renderTrustChoiceHandoffView(state, { message, error: true }),
      message,
      proposal: null,
    };
  }

  const action = singleValue(values, "action");

  if (state.stage === "cancelled") {
    if (
      action === TRUST_SCOPE_REVIEW_ACTION ||
      action === APPROVAL_SCOPE_SUBMIT_ACTION ||
      action === APPROVAL_SCOPE_CANCEL_ACTION ||
      action === TRUST_CHOICE_BACK_ACTION ||
      action === TRUST_CHOICE_CANCEL_REVIEW_ACTION
    ) {
      const message =
        "This review has already been cancelled. Start a new review to continue.";
      return {
        status: "stale",
        state,
        view: renderTrustChoiceHandoffView(state, { message, error: true }),
        message,
        proposal: null,
      };
    }
    const message = "Choose a valid action.";
    return {
      status: "invalid",
      state,
      view: renderTrustChoiceHandoffView(state, { message, error: true }),
      message,
      proposal: null,
    };
  }

  if (action === TRUST_CHOICE_CANCEL_REVIEW_ACTION) {
    if (singleValue(values, "reviewId") !== state.target.reviewId) {
      const message = "This trust review is no longer current.";
      return {
        status: "stale",
        state,
        view: renderTrustChoiceHandoffView(state, { message, error: true }),
        message,
        proposal: null,
      };
    }
    const lastSelection =
      state.stage === "approval" || state.stage === "proposed"
        ? state.selection
        : null;
    const nextState: TrustChoiceHandoffState = Object.freeze({
      stage: "cancelled",
      target: state.target,
      reason: "review-cancelled",
      lastSelection,
    });
    const message = "Review cancelled. No preferences were saved.";
    return {
      status: "cancelled",
      state: nextState,
      view: renderTrustChoiceHandoffView(nextState, { message }),
      message,
      proposal: null,
    };
  }

  if (state.stage === "review") {
    if (action === TRUST_SCOPE_REVIEW_ACTION) {
      if (singleValue(values, "reviewId") !== state.target.reviewId) {
        const message = "This trust review is no longer current.";
        return {
          status: "stale",
          state,
          view: renderTrustChoiceHandoffView(state, { message, error: true }),
          message,
          proposal: null,
        };
      }
      const selectionResult = readTrustScopeSelection(values, state.target);
      if (selectionResult.status === "invalid") {
        return {
          status: "invalid",
          state,
          view: renderTrustChoiceHandoffView(state, {
            message: selectionResult.message,
            error: true,
          }),
          message: selectionResult.message,
          proposal: null,
        };
      }
      const current = options.currentSetting
        ? options.currentSetting(selectionResult.proposal)
        : null;
      const approvalTarget = handoffTrustSelectionToApproval(
        selectionResult.proposal,
        state.target,
        current,
      );
      const nextState: TrustChoiceHandoffState = Object.freeze({
        stage: "approval",
        target: state.target,
        selection: Object.freeze({ ...selectionResult.proposal }),
        approvalTarget,
      });
      return {
        status: "awaiting-approval",
        state: nextState,
        view: renderTrustChoiceHandoffView(nextState),
        message: null,
        proposal: null,
      };
    }
    if (
      action === APPROVAL_SCOPE_SUBMIT_ACTION ||
      action === APPROVAL_SCOPE_CANCEL_ACTION ||
      action === TRUST_CHOICE_BACK_ACTION
    ) {
      const message = "This form is out of date for the active trust review.";
      return {
        status: "stale",
        state,
        view: renderTrustChoiceHandoffView(state, { message, error: true }),
        message,
        proposal: null,
      };
    }
    const message = "Choose a valid trust review action.";
    return {
      status: "invalid",
      state,
      view: renderTrustChoiceHandoffView(state, { message, error: true }),
      message,
      proposal: null,
    };
  }

  if (action === TRUST_CHOICE_BACK_ACTION) {
    if (!matchesApprovalBinding(values, state.approvalTarget)) {
      const message =
        "This navigation action is out of date for the active subject.";
      return {
        status: "stale",
        state,
        view: renderTrustChoiceHandoffView(state, { message, error: true }),
        message,
        proposal: null,
      };
    }
    const nextState: TrustChoiceHandoffState = Object.freeze({
      stage: "review",
      target: state.target,
    });
    const message = "Returned to trust scope review. Choose a subject.";
    return {
      status: "review",
      state: nextState,
      view: renderTrustChoiceHandoffView(nextState, { message }),
      message,
      proposal: null,
    };
  }

  if (state.stage === "proposed") {
    if (
      action === APPROVAL_SCOPE_SUBMIT_ACTION ||
      action === APPROVAL_SCOPE_CANCEL_ACTION ||
      action === TRUST_SCOPE_REVIEW_ACTION
    ) {
      const message =
        "This proposal is already shown. Go back to trust scope to pick another subject or choice.";
      return {
        status: "stale",
        state,
        view: renderTrustChoiceHandoffView(state, { message, error: true }),
        message,
        proposal: null,
      };
    }
    const message = "Choose a valid action.";
    return {
      status: "invalid",
      state,
      view: renderTrustChoiceHandoffView(state, { message, error: true }),
      message,
      proposal: null,
    };
  }

  if (
    action === APPROVAL_SCOPE_SUBMIT_ACTION ||
    action === APPROVAL_SCOPE_CANCEL_ACTION
  ) {
    const submission = submitApprovalScopeForm(values, state.approvalTarget);
    if (submission.status === "cancelled") {
      const nextState: TrustChoiceHandoffState = Object.freeze({
        stage: "cancelled",
        target: state.target,
        reason: "choice-cancelled",
        lastSelection: state.selection,
      });
      return {
        status: "cancelled",
        state: nextState,
        view: renderTrustChoiceHandoffView(nextState, {
          message: submission.message,
        }),
        message: submission.message,
        proposal: null,
      };
    }
    if (submission.status === "proposed") {
      const nextState: TrustChoiceHandoffState = Object.freeze({
        stage: "proposed",
        target: state.target,
        selection: state.selection,
        approvalTarget: state.approvalTarget,
        proposal: submission.proposal,
      });
      return {
        status: "proposed",
        state: nextState,
        view: renderTrustChoiceHandoffView(nextState, {
          message: submission.message,
        }),
        message: submission.message,
        proposal: submission.proposal,
      };
    }
    return {
      status: submission.status,
      state,
      view: renderApprovalView(
        state.target,
        state.approvalTarget,
        { message: submission.message, error: true },
        submission.view,
      ),
      message: submission.message,
      proposal: null,
    };
  }

  if (action === TRUST_SCOPE_REVIEW_ACTION) {
    const message =
      "Go back to trust scope before changing the reviewed subject.";
    return {
      status: "stale",
      state,
      view: renderTrustChoiceHandoffView(state, { message, error: true }),
      message,
      proposal: null,
    };
  }

  const message = "Choose a valid approval handoff action.";
  return {
    status: "invalid",
    state,
    view: renderTrustChoiceHandoffView(state, { message, error: true }),
    message,
    proposal: null,
  };
}
