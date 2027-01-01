/** Pure read-only history fold over adjacent approval revision question diffs. */

import type {
  ApprovalOperation,
  ApprovalOutcome,
  ApprovalScope,
  ApprovalSetting,
} from "./approval-decisions.ts";
import type {
  ApprovalRevisionMembershipChange,
  ApprovalRevisionQuestionCause,
  ApprovalRevisionQuestionCellDiff,
  ApprovalRevisionQuestionDiff,
  ApprovalRevisionQuestionRowDiff,
  ApprovalRevisionUnresolvedReason,
} from "./approval-revision-question-diff.ts";
import { APPROVAL_TRANSITION_SETTINGS } from "./approval-version-transition-grid.ts";

export type ApprovalQuestionStepStatus =
  | "appeared"
  | "disappeared"
  | "stayed-question"
  | "stayed-clear"
  | "unavailable"
  | "ambiguous"
  | "absent";

export type ApprovalQuestionStepCause =
  ApprovalRevisionQuestionCause | "ambiguous-identity" | "absent";

export type ApprovalQuestionReturnClassification =
  | "uninterrupted-question"
  | "returned-after-removal"
  | "disappeared"
  | "appeared"
  | "never-question"
  | "unavailable"
  | "ambiguous";

export interface BuildApprovalQuestionReturnHistoryInput {
  readonly diffs: readonly ApprovalRevisionQuestionDiff[];
}

export interface ApprovalQuestionHistoryStep {
  readonly stepIndex: number;
  readonly status: ApprovalQuestionStepStatus;
  readonly cause: ApprovalQuestionStepCause;
  readonly membershipChange: ApprovalRevisionMembershipChange | null;
  readonly beforeVersion: string | null;
  readonly afterVersion: string | null;
  readonly beforeAvailable: boolean;
  readonly afterAvailable: boolean;
  readonly questionBefore: boolean | null;
  readonly questionAfter: boolean | null;
  readonly beforeOutcome: ApprovalOutcome | null;
  readonly afterOutcome: ApprovalOutcome | null;
  readonly beforeReason: string | null;
  readonly afterReason: string | null;
  readonly hasPausedOutcome: boolean;
}

export interface ApprovalQuestionReturnEvent {
  readonly disappearedAtStep: number;
  readonly returnedAtStep: number;
  readonly gapSteps: number;
  readonly disappearanceCause: ApprovalQuestionStepCause;
  readonly returnCause: ApprovalQuestionStepCause;
}

export interface ApprovalQuestionMemberSettingHistory {
  readonly setting: ApprovalSetting;
  readonly classification: ApprovalQuestionReturnClassification;
  readonly uninterruptedQuestion: boolean;
  readonly returnedAfterRemoval: boolean;
  readonly hasUnavailableStep: boolean;
  readonly hasAmbiguousStep: boolean;
  readonly blockedReturnByUnavailable: boolean;
  readonly blockedReturnByAmbiguous: boolean;
  readonly everPaused: boolean;
  readonly pausedStepIndices: readonly number[];
  readonly returnEvents: readonly ApprovalQuestionReturnEvent[];
  readonly steps: readonly ApprovalQuestionHistoryStep[];
}

export interface ApprovalQuestionMemberHistory {
  readonly kind: "skill" | "tool";
  readonly rowKey: string;
  readonly itemId: string;
  readonly name: string;
  readonly repo: string | null;
  readonly path: string | null;
  readonly server: string | null;
  readonly settings: Readonly<
    Record<ApprovalSetting, ApprovalQuestionMemberSettingHistory>
  >;
}

export interface ApprovalQuestionSettingHistorySummary {
  readonly setting: ApprovalSetting;
  readonly uninterruptedQuestion: readonly string[];
  readonly returnedAfterRemoval: readonly string[];
  readonly disappeared: readonly string[];
  readonly appeared: readonly string[];
  readonly neverQuestion: readonly string[];
  readonly unavailable: readonly string[];
  readonly ambiguous: readonly string[];
  readonly pausedMembers: readonly string[];
  readonly blockedReturnByUnavailable: readonly string[];
  readonly blockedReturnByAmbiguous: readonly string[];
  readonly anyPausedOutcome: boolean;
  readonly counts: {
    readonly uninterruptedQuestion: number;
    readonly returnedAfterRemoval: number;
    readonly disappeared: number;
    readonly appeared: number;
    readonly neverQuestion: number;
    readonly unavailable: number;
    readonly ambiguous: number;
    readonly pausedMembers: number;
  };
}

