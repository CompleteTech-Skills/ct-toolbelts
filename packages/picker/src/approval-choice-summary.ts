/** Read-only return summary for a draft approval choice. */

import type {
  ApprovalOperation,
  ApprovalScope,
  ApprovalSetting,
} from "../../core/src/approval-decisions.ts";
import { approvalChoices } from "./approval-choices.ts";
import {
  actionForm,
  el,
  type ViewElement,
  type ViewNode,
} from "./picker-view.ts";

export type ApprovalChoiceSummaryTarget = {
  readonly reviewId: string;
  readonly scope: ApprovalScope;
  readonly subjectId: string;
  readonly subjectName: string;
};

export type ApprovalChoiceDraft = {
  readonly reviewId: string;
  readonly scope: ApprovalScope;
  readonly subjectId: string;
  readonly setting: ApprovalSetting;
  readonly operation: Extract<ApprovalOperation, "download" | "load">;
};

const scopes = new Set<string>([
  "skill",
  "belt",
  "provider",
  "source",
  "organization",
]);
const settings = new Set<string>([
  "one-time",
  "one-time-plus-updates",
  "never-ask",
]);
const operations = new Set<string>(["download", "load"]);
const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

export const APPROVAL_CHOICE_SUMMARY_RETURN_ACTION =
  "return-to-approval-choice";

function assertTarget(target: ApprovalChoiceSummaryTarget): void {
  if (target === null || typeof target !== "object" || Array.isArray(target)) {
    throw new TypeError("Approval summary target must be an object");
  }
  if (typeof target.scope !== "string" || !scopes.has(target.scope)) {
    throw new TypeError(`Unknown approval scope: ${String(target.scope)}`);
  }
  for (const [field, value] of [
    ["reviewId", target.reviewId],
    ["subjectId", target.subjectId],
    ["subjectName", target.subjectName],
  ] as const) {
    if (typeof value !== "string" || value.trim().length === 0) {
      throw new TypeError(
        `Approval summary ${field} must be a non-empty string`,
      );
    }
  }
}

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

/** Build a pure, read-only summary; a stale or unavailable draft requires a fresh choice. */
export function approvalChoiceSummarySection(
  activeTarget: ApprovalChoiceSummaryTarget,
  draft: ApprovalChoiceDraft | null,
): ViewElement {
  assertTarget(activeTarget);

  let offeredChoice: ReturnType<typeof approvalChoices>[number] | undefined;
  let operation: string | undefined;
  if (draft !== null) {
    if (
      draft === undefined ||
      typeof draft !== "object" ||
      Array.isArray(draft)
    ) {
      throw new TypeError("Approval choice draft must be an object or null");
    }
    if (typeof draft.setting !== "string" || !settings.has(draft.setting)) {
      throw new TypeError(`Unknown approval setting: ${String(draft.setting)}`);
    }
    if (
      typeof draft.operation !== "string" ||
      !operations.has(draft.operation)
    ) {
      throw new TypeError(
        `Unknown approval operation: ${String(draft.operation)}`,
      );
    }
    const sameTarget =
      draft.reviewId === activeTarget.reviewId &&
      draft.scope === activeTarget.scope &&
      draft.subjectId === activeTarget.subjectId;
    operation = draft.operation;
    if (sameTarget) {
      offeredChoice = approvalChoices(activeTarget.scope).find(
        (choice) => choice.setting === draft.setting,
      );
    }
  }

  const headingId = "approval-choice-return-summary";
  const targetDescription = `${activeTarget.scope}: ${cleanText(activeTarget.subjectName)} (target ID: ${cleanText(activeTarget.subjectId)})`;
  const children: ViewNode[] = [
    el("h2", { id: headingId }, "Approval choice summary"),
    el("p", {}, `Target: ${targetDescription}.`),
  ];

  if (offeredChoice !== undefined && operation !== undefined) {
    children.push(
      el("p", {}, `Operation: ${operation}.`),
      el("p", {}, `Setting: ${offeredChoice.label}. ${offeredChoice.sentence}`),
      el(
        "p",
        {},
        "This is a draft summary only; no preference is saved and no permission is changed.",
      ),
    );
  } else {
    children.push(
      el(
        "p",
        { role: "status" },
        "This draft is missing, belongs to a different target, or is no longer available. A fresh approval choice is needed.",
      ),
    );
  }

  children.push(
    actionForm(
      APPROVAL_CHOICE_SUMMARY_RETURN_ACTION,
      {
        reviewId: activeTarget.reviewId,
        scope: activeTarget.scope,
        subjectId: activeTarget.subjectId,
      },
      el(
        "button",
        { type: "submit" },
        "Back to approval choice to review or correct it",
      ),
    ),
  );
  return el("section", { "aria-labelledby": headingId }, ...children);
}
