/** Pure offline view composing approval scope form, choice examples, and scope-switch explanations. */

import type {
  ApprovalScope,
  ApprovalSetting,
} from "../../core/src/approval-decisions.ts";
import {
  approvalChoiceExamplesView,
  buildApprovalChoiceExamples,
  type ApprovalChoiceExampleTarget,
} from "./approval-choice-examples.ts";
import { approvalChoices } from "./approval-choices.ts";
import {
  approvalScopeFormView,
  submitApprovalScopeForm,
  type ApprovalScopeFormSubmission,
  type ApprovalScopeTarget,
} from "./approval-scope-form.ts";
import {
  el,
  type ActionValues,
  type PickerView,
  type ViewElement,
  type ViewNode,
} from "./picker-view.ts";

export type ApprovalDraftChoice = {
  readonly reviewId: string;
  readonly scope: ApprovalScope;
  readonly subjectId: string;
  readonly subjectName: string;
  readonly setting: ApprovalSetting;
};

export type ApprovalChoiceExampleOverrides = Partial<
  Pick<
    ApprovalChoiceExampleTarget,
    | "approvedVersion"
    | "nextVersion"
    | "itemId"
    | "siblingItemId"
    | "siblingItemName"
  >
>;

export type ApprovalScopeSwitchOptions = {
  readonly draft?: ApprovalDraftChoice | null;
  readonly returningAfterCancel?: boolean;
  readonly examples?: ApprovalChoiceExampleOverrides;
  readonly message?: string | null;
  readonly error?: boolean;
};

export type ApprovalScopeSwitchResult = {
  readonly previousTarget: ApprovalScopeTarget;
  readonly nextTarget: ApprovalScopeTarget;
  readonly sameSubject: boolean;
  readonly sameDisplayNameDifferentSubject: boolean;
  readonly disappearedSettings: readonly ApprovalSetting[];
  readonly addedSettings: readonly ApprovalSetting[];
  readonly availableSettings: readonly ApprovalSetting[];
  readonly draftCleared: boolean;
  readonly activeDraft: ApprovalDraftChoice | null;
  readonly reason: string;
  readonly announcement: string;
  readonly downloadNote: string;
  readonly neverAskPreselected: false;
  readonly savesSettings: false;
  readonly submitsApprovals: false;
};

export type ApprovalScopeSwitchViewResult = {
  readonly transition: ApprovalScopeSwitchResult;
  readonly view: PickerView;
};

