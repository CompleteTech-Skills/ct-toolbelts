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

export { TRUST_SCOPE_REVIEW_ACTION };

export type TrustWarningPageState = {
  readonly target: TrustScopeReviewTarget;
  readonly handoff: TrustChoiceHandoffState;
};

export type TrustWarningPageResult = Omit<
  TrustChoiceHandoffResult,
  "state" | "status"
> & {
  readonly status: TrustChoiceHandoffResult["status"] | "refreshed";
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

  const result = submitTrustChoiceHandoff(state.handoff, values);
  return {
    ...result,
    state: Object.freeze({ target: state.target, handoff: result.state }),
  };
}
