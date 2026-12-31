/** Read-only soft-warning changes derived from an existing revision question diff. */

import type { ApprovalOutcome, ApprovalSetting } from "./approval-decisions.ts";
import type {
  ApprovalRevisionQuestionDiff,
  ApprovalRevisionQuestionRowDiff,
  ApprovalRevisionQuestionUnresolved,
} from "./approval-revision-question-diff.ts";

export type ApprovalRevisionWarningChangeKind =
  | "new-warning"
  | "still-warning"
  | "warning-ended"
  | "replaced-by-question"
  | "replaced-by-pause"
  | "other-outcome"
  | "no-warning"
  | "unavailable";

export interface ApprovalRevisionWarningChange {
  readonly kind: ApprovalRevisionWarningChangeKind;
  readonly operation: ApprovalRevisionQuestionDiff["operation"];
  readonly scope: ApprovalRevisionQuestionDiff["scope"];
  readonly scopeId: string;
  readonly setting: ApprovalSetting;
  readonly rowKey: string;
  readonly kindOfMember: "skill" | "tool";
  readonly itemId: string;
  readonly name: string;
  readonly repo: string | null;
  readonly path: string | null;
  readonly server: string | null;
  readonly membershipChange: ApprovalRevisionQuestionRowDiff["membershipChange"];
  readonly beforePresent: boolean;
  readonly afterPresent: boolean;
  readonly beforeVersion: string | null;
  readonly afterVersion: string | null;
  readonly beforeOutcome: ApprovalOutcome | null;
  readonly afterOutcome: ApprovalOutcome | null;
  readonly beforeReason: string | null;
  readonly afterReason: string | null;
}

export interface ApprovalRevisionWarningSettingChanges {
  readonly setting: ApprovalSetting;
  readonly newWarning: readonly ApprovalRevisionWarningChange[];
  readonly stillWarning: readonly ApprovalRevisionWarningChange[];
  readonly warningEnded: readonly ApprovalRevisionWarningChange[];
  readonly replacedByQuestion: readonly ApprovalRevisionWarningChange[];
  readonly replacedByPause: readonly ApprovalRevisionWarningChange[];
  readonly otherOutcome: readonly ApprovalRevisionWarningChange[];
  readonly noWarning: readonly ApprovalRevisionWarningChange[];
  readonly unavailable: readonly ApprovalRevisionWarningChange[];
  readonly membersAdded: readonly ApprovalRevisionWarningChange[];
  readonly membersRemoved: readonly ApprovalRevisionWarningChange[];
  readonly counts: Readonly<Record<ApprovalRevisionWarningChangeKind, number>>;
}

export interface ApprovalRevisionWarningChanges {
  readonly operation: ApprovalRevisionQuestionDiff["operation"];
  readonly scope: ApprovalRevisionQuestionDiff["scope"];
  readonly scopeId: string;
  readonly settings: readonly ApprovalSetting[];
  readonly bySetting: Readonly<
    Record<ApprovalSetting, ApprovalRevisionWarningSettingChanges>
  >;
  readonly unresolved: readonly ApprovalRevisionQuestionUnresolved[];
}

function isWarning(outcome: ApprovalOutcome | null): boolean {
  return outcome === "soft-warning";
}

function classify(
  beforeOutcome: ApprovalOutcome | null,
  afterOutcome: ApprovalOutcome | null,
  available: boolean,
): ApprovalRevisionWarningChangeKind {
  if (!available) return "unavailable";
  const beforeWarning = isWarning(beforeOutcome);
  const afterWarning = isWarning(afterOutcome);
  if (!beforeWarning && afterWarning) return "new-warning";
  if (beforeWarning && afterWarning) return "still-warning";
  if (beforeWarning && afterOutcome === "approval-required") {
    return "replaced-by-question";
  }
  if (beforeWarning && afterOutcome === "paused") return "replaced-by-pause";
  if (beforeWarning && afterOutcome === "allowed") return "warning-ended";
  if (beforeWarning) return "other-outcome";
  if (afterOutcome === "unverified") return "other-outcome";
  return "no-warning";
}