export type ApprovalScopeSwitchSubmitResult = {
  readonly submission: ApprovalScopeFormSubmission;
  readonly transition: ApprovalScopeSwitchResult;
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

function normalizeName(value: string): string {
  return cleanText(value).trim().replace(/\s+/g, " ").toLowerCase();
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

function assertDraft(draft: ApprovalDraftChoice): void {
  if (draft === null || typeof draft !== "object" || Array.isArray(draft)) {
    throw new TypeError("Approval draft must be an object");
  }
  approvalChoices(draft.scope);
  assertNonBlank(draft.reviewId, "draft.reviewId");
  assertNonBlank(draft.subjectId, "draft.subjectId");
  assertNonBlank(draft.subjectName, "draft.subjectName");
  if (typeof draft.setting !== "string" || !validSettings.has(draft.setting)) {
    throw new TypeError(
      `Unknown draft approval setting: ${String(draft.setting)}`,
    );
  }
}

function isSameSubject(
  a: Pick<ApprovalScopeTarget, "reviewId" | "scope" | "subjectId">,
  b: Pick<ApprovalScopeTarget, "reviewId" | "scope" | "subjectId">,
): boolean {
  return (
    a.reviewId === b.reviewId &&
    a.scope === b.scope &&
    a.subjectId === b.subjectId
  );
}

function labelForSetting(
  scope: ApprovalScope,
  setting: ApprovalSetting,
): string {
  return (
    approvalChoices(scope).find((choice) => choice.setting === setting)
      ?.label ??
    approvalChoices("belt").find((choice) => choice.setting === setting)
      ?.label ??
    setting
  );
}

function formatTargetSummary(target: ApprovalScopeTarget): string {
  return `${target.scope}: ${cleanText(target.subjectName)} (${cleanText(target.subjectId)})`;
}

/** Describe what changed when moving between two approval targets in the picker. */
export function describeApprovalScopeSwitch(
  previousTarget: ApprovalScopeTarget,
  nextTarget: ApprovalScopeTarget,
  options: ApprovalScopeSwitchOptions = {},
): ApprovalScopeSwitchResult {
  assertTarget(previousTarget);
  assertTarget(nextTarget);

  const returningAfterCancel = options.returningAfterCancel === true;
  const draft = options.draft ?? null;
  if (draft !== null) {
    assertDraft(draft);
  }

  const prevChoices = approvalChoices(previousTarget.scope);
  const nextChoices = approvalChoices(nextTarget.scope);
  const prevSettings = prevChoices.map((choice) => choice.setting);
  const nextSettings = nextChoices.map((choice) => choice.setting);

  const disappearedSettings = prevSettings.filter(
    (setting) => !nextSettings.includes(setting),
  );
  const addedSettings = nextSettings.filter(
    (setting) => !prevSettings.includes(setting),
  );

  const sameSubject = isSameSubject(previousTarget, nextTarget);
  const sameDisplayNameDifferentSubject =
    !sameSubject &&
    (previousTarget.scope === nextTarget.scope ||
      previousTarget.subjectId !== nextTarget.subjectId) &&
    normalizeName(previousTarget.subjectName) ===
      normalizeName(nextTarget.subjectName);

  let draftCleared = false;
  let activeDraft: ApprovalDraftChoice | null = null;
  if (draft !== null) {
    const matchesNext =
      isSameSubject(draft, nextTarget) && nextSettings.includes(draft.setting);
    if (matchesNext && !returningAfterCancel) {
      activeDraft = Object.freeze({ ...draft });
    } else {
      draftCleared = true;
    }
  }

  const prevId = cleanText(previousTarget.subjectId);
  const nextId = cleanText(nextTarget.subjectId);
  const nextName = cleanText(nextTarget.subjectName);

  const reasonParts: string[] = [];
  if (disappearedSettings.includes("never-ask")) {
    reasonParts.push(
      "Never ask disappeared because an individual skill cannot gain new items, so only One time and One time plus updates apply.",
    );
  } else if (addedSettings.includes("never-ask")) {
    reasonParts.push(
      `Never ask became available because a ${nextTarget.scope} can gain new items. Never ask also downloads and loads new items from this ${nextTarget.scope} without asking again.`,
    );
  } else if (sameDisplayNameDifferentSubject) {
    reasonParts.push(
      prevId === nextId
        ? `You are viewing the same ${nextTarget.scope} ID in another review. Its choices are kept separately for each review.`
        : `You switched to a different ${nextTarget.scope} with the same display name. Target ID changed from ${prevId} to ${nextId}.`,
    );
  } else if (previousTarget.scope !== nextTarget.scope) {
    const labels = nextChoices.map((choice) => choice.label).join(", ");
    reasonParts.push(
      `The same choices remain available (${labels}), now applying to this ${nextTarget.scope} instead of the previous ${previousTarget.scope}.`,
    );
  } else if (!sameSubject) {
    reasonParts.push(
      `You switched to a different ${nextTarget.scope} (${nextName}, ID ${nextId}). The same choices apply to the new target.`,
    );
  } else {
    reasonParts.push(
      `The same choices remain available for this ${nextTarget.scope}.`,
    );
  }

  if (returningAfterCancel) {
    reasonParts.push(
      "Returned after cancellation. Review the active target before choosing again.",
    );
  }
  if (draftCleared) {
    reasonParts.push(
      returningAfterCancel && sameSubject
        ? "Your cancelled draft was cleared."
        : "Your draft from the previous subject was cleared.",
    );
  }

  const examples = buildApprovalChoiceExamples({
    scope: nextTarget.scope,
    subjectId: nextTarget.subjectId,
    subjectName: nextTarget.subjectName,
    ...options.examples,
  });

  const announcementParts: string[] = [
    `Now showing ${formatTargetSummary(nextTarget)}.`,
  ];
  if (sameDisplayNameDifferentSubject) {
    announcementParts.push(
      prevId === nextId
        ? "Same target ID in another review; choices are kept separately."
        : "Different target with the same display name.",
    );
  }
  if (disappearedSettings.includes("never-ask")) {
    announcementParts.push("Never ask is no longer available.");
  } else if (addedSettings.includes("never-ask")) {
    announcementParts.push(
      "Never ask is now available and includes downloading new items.",
    );
  }
  if (returningAfterCancel) {
    announcementParts.push("Returned after cancellation.");
  }
  if (draftCleared) {
    announcementParts.push("Previous draft cleared.");
  }
  announcementParts.push("Never ask is not selected.");

  return Object.freeze({
    previousTarget: Object.freeze({ ...previousTarget }),
    nextTarget: Object.freeze({ ...nextTarget }),
    sameSubject,
    sameDisplayNameDifferentSubject,
    disappearedSettings: Object.freeze(disappearedSettings),
    addedSettings: Object.freeze(addedSettings),
    availableSettings: Object.freeze(nextSettings),
    draftCleared,
    activeDraft,
    reason: reasonParts.join(" "),
    announcement: announcementParts.join(" "),
    downloadNote: examples.downloadNote,
    neverAskPreselected: false as const,
    savesSettings: false as const,
    submitsApprovals: false as const,
  });
}

function buildSwitchExplanationSection(
  transition: ApprovalScopeSwitchResult,
): ViewElement {
  const nodes: ViewNode[] = [
    el("h3", {}, "What changed when switching targets"),
    el("p", {}, `From: ${formatTargetSummary(transition.previousTarget)}`),
    el("p", {}, `Now showing: ${formatTargetSummary(transition.nextTarget)}`),
    el("p", {}, transition.reason),
  ];

  if (transition.disappearedSettings.length > 0) {
    const labels = transition.disappearedSettings
      .map((setting) =>
        labelForSetting(transition.previousTarget.scope, setting),
      )
      .join(", ");
    nodes.push(el("p", {}, `No longer available: ${labels}.`));
  }

  if (transition.addedSettings.length > 0) {
    const labels = transition.addedSettings
      .map((setting) => labelForSetting(transition.nextTarget.scope, setting))
      .join(", ");
    nodes.push(el("p", {}, `Now available: ${labels}.`));
  }

  nodes.push(
    el("p", {}, transition.downloadNote),
    el(
      "p",
      {},
      "Offline preview only. Switching targets never saves settings, changes permissions, or submits approvals.",
    ),
  );

  return el("section", {}, ...nodes);
}

/** Compose the scope form, transition explanation, and next-use examples into one offline view. */
export function approvalChoiceScopeSwitchView(
  previousTarget: ApprovalScopeTarget,
  nextTarget: ApprovalScopeTarget,
  options: ApprovalScopeSwitchOptions = {},
): ApprovalScopeSwitchViewResult {
  const transition = describeApprovalScopeSwitch(
    previousTarget,
    nextTarget,
    options,
  );
  const formView = approvalScopeFormView(nextTarget, {
    message: options.message ?? null,
    error: options.error,
    selected:
      transition.activeDraft?.setting === "never-ask"
        ? undefined
        : transition.activeDraft?.setting,
  });
  const examplesSection = approvalChoiceExamplesView(
    {
      scope: nextTarget.scope,
      subjectId: nextTarget.subjectId,
      subjectName: nextTarget.subjectName,
      ...options.examples,
    },
    { headingLevel: 3 },
  );

  const view: PickerView = {
    title: formView.title,
    body: [
      ...formView.body,
      buildSwitchExplanationSection(transition),
      examplesSection,
    ],
    announcement:
      formView.announcement !== null
        ? `${formView.announcement} ${transition.announcement}`
        : transition.announcement,
  };

  return Object.freeze({ transition, view });
}

/** Validate a form submission after a scope switch without saving settings or submitting approvals. */
export function submitApprovalChoiceAfterScopeSwitch(
  values: ActionValues,
  previousTarget: ApprovalScopeTarget,
  nextTarget: ApprovalScopeTarget,
  options: ApprovalScopeSwitchOptions = {},
): ApprovalScopeSwitchSubmitResult {
  const submission = submitApprovalScopeForm(values, nextTarget);
  const returningAfterCancel =
    options.returningAfterCancel === true || submission.status === "cancelled";
  const transition = describeApprovalScopeSwitch(previousTarget, nextTarget, {
    ...options,
    returningAfterCancel,
  });
  const submissionView =
    (submission.status === "invalid" || submission.status === "stale") &&
    transition.activeDraft !== null
      ? approvalScopeFormView(nextTarget, {
          message: submission.message,
          error: true,
          selected:
            transition.activeDraft.setting === "never-ask"
              ? undefined
              : transition.activeDraft.setting,
        })
      : submission.view;
  const examplesSection = approvalChoiceExamplesView(
    {
      scope: nextTarget.scope,
      subjectId: nextTarget.subjectId,
      subjectName: nextTarget.subjectName,
      ...options.examples,
    },
    { headingLevel: 3 },
  );

  const view: PickerView = {
    title: submissionView.title,
    body: [
      ...submissionView.body,
      buildSwitchExplanationSection(transition),
      examplesSection,
    ],
    announcement: `${submission.message} ${transition.announcement}`,
  };

  return Object.freeze({ submission, transition, view });
}