export interface ApprovalQuestionUnresolvedStep {
  readonly stepIndex: number;
  readonly reason: ApprovalRevisionUnresolvedReason;
  readonly rowKey: string | null;
  readonly itemId: string | null;
  readonly beforeCount: number;
  readonly afterCount: number;
}

export interface ApprovalQuestionReturnHistory {
  readonly operation: ApprovalOperation;
  readonly scope: ApprovalScope;
  readonly scopeId: string;
  readonly settings: readonly ApprovalSetting[];
  readonly stepCount: number;
  readonly members: readonly ApprovalQuestionMemberHistory[];
  readonly bySetting: Readonly<
    Record<ApprovalSetting, ApprovalQuestionSettingHistorySummary>
  >;
  readonly unresolvedSteps: readonly ApprovalQuestionUnresolvedStep[];
  readonly summary: {
    readonly totalMembers: number;
    readonly totalSteps: number;
    readonly anyReturnedAfterRemoval: boolean;
    readonly anyUninterruptedQuestion: boolean;
    readonly anyUnavailable: boolean;
    readonly anyAmbiguous: boolean;
    readonly anyPausedOutcome: boolean;
  };
}

interface MemberMetadata {
  readonly kind: "skill" | "tool";
  readonly rowKey: string;
  readonly itemId: string;
  readonly name: string;
  readonly repo: string | null;
  readonly path: string | null;
  readonly server: string | null;
}

const VALID_OPERATIONS: ReadonlySet<string> = new Set([
  "search",
  "download",
  "load",
  "unload",
]);

const VALID_SCOPES: ReadonlySet<string> = new Set([
  "skill",
  "belt",
  "provider",
  "source",
  "organization",
]);

const VALID_TRANSITIONS: ReadonlySet<string> = new Set([
  "appeared",
  "disappeared",
  "stayed-question",
  "stayed-clear",
  "unavailable",
]);

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function exactNonblank(value: unknown): value is string {
  return (
    typeof value === "string" && value.length > 0 && value.trim() === value
  );
}

function validateDiff(
  diff: unknown,
  stepIndex: number,
): ApprovalRevisionQuestionDiff {
  if (diff === null || typeof diff !== "object") {
    throw new TypeError(`Diff at index ${stepIndex} must be an object.`);
  }
  const candidate = diff as Record<string, unknown>;
  if (
    typeof candidate.operation !== "string" ||
    !VALID_OPERATIONS.has(candidate.operation)
  ) {
    throw new TypeError(`Diff at index ${stepIndex} has an invalid operation.`);
  }
  if (
    typeof candidate.scope !== "string" ||
    !VALID_SCOPES.has(candidate.scope)
  ) {
    throw new TypeError(`Diff at index ${stepIndex} has an invalid scope.`);
  }
  if (!exactNonblank(candidate.scopeId)) {
    throw new TypeError(`Diff at index ${stepIndex} has an invalid scopeId.`);
  }
  if (!Array.isArray(candidate.rows)) {
    throw new TypeError(`Diff at index ${stepIndex} requires a rows array.`);
  }
  if (!Array.isArray(candidate.unresolved)) {
    throw new TypeError(
      `Diff at index ${stepIndex} requires an unresolved array.`,
    );
  }
  if (candidate.bySetting === null || typeof candidate.bySetting !== "object") {
    throw new TypeError(
      `Diff at index ${stepIndex} requires a bySetting object.`,
    );
  }
  return diff as ApprovalRevisionQuestionDiff;
}

function isColumnMissingInDiff(
  diff: ApprovalRevisionQuestionDiff,
  setting: ApprovalSetting,
): boolean {
  const bySetting = diff.bySetting as Partial<
    Record<
      ApprovalSetting,
      { availableInBefore?: unknown; availableInAfter?: unknown }
    >
  >;
  const summary = bySetting[setting];
  if (!summary || typeof summary !== "object") {
    return true;
  }
  return (
    summary.availableInBefore === false || summary.availableInAfter === false
  );
}

