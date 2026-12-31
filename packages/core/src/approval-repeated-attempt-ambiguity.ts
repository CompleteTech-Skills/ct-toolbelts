/** Read-only summary of repeat attempts in validated approval stage lists. */

import type { ApprovalOutcome } from "./approval-decisions.ts";
import type {
  ApprovalStageItem,
  ApprovalStageLists,
} from "./approval-download-load-stages.ts";

export type RepeatedAttemptKind =
  "unique-pair" | "interchangeable-repeats" | "ambiguous-repeats" | "unmatched";

export interface RepeatedAttemptOutcomeCount {
  readonly outcome: ApprovalOutcome;
  readonly attempts: number;
  /** Null when outcome differences make the unmatched decision unknowable. */
  readonly unmatchedAttempts: number | null;
}

export interface ApprovalRepeatedAttemptGroup {
  readonly kind: "skill" | "tool";
  readonly itemId: string;
  readonly version: string;
  readonly classification: RepeatedAttemptKind;
  readonly download: readonly RepeatedAttemptOutcomeCount[];
  readonly load: readonly RepeatedAttemptOutcomeCount[];
  readonly unmatchedAttempts: number;
}

function identity(item: ApprovalStageItem): string {
  return JSON.stringify([item.kind, item.itemId, item.version]);
}

function outcomeCounts(
  items: readonly ApprovalStageItem[],
  unmatched: number | null,
  everyAttemptUnmatched = false,
): readonly RepeatedAttemptOutcomeCount[] {
  const counts = new Map<ApprovalOutcome, number>();
  for (const item of items) {
    counts.set(
      item.decision.outcome,
      (counts.get(item.decision.outcome) ?? 0) + 1,
    );
  }
  return Object.freeze(
    [...counts]
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([outcome, attempts]) =>
        Object.freeze({
          outcome,
          attempts,
          unmatchedAttempts:
            unmatched === null
              ? null
              : everyAttemptUnmatched
                ? attempts
                : attempts === items.length
                  ? unmatched
                  : 0,
        }),
      ),
  );
}

function hasDifferentOutcomes(items: readonly ApprovalStageItem[]): boolean {
  return new Set(items.map((item) => item.decision.outcome)).size > 1;
}

/**
 * Summarize repeated download and load attempts without pairing individual
 * retries. Counts come from the supplied stage decisions; input order is ignored.
 */
export function summarizeApprovalRepeatedAttemptAmbiguity(
  lists: ApprovalStageLists,
): readonly ApprovalRepeatedAttemptGroup[] {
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

  const result: ApprovalRepeatedAttemptGroup[] = [];
  for (const group of groups.values()) {
    const sample = group.download[0] ?? group.load[0]!;
    const downloadCount = group.download.length;
    const loadCount = group.load.length;
    const unmatchedAttempts = Math.abs(downloadCount - loadCount);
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
        download: outcomeCounts(
          group.download,
          ambiguous
            ? null
            : loadCount === 0
              ? downloadCount
              : downloadCount > loadCount
                ? unmatchedAttempts
                : 0,
          loadCount === 0,
        ),
        load: outcomeCounts(
          group.load,
          ambiguous
            ? null
            : downloadCount === 0
              ? loadCount
              : loadCount > downloadCount
                ? unmatchedAttempts
                : 0,
          downloadCount === 0,
        ),
        unmatchedAttempts:
          classification === "unmatched"
            ? downloadCount + loadCount
            : unmatchedAttempts,
      }),
    );
  }
  return Object.freeze(result);
}
