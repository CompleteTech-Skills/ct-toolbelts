/** Read-only coverage step between a trust proposal and its existing choice form. */

import {
  trustCoveragePreviewView,
  type TrustCoverageListing,
} from "./trust-coverage-preview.ts";
import type { ProposedTrustSelection } from "./trust-scope-review.ts";
import { actionForm, el, type PickerView } from "./picker-view.ts";

export const TRUST_INSPECTION_CONTINUE_ACTION = "continue-trust-inspection";
export const TRUST_INSPECTION_CANCEL_ACTION = "cancel-trust-inspection";

export type TrustWarningInspectionState = {
  readonly proposal: ProposedTrustSelection;
  readonly listings: readonly TrustCoverageListing[];
};

export function createTrustWarningInspection(
  proposal: ProposedTrustSelection,
  listings: readonly TrustCoverageListing[],
): TrustWarningInspectionState {
  return Object.freeze({
    proposal: Object.freeze({ ...proposal }),
    listings: Object.freeze([...listings]),
  });
}

export function renderTrustWarningInspection(
  state: TrustWarningInspectionState,
): PickerView {
  const preview = trustCoveragePreviewView(state.proposal, state.listings);
  const handoff = (action: string, label: string) =>
    actionForm(
      action,
      { reviewId: state.proposal.reviewId },
      el("button", { type: "submit" }, label),
    );
  return {
    ...preview,
    body: [
      ...preview.body,
      el(
        "p",
        {},
        "Inspect the listings covered by this proposed scope before continuing to approval choices.",
      ),
      handoff(TRUST_INSPECTION_CONTINUE_ACTION, "Continue to approval choices"),
      handoff(
        TRUST_INSPECTION_CANCEL_ACTION,
        "Cancel and return to trust review",
      ),
    ],
  };
}
