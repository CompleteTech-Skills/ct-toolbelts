/**
 * Read-only view helper explaining proposed source settings and daily request
 * limits alongside destination addresses in the source review inbox.
 *
 * Uses buildSourceReviewPolicyComparison over caller-supplied snapshots.
 * Never records intentions, fetches updates, or changes connector state.
 *
 * HOLD pending #71.
 */

import type {
  SourceEntry,
  SourceState,
} from "../../connectors/src/source-list.ts";
import { el, type ViewNode } from "./picker-view.ts";
import {
  buildSourceReviewPolicyComparison,
  type SourceReviewLimitChange,
  type SourceReviewPolicyChange,
  type SourceReviewPolicyRow,
} from "./source-review-policy-comparison.ts";

export type SourceInboxLimitDetailsOptions = {
  /** Baseline active source state currently in use (never mutated). */
  readonly activeState: SourceState;
  /** Previous proposed or baseline state used to detect withdrawn proposals. */
  readonly previousState: SourceState;
  /** Proposed source state currently displayed for review. */
  readonly proposedState: SourceState;
  /** Optional read-only opt-in source IDs for LobeHub proposal labels. */
  readonly optIns?: ReadonlySet<string>;
};

function indexById(entries: readonly SourceEntry[]): Map<string, SourceEntry> {
  return new Map(entries.map((entry) => [entry.id, entry]));
}

export function formatSaveResultsValue(saveResults: boolean): string {
  return saveResults
    ? "Saved locally (enabled)"
    : "Not saved locally (disabled)";
}

export function formatDailyLimitValue(dailyLimit: number | undefined): string {
  return dailyLimit === undefined
    ? "Omitted (no numeric daily request limit configured)"
    : `${dailyLimit} requests per day`;
}

function formatSaveResultsChange(change: SourceReviewPolicyChange): string {
  switch (change) {
    case "enabled":
      return "Would enable local result saving";
    case "disabled":
      return "Would disable local result saving";
    case "unchanged":
      return "Unchanged";
  }
}

function formatLimitChange(change: SourceReviewLimitChange): string {
  switch (change) {
    case "changed":
      return "Would change daily request limit";
    case "omitted":
      return "Would omit numeric daily request limit";
    case "unchanged":
      return "Unchanged";
  }
}

function rowSummary(
  row: SourceReviewPolicyRow,
  renamedWithSameDestination: boolean,
): string {
  if (row.status === "withdrawn") {
    return "Withdrawn proposal (no longer waiting for review); values shown below are from the withdrawn proposal.";
  }
  if (row.status === "resolved") {
    return "Proposal resolved; no longer waiting for review.";
  }
  const settingsChanged =
    row.saveResultsChange !== "unchanged" || row.limitChange !== "unchanged";
  if (row.sourceChange === "new-source") {
    return "New source proposal; review destination, local result saving, and daily request limit before deciding.";
  }
  if (renamedWithSameDestination && settingsChanged) {
    return "Renamed with the same destination; local result saving or daily request limit would also change.";
  }
  if (renamedWithSameDestination) {
    return "Renamed with the same destination; result saving and daily request limit are unchanged.";
  }
  if (!row.addressChanged && settingsChanged) {
    return "Settings-only change (destination unchanged).";
  }
  if (row.addressChanged && settingsChanged) {
    return "Destination and settings would both change.";
  }
  if (row.addressChanged) {
    return "Destination would change; result saving and daily request limit are unchanged.";
  }
  return "Result saving and daily request limit are unchanged.";
}

function renderDestinationNodes(
  row: SourceReviewPolicyRow,
  activeEntry: SourceEntry | undefined,
  proposedEntry: SourceEntry | undefined,
  renamedWithSameDestination: boolean,
): ViewNode[] {
  if (activeEntry !== undefined && proposedEntry !== undefined) {
    if (row.addressChanged) {
      return [
        el(
          "p",
          {},
          "Current destination: ",
          el("code", {}, activeEntry.baseUrl),
          " — Proposed destination: ",
          el("code", {}, proposedEntry.baseUrl),
        ),
      ];
    }
    if (renamedWithSameDestination) {
      return [
        el(
          "p",
          {},
          "Renamed with the same destination: ",
          el("strong", {}, activeEntry.name),
          " -> ",
          el("strong", {}, proposedEntry.name),
          " (",
          el("code", {}, activeEntry.baseUrl),
          ")",
        ),
      ];
    }
    return [
      el(
        "p",
        {},
        "Destination unchanged: ",
        el("code", {}, activeEntry.baseUrl),
      ),
    ];
  }
  if (proposedEntry !== undefined) {
    return [
      el(
        "p",
        {},
        "Proposed destination: ",
        el("code", {}, proposedEntry.baseUrl),
      ),
    ];
  }
  return [];
}