function readCell(
  row: ApprovalRevisionQuestionRowDiff | undefined,
  setting: ApprovalSetting,
): ApprovalRevisionQuestionCellDiff | null {
  if (row === undefined) return null;
  const settings = row.settings as Record<string, unknown> | undefined;
  if (!settings || typeof settings !== "object") return null;
  if (!Object.hasOwn(settings, setting)) return null;
  const cell = settings[setting] as Partial<ApprovalRevisionQuestionCellDiff>;
  if (!cell || typeof cell !== "object") return null;
  if (
    typeof cell.transition !== "string" ||
    !VALID_TRANSITIONS.has(cell.transition)
  ) {
    return null;
  }
  return cell as ApprovalRevisionQuestionCellDiff;
}

interface RevisionSideState {
  readonly present: boolean;
  readonly version: string | null;
  readonly available: boolean;
  readonly question: boolean | null;
  readonly outcome: ApprovalOutcome | null;
  readonly reason: string | null;
}

function sideState(
  row: ApprovalRevisionQuestionRowDiff | undefined,
  setting: ApprovalSetting,
  side: "before" | "after",
): RevisionSideState {
  if (row === undefined) {
    return {
      present: false,
      version: null,
      available: true,
      question: false,
      outcome: null,
      reason: null,
    };
  }
  const cell = readCell(row, setting);
  const before = side === "before";
  return {
    present: before ? row.beforeVersion !== null : row.afterVersion !== null,
    version: before ? row.beforeVersion : row.afterVersion,
    available:
      cell !== null && (before ? cell.beforeAvailable : cell.afterAvailable),
    question:
      cell === null ? null : before ? cell.questionBefore : cell.questionAfter,
    outcome:
      cell === null ? null : before ? cell.beforeOutcome : cell.afterOutcome,
    reason:
      cell === null ? null : before ? cell.beforeReason : cell.afterReason,
  };
}

function sameRevisionState(
  left: RevisionSideState,
  right: RevisionSideState,
): boolean {
  if (left.present !== right.present) return false;
  // A missing row is an unambiguous absent member. Cell availability fields
  // only describe present rows, so they cannot break an absent-to-absent join.
  if (!left.present) return true;
  return (
    left.version === right.version &&
    left.available === right.available &&
    left.question === right.question &&
    left.outcome === right.outcome &&
    left.reason === right.reason
  );
}

