/**
 * Read-only offline review helper that builds a per-destination history across
 * three source list copies: the built-in list, the last good saved revision,
 * and a pending proposal. Reuses existing source-list fallback and review
 * models without fetching updates, mutating inputs, or changing settings.
 */

import {
  BUILT_IN_SOURCES,
  type ConnectorType,
  type SourceEntry,
  type SourceList,
  type SourceState,
} from "../../connectors/src/source-list.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";
import {
  summarizeSourceChanges,
  type SourceChangeSummary,
} from "./source-change-view.ts";
import { activeEnabledLabel, enabledLabel } from "./source-entry-labels.ts";
import {
  summarizeSourceFallback,
  type SourceFallbackSummary,
  type SourceListOutcome,
} from "./source-fallback-review.ts";

export type SourceCopyKind = "built-in" | "saved" | "proposal";
export type ActiveCopyKind = "built-in" | "saved" | "updated";
export type SavedCopyState = "absent" | "present" | "unreadable";
export type UpdateReviewStatus =
  "none" | "pending" | "rejected" | "damaged" | "unchanged";

export type DestinationMoveStatus =
  | "stable"
  | "pending-move"
  | "reverted-move"
  | "applied-move"
  | "added-in-saved"
  | "added-in-proposal"
  | "removed-from-proposal";

export type DestinationMoveTransitionStatus =
  "applied" | "pending" | "reverted";

export type SourceFallbackOriginInput = {
  /** Built-in baseline source list; defaults to BUILT_IN_SOURCES. */
  readonly builtIn?: SourceList;
  /** Last good saved revision, or null/undefined when no saved copy exists. */
  readonly saved?: SourceState | null;
  /** Current effective outcome produced offline (never mutated). */
  readonly current: SourceListOutcome;
  /** Optional explicit pending proposal list (for tracking moves/removals across full lists). */
  readonly proposedList?: SourceList | null;
  /** Optional explicit status when caller classified a damaged or rejected proposal. */
  readonly proposalStatus?: UpdateReviewStatus;
  /** Optional plain-text diagnostic describing a damaged or rejected proposal. */
  readonly proposalNote?: string;
  /** Optional prior outcome used to explain whether a later refresh changed the active revision. */
  readonly previous?: SourceListOutcome;
  /** Whether the caller supplied a fetch operation for this load. */
  readonly refreshAttempted?: boolean;
  /** Optional read-only opt-in IDs for labeling pending entries. */
  readonly optIns?: ReadonlySet<string>;
};

export type DestinationAppearance = {
  readonly copy: SourceCopyKind;
  readonly revision: number | null;
  readonly sourceId: string;
  readonly name: string;
  readonly connector: ConnectorType;
  readonly baseUrl: string;
  readonly enabled: boolean;
  readonly enabledLabel: string;
  readonly isActive: boolean;
};

export type DestinationMove = {
  readonly baseUrl: string;
  readonly fromCopy: SourceCopyKind;
  readonly fromRevision: number | null;
  readonly fromSourceId: string;
  readonly fromName: string;
  readonly toCopy: SourceCopyKind;
  readonly toRevision: number | null;
  readonly toSourceId: string;
  readonly toName: string;
  readonly sameDisplayName: boolean;
  readonly status: DestinationMoveTransitionStatus;
  readonly explanation: string;
};

export type DestinationHistoryEntry = {
  readonly baseUrl: string;
  readonly appearances: readonly DestinationAppearance[];
  readonly distinctSourceIds: readonly string[];
  readonly distinctNames: readonly string[];
  readonly moveStatus: DestinationMoveStatus;
  readonly moves: readonly DestinationMove[];
};

export type NameCopyAppearance = {
  readonly copy: SourceCopyKind;
  readonly revision: number | null;
  readonly sourceId: string;
  readonly baseUrl: string;
  readonly connector: ConnectorType;
  readonly enabledLabel: string;
  readonly lane: "effective" | "proposed" | "baseline";
};

