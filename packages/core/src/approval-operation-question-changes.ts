/** Read-only per-member account of approval questions across operation revisions. */

import type {
  ApprovalOperation,
  ApprovalScope,
  ApprovalSetting,
} from "./approval-decisions.ts";
import {
  compareApprovalRevisionQuestions,
  type ApprovalRevisionQuestionDiff,
  type ApprovalRevisionQuestionUnresolved,
  type CompareApprovalRevisionQuestionsInput,
} from "./approval-revision-question-diff.ts";

export type ApprovalOperationQuestionMovement =
  "arose" | "cleared" | "remained-question" | "remained-clear" | "unknown";

export interface ApprovalOperationQuestionCell {
  readonly setting: ApprovalSetting;
  readonly movement: ApprovalOperationQuestionMovement;
  readonly questionBefore: boolean | null;
  readonly questionAfter: boolean | null;
  readonly beforeOutcome: string | null;
  readonly afterOutcome: string | null;
  readonly cause: string;
}

export interface ApprovalOperationQuestionMember {
  readonly kind: "skill" | "tool";
  readonly rowKey: string;
  readonly itemId: string;
  readonly name: string;
  readonly repo: string | null;
  readonly path: string | null;
  readonly server: string | null;
  readonly membershipChange: string;
  readonly beforeVersion: string | null;
  readonly afterVersion: string | null;
  readonly bySetting: Readonly<
    Record<ApprovalSetting, ApprovalOperationQuestionCell>
  >;
}

export interface ApprovalOperationQuestionOperation {
  readonly operation: ApprovalOperation;
  readonly scope: ApprovalScope;
  readonly scopeId: string;
  readonly members: readonly ApprovalOperationQuestionMember[];
  readonly unresolved: readonly ApprovalRevisionQuestionUnresolved[];
  readonly comparison: ApprovalRevisionQuestionDiff;
}

export interface ApprovalOperationQuestionChangesInput {
  readonly comparisons: Readonly<
    Partial<Record<ApprovalOperation, CompareApprovalRevisionQuestionsInput>>
  >;
}

export interface ApprovalOperationQuestionChanges {
  readonly scope: ApprovalScope | null;
  readonly scopeId: string | null;
  readonly operations: readonly ApprovalOperationQuestionOperation[];
}

const OPERATIONS: readonly ApprovalOperation[] = Object.freeze([
  "search",
  "download",
  "load",
  "unload",
]);
const SETTINGS: readonly ApprovalSetting[] = Object.freeze([
  "one-time",
  "one-time-plus-updates",
  "never-ask",
]);

function movement(transition: string): ApprovalOperationQuestionMovement {
  if (transition === "appeared") return "arose";
  if (transition === "disappeared") return "cleared";
  if (transition === "stayed-question") return "remained-question";
  if (transition === "stayed-clear") return "remained-clear";
  return "unknown";
}

/** Compose independent before/after revision comparisons without sharing facts across operations. */
export function compareApprovalOperationQuestionChanges(
  input: ApprovalOperationQuestionChangesInput,
): ApprovalOperationQuestionChanges {
  if (
    input === null ||
    typeof input !== "object" ||
    input.comparisons === null ||
    typeof input.comparisons !== "object"
  ) {
    throw new TypeError("Operation comparisons are required.");
  }

  const results: ApprovalOperationQuestionOperation[] = [];
  let sharedScope: ApprovalScope | null = null;
  let sharedScopeId: string | null = null;
  for (const operation of OPERATIONS) {
    const comparisonInput = input.comparisons[operation];
    if (comparisonInput === undefined) continue;
    const comparison = compareApprovalRevisionQuestions(comparisonInput);
    if (comparison.operation !== operation) {
      throw new RangeError(
        `The ${operation} comparison contains a different operation.`,
      );
    }
    if (
      sharedScope !== null &&
      (comparison.scope !== sharedScope || comparison.scopeId !== sharedScopeId)
    ) {
      throw new RangeError(
        "Operation comparisons must use the same scope and scopeId.",
      );
    }
    sharedScope = comparison.scope;
    sharedScopeId = comparison.scopeId;

    const members = comparison.rows.map((row) => {
      const bySetting = {} as Record<
        ApprovalSetting,
        ApprovalOperationQuestionCell
      >;
      for (const setting of SETTINGS) {
        const cell = row.settings[setting];
        bySetting[setting] = Object.freeze({
          setting,
          movement: movement(cell.transition),
          questionBefore: cell.questionBefore,
          questionAfter: cell.questionAfter,
          beforeOutcome: cell.beforeOutcome,
          afterOutcome: cell.afterOutcome,
          cause: cell.cause,
        });
      }
      return Object.freeze({
        kind: row.kind,
        rowKey: row.rowKey,
        itemId: row.itemId,
        name: row.name,
        repo: row.repo,
        path: row.path,
        server: row.server,
        membershipChange: row.membershipChange,
        beforeVersion: row.beforeVersion,
        afterVersion: row.afterVersion,
        bySetting: Object.freeze(bySetting),
      });
    });
    results.push(
      Object.freeze({
        operation,
        scope: comparison.scope,
        scopeId: comparison.scopeId,
        members: Object.freeze(members),
        unresolved: comparison.unresolved,
        comparison,
      }),
    );
  }

  return Object.freeze({
    scope: sharedScope,
    scopeId: sharedScopeId,
    operations: Object.freeze(results),
  });
}