function foldMemberSetting(
  rowKey: string,
  setting: ApprovalSetting,
  diffs: readonly ApprovalRevisionQuestionDiff[],
  rowsByStep: readonly Map<string, ApprovalRevisionQuestionRowDiff>[],
  ambiguousKeysByStep: readonly ReadonlySet<string>[],
  continuousJoins: readonly boolean[],
): ApprovalQuestionMemberSettingHistory {
  const steps: ApprovalQuestionHistoryStep[] = [];
  const returnEvents: ApprovalQuestionReturnEvent[] = [];
  const pausedStepIndices: number[] = [];

  let sawUnavailable = false;
  let sawAmbiguous = false;
  let sawDisappeared = false;
  let sawAppeared = false;
  let allStayedQuestion = true;
  let blockedReturnByUnavailable = false;
  let blockedReturnByAmbiguous = false;
  let lastDisappearance: {
    stepIndex: number;
    cause: ApprovalQuestionStepCause;
  } | null = null;

  for (let stepIndex = 0; stepIndex < diffs.length; stepIndex += 1) {
    const diff = diffs[stepIndex]!;
    const row = rowsByStep[stepIndex]!.get(rowKey);
    const isAmbiguous = ambiguousKeysByStep[stepIndex]!.has(rowKey);
    const columnMissing = isColumnMissingInDiff(diff, setting);

    let step: ApprovalQuestionHistoryStep;
    if (isAmbiguous) {
      step = Object.freeze({
        stepIndex,
        status: "ambiguous",
        cause: "ambiguous-identity",
        membershipChange: null,
        beforeVersion: null,
        afterVersion: null,
        beforeAvailable: false,
        afterAvailable: false,
        questionBefore: null,
        questionAfter: null,
        beforeOutcome: null,
        afterOutcome: null,
        beforeReason: null,
        afterReason: null,
        hasPausedOutcome: false,
      });
    } else if (row === undefined) {
      if (columnMissing) {
        step = Object.freeze({
          stepIndex,
          status: "unavailable",
          cause: "column-unavailable",
          membershipChange: null,
          beforeVersion: null,
          afterVersion: null,
          beforeAvailable: false,
          afterAvailable: false,
          questionBefore: null,
          questionAfter: null,
          beforeOutcome: null,
          afterOutcome: null,
          beforeReason: null,
          afterReason: null,
          hasPausedOutcome: false,
        });
      } else {
        step = Object.freeze({
          stepIndex,
          status: "absent",
          cause: "absent",
          membershipChange: null,
          beforeVersion: null,
          afterVersion: null,
          beforeAvailable: false,
          afterAvailable: false,
          questionBefore: null,
          questionAfter: null,
          beforeOutcome: null,
          afterOutcome: null,
          beforeReason: null,
          afterReason: null,
          hasPausedOutcome: false,
        });
      }
    } else {
      const cell = readCell(row, setting);
      if (cell === null) {
        step = Object.freeze({
          stepIndex,
          status: "unavailable",
          cause: "column-unavailable",
          membershipChange: row.membershipChange,
          beforeVersion: row.beforeVersion,
          afterVersion: row.afterVersion,
          beforeAvailable: false,
          afterAvailable: false,
          questionBefore: null,
          questionAfter: null,
          beforeOutcome: null,
          afterOutcome: null,
          beforeReason: null,
          afterReason: null,
          hasPausedOutcome: false,
        });
      } else {
        const hasPausedOutcome =
          cell.beforeOutcome === "paused" || cell.afterOutcome === "paused";
        const effectiveStatus: ApprovalQuestionStepStatus =
          columnMissing && cell.transition === "unavailable"
            ? "unavailable"
            : cell.transition;
        step = Object.freeze({
          stepIndex,
          status: effectiveStatus,
          cause: cell.cause,
          membershipChange: row.membershipChange,
          beforeVersion: row.beforeVersion,
          afterVersion: row.afterVersion,
          beforeAvailable: cell.beforeAvailable,
          afterAvailable: cell.afterAvailable,
          questionBefore: cell.questionBefore,
          questionAfter: cell.questionAfter,
          beforeOutcome: cell.beforeOutcome,
          afterOutcome: cell.afterOutcome,
          beforeReason: cell.beforeReason,
          afterReason: cell.afterReason,
          hasPausedOutcome,
        });
      }
    }

    steps.push(step);
    if (step.hasPausedOutcome) {
      pausedStepIndices.push(stepIndex);
    }

    // A missing setting column breaks the chain even when membership changes
    // remain observable in the diff.
    if (columnMissing) {
      if (lastDisappearance !== null) {
        blockedReturnByUnavailable = true;
      }
      lastDisappearance = null;
    }
    if (
      stepIndex > 0 &&
      !continuousJoins[stepIndex - 1] &&
      lastDisappearance !== null
    ) {
      if (
        isColumnMissingInDiff(diffs[stepIndex - 1]!, setting) ||
        columnMissing
      ) {
        blockedReturnByUnavailable = true;
      }
      if (ambiguousKeysByStep[stepIndex - 1]!.has(rowKey) || isAmbiguous) {
        blockedReturnByAmbiguous = true;
      }
      lastDisappearance = null;
    }

    if (step.status === "ambiguous") {
      sawAmbiguous = true;
      allStayedQuestion = false;
      if (lastDisappearance !== null) {
        blockedReturnByAmbiguous = true;
      }
      // Never bridge a disappearance across an ambiguous identity.
      lastDisappearance = null;
    } else if (step.status === "unavailable") {
      sawUnavailable = true;
      allStayedQuestion = false;
      if (lastDisappearance !== null) {
        blockedReturnByUnavailable = true;
      }
      // Never bridge a disappearance across a missing or unavailable column.
      lastDisappearance = null;
    } else if (step.status === "absent") {
      allStayedQuestion = false;
      if (stepIndex > 0 && !continuousJoins[stepIndex - 1]) {
        lastDisappearance = null;
      }
    } else if (step.status === "disappeared") {
      sawDisappeared = true;
      allStayedQuestion = false;
      lastDisappearance = {
        stepIndex,
        cause: step.cause,
      };
    } else if (step.status === "appeared") {
      sawAppeared = true;
      allStayedQuestion = false;
      if (
        !columnMissing &&
        lastDisappearance !== null &&
        (stepIndex === 0 || continuousJoins[stepIndex - 1])
      ) {
        returnEvents.push(
          Object.freeze({
            disappearedAtStep: lastDisappearance.stepIndex,
            returnedAtStep: stepIndex,
            gapSteps: stepIndex - lastDisappearance.stepIndex,
            disappearanceCause: lastDisappearance.cause,
            returnCause: step.cause,
          }),
        );
        lastDisappearance = null;
      }
    } else if (step.status === "stayed-question") {
      if (
        !columnMissing &&
        lastDisappearance !== null &&
        (stepIndex === 0 || continuousJoins[stepIndex - 1])
      ) {
        returnEvents.push(
          Object.freeze({
            disappearedAtStep: lastDisappearance.stepIndex,
            returnedAtStep: stepIndex,
            gapSteps: stepIndex - lastDisappearance.stepIndex,
            disappearanceCause: lastDisappearance.cause,
            returnCause: step.cause,
          }),
        );
        lastDisappearance = null;
      }
    } else {
      // stayed-clear
      allStayedQuestion = false;
    }
  }

  let classification: ApprovalQuestionReturnClassification;
  if (sawAmbiguous) {
    classification = "ambiguous";
  } else if (sawUnavailable) {
    classification = "unavailable";
  } else if (returnEvents.length > 0) {
    classification = "returned-after-removal";
  } else if (allStayedQuestion && steps.length > 0) {
    classification = "uninterrupted-question";
  } else if (sawDisappeared) {
    classification = "disappeared";
  } else if (sawAppeared) {
    classification = "appeared";
  } else {
    classification = "never-question";
  }

  return Object.freeze({
    setting,
    classification,
    uninterruptedQuestion: classification === "uninterrupted-question",
    returnedAfterRemoval: returnEvents.length > 0,
    hasUnavailableStep: sawUnavailable,
    hasAmbiguousStep: sawAmbiguous,
    blockedReturnByUnavailable,
    blockedReturnByAmbiguous,
    everPaused: pausedStepIndices.length > 0,
    pausedStepIndices: Object.freeze(pausedStepIndices),
    returnEvents: Object.freeze(returnEvents),
    steps: Object.freeze(steps),
  });
}

