/** Read-only explanation of a proposed approval preference. */

import type { ApprovalScope } from "../../core/src/approval-decisions.ts";
import { approvalChoices } from "./approval-choices.ts";
import type { ApprovalScopeFormSubmission } from "./approval-scope-form.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";

// Match the approval form's display filter while keeping the original binding.
const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function choiceSentence(scope: ApprovalScope, setting: string): string {
  const choice = approvalChoices(scope).find(
    (item) => item.setting === setting,
  );
  if (!choice)
    throw new TypeError(`Unknown proposed approval setting: ${setting}`);
  return choice.sentence;
}

function newAdditionSentence(scope: ApprovalScope, setting: string): string {
  if (scope === "skill") {
    return "A single skill has no new additions under this choice.";
  }
  if (setting === "one-time") {
    return "Tool Belts asks before a new item is added to this scope.";
  }
  if (setting === "one-time-plus-updates") {
    return "Tool Belts asks before anything new is added to this scope.";
  }
  return "Tool Belts downloads and loads new items from this scope without asking.";
}

/** Return a comparison only for a valid proposal; other form results have no proposal to show. */
export function approvalProposalComparison(
  submission: ApprovalScopeFormSubmission,
): PickerView | null {
  if (submission.status !== "proposed") return null;

  const { proposal } = submission;
  const proposedChoice = approvalChoices(proposal.scope).find(
    (choice) => choice.setting === proposal.setting,
  );
  if (!proposedChoice) {
    throw new TypeError(
      `Unknown proposed approval setting: ${proposal.setting}`,
    );
  }

  // A skill can have a saved "Never ask" even though it cannot offer it again.
  const previousLabel =
    proposal.previous === null
      ? null
      : (approvalChoices(proposal.scope).find(
          (choice) => choice.setting === proposal.previous,
        )?.label ??
        approvalChoices("belt").find(
          (choice) => choice.setting === proposal.previous,
        )?.label);
  if (proposal.previous !== null && previousLabel === undefined) {
    throw new TypeError(
      `Unknown previous approval setting: ${proposal.previous}`,
    );
  }

  let changeDescription: string;
  if (proposal.previous === null) {
    changeDescription = "This proposal sets the first choice for this subject.";
  } else if (proposal.previous === proposal.setting) {
    changeDescription = "This proposal keeps your current choice.";
  } else {
    changeDescription = "This proposal changes your current choice.";
  }

  const body: ViewNode[] = [
    el(
      "h2",
      {},
      `Proposed approval for ${proposal.scope}: ${cleanText(proposal.subjectName)}`,
    ),
    el("p", {}, `Subject ID: ${cleanText(proposal.subjectId)}`),
    el(
      "p",
      {},
      `Previous choice: ${previousLabel ?? "No previous choice (not set)"}.`,
    ),
    el("p", {}, `Proposed choice: ${proposedChoice.label}.`),
    el("p", {}, changeDescription),
    el("h3", {}, "What happens next"),
    el(
      "p",
      {},
      `Next version: ${choiceSentence(proposal.scope, proposal.setting)}`,
    ),
    el(
      "p",
      {},
      `New addition: ${newAdditionSentence(proposal.scope, proposal.setting)}`,
    ),
    el("p", {}, "This is a proposal only. No permissions were changed."),
  ];

  return {
    title: "Approval preference proposal",
    body,
    announcement: submission.message,
  };
}