export type DisplayNameDivergence = {
  readonly name: string;
  readonly appearances: readonly NameCopyAppearance[];
  readonly effectiveAddresses: readonly string[];
  readonly proposedAddresses: readonly string[];
  readonly distinctSourceIds: readonly string[];
  readonly hasMultipleDestinations: boolean;
  readonly hasMultipleSourceIds: boolean;
};

export type SourceFallbackOriginReport = {
  readonly activeCopy: ActiveCopyKind;
  readonly activeRevision: number;
  readonly savedCopyState: SavedCopyState;
  readonly updateStatus: UpdateReviewStatus;
  readonly proposalNote: string | null;
  readonly fallback: SourceFallbackSummary;
  readonly changes: SourceChangeSummary;
  readonly activeSources: readonly SourceEntry[];
  readonly proposedSources: readonly SourceEntry[];
  readonly nameDivergences: readonly DisplayNameDivergence[];
  readonly destinationHistory: readonly DestinationHistoryEntry[];
};

function copyLabel(copy: SourceCopyKind): string {
  switch (copy) {
    case "built-in":
      return "Built-in copy";
    case "saved":
      return "Saved copy";
    case "proposal":
      return "Pending proposal";
  }
}

function activeCopyLabel(copy: ActiveCopyKind): string {
  switch (copy) {
    case "built-in":
      return "Built-in copy";
    case "saved":
      return "Last good saved copy";
    case "updated":
      return "Updated revision copy";
  }
}

function savedStateLabel(state: SavedCopyState): string {
  switch (state) {
    case "absent":
      return "No saved copy is present (cold start).";
    case "present":
      return "A last good saved copy is present.";
    case "unreadable":
      return "A saved copy could not be read; the built-in copy is in effect for this session.";
  }
}

function updateStatusLabel(
  status: UpdateReviewStatus,
  revision: number,
): string {
  switch (status) {
    case "none":
      return "No pending or rejected update.";
    case "pending":
      return "A proposal is waiting for review and is not active yet.";
    case "rejected":
      return "Update rejected; the active copy remains in effect.";
    case "damaged":
      return "Damaged proposal rejected; the active copy remains in effect.";
    case "unchanged":
      return `Recovered to an unchanged valid revision (revision ${revision}).`;
  }
}

function sameSourceEntry(left: SourceEntry, right: SourceEntry): boolean {
  const enabledMatches =
    right.connector === "lobehub" ? true : left.enabled === right.enabled;
  return (
    left.id === right.id &&
    left.name === right.name &&
    left.connector === right.connector &&
    left.baseUrl === right.baseUrl &&
    enabledMatches &&
    left.saveResults === right.saveResults &&
    left.dailyLimit === right.dailyLimit
  );
}

function matchesList(left: SourceList, right: SourceList): boolean {
  if (
    left.revision !== right.revision ||
    left.sources.length !== right.sources.length
  ) {
    return false;
  }
  return left.sources.every((entry) =>
    right.sources.some((candidate) => sameSourceEntry(entry, candidate)),
  );
}

function resolveActiveCopy(
  fallback: SourceFallbackSummary,
  builtIn: SourceList,
  saved: SourceState | null | undefined,
  current: SourceListOutcome,
  savedCopyState: SavedCopyState,
): ActiveCopyKind {
  if (savedCopyState === "unreadable") {
    return matchesList(current.state.list, builtIn) ? "built-in" : "updated";
  }
  if (saved !== null && saved !== undefined) {
    if (
      current.state.list.revision > saved.list.revision ||
      fallback.origin === "updated"
    ) {
      return "updated";
    }
    if (
      fallback.origin === "built-in-fallback" ||
      (matchesList(current.state.list, builtIn) &&
        !matchesList(current.state.list, saved.list))
    ) {
      return "built-in";
    }
    return "saved";
  }
  if (fallback.origin === "updated") return "updated";
  return "built-in";
}