/**
 * Fold adjacent compareApprovalRevisionQuestions results for a single operation,
 * scope, and scopeId into per-member histories by approval setting.
 * Distinguishes uninterrupted questions, removal and reintroduction, and
 * unavailable comparisons. Never bridges ambiguous identities, missing columns,
 * or a change of operation or scope.
 * Pure and read-only: never grants permissions, writes evidence, or performs operations.
 */
export function buildApprovalQuestionReturnHistory(
  input: BuildApprovalQuestionReturnHistoryInput,
): ApprovalQuestionReturnHistory {
  if (input === null || typeof input !== "object") {
    throw new TypeError("Input with a diffs array is required.");
  }
  if (!Array.isArray(input.diffs)) {
    throw new TypeError("Input requires a diffs array.");
  }
  if (input.diffs.length === 0) {
    throw new RangeError("At least one revision question diff is required.");
  }

  const diffs: ApprovalRevisionQuestionDiff[] = [];
  for (let index = 0; index < input.diffs.length; index += 1) {
    diffs.push(validateDiff(input.diffs[index], index));
  }

  const first = diffs[0]!;
  for (let index = 1; index < diffs.length; index += 1) {
    const current = diffs[index]!;
    if (current.operation !== first.operation) {
      throw new RangeError(
        `Cannot fold diffs across different operations: "${first.operation}" vs "${current.operation}" at index ${index}.`,
      );
    }
    if (current.scope !== first.scope || current.scopeId !== first.scopeId) {
      throw new RangeError(
        `Cannot fold diffs across different scopes: "${first.scope}:${first.scopeId}" vs "${current.scope}:${current.scopeId}" at index ${index}.`,
      );
    }
  }

  const metadataByKey = new Map<string, MemberMetadata>();
  const rowsByStep: Map<string, ApprovalRevisionQuestionRowDiff>[] = [];
  const ambiguousKeysByStep: Set<string>[] = [];
  const unresolvedSteps: ApprovalQuestionUnresolvedStep[] = [];

  for (let stepIndex = 0; stepIndex < diffs.length; stepIndex += 1) {
    const diff = diffs[stepIndex]!;
    const rowMap = new Map<string, ApprovalRevisionQuestionRowDiff>();
    const ambiguousKeys = new Set<string>();
    const unresolvedAmbiguousKeys = new Set<string>();
    const rowCountsByKey = new Map<
      string,
      {
        count: number;
        itemId: string;
        beforeCount: number;
        afterCount: number;
      }
    >();

    for (const row of diff.rows) {
      if (row === null || typeof row !== "object") {
        continue;
      }
      if (!exactNonblank(row.rowKey)) {
        continue;
      }
      if (!metadataByKey.has(row.rowKey)) {
        metadataByKey.set(row.rowKey, {
          kind: row.kind,
          rowKey: row.rowKey,
          itemId: row.itemId,
          name: row.name,
          repo: row.repo,
          path: row.path,
          server: row.server,
        });
      }
      const counts = rowCountsByKey.get(row.rowKey);
      if (counts === undefined) {
        rowCountsByKey.set(row.rowKey, {
          count: 1,
          itemId: row.itemId,
          beforeCount: row.beforeVersion !== null ? 1 : 0,
          afterCount: row.afterVersion !== null ? 1 : 0,
        });
        rowMap.set(row.rowKey, row);
      } else {
        counts.count += 1;
        if (row.beforeVersion !== null) counts.beforeCount += 1;
        if (row.afterVersion !== null) counts.afterCount += 1;
        rowMap.delete(row.rowKey);
        ambiguousKeys.add(row.rowKey);
      }
    }

    for (const entry of diff.unresolved) {
      if (entry === null || typeof entry !== "object") {
        continue;
      }
      unresolvedSteps.push(
        Object.freeze({
          stepIndex,
          reason: entry.reason,
          rowKey: entry.rowKey,
          itemId: entry.itemId,
          beforeCount: entry.beforeCount,
          afterCount: entry.afterCount,
        }),
      );
      if (
        entry.reason === "ambiguous-identity" &&
        typeof entry.rowKey === "string" &&
        exactNonblank(entry.rowKey)
      ) {
        ambiguousKeys.add(entry.rowKey);
        unresolvedAmbiguousKeys.add(entry.rowKey);
        rowMap.delete(entry.rowKey);
        if (!metadataByKey.has(entry.rowKey)) {
          metadataByKey.set(entry.rowKey, {
            kind: entry.kind === "tool" ? "tool" : "skill",
            rowKey: entry.rowKey,
            itemId: entry.itemId ?? entry.rowKey,
            name: entry.name ?? "",
            repo: entry.repo,
            path: entry.path,
            server: entry.server,
          });
        }
      }
    }

    const repeatedKeys = Array.from(rowCountsByKey.entries())
      .filter(
        ([rowKey, counts]) =>
          counts.count > 1 && !unresolvedAmbiguousKeys.has(rowKey),
      )
      .sort(([left], [right]) => compareText(left, right));
    for (const [rowKey, counts] of repeatedKeys) {
      unresolvedSteps.push(
        Object.freeze({
          stepIndex,
          reason: "ambiguous-identity",
          rowKey,
          itemId: counts.itemId,
          beforeCount: counts.beforeCount,
          afterCount: counts.afterCount,
        }),
      );
    }

    rowsByStep.push(rowMap);
    ambiguousKeysByStep.push(ambiguousKeys);
  }

  const sortedKeys = Array.from(metadataByKey.keys()).sort(compareText);
  const members: ApprovalQuestionMemberHistory[] = [];

  for (const rowKey of sortedKeys) {
    const meta = metadataByKey.get(rowKey)!;
    const settingsRecord = {} as Record<
      ApprovalSetting,
      ApprovalQuestionMemberSettingHistory
    >;
    for (const setting of APPROVAL_TRANSITION_SETTINGS) {
      const continuousJoins = diffs
        .slice(1)
        .map((_, offset) =>
          sameRevisionState(
            sideState(rowsByStep[offset]!.get(rowKey), setting, "after"),
            sideState(rowsByStep[offset + 1]!.get(rowKey), setting, "before"),
          ),
        );
      settingsRecord[setting] = foldMemberSetting(
        rowKey,
        setting,
        diffs,
        rowsByStep,
        ambiguousKeysByStep,
        continuousJoins,
      );
    }
    members.push(
      Object.freeze({
        kind: meta.kind,
        rowKey: meta.rowKey,
        itemId: meta.itemId,
        name: meta.name,
        repo: meta.repo,
        path: meta.path,
        server: meta.server,
        settings: Object.freeze(settingsRecord),
      }),
    );
  }

  const bySetting = {} as Record<
    ApprovalSetting,
    ApprovalQuestionSettingHistorySummary
  >;
  let anyReturnedAfterRemoval = false;
  let anyUninterruptedQuestion = false;
  let anyUnavailable = diffs.some((diff) => diff.summary.anyUnavailable);
  let anyAmbiguous = false;
  let anyPausedOutcome = false;

  for (const setting of APPROVAL_TRANSITION_SETTINGS) {
    const uninterruptedQuestion: string[] = [];
    const returnedAfterRemoval: string[] = [];
    const disappeared: string[] = [];
    const appeared: string[] = [];
    const neverQuestion: string[] = [];
    const unavailable: string[] = [];
    const ambiguous: string[] = [];
    const pausedMembers: string[] = [];
    const blockedReturnByUnavailable: string[] = [];
    const blockedReturnByAmbiguous: string[] = [];

    for (const member of members) {
      const history = member.settings[setting];
      if (history.classification === "uninterrupted-question") {
        uninterruptedQuestion.push(member.rowKey);
      } else if (history.classification === "returned-after-removal") {
        returnedAfterRemoval.push(member.rowKey);
      } else if (history.classification === "disappeared") {
        disappeared.push(member.rowKey);
      } else if (history.classification === "appeared") {
        appeared.push(member.rowKey);
      } else if (history.classification === "never-question") {
        neverQuestion.push(member.rowKey);
      } else if (history.classification === "unavailable") {
        unavailable.push(member.rowKey);
      } else {
        ambiguous.push(member.rowKey);
      }
      if (history.returnedAfterRemoval) anyReturnedAfterRemoval = true;
      if (history.uninterruptedQuestion) anyUninterruptedQuestion = true;
      if (history.hasUnavailableStep) anyUnavailable = true;
      if (history.hasAmbiguousStep) anyAmbiguous = true;
      if (history.everPaused) pausedMembers.push(member.rowKey);
      if (history.blockedReturnByUnavailable) {
        blockedReturnByUnavailable.push(member.rowKey);
      }
      if (history.blockedReturnByAmbiguous) {
        blockedReturnByAmbiguous.push(member.rowKey);
      }
    }

    if (pausedMembers.length > 0) anyPausedOutcome = true;

    bySetting[setting] = Object.freeze({
      setting,
      uninterruptedQuestion: Object.freeze(uninterruptedQuestion),
      returnedAfterRemoval: Object.freeze(returnedAfterRemoval),
      disappeared: Object.freeze(disappeared),
      appeared: Object.freeze(appeared),
      neverQuestion: Object.freeze(neverQuestion),
      unavailable: Object.freeze(unavailable),
      ambiguous: Object.freeze(ambiguous),
      pausedMembers: Object.freeze(pausedMembers),
      blockedReturnByUnavailable: Object.freeze(blockedReturnByUnavailable),
      blockedReturnByAmbiguous: Object.freeze(blockedReturnByAmbiguous),
      anyPausedOutcome: pausedMembers.length > 0,
      counts: Object.freeze({
        uninterruptedQuestion: uninterruptedQuestion.length,
        returnedAfterRemoval: returnedAfterRemoval.length,
        disappeared: disappeared.length,
        appeared: appeared.length,
        neverQuestion: neverQuestion.length,
        unavailable: unavailable.length,
        ambiguous: ambiguous.length,
        pausedMembers: pausedMembers.length,
      }),
    });
  }

  return Object.freeze({
    operation: first.operation,
    scope: first.scope,
    scopeId: first.scopeId,
    settings: APPROVAL_TRANSITION_SETTINGS,
    stepCount: diffs.length,
    members: Object.freeze(members),
    bySetting: Object.freeze(bySetting),
    unresolvedSteps: Object.freeze(unresolvedSteps),
    summary: Object.freeze({
      totalMembers: members.length,
      totalSteps: diffs.length,
      anyReturnedAfterRemoval,
      anyUninterruptedQuestion,
      anyUnavailable,
      anyAmbiguous,
      anyPausedOutcome,
    }),
  });
}
