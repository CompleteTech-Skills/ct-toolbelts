/** Read-only reason summary for repeated approval stage attempts. */

import {
  decideApproval,
  type ApprovalDecision,
  type ApprovalOutcome,
} from "./approval-decisions.ts";
import type {
  ApprovalStageItem,
  ApprovalStageLists,
} from "./approval-download-load-stages.ts";

export interface ApprovalRepeatReasonAttempt {
  /** Zero-based position in the supplied operation list. */
  readonly position: number;
  readonly decision: ApprovalDecision;
}

export interface ApprovalRepeatReasonGroup {
  readonly operation: "download" | "load";
  readonly scope: ApprovalStageItem["facts"]["scope"];
  readonly scopeId: string;
  readonly kind: ApprovalStageItem["kind"];
  readonly itemId: string;
  readonly version: string;
  readonly outcomeCounts: readonly {
    readonly outcome: ApprovalOutcome;
    readonly attempts: number;
  }[];
  /** Attempts share a bucket only when outcome, reason, and review need match. */
  readonly reasons: readonly {
    readonly outcome: ApprovalOutcome;
    readonly reason: string;
    readonly requiresHumanApproval: boolean;
    readonly attempts: readonly ApprovalRepeatReasonAttempt[];
  }[];
}

function key(operation: "download" | "load", item: ApprovalStageItem): string {
  return JSON.stringify([
    operation,
    item.facts.scope,
    item.facts.scopeId,
    item.kind,
    item.itemId,
    item.version,
  ]);
}

/**
 * Re-evaluate every supplied attempt and group exact operation/scope/item/
 * version matches. Positions refer to the original download or load list.
 */
export function summarizeApprovalRepeatReasons(
  lists: ApprovalStageLists,
): readonly ApprovalRepeatReasonGroup[] {
  const groups = new Map<
    string,
    {
      operation: "download" | "load";
      item: ApprovalStageItem;
      attempts: ApprovalRepeatReasonAttempt[];
    }
  >();

  for (const [operation, items] of [
    ["download", lists.download],
    ["load", lists.load],
  ] as const) {
    items.forEach((item, position) => {
      const groupKey = key(operation, item);
      let group = groups.get(groupKey);
      if (!group) {
        group = { operation, item, attempts: [] };
        groups.set(groupKey, group);
      }
      group.attempts.push({ position, decision: decideApproval(item.facts) });
    });
  }

  return Object.freeze(
    [...groups.values()].map(({ operation, item, attempts }) => {
      const outcomeCounts = new Map<ApprovalOutcome, number>();
      const reasons = new Map<
        string,
        {
          outcome: ApprovalOutcome;
          reason: string;
          requiresHumanApproval: boolean;
          attempts: ApprovalRepeatReasonAttempt[];
        }
      >();
      for (const attempt of attempts) {
        const decision = attempt.decision;
        outcomeCounts.set(
          decision.outcome,
          (outcomeCounts.get(decision.outcome) ?? 0) + 1,
        );
        const reasonKey = JSON.stringify([
          decision.outcome,
          decision.reason,
          decision.requiresHumanApproval,
        ]);
        let reason = reasons.get(reasonKey);
        if (!reason) {
          reason = {
            outcome: decision.outcome,
            reason: decision.reason,
            requiresHumanApproval: decision.requiresHumanApproval,
            attempts: [],
          };
          reasons.set(reasonKey, reason);
        }
        reason.attempts.push(attempt);
      }
      return Object.freeze({
        operation,
        scope: item.facts.scope,
        scopeId: item.facts.scopeId,
        kind: item.kind,
        itemId: item.itemId,
        version: item.version,
        outcomeCounts: Object.freeze(
          [...outcomeCounts]
            .sort(([left], [right]) => left.localeCompare(right))
            .map(([outcome, count]) =>
              Object.freeze({ outcome, attempts: count }),
            ),
        ),
        reasons: Object.freeze(
          [...reasons.values()].map((reason) =>
            Object.freeze({
              ...reason,
              attempts: Object.freeze(reason.attempts),
            }),
          ),
        ),
      });
    }),
  );
}