function emptyBuckets(): Record<
  ApprovalRevisionWarningChangeKind,
  ApprovalRevisionWarningChange[]
> {
  return {
    "new-warning": [],
    "still-warning": [],
    "warning-ended": [],
    "replaced-by-question": [],
    "replaced-by-pause": [],
    "other-outcome": [],
    "no-warning": [],
    unavailable: [],
  };
}

/**
 * Classify soft-warning transitions in an existing revision question diff.
 * Missing members retain null outcomes and presence flags; unavailable cells
 * stay separate from explicit outcomes. An ended member's warning is reported
 * under other-outcome because the removed member has no after outcome.
 * This function never decides approval, changes evidence, or performs an
 * operation.
 */
export function compareApprovalRevisionWarningChanges(
  diff: ApprovalRevisionQuestionDiff,
): ApprovalRevisionWarningChanges {
  if (!diff || typeof diff !== "object" || !Array.isArray(diff.rows)) {
    throw new TypeError("An approval revision question diff is required.");
  }

  const bySetting = {} as Record<
    ApprovalSetting,
    ApprovalRevisionWarningSettingChanges
  >;

  for (const setting of diff.settings) {
    const buckets = emptyBuckets();
    const membersAdded: ApprovalRevisionWarningChange[] = [];
    const membersRemoved: ApprovalRevisionWarningChange[] = [];
    for (const row of diff.rows) {
      const cell = row.settings[setting];
      // A missing side is expected for a member that did not exist on that
      // revision. Check availability only on sides where the member existed.
      const available =
        (row.membershipChange === "added" || cell.beforeAvailable) &&
        (row.membershipChange === "removed" || cell.afterAvailable);
      const kind = classify(cell.beforeOutcome, cell.afterOutcome, available);
      const detail: ApprovalRevisionWarningChange = Object.freeze({
        kind,
        operation: diff.operation,
        scope: diff.scope,
        scopeId: diff.scopeId,
        setting,
        rowKey: row.rowKey,
        kindOfMember: row.kind,
        itemId: row.itemId,
        name: row.name,
        repo: row.repo,
        path: row.path,
        server: row.server,
        membershipChange: row.membershipChange,
        beforePresent: row.membershipChange !== "added",
        afterPresent: row.membershipChange !== "removed",
        beforeVersion: row.beforeVersion,
        afterVersion: row.afterVersion,
        beforeOutcome: cell.beforeOutcome,
        afterOutcome: cell.afterOutcome,
        beforeReason: cell.beforeReason,
        afterReason: cell.afterReason,
      });
      buckets[kind].push(detail);
      if (row.membershipChange === "added") membersAdded.push(detail);
      if (row.membershipChange === "removed") membersRemoved.push(detail);
    }

    const frozen = {} as Record<
      ApprovalRevisionWarningChangeKind,
      readonly ApprovalRevisionWarningChange[]
    >;
    const counts = {} as Record<ApprovalRevisionWarningChangeKind, number>;
    for (const key of Object.keys(
      buckets,
    ) as ApprovalRevisionWarningChangeKind[]) {
      frozen[key] = Object.freeze(buckets[key]);
      counts[key] = buckets[key].length;
    }
    bySetting[setting] = Object.freeze({
      setting,
      newWarning: frozen["new-warning"],
      stillWarning: frozen["still-warning"],
      warningEnded: frozen["warning-ended"],
      replacedByQuestion: frozen["replaced-by-question"],
      replacedByPause: frozen["replaced-by-pause"],
      otherOutcome: frozen["other-outcome"],
      noWarning: frozen["no-warning"],
      unavailable: frozen.unavailable,
      membersAdded: Object.freeze(membersAdded),
      membersRemoved: Object.freeze(membersRemoved),
      counts: Object.freeze(counts),
    });
  }

  return Object.freeze({
    operation: diff.operation,
    scope: diff.scope,
    scopeId: diff.scopeId,
    settings: diff.settings,
    bySetting: Object.freeze(bySetting),
    unresolved: diff.unresolved,
  });
}