function resolveSavedState(
  fallback: SourceFallbackSummary,
  saved: SourceState | null | undefined,
): SavedCopyState {
  if (fallback.savedReadFailed) return "unreadable";
  if (saved === null || saved === undefined) return "absent";
  return "present";
}

function resolveUpdateStatus(
  input: SourceFallbackOriginInput,
  fallback: SourceFallbackSummary,
  proposedSources: readonly SourceEntry[],
): UpdateReviewStatus {
  if (input.proposalStatus !== undefined) {
    return input.proposalStatus;
  }
  const hasFetchFailure =
    fallback.updateFailureCount > (fallback.savedReadFailed ? 1 : 0);
  if (hasFetchFailure) return "rejected";
  if (
    proposedSources.length > 0 ||
    (input.proposedList !== undefined &&
      input.proposedList !== null &&
      input.proposedList.revision > input.current.state.list.revision)
  ) {
    return "pending";
  }
  if (fallback.refreshTransition.kind === "refreshed-unchanged") {
    return "unchanged";
  }
  return "none";
}

function effectiveProposalEntries(
  current: SourceListOutcome,
  proposedList: SourceList | null | undefined,
): readonly SourceEntry[] {
  if (current.state.waiting.length > 0) {
    return current.state.waiting;
  }
  if (proposedList === null || proposedList === undefined) {
    return [];
  }
  const activeById = new Map(
    current.state.list.sources.map((entry) => [entry.id, entry]),
  );
  return proposedList.sources.filter((entry) => {
    const active = activeById.get(entry.id);
    if (active === undefined) return true;
    return (
      active.baseUrl !== entry.baseUrl ||
      active.connector !== entry.connector ||
      active.name !== entry.name ||
      active.enabled !== entry.enabled ||
      active.saveResults !== entry.saveResults ||
      active.dailyLimit !== entry.dailyLimit
    );
  });
}

function isActiveMatch(
  activeEntries: readonly SourceEntry[],
  entry: SourceEntry,
): boolean {
  return activeEntries.some(
    (active) => active.id === entry.id && active.baseUrl === entry.baseUrl,
  );
}

function uniqueStrings(values: readonly string[]): readonly string[] {
  return [...new Set(values)];
}

function buildMoveExplanation(
  move: Omit<DestinationMove, "explanation">,
): string {
  const labelNote = move.sameDisplayName
    ? ` Both entries share the identical display name "${move.fromName}".`
    : ` Display name changed from "${move.fromName}" to "${move.toName}".`;
  switch (move.status) {
    case "pending":
      return `Pending move: ${move.baseUrl} moved from source ID ${move.fromSourceId} (${copyLabel(move.fromCopy)}) to ${move.toSourceId} (${copyLabel(move.toCopy)}).${labelNote}`;
    case "reverted":
      return `Reverted move: ${move.baseUrl} returned from source ID ${move.fromSourceId} (${copyLabel(move.fromCopy)}) back to ${move.toSourceId} (${copyLabel(move.toCopy)}).${labelNote}`;
    case "applied":
      return `Move recorded: ${move.baseUrl} changed from source ID ${move.fromSourceId} (${copyLabel(move.fromCopy)}) to ${move.toSourceId} (${copyLabel(move.toCopy)}).${labelNote}`;
  }
}

