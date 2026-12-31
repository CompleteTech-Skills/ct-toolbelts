/** Read-only recap of proposed approval choices for a review. */

import type {
  ApprovalScope,
  ApprovalSetting,
} from "../../core/src/approval-decisions.ts";
import { approvalChoices } from "./approval-choices.ts";
import { el, type ViewElement } from "./picker-view.ts";

export type ApprovalChoiceRecapEntry = {
  readonly scope: ApprovalScope;
  /** A caller supplied scope label, so same-named subjects stay distinguishable. */
  readonly scopeLabel: string;
  readonly subjectName: string;
  /** `null` means the person has not answered; unknown strings are stale values. */
  readonly setting: ApprovalSetting | string | null;
};

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;

function cleanText(value: string): string {
  return value.replace(unsafeTextPattern, "");
}

function assertText(value: unknown, field: string): asserts value is string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new TypeError(`Approval recap ${field} must be a non-empty string`);
  }
}

function recapEntry(entry: ApprovalChoiceRecapEntry): ViewElement {
  if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
    throw new TypeError("Approval recap entry must be an object");
  }
  assertText(entry.scopeLabel, "scopeLabel");
  assertText(entry.subjectName, "subjectName");

  const choices = approvalChoices(entry.scope);
  const choice =
    entry.setting === null
      ? undefined
      : choices.find((candidate) => candidate.setting === entry.setting);

  let detail: string;
  if (entry.setting === null) {
    detail = "No choice yet. This entry is unanswered.";
  } else if (choice === undefined) {
    detail =
      entry.scope === "skill" && entry.setting === "never-ask"
        ? "Never ask is unavailable for an individual skill. Review this entry before continuing."
        : `Unavailable choice: ${String(entry.setting)}. Review this entry before continuing.`;
  } else {
    detail = `${choice.label}. ${choice.sentence}`;
  }

  return el(
    "li",
    {},
    el(
      "strong",
      {},
      `${cleanText(entry.scopeLabel.trim())}: ${cleanText(entry.subjectName.trim())}`,
    ),
    el("p", {}, cleanText(detail)),
  );
}

/** Render a plain-language recap without controls or any selection behavior. */
export function approvalChoiceRecapSection(
  entries: readonly ApprovalChoiceRecapEntry[],
): ViewElement {
  if (!Array.isArray(entries)) {
    throw new TypeError("Approval recap entries must be an array");
  }
  return el(
    "section",
    { "aria-labelledby": "approval-choice-recap-heading" },
    el(
      "h2",
      { id: "approval-choice-recap-heading" },
      "Review proposed choices",
    ),
    el("ul", {}, ...entries.map((entry) => recapEntry(entry))),
  );
}
