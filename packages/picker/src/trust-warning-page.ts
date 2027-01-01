/** Read-only walkthrough connecting publisher evidence, trust scope, and choice handoff. */

import {
  createTrustChoiceHandoff,
  renderTrustChoiceHandoffView,
  submitTrustChoiceHandoff,
  type TrustChoiceHandoffState,
  type TrustChoiceHandoffResult,
} from "./trust-choice-handoff.ts";
import {
  trustScopeReviewView,
  TRUST_SCOPE_REVIEW_ACTION,
  type TrustScopeReviewTarget,
} from "./trust-scope-review.ts";
import type { ActionValues, PickerView } from "./picker-view.ts";
import {
  createTrustWarningInspection,
  renderTrustWarningInspection,
  TRUST_INSPECTION_CANCEL_ACTION,
  TRUST_INSPECTION_CONTINUE_ACTION,
  type TrustWarningInspectionState,
} from "./trust-warning-inspection.ts";
import type { TrustCoverageListing } from "./trust-coverage-preview.ts";
import { readTrustScopeSelection } from "./trust-scope-review.ts";

export { TRUST_SCOPE_REVIEW_ACTION };

export type TrustWarningPageState = {
  readonly target: TrustScopeReviewTarget;
  readonly handoff: TrustChoiceHandoffState;
  readonly inspection?: TrustWarningInspectionState;
};

export type TrustWarningPageResult = Omit<
  TrustChoiceHandoffResult,
  "state" | "status"
> & {
  readonly status:
    TrustChoiceHandoffResult["status"] | "refreshed" | "inspection";
  readonly state: TrustWarningPageState;
};

/** Start the walkthrough for one publisher-derived trust target. */
export function trustWarningPage(
  target: TrustScopeReviewTarget,
): TrustWarningPageState {
  return Object.freeze({ target, handoff: createTrustChoiceHandoff(target) });
}

/** Render the current read-only trust review or approval-choice handoff. */
export function renderTrustWarningPage(
  state: TrustWarningPageState,
): PickerView {
  if (state.inspection !== undefined) {
    return renderTrustWarningInspection(state.inspection);
  }
  if (state.handoff.stage === "review") {
    return renderTrustChoiceHandoffView(state.handoff);
  }
  return renderTrustChoiceHandoffView(state.handoff);
}

function sameTarget(
  left: TrustScopeReviewTarget,
  right: TrustScopeReviewTarget,
): boolean {
  return (
    left.reviewId === right.reviewId &&
    left.skillId === right.skillId &&
    left.skillName === right.skillName &&
    left.repo === right.repo &&
    left.path === right.path &&
    left.provider.status === right.provider.status &&
    (left.provider.status !== "verified" ||
      (right.provider.status === "verified" &&
        left.provider.id === right.provider.id &&
        left.provider.name === right.provider.name)) &&
    left.sources.length === right.sources.length &&
    left.sources.every((source, index) => source === right.sources[index])
  );
}

/** Revalidate against refreshed evidence before accepting a draft; stale drafts are discarded. */
export function submitTrustWarningPage(
  state: TrustWarningPageState,
  values: ActionValues,
  refreshedTarget: TrustScopeReviewTarget = state.target,
  listings?: readonly TrustCoverageListing[],
): TrustWarningPageResult {
  if (!sameTarget(state.target, refreshedTarget)) {
    const next = trustWarningPage(refreshedTarget);
    const base = trustScopeReviewView(refreshedTarget);
    const message =
      "The listing or publisher evidence changed. Options were refreshed; choose again.";
    const view: PickerView = {
      title: base.title,
      body: [
        { tag: "p", attrs: { role: "status" }, children: [message] },
        ...base.body,
      ],
      announcement: message,
    };
    return {
      status: "refreshed",
      state: next,
      view,
      message,
      proposal: null,
    };
  }

  if (state.inspection !== undefined) {
    const action =
      Array.isArray(values?.action) && values.action.length === 1
        ? values.action[0]
        : undefined;
    const reviewId =
      Array.isArray(values?.reviewId) && values.reviewId.length === 1
        ? values.reviewId[0]
        : undefined;
    if (
      reviewId !== state.target.reviewId ||
      (action !== TRUST_INSPECTION_CANCEL_ACTION &&
        action !== TRUST_INSPECTION_CONTINUE_ACTION)
    ) {
      return {
        status: "invalid",
        state,
        view: renderTrustWarningInspection(state.inspection),
        message: "This trust inspection is no longer current.",
        proposal: null,
      };
    }
    if (action === TRUST_INSPECTION_CANCEL_ACTION) {
      const next = Object.freeze({
        target: state.target,
        handoff: createTrustChoiceHandoff(state.target),
      });
      const view = renderTrustChoiceHandoffView(next.handoff);
      return {
        status: "review",
        state: next,
        view,
        message: null,
        proposal: null,
      };
    }
    if (action === TRUST_INSPECTION_CONTINUE_ACTION) {
      const selection = state.inspection.proposal;
      const result = submitTrustChoiceHandoff(state.handoff, {
        action: [TRUST_SCOPE_REVIEW_ACTION],
        reviewId: [selection.reviewId],
        scope: [selection.scope],
        ...(selection.scope === "source"
          ? { source: [selection.subjectId] }
          : {}),
      });
      return {
        ...result,
        state: Object.freeze({ target: state.target, handoff: result.state }),
      };
    }
  }

  const action =
    Array.isArray(values?.action) && values.action.length === 1
      ? values.action[0]
      : undefined;
  if (
    listings !== undefined &&
    state.handoff.stage === "review" &&
    action === TRUST_SCOPE_REVIEW_ACTION
  ) {
    const selected = readTrustScopeSelection(values, state.target);
    if (selected.status === "proposed") {
      const inspection = createTrustWarningInspection(
        selected.proposal,
        listings,
      );
      const next = Object.freeze({ ...state, inspection });
      return {
        status: "inspection",
        state: next,
        view: renderTrustWarningInspection(inspection),
        message: null,
        proposal: null,
      };
    }
  }
  const result = submitTrustChoiceHandoff(state.handoff, values);
  return {
    ...result,
    state: Object.freeze({ target: state.target, handoff: result.state }),
  };
}