function buildDestinationHistory(
  builtIn: SourceList,
  saved: SourceState | null | undefined,
  proposalEntries: readonly SourceEntry[],
  proposalRevision: number | null,
  hasExplicitProposalList: boolean,
  activeSources: readonly SourceEntry[],
  optIns: ReadonlySet<string>,
): readonly DestinationHistoryEntry[] {
  const byUrl = new Map<string, DestinationAppearance[]>();
  const add = (
    copy: SourceCopyKind,
    revision: number | null,
    entry: SourceEntry,
  ): void => {
    const appearance: DestinationAppearance = {
      copy,
      revision,
      sourceId: entry.id,
      name: entry.name,
      connector: entry.connector,
      baseUrl: entry.baseUrl,
      enabled: entry.enabled,
      enabledLabel:
        copy === "proposal"
          ? enabledLabel(entry, optIns)
          : activeEnabledLabel(entry),
      isActive: copy !== "proposal" && isActiveMatch(activeSources, entry),
    };
    const bucket = byUrl.get(entry.baseUrl);
    if (bucket !== undefined) bucket.push(appearance);
    else byUrl.set(entry.baseUrl, [appearance]);
  };

  for (const entry of builtIn.sources) add("built-in", builtIn.revision, entry);
  if (saved !== null && saved !== undefined) {
    for (const entry of saved.list.sources) {
      add("saved", saved.list.revision, entry);
    }
  }
  for (const entry of proposalEntries) {
    add("proposal", proposalRevision, entry);
  }

  const results: DestinationHistoryEntry[] = [];
  for (const baseUrl of [...byUrl.keys()].sort((a, b) => a.localeCompare(b))) {
    const appearances = byUrl.get(baseUrl) ?? [];
    const seenSourceIds = new Set<string>();
    const moves: DestinationMove[] = [];

    let previous: DestinationAppearance | null = null;
    for (const current of appearances) {
      if (previous !== null && previous.sourceId !== current.sourceId) {
        const status: DestinationMoveTransitionStatus =
          current.copy === "proposal"
            ? seenSourceIds.has(current.sourceId)
              ? "reverted"
              : "pending"
            : "applied";
        const moveBase = {
          baseUrl,
          fromCopy: previous.copy,
          fromRevision: previous.revision,
          fromSourceId: previous.sourceId,
          fromName: previous.name,
          toCopy: current.copy,
          toRevision: current.revision,
          toSourceId: current.sourceId,
          toName: current.name,
          sameDisplayName: previous.name === current.name,
          status,
        };
        moves.push({
          ...moveBase,
          explanation: buildMoveExplanation(moveBase),
        });
      }
      seenSourceIds.add(current.sourceId);
      previous = current;
    }

    const hasBuiltIn = appearances.some((item) => item.copy === "built-in");
    const hasSaved = appearances.some((item) => item.copy === "saved");
    const hasProposal = appearances.some((item) => item.copy === "proposal");
    const lastMove = moves.at(-1);

    let moveStatus: DestinationMoveStatus;
    if (lastMove?.status === "reverted") {
      moveStatus = "reverted-move";
    } else if (lastMove?.status === "pending") {
      moveStatus = "pending-move";
    } else if (moves.length > 0) {
      moveStatus = "applied-move";
    } else if (hasExplicitProposalList && !hasProposal) {
      moveStatus = "removed-from-proposal";
    } else if (!hasBuiltIn && !hasSaved && hasProposal) {
      moveStatus = "added-in-proposal";
    } else if (!hasBuiltIn && hasSaved && !hasProposal) {
      moveStatus = "added-in-saved";
    } else {
      moveStatus = "stable";
    }

    results.push({
      baseUrl,
      appearances,
      distinctSourceIds: uniqueStrings(
        appearances.map((item) => item.sourceId),
      ),
      distinctNames: uniqueStrings(appearances.map((item) => item.name)),
      moveStatus,
      moves,
    });
  }

  return results;
}

