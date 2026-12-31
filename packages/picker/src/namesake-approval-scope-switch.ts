/** Pure offline view composing target disambiguation with approval scope-switch transitions. */

import type { ApprovalSetting } from "../../core/src/approval-decisions.ts";
import type { ApprovalChoiceExampleRow } from "./approval-choice-examples.ts";
import {
  approvalChoiceScopeSwitchView,
  submitApprovalChoiceAfterScopeSwitch,
  type ApprovalDraftChoice,
  type ApprovalScopeSwitchOptions,
  type ApprovalScopeSwitchResult,
} from "./approval-choice-scope-switch.ts";
import {
  approvalTargetKey,
  buildApprovalChoiceDisambiguation,
  type ApprovalChoiceDisambiguationComparison,
  type ApprovalChoiceDisambiguationEntry,
  type ApprovalChoiceExampleOverrides,
  type DisambiguationCollisionKind,
} from "./approval-choice-subject-disambiguation.ts";
import type {
  ApprovalScopeFormSubmission,
  ApprovalScopeTarget,
} from "./approval-scope-form.ts";
import {
  el,
  type ActionValues,
  type PickerView,
  type ViewElement,
  type ViewNode,
} from "./picker-view.ts";

export type NamesakeApprovalScopeSwitchOptions = {
  readonly draft?: ApprovalDraftChoice | null;
  readonly returningAfterCancel?: boolean;
  readonly examplesByTargetKey?: Readonly<
    Record<string, ApprovalChoiceExampleOverrides>
  >;
  readonly message?: string | null;
  readonly error?: boolean;
};

export type NamesakeApprovalQuestion = {
  readonly targetKey: string;
  readonly prompt: string;
  readonly scope: ApprovalScopeTarget["scope"];
  readonly scopeLabel: string;
  readonly subjectId: string;
  readonly subjectName: string;
  readonly heading: string;
  readonly collisionKind: DisambiguationCollisionKind;
  readonly sharesDisplayName: boolean;
  readonly choiceCount: number;
  readonly availableSettings: readonly ApprovalSetting[];
  readonly neverAskAvailable: boolean;
  readonly neverAskPreselected: false;
  readonly updatesVsDownloadNote: string;
};

export type NamesakeApprovalScopeSwitchState = {
  readonly readOnly: true;
  readonly savesSettings: false;
  readonly submitsApprovals: false;
  readonly changesPermissions: false;
  readonly neverAskPreselected: false;
  readonly previousTarget: ApprovalScopeTarget;
  readonly nextTarget: ApprovalScopeTarget;
  readonly previousEntry: ApprovalChoiceDisambiguationEntry;
  readonly activeEntry: ApprovalChoiceDisambiguationEntry;
  readonly comparison: ApprovalChoiceDisambiguationComparison;
  readonly transition: ApprovalScopeSwitchResult;
  readonly question: NamesakeApprovalQuestion;
  readonly hypotheticalChoices: readonly ApprovalChoiceExampleRow[];
  readonly view: PickerView;
};

export type NamesakeApprovalScopeSwitchSubmitResult = {
  readonly submission: ApprovalScopeFormSubmission;
  readonly state: NamesakeApprovalScopeSwitchState;
};

function findMatchingEntry(
  comparison: ApprovalChoiceDisambiguationComparison,
  target: ApprovalScopeTarget,
  role: "previous" | "next",
  targetsByKey: ReadonlyMap<string, ApprovalScopeTarget>,
): ApprovalChoiceDisambiguationEntry {
  const key = approvalTargetKey(target);
  const entry = comparison.entries.find((item) => item.targetKey === key);
  const listed = targetsByKey.get(key);
  if (entry === undefined || listed === undefined) {
    throw new TypeError(
      `Approval ${role} target is not listed in the disambiguation targets: ${target.scope}:${target.subjectId}`,
    );
  }
  if (
    listed.subjectName !== target.subjectName ||
    listed.current !== target.current
  ) {
    throw new TypeError(
      `Approval ${role} target metadata does not match the listed target: ${target.scope}:${target.subjectId}`,
    );
  }
  return entry;
}

