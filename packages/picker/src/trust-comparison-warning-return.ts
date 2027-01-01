/** Read-only controller joining an exact trust warning to scope comparison and back. */

import { trustWarning } from "../../core/src/trust-levels.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";
import {
  compareTrustScopesSideBySide,
  trustScopeSideBySideView,
  type TrustScopeSideBySideProposals,
} from "./trust-scope-side-by-side.ts";
import type { ProposedTrustSelection } from "./trust-scope-review.ts";
import type { TrustCoverageListing } from "./trust-coverage-preview.ts";

export type TrustComparisonWarningState = {
  readonly stage: "warning" | "comparison";
  readonly proposals: TrustScopeSideBySideProposals;
  readonly listings: readonly TrustCoverageListing[];
  readonly proposed: ProposedTrustSelection;
};

export const TRUST_COMPARISON_INSPECT_ACTION = "inspect-trust-comparison";
export const TRUST_COMPARISON_BACK_ACTION = "return-to-trust-warning";

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function proposalFor(
  proposals: TrustScopeSideBySideProposals,
  proposal: ProposedTrustSelection,
): ProposedTrustSelection {
  const candidate = proposals[proposal.scope];
  if (
    candidate.reviewId !== proposal.reviewId ||
    candidate.subjectId !== proposal.subjectId ||
    candidate.subjectName !== proposal.subjectName
  ) {
    throw new TypeError(
      "Trust warning proposal must match its comparison scope",
    );
  }
  return candidate;
}

export function trustComparisonWarningReturn(
  proposals: TrustScopeSideBySideProposals,
  listings: readonly TrustCoverageListing[],
  proposed: ProposedTrustSelection,
): TrustComparisonWarningState {
  const exactProposal = proposalFor(proposals, proposed);
  compareTrustScopesSideBySide(proposals, listings);
  return Object.freeze({
    stage: "warning",
    proposals,
    listings: Object.freeze([...listings]),
    proposed: exactProposal,
  });
}

function warningView(state: TrustComparisonWarningState): PickerView {
  const warning = trustWarning(
    state.proposed.scope,
    cleanText(state.proposed.subjectName),
  );
  const warningNode: ViewNode =
    warning.level === "none"
      ? el("p", {}, "Skill trust has no extra scope warning.")
      : el("p", { class: "error" }, el("strong", {}, warning.text!));
  return {
    title: "Review trust warning",
    body: [
      el("h2", {}, "Review proposed trust scope"),
      el(
        "p",
        {},
        `${state.proposed.scope} trust: ${cleanText(state.proposed.subjectName)} (${cleanText(state.proposed.subjectId)})`,
      ),
      warningNode,
      el(
        "p",
        {},
        "Inspecting the comparison is read-only. No trust has been saved, no approval submitted, and no provider contacted.",
      ),
      el(
        "form",
        {},
        el("input", {
          type: "hidden",
          name: "action",
          value: TRUST_COMPARISON_INSPECT_ACTION,
        }),
        el("button", { type: "submit" }, "Compare trust scopes"),
      ),
    ],
    announcement: warning.text ?? "Skill trust has no extra scope warning.",
  };
}

/** Render the selected scope warning or the existing side-by-side comparison. */
export function renderTrustComparisonWarningReturn(
  state: TrustComparisonWarningState,
): PickerView {
  if (state.stage === "warning") return warningView(state);
  const comparison = trustScopeSideBySideView(state.proposals, state.listings);
  return {
    ...comparison,
    title: "Trust scope comparison and return",
    body: [
      el("h2", {}, "Compare trust scopes side by side"),
      el(
        "p",
        {},
        `Current proposed scope: ${state.proposed.scope} trust for ${cleanText(state.proposed.subjectName)} (${cleanText(state.proposed.subjectId)}).`,
      ),
      ...comparison.body.slice(1),
      el(
        "form",
        {},
        el("input", {
          type: "hidden",
          name: "action",
          value: TRUST_COMPARISON_BACK_ACTION,
        }),
        el("button", { type: "submit" }, "Return to this proposed scope"),
      ),
    ],
    announcement: `${comparison.announcement ?? ""} Current proposed scope: ${state.proposed.scope} trust for ${cleanText(state.proposed.subjectName)}.`,
  };
}

export function inspectTrustComparison(
  state: TrustComparisonWarningState,
): TrustComparisonWarningState {
  return Object.freeze({ ...state, stage: "comparison" });
}

export function returnToTrustWarning(
  state: TrustComparisonWarningState,
): TrustComparisonWarningState {
  return Object.freeze({ ...state, stage: "warning" });
}

/** Replace evidence and rebuild the warning state, dropping any open comparison. */
export function replaceTrustComparisonEvidence(
  state: TrustComparisonWarningState,
  proposals: TrustScopeSideBySideProposals,
  listings: readonly TrustCoverageListing[],
): TrustComparisonWarningState {
  const currentProposal = proposals[state.proposed.scope];
  return trustComparisonWarningReturn(proposals, listings, currentProposal);
}