function buildNameDivergences(
  builtIn: SourceList,
  saved: SourceState | null | undefined,
  proposalEntries: readonly SourceEntry[],
  proposalRevision: number | null,
  activeSources: readonly SourceEntry[],
  optIns: ReadonlySet<string>,
): readonly DisplayNameDivergence[] {
  const byName = new Map<string, NameCopyAppearance[]>();
  const add = (
    copy: SourceCopyKind,
    revision: number | null,
    entry: SourceEntry,
  ): void => {
    const lane: NameCopyAppearance["lane"] =
      copy === "proposal"
        ? "proposed"
        : isActiveMatch(activeSources, entry)
          ? "effective"
          : "baseline";
    const appearance: NameCopyAppearance = {
      copy,
      revision,
      sourceId: entry.id,
      baseUrl: entry.baseUrl,
      connector: entry.connector,
      enabledLabel:
        copy === "proposal"
          ? enabledLabel(entry, optIns)
          : activeEnabledLabel(entry),
      lane,
    };
    const bucket = byName.get(entry.name);
    if (bucket !== undefined) bucket.push(appearance);
    else byName.set(entry.name, [appearance]);
  };

  for (const entry of builtIn.sources) add("built-in", builtIn.revision, entry);
  if (saved !== null && saved !== undefined) {
    for (const entry of saved.list.sources) {
      add("saved", saved.list.revision, entry);
    }
  }
  for (const entry of proposalEntries) {
    add("proposal", proposalRevision, entry);
  }

  const divergences: DisplayNameDivergence[] = [];
  for (const name of [...byName.keys()].sort((a, b) => a.localeCompare(b))) {
    const appearances = byName.get(name) ?? [];
    const distinctUrls = uniqueStrings(appearances.map((item) => item.baseUrl));
    const distinctSourceIds = uniqueStrings(
      appearances.map((item) => item.sourceId),
    );
    const hasMultipleDestinations = distinctUrls.length > 1;
    const hasMultipleSourceIds = distinctSourceIds.length > 1;
    if (!hasMultipleDestinations && !hasMultipleSourceIds) continue;

    divergences.push({
      name,
      appearances,
      effectiveAddresses: uniqueStrings(
        appearances
          .filter((item) => item.lane === "effective")
          .map((item) => item.baseUrl),
      ),
      proposedAddresses: uniqueStrings(
        appearances
          .filter((item) => item.lane === "proposed")
          .map((item) => item.baseUrl),
      ),
      distinctSourceIds,
      hasMultipleDestinations,
      hasMultipleSourceIds,
    });
  }

  return divergences;
}

/**
 * Build a read-only comparison report across the built-in list, last good
 * saved revision, and pending proposal without mutating any input.
 */
export function buildSourceFallbackOriginReport(
  input: SourceFallbackOriginInput,
): SourceFallbackOriginReport {
  const builtIn = input.builtIn ?? BUILT_IN_SOURCES;
  const optIns = input.optIns ?? input.current.optIns ?? new Set<string>();
  const changes = summarizeSourceChanges(input.current.state);
  const fallback = summarizeSourceFallback({
    current: input.current,
    ...(input.previous !== undefined ? { previous: input.previous } : {}),
    ...(input.refreshAttempted !== undefined
      ? { refreshAttempted: input.refreshAttempted }
      : {}),
    reviewSummary: changes,
    optIns,
  });

  const activeSources = input.current.state.list.sources;
  const proposedSources = effectiveProposalEntries(
    input.current,
    input.proposedList,
  );
  const hasExplicitProposalList =
    input.proposedList !== undefined && input.proposedList !== null;
  const proposalRevision =
    input.proposedList?.revision ??
    (proposedSources.length > 0 ? input.current.state.list.revision : null);

  const savedCopyState = resolveSavedState(fallback, input.saved);
  const activeCopy = resolveActiveCopy(
    fallback,
    builtIn,
    input.saved,
    input.current,
    savedCopyState,
  );
  const updateStatus = resolveUpdateStatus(input, fallback, proposedSources);

  const nameDivergences = buildNameDivergences(
    builtIn,
    input.saved,
    proposedSources,
    proposalRevision,
    activeSources,
    optIns,
  );
  const destinationHistory = buildDestinationHistory(
    builtIn,
    input.saved,
    proposedSources,
    proposalRevision,
    hasExplicitProposalList,
    activeSources,
    optIns,
  );

  return {
    activeCopy,
    activeRevision: input.current.state.list.revision,
    savedCopyState,
    updateStatus,
    proposalNote: input.proposalNote ?? null,
    fallback,
    changes,
    activeSources,
    proposedSources,
    nameDivergences,
    destinationHistory,
  };
}

