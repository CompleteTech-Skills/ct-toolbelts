/**
 * Compare waiting source policies across caller-supplied SourceState snapshots.
 * Rows are matched by source ID, include withdrawn proposals, and describe
 * configured result saving and request limits without fetching or changing
 * connector state.
 */

import type {
  SourceEntry,
  SourceState,
} from "../../connectors/src/source-list.ts";
import { activeEnabledLabel, enabledLabel } from "./source-entry-labels.ts";

export type SourceReviewPolicy = {
  readonly saveResults: boolean;
  readonly dailyLimit: number | undefined;
};

export type SourceReviewPolicyChange = "unchanged" | "enabled" | "disabled";

export type SourceReviewLimitChange = "unchanged" | "changed" | "omitted";

export type SourceReviewPolicyRow = {
  readonly sourceId: string;
  readonly name: string;
  readonly status: "waiting" | "withdrawn" | "resolved";
  readonly statusLabel: string;
  readonly sourceChange: "new-source" | "existing-source";
  readonly current: SourceReviewPolicy | null;
  readonly proposed: SourceReviewPolicy;
  readonly currentStatusLabel: string | null;
  readonly proposedStatusLabel: string;
  readonly addressChanged: boolean;
  readonly limitChange: SourceReviewLimitChange;
  readonly saveResultsChange: SourceReviewPolicyChange;
};

export type SourceReviewPolicyComparison = {
  readonly currentRevision: number;
  readonly rows: readonly SourceReviewPolicyRow[];
};

function policy(entry: SourceEntry): SourceReviewPolicy {
  return {
    saveResults: entry.saveResults,
    dailyLimit: entry.dailyLimit,
  };
}

function comparePolicy(
  current: SourceReviewPolicy | null,
  proposed: SourceReviewPolicy,
): Pick<SourceReviewPolicyRow, "limitChange" | "saveResultsChange"> {
  const limitChange: SourceReviewLimitChange =
    current?.dailyLimit === proposed.dailyLimit
      ? "unchanged"
      : proposed.dailyLimit === undefined
        ? "omitted"
        : "changed";
  const saveResultsChange: SourceReviewPolicyChange =
    (current?.saveResults ?? false) === proposed.saveResults
      ? "unchanged"
      : proposed.saveResults
        ? "enabled"
        : "disabled";
  return { limitChange, saveResultsChange };
}

function indexById(entries: readonly SourceEntry[]): Map<string, SourceEntry> {
  return new Map(entries.map((entry) => [entry.id, entry]));
}

function makeRow(
  proposedEntry: SourceEntry,
  status: SourceReviewPolicyRow["status"],
  activeById: ReadonlyMap<string, SourceEntry>,
  optIns: ReadonlySet<string>,
): SourceReviewPolicyRow {
  const active = activeById.get(proposedEntry.id) ?? null;
  const current = active === null ? null : policy(active);
  const proposed = policy(proposedEntry);
  return {
    sourceId: proposedEntry.id,
    name: proposedEntry.name,
    status,
    statusLabel:
      status === "waiting"
        ? "Waiting for review"
        : status === "withdrawn"
          ? "Proposal withdrawn"
          : "Proposal resolved",
    sourceChange: active === null ? "new-source" : "existing-source",
    current,
    proposed,
    currentStatusLabel: active === null ? null : activeEnabledLabel(active),
    proposedStatusLabel: enabledLabel(proposedEntry, optIns),
    addressChanged: active !== null && active.baseUrl !== proposedEntry.baseUrl,
    ...comparePolicy(current, proposed),
  };
}

/** Compare two local snapshots; current waiting order is retained by source ID. */
export function buildSourceReviewPolicyComparison(
  previous: SourceState,
  current: SourceState,
  optIns: ReadonlySet<string> = new Set(),
): SourceReviewPolicyComparison {
  const activeById = indexById(current.list.sources);
  const currentWaitingById = indexById(current.waiting);
  const rows = current.waiting.map((entry) =>
    makeRow(entry, "waiting", activeById, optIns),
  );

  for (const previousEntry of previous.waiting) {
    if (!currentWaitingById.has(previousEntry.id)) {
      rows.push(
        makeRow(
          previousEntry,
          activeById.has(previousEntry.id) ? "resolved" : "withdrawn",
          activeById,
          optIns,
        ),
      );
    }
  }

  return { currentRevision: current.list.revision, rows };
}