function buildQuestion(
  entry: ApprovalChoiceDisambiguationEntry,
  transition: ApprovalScopeSwitchResult,
): NamesakeApprovalQuestion {
  const updatesVsDownloadNote =
    entry.scope === "skill"
      ? `Single skill only (${entry.heading}): "One time plus updates" covers updates to this skill with a warning. "Never ask" is unavailable because a single skill cannot download new members.`
      : `For ${entry.heading}: "One time plus updates" covers updates to items you already approved and asks before downloading or loading new members. Only "Never ask" includes downloading and loading new members from this ${entry.scope} without asking again.`;

  return Object.freeze({
    targetKey: entry.targetKey,
    prompt: `Which approval choice applies to ${entry.heading}?`,
    scope: entry.scope,
    scopeLabel: entry.scopeLabel,
    subjectId: entry.subjectId,
    subjectName: entry.subjectName,
    heading: entry.heading,
    collisionKind: entry.collisionKind,
    sharesDisplayName: entry.sharesDisplayName,
    choiceCount: entry.choiceCount,
    availableSettings: transition.availableSettings,
    neverAskAvailable: entry.neverAskAvailable,
    neverAskPreselected: false as const,
    updatesVsDownloadNote,
  });
}

function buildQuestionHeaderSection(
  question: NamesakeApprovalQuestion,
  activeEntry: ApprovalChoiceDisambiguationEntry,
  comparison: ApprovalChoiceDisambiguationComparison,
): ViewElement {
  const children: ViewNode[] = [
    el("h2", { id: activeEntry.headingId }, question.prompt),
    el(
      "p",
      {},
      `Active target: ${activeEntry.heading}. Scope: ${question.scopeLabel}. Target ID: ${question.subjectId}.`,
    ),
    el("p", {}, question.updatesVsDownloadNote),
  ];

  if (activeEntry.sharesDisplayName) {
    const peers = comparison.entries
      .filter(
        (entry) =>
          entry.targetKey !== activeEntry.targetKey &&
          entry.subjectName.trim().toLowerCase() ===
            activeEntry.subjectName.trim().toLowerCase(),
      )
      .map((entry) => entry.heading)
      .join(", ");
    children.push(
      el(
        "p",
        { role: "note" },
        peers.length > 0
          ? `Other targets sharing this display name are not changed here: ${peers}.`
          : `Another target shares this display name. Verify the scope (${question.scopeLabel}) and target ID (${question.subjectId}).`,
      ),
    );
  }

  return el(
    "section",
    { "aria-labelledby": activeEntry.headingId },
    ...children,
  );
}

function buildActiveTargetListSection(
  comparison: ApprovalChoiceDisambiguationComparison,
  activeTargetKey: string,
): ViewElement {
  const items = comparison.entries.map((entry) => {
    const status =
      entry.targetKey === activeTargetKey
        ? "active target"
        : "not active — unchanged";
    return el("li", {}, `${entry.heading} (${status})`);
  });

  return el(
    "section",
    {},
    el("h3", {}, "Targets in this review"),
    el("ul", {}, ...items),
    el(
      "p",
      {},
      "Display state and hypothetical choices only. No approval preferences are saved or persisted.",
    ),
  );
}

function composeSwitchView(
  baseView: PickerView,
  question: NamesakeApprovalQuestion,
  activeEntry: ApprovalChoiceDisambiguationEntry,
  comparison: ApprovalChoiceDisambiguationComparison,
): PickerView {
  const targetPrefix = activeEntry.heading;
  return {
    title: `Approval choices for ${targetPrefix}`,
    body: [
      buildQuestionHeaderSection(question, activeEntry, comparison),
      ...baseView.body,
      buildActiveTargetListSection(comparison, activeEntry.targetKey),
    ],
    announcement:
      baseView.announcement !== null
        ? `Question for ${targetPrefix}. ${baseView.announcement}`
        : `Question for ${targetPrefix}. Never ask is not selected.`,
  };
}

function switchOptionsForTarget(
  options: NamesakeApprovalScopeSwitchOptions,
  targetKey: string,
): ApprovalScopeSwitchOptions {
  const overridesMap = options.examplesByTargetKey;
  const examples =
    overridesMap !== undefined && Object.hasOwn(overridesMap, targetKey)
      ? overridesMap[targetKey]
      : undefined;
  return {
    draft: options.draft,
    returningAfterCancel: options.returningAfterCancel,
    examples,
    message: options.message,
    error: options.error,
  };
}