function renderPolicyRow(
  row: SourceReviewPolicyRow,
  activeById: ReadonlyMap<string, SourceEntry>,
  proposedWaitingById: ReadonlyMap<string, SourceEntry>,
  previousWaitingById: ReadonlyMap<string, SourceEntry>,
): ViewNode {
  const activeEntry = activeById.get(row.sourceId);
  const proposedEntry =
    proposedWaitingById.get(row.sourceId) ??
    previousWaitingById.get(row.sourceId);
  const renamedWithSameDestination =
    activeEntry !== undefined &&
    proposedEntry !== undefined &&
    activeEntry.name !== proposedEntry.name &&
    !row.addressChanged;

  const currentSaveText =
    row.current === null
      ? "Not currently configured"
      : formatSaveResultsValue(row.current.saveResults);
  const proposedSaveText = `${formatSaveResultsValue(row.proposed.saveResults)} (${formatSaveResultsChange(row.saveResultsChange)})`;

  const currentLimitText =
    row.current === null
      ? "Not currently configured"
      : formatDailyLimitValue(row.current.dailyLimit);
  const proposedLimitText = `${formatDailyLimitValue(row.proposed.dailyLimit)} (${formatLimitChange(row.limitChange)})`;

  return el(
    "li",
    {},
    el("strong", {}, row.name),
    " (",
    el("code", {}, row.sourceId),
    `) — ${row.statusLabel}`,
    ...renderDestinationNodes(
      row,
      activeEntry,
      proposedEntry,
      renamedWithSameDestination,
    ),
    el("p", {}, rowSummary(row, renamedWithSameDestination)),
    el(
      "dl",
      {},
      el("dt", {}, "Current status"),
      el("dd", {}, row.currentStatusLabel ?? "Not currently configured"),
      el("dt", {}, "Proposed status"),
      el("dd", {}, row.proposedStatusLabel),
      el("dt", {}, "Current local result saving"),
      el("dd", {}, currentSaveText),
      el("dt", {}, "Proposed local result saving"),
      el("dd", {}, proposedSaveText),
      el("dt", {}, "Current daily request limit"),
      el("dd", {}, currentLimitText),
      el("dt", {}, "Proposed daily request limit"),
      el("dd", {}, proposedLimitText),
    ),
  );
}

/**
 * Render a read-only section explaining proposed local result saving and daily
 * request limit changes alongside source addresses.
 */
export function renderSourceInboxLimitDetails(
  options: SourceInboxLimitDetailsOptions,
): ViewNode {
  const optIns = options.optIns ?? new Set<string>();
  const comparison = buildSourceReviewPolicyComparison(
    options.previousState,
    options.proposedState,
    optIns,
  );
  const activeById = indexById(options.activeState.list.sources);
  const proposedWaitingById = indexById(options.proposedState.waiting);
  const previousWaitingById = indexById(options.previousState.waiting);

  return el(
    "section",
    { "aria-label": "Proposed settings and daily request limits" },
    el(
      "h2",
      {},
      `Proposed settings and daily request limits (revision ${comparison.currentRevision})`,
    ),
    el(
      "p",
      {},
      "Local result saving controls whether search results may be kept on this device. Daily request limits cap requests per day; an omitted limit is distinct from a numeric limit.",
    ),
    el(
      "p",
      {},
      "Inspecting these settings does not record a review intention, send update requests, or change connector configuration.",
    ),
    ...(comparison.rows.length > 0
      ? [
          el(
            "ul",
            {},
            ...comparison.rows.map((row) =>
              renderPolicyRow(
                row,
                activeById,
                proposedWaitingById,
                previousWaitingById,
              ),
            ),
          ),
        ]
      : [
          el(
            "p",
            {},
            `No proposed source settings or daily request limits to compare at revision ${comparison.currentRevision}.`,
          ),
        ]),
  );
}