function renderActiveSourceItem(entry: SourceEntry): ViewNode {
  return el(
    "li",
    {},
    el("strong", {}, entry.name),
    " (",
    el("code", {}, entry.id),
    ") — Effective address: ",
    el("code", {}, entry.baseUrl),
    "; Connector: ",
    el("code", {}, entry.connector),
    "; Enabled: ",
    activeEnabledLabel(entry),
    ".",
  );
}

function renderProposedSourceItem(
  entry: SourceEntry,
  optIns: ReadonlySet<string>,
): ViewNode {
  return el(
    "li",
    {},
    el("strong", {}, entry.name),
    " (",
    el("code", {}, entry.id),
    ") — Proposed address: ",
    el("code", {}, entry.baseUrl),
    "; Connector: ",
    el("code", {}, entry.connector),
    "; Proposed status: ",
    enabledLabel(entry, optIns),
    " (not active until approved).",
  );
}

function moveStatusHeading(status: DestinationMoveStatus): string {
  switch (status) {
    case "pending-move":
      return "Pending move";
    case "reverted-move":
      return "Reverted move";
    case "applied-move":
      return "Applied move";
    case "added-in-saved":
      return "Added in saved copy";
    case "added-in-proposal":
      return "Added in pending proposal";
    case "removed-from-proposal":
      return "Removed from pending proposal";
    case "stable":
      return "Stable destination";
  }
}

function renderDivergenceSection(
  divergences: readonly DisplayNameDivergence[],
): ViewNode {
  if (divergences.length === 0) {
    return el(
      "section",
      { "aria-label": "Display name divergences" },
      el("h2", {}, "Display name divergences"),
      el(
        "p",
        {},
        "No display names refer to different destinations or source IDs across the three copies.",
      ),
    );
  }

  return el(
    "section",
    { "aria-label": "Display name divergences" },
    el("h2", {}, "Display name divergences"),
    el(
      "p",
      {},
      "These display names appear with different destinations or source IDs across the built-in copy, saved copy, and pending proposal. Effective and proposed addresses are labeled separately.",
    ),
    ...divergences.map((divergence) =>
      el(
        "section",
        { "aria-label": `Display name ${divergence.name}` },
        el("h3", {}, divergence.name),
        el(
          "ul",
          {},
          ...divergence.appearances.map((item) =>
            el(
              "li",
              {},
              `${copyLabel(item.copy)}`,
              item.revision !== null ? ` (revision ${item.revision})` : "",
              " — ",
              item.lane === "effective"
                ? "Effective address: "
                : item.lane === "proposed"
                  ? "Proposed address: "
                  : "Baseline address: ",
              el("code", {}, item.baseUrl),
              " (source ID: ",
              el("code", {}, item.sourceId),
              ", connector: ",
              el("code", {}, item.connector),
              ", ",
              item.enabledLabel,
              ").",
            ),
          ),
        ),
      ),
    ),
  );
}

function renderDestinationHistorySection(
  history: readonly DestinationHistoryEntry[],
): ViewNode {
  return el(
    "section",
    { "aria-label": "Destination history" },
    el("h2", {}, "Destination history and source ID moves"),
    ...(history.length === 0
      ? [el("p", {}, "No destinations were supplied for comparison.")]
      : history.map((entry) =>
          el(
            "section",
            { "aria-label": `Destination ${entry.baseUrl}` },
            el(
              "h3",
              {},
              el("code", {}, entry.baseUrl),
              ` — ${moveStatusHeading(entry.moveStatus)}`,
            ),
            el(
              "ul",
              {},
              ...entry.appearances.map((item) =>
                el(
                  "li",
                  {},
                  `${copyLabel(item.copy)}`,
                  item.revision !== null ? ` (revision ${item.revision})` : "",
                  ": ",
                  el("strong", {}, item.name),
                  " (",
                  el("code", {}, item.sourceId),
                  ") — ",
                  item.isActive ? "Active" : "Not active",
                  ".",
                ),
              ),
            ),
            ...(entry.moves.length > 0
              ? [
                  el(
                    "ul",
                    {},
                    ...entry.moves.map((move) =>
                      el("li", {}, move.explanation),
                    ),
                  ),
                ]
              : []),
          ),
        )),
  );
}

