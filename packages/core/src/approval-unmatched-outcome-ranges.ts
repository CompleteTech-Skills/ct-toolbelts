/** Read-only unmatched outcome bounds for repeated approval stage attempts. */

import type { ApprovalOutcome } from "./approval-decisions.ts";
import {
  compareApprovalDownloadLoadStages,
  type ApprovalStageItem,
  type ApprovalStageLists,
} from "./approval-download-load-stages.ts";
import type { RepeatedAttemptKind } from "./approval-repeated-attempt-ambiguity.ts";

export interface UnmatchedOutcomeRange {
  readonly outcome: ApprovalOutcome;
  readonly attempts: number;
  readonly minUnmatched: number;
  readonly maxUnmatched: number;
}

export interface ApprovalUnmatchedOutcomeRangeGroup {
  readonly kind: "skill" | "tool";
  readonly itemId: string;
  readonly version: string;
  readonly classification: RepeatedAttemptKind;
  readonly pairedAttempts: number;
  readonly downloadAttempts: number;
  readonly loadAttempts: number;
  readonly downloadUnmatchedAttempts: number;
  readonly loadUnmatchedAttempts: number;
  readonly unmatchedAttempts: number;
  readonly download: readonly UnmatchedOutcomeRange[];
  readonly load: readonly UnmatchedOutcomeRange[];
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function identity(item: ApprovalStageItem): string {
  return JSON.stringify([item.kind, item.itemId, item.version]);
}

function hasDifferentOutcomes(items: readonly ApprovalStageItem[]): boolean {
  return new Set(items.map((item) => item.decision.outcome)).size > 1;
}

function outcomeRanges(
  items: readonly ApprovalStageItem[],
  unmatchedTotal: number,
): readonly UnmatchedOutcomeRange[] {
  const counts = new Map<ApprovalOutcome, number>();
  for (const item of items) {
    counts.set(
      item.decision.outcome,
      (counts.get(item.decision.outcome) ?? 0) + 1,
    );
  }
  const total = items.length;
  return Object.freeze(
    [...counts]
      .sort(([left], [right]) => compareStrings(left, right))
      .map(([outcome, attempts]) =>
        Object.freeze({
          outcome,
          attempts,
          minUnmatched: Math.max(0, unmatchedTotal - (total - attempts)),
          maxUnmatched: Math.min(attempts, unmatchedTotal),
        }),
      ),
  );
}

/**
 * Compute read-only minimum and maximum unmatched counts for each outcome on
 * each side of a maximum pairing across validated download and load stage
 * lists. Exact kind, item identity, and version remain separate. Input order
 * is ignored, ambiguity is preserved even when bounds coincide, and no
 * permission, stored record, or new decision is produced.
 */
export function summarizeApprovalUnmatchedOutcomeRanges(
  lists: ApprovalStageLists,
): readonly ApprovalUnmatchedOutcomeRangeGroup[] {
  // Reuse the stage comparison validator so mismatched operations, item IDs,
  // or versions are rejected before grouping.
  compareApprovalDownloadLoadStages(lists);

  const groups = new Map<
    string,
    { download: ApprovalStageItem[]; load: ApprovalStageItem[] }
  >();
  for (const [operation, items] of [
    ["download", lists.download],
    ["load", lists.load],
  ] as const) {
    for (const item of items) {
      const itemKey = identity(item);
      let group = groups.get(itemKey);
      if (!group) {
        group = { download: [], load: [] };
        groups.set(itemKey, group);
      }
      group[operation].push(item);
    }
  }

  const result: ApprovalUnmatchedOutcomeRangeGroup[] = [];
  for (const group of groups.values()) {
    const sample = group.download[0] ?? group.load[0]!;
    const downloadCount = group.download.length;
    const loadCount = group.load.length;
    const pairedAttempts = Math.min(downloadCount, loadCount);
    const downloadUnmatchedAttempts = downloadCount - pairedAttempts;
    const loadUnmatchedAttempts = loadCount - pairedAttempts;
    const unmatchedAttempts = downloadUnmatchedAttempts + loadUnmatchedAttempts;
    const repeated = downloadCount > 1 || loadCount > 1;
    const ambiguous =
      repeated &&
      downloadCount > 0 &&
      loadCount > 0 &&
      (hasDifferentOutcomes(group.download) ||
        hasDifferentOutcomes(group.load));
    const classification: RepeatedAttemptKind =
      downloadCount === 0 || loadCount === 0
        ? "unmatched"
        : ambiguous
          ? "ambiguous-repeats"
          : repeated
            ? "interchangeable-repeats"
            : "unique-pair";
    result.push(
      Object.freeze({
        kind: sample.kind,
        itemId: sample.itemId,
        version: sample.version,
        classification,
        pairedAttempts,
        downloadAttempts: downloadCount,
        loadAttempts: loadCount,
        downloadUnmatchedAttempts,
        loadUnmatchedAttempts,
        unmatchedAttempts,
        download: outcomeRanges(group.download, downloadUnmatchedAttempts),
        load: outcomeRanges(group.load, loadUnmatchedAttempts),
      }),
    );
  }

  result.sort(
    (left, right) =>
      compareStrings(left.kind, right.kind) ||
      compareStrings(left.itemId, right.itemId) ||
      compareStrings(left.version, right.version),
  );
  return Object.freeze(result);
}
