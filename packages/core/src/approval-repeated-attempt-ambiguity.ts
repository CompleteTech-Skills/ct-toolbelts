/** Read-only summary of repeat attempts in validated approval stage lists. */

import type { ApprovalOutcome } from "./approval-decisions.ts";
import {
  compareApprovalDownloadLoadStages,
  type ApprovalStageItem,
  type ApprovalStageLists,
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

export type RepeatedAttemptOperation = "download" | "load";

export interface RepeatedAttemptDecisionMismatch {
  readonly operation: RepeatedAttemptOperation;
  readonly kind: "skill" | "tool";
  readonly itemId: string;
  readonly version: string;
  readonly displayedOutcome: ApprovalOutcome;
  readonly directOutcome: ApprovalOutcome;
  readonly count: number;
  readonly outcomeChanged: boolean;
  readonly reasonChangedCount: number;
  readonly requiresHumanApprovalChangedCount: number;
}

export interface ApprovalRepeatedAttemptReconciliationGroup {
  readonly kind: "skill" | "tool";
  readonly itemId: string;
  readonly version: string;
  readonly displayed: ApprovalRepeatedAttemptGroup;
  readonly direct: ApprovalRepeatedAttemptGroup;
  readonly classificationChanged: boolean;
  readonly interchangeabilityChanged: boolean;
  readonly decisionMismatchCount: number;
  readonly outcomeMismatchCount: number;
  readonly mismatches: readonly RepeatedAttemptDecisionMismatch[];
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function stageBuckets(
  items: readonly ApprovalStageItem[],
): Map<string, ApprovalStageItem[]> {
  const result = new Map<string, ApprovalStageItem[]>();
  for (const item of items) {
    const itemKey = identity(item);
    const bucket = result.get(itemKey);
    if (bucket) bucket.push(item);
    else result.set(itemKey, [item]);
  }
  return result;
}

/**
 * Read-only reconciliation comparing displayed repeat-attempt summaries against
 * summaries recomputed from validated direct `decideApproval` results.
 * Does not infer missing evidence, persist approvals, or grant permissions.
 */
export function reconcileApprovalRepeatedAttemptDecisions(
  lists: ApprovalStageLists,
): readonly ApprovalRepeatedAttemptReconciliationGroup[] {
  const rows = compareApprovalDownloadLoadStages(lists);
  const downloadBuckets = stageBuckets(lists.download);
  const loadBuckets = stageBuckets(lists.load);
  const downloadOffsets = new Map<string, number>();
  const loadOffsets = new Map<string, number>();

  const directDownload: ApprovalStageItem[] = [];
  const directLoad: ApprovalStageItem[] = [];
  const mismatchBuckets = new Map<
    string,
    Map<
      string,
      {
        operation: RepeatedAttemptOperation;
        kind: "skill" | "tool";
        itemId: string;
        version: string;
        displayedOutcome: ApprovalOutcome;
        directOutcome: ApprovalOutcome;
        count: number;
        outcomeChanged: boolean;
        reasonChangedCount: number;
        requiresHumanApprovalChangedCount: number;
      }
    >
  >();

  function recordMismatch(
    itemKey: string,
    operation: RepeatedAttemptOperation,
    kind: "skill" | "tool",
    itemId: string,
    version: string,
    original: ApprovalStageItem,
    direct: ApprovalStageItem["decision"],
  ): void {
    const displayedOutcome = original.decision.outcome;
    const directOutcome = direct.outcome;
    const mismatchKey = JSON.stringify([
      operation,
      displayedOutcome,
      directOutcome,
    ]);
    let groupMismatches = mismatchBuckets.get(itemKey);
    if (!groupMismatches) {
      groupMismatches = new Map();
      mismatchBuckets.set(itemKey, groupMismatches);
    }
    let entry = groupMismatches.get(mismatchKey);
    if (!entry) {
      entry = {
        operation,
        kind,
        itemId,
        version,
        displayedOutcome,
        directOutcome,
        count: 0,
        outcomeChanged: displayedOutcome !== directOutcome,
        reasonChangedCount: 0,
        requiresHumanApprovalChangedCount: 0,
      };
      groupMismatches.set(mismatchKey, entry);
    }
    entry.count += 1;
    if (original.decision.reason !== direct.reason) {
      entry.reasonChangedCount += 1;
    }
    if (
      original.decision.requiresHumanApproval !== direct.requiresHumanApproval
    ) {
      entry.requiresHumanApprovalChangedCount += 1;
    }
  }

  for (const row of rows) {
    const itemKey = JSON.stringify([row.kind, row.itemId, row.version]);
    if (row.download !== null) {
      const index = downloadOffsets.get(itemKey) ?? 0;
      downloadOffsets.set(itemKey, index + 1);
      const original = downloadBuckets.get(itemKey)![index]!;
      directDownload.push({ ...original, decision: row.download });
      if (row.downloadDecisionMatchesRule === false) {
        recordMismatch(
          itemKey,
          "download",
          row.kind,
          row.itemId,
          row.version,
          original,
          row.download,
        );
      }
    }
    if (row.load !== null) {
      const index = loadOffsets.get(itemKey) ?? 0;
      loadOffsets.set(itemKey, index + 1);
      const original = loadBuckets.get(itemKey)![index]!;
      directLoad.push({ ...original, decision: row.load });
      if (row.loadDecisionMatchesRule === false) {
        recordMismatch(
          itemKey,
          "load",
          row.kind,
          row.itemId,
          row.version,
          original,
          row.load,
        );
      }
    }
  }

  const displayedByKey = new Map<string, ApprovalRepeatedAttemptGroup>();
  for (const group of summarizeApprovalRepeatedAttemptAmbiguity(lists)) {
    displayedByKey.set(
      JSON.stringify([group.kind, group.itemId, group.version]),
      group,
    );
  }
  const directByKey = new Map<string, ApprovalRepeatedAttemptGroup>();
  for (const group of summarizeApprovalRepeatedAttemptAmbiguity({
    download: directDownload,
    load: directLoad,
  })) {
    directByKey.set(
      JSON.stringify([group.kind, group.itemId, group.version]),
      group,
    );
  }

  const reconciled: ApprovalRepeatedAttemptReconciliationGroup[] = [];
  for (const [itemKey, displayed] of displayedByKey) {
    const direct = directByKey.get(itemKey)!;
    const rawMismatches = [...(mismatchBuckets.get(itemKey)?.values() ?? [])];
    rawMismatches.sort(
      (left, right) =>
        compareStrings(left.operation, right.operation) ||
        compareStrings(left.displayedOutcome, right.displayedOutcome) ||
        compareStrings(left.directOutcome, right.directOutcome),
    );
    const mismatches = Object.freeze(
      rawMismatches.map((entry) => Object.freeze({ ...entry })),
    );
    const decisionMismatchCount = mismatches.reduce(
      (sum, entry) => sum + entry.count,
      0,
    );
    const outcomeMismatchCount = mismatches.reduce(
      (sum, entry) => sum + (entry.outcomeChanged ? entry.count : 0),
      0,
    );
    reconciled.push(
      Object.freeze({
        kind: displayed.kind,
        itemId: displayed.itemId,
        version: displayed.version,
        displayed,
        direct,
        classificationChanged:
          displayed.classification !== direct.classification,
        interchangeabilityChanged:
          (displayed.classification === "interchangeable-repeats") !==
          (direct.classification === "interchangeable-repeats"),
        decisionMismatchCount,
        outcomeMismatchCount,
        mismatches,
      }),
    );
  }

  reconciled.sort(
    (left, right) =>
      compareStrings(left.kind, right.kind) ||
      compareStrings(left.itemId, right.itemId) ||
      compareStrings(left.version, right.version),
  );
  return Object.freeze(reconciled);
}