function buildAnnouncement(report: SourceFallbackOriginReport): string {
  const copy = activeCopyLabel(report.activeCopy);
  const saved =
    report.savedCopyState === "absent"
      ? "no saved copy"
      : report.savedCopyState === "unreadable"
        ? "unreadable saved copy"
        : "saved copy present";
  const update =
    report.updateStatus === "rejected"
      ? "update rejected"
      : report.updateStatus === "damaged"
        ? "damaged proposal rejected"
        : report.updateStatus === "pending"
          ? "pending proposal waiting for review"
          : report.updateStatus === "unchanged"
            ? "recovered to unchanged valid revision"
            : "no pending update";
  return `${copy} (revision ${report.activeRevision}) is active; ${saved}; ${update}.`;
}

/**
 * Render a read-only PickerView summarizing which source list copy is active,
 * keeping effective and proposed addresses separate, and showing destination
 * history and source ID moves across built-in, saved, and pending copies.
 */
export function sourceReviewFallbackOriginView(
  input: SourceFallbackOriginInput,
): PickerView {
  const optIns = input.optIns ?? input.current.optIns ?? new Set<string>();
  const report = buildSourceFallbackOriginReport(input);

  const originChildren: ViewNode[] = [
    el("h2", {}, `${activeCopyLabel(report.activeCopy)} is active`),
    el(
      "p",
      {},
      `Active revision: ${report.activeRevision}. ${savedStateLabel(report.savedCopyState)}`,
    ),
    el("p", {}, updateStatusLabel(report.updateStatus, report.activeRevision)),
    el("p", {}, report.fallback.refreshTransition.summary),
  ];
  if (report.proposalNote !== null) {
    originChildren.push(el("p", {}, report.proposalNote));
  }

  const originSection = el(
    "section",
    { "aria-label": "Effective source list copy" },
    ...originChildren,
  );

  const activeSection = el(
    "section",
    { "aria-label": "Active effective addresses" },
    el("h2", {}, `Active effective addresses (${report.activeSources.length})`),
    el(
      "p",
      {},
      "These effective addresses are currently in use. Proposed addresses are shown separately below.",
    ),
    ...(report.activeSources.length > 0
      ? [el("ul", {}, ...report.activeSources.map(renderActiveSourceItem))]
      : [el("p", {}, "No active sources are currently in effect.")]),
  );

  const proposedSection = el(
    "section",
    { "aria-label": "Proposed addresses" },
    el("h2", {}, `Proposed addresses (${report.proposedSources.length})`),
    ...(report.proposedSources.length > 0
      ? [
          el(
            "p",
            {},
            "These proposed addresses are waiting for review and are not active.",
          ),
          el(
            "ul",
            {},
            ...report.proposedSources.map((entry) =>
              renderProposedSourceItem(entry, optIns),
            ),
          ),
        ]
      : [
          el(
            "p",
            {},
            "No proposed addresses are currently waiting for review.",
          ),
        ]),
  );

  return {
    title: "Source list fallback origin review",
    body: [
      originSection,
      activeSection,
      proposedSection,
      renderDivergenceSection(report.nameDivergences),
      renderDestinationHistorySection(report.destinationHistory),
    ],
    announcement: buildAnnouncement(report),
  };
}