function prepareStateInputs(
  targets: readonly ApprovalScopeTarget[],
  previousTarget: ApprovalScopeTarget,
  nextTarget: ApprovalScopeTarget,
  options: NamesakeApprovalScopeSwitchOptions,
): {
  comparison: ApprovalChoiceDisambiguationComparison;
  previousEntry: ApprovalChoiceDisambiguationEntry;
  activeEntry: ApprovalChoiceDisambiguationEntry;
  switchOptions: ApprovalScopeSwitchOptions;
} {
  const comparison = buildApprovalChoiceDisambiguation(targets, {
    examplesByTargetKey: options.examplesByTargetKey,
  });
  const targetsByKey = new Map<string, ApprovalScopeTarget>();
  for (const target of targets) {
    targetsByKey.set(approvalTargetKey(target), target);
  }
  const previousEntry = findMatchingEntry(
    comparison,
    previousTarget,
    "previous",
    targetsByKey,
  );
  const activeEntry = findMatchingEntry(
    comparison,
    nextTarget,
    "next",
    targetsByKey,
  );
  const switchOptions = switchOptionsForTarget(options, activeEntry.targetKey);
  return { comparison, previousEntry, activeEntry, switchOptions };
}

/**
 * Compose target disambiguation and scope-switch views so the question and
 * next-use examples always refer to the current target without persisting state.
 */
export function buildNamesakeApprovalScopeSwitch(
  targets: readonly ApprovalScopeTarget[],
  previousTarget: ApprovalScopeTarget,
  nextTarget: ApprovalScopeTarget,
  options: NamesakeApprovalScopeSwitchOptions = {},
): NamesakeApprovalScopeSwitchState {
  const { comparison, previousEntry, activeEntry, switchOptions } =
    prepareStateInputs(targets, previousTarget, nextTarget, options);

  const switchResult = approvalChoiceScopeSwitchView(
    previousTarget,
    nextTarget,
    switchOptions,
  );
  const question = buildQuestion(activeEntry, switchResult.transition);
  const view = composeSwitchView(
    switchResult.view,
    question,
    activeEntry,
    comparison,
  );

  return Object.freeze({
    readOnly: true as const,
    savesSettings: false as const,
    submitsApprovals: false as const,
    changesPermissions: false as const,
    neverAskPreselected: false as const,
    previousTarget: Object.freeze({ ...previousTarget }),
    nextTarget: Object.freeze({ ...nextTarget }),
    previousEntry,
    activeEntry,
    comparison,
    transition: switchResult.transition,
    question,
    hypotheticalChoices: activeEntry.examples.rows,
    view,
  });
}

/**
 * Validate a submitted form against the active target while preserving
 * namesake disambiguation context and rejecting obsolete form bindings.
 */
export function submitNamesakeApprovalScopeSwitch(
  values: ActionValues,
  targets: readonly ApprovalScopeTarget[],
  previousTarget: ApprovalScopeTarget,
  nextTarget: ApprovalScopeTarget,
  options: NamesakeApprovalScopeSwitchOptions = {},
): NamesakeApprovalScopeSwitchSubmitResult {
  const { comparison, previousEntry, activeEntry, switchOptions } =
    prepareStateInputs(targets, previousTarget, nextTarget, options);

  const submitResult = submitApprovalChoiceAfterScopeSwitch(
    values,
    previousTarget,
    nextTarget,
    switchOptions,
  );
  const question = buildQuestion(activeEntry, submitResult.transition);
  const view = composeSwitchView(
    submitResult.view,
    question,
    activeEntry,
    comparison,
  );

  const state: NamesakeApprovalScopeSwitchState = Object.freeze({
    readOnly: true as const,
    savesSettings: false as const,
    submitsApprovals: false as const,
    changesPermissions: false as const,
    neverAskPreselected: false as const,
    previousTarget: Object.freeze({ ...previousTarget }),
    nextTarget: Object.freeze({ ...nextTarget }),
    previousEntry,
    activeEntry,
    comparison,
    transition: submitResult.transition,
    question,
    hypotheticalChoices: activeEntry.examples.rows,
    view,
  });

  return Object.freeze({
    submission: submitResult.submission,
    state,
  });
}
