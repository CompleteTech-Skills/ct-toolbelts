/**
 * Offline revision catch-up helper for source list reviews. Compares an earlier
 * reviewed snapshot against the authoritative current inbox snapshot (and
 * optional intermediate history snapshots) using existing source change
 * helpers. Groups pending entries by what still differs from the reviewed copy,
 * reports intervening transitions only across contiguous supplied history, and
 * delegates all review actions to the current inbox snapshot. Never fetches
 * updates, writes configuration, or activates sources.
 */

import type { SourceEntry } from "../../connectors/src/source-list.ts";
import {
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";
import {
  summarizeSourceChanges,
  type SourceChangeSummary,
} from "./source-change-view.ts";
import { enabledLabel } from "./source-entry-labels.ts";
import {
  resolveSourceReviewAction,
  sourceReviewView,
  type SourceReviewActionResult,
  type SourceReviewOptions,
} from "./source-review-actions.ts";
import type { SourceReviewSnapshot } from "./source-review-inbox.ts";

export type SourceEntryField =
  "name" | "connector" | "baseUrl" | "enabled" | "saveResults" | "dailyLimit";

export type RevisionCatchupInput = {
  readonly reviewed: SourceReviewSnapshot;
  readonly current: SourceReviewSnapshot;
  readonly history?: readonly SourceReviewSnapshot[];
  readonly optIns?: ReadonlySet<string>;
};

export type HistoryGap = {
  readonly fromRevision: number;
  readonly toRevision: number;
  readonly missingRevisions: number;
};

export type InterveningChangeKind = "added" | "updated" | "removed";

export type InterveningChange = {
  readonly fromRevision: number;
  readonly revision: number;
  readonly sourceId: string;
  readonly kind: InterveningChangeKind;
  readonly lane: "active" | "waiting";
  readonly fields: readonly SourceEntryField[];
  readonly before: SourceEntry | null;
  readonly after: SourceEntry | null;
};

export type PendingCatchupEntry = {
  readonly sourceId: string;
  readonly reviewed: SourceEntry | null;
  readonly currentActive: SourceEntry | null;
  readonly proposed: SourceEntry;
  readonly diffFields: readonly SourceEntryField[];
  readonly interveningChanges: readonly InterveningChange[];
};

export type ObsoleteProposal = {
  readonly sourceId: string;
  readonly reason: "added-then-removed" | "superseded-proposal";
  readonly firstSeenRevision: number;
  readonly lastSeenRevision: number;
  readonly lastEntry: SourceEntry;
};

export type ActiveCumulativeChange = {
  readonly sourceId: string;
  readonly reviewed: SourceEntry;
  readonly currentActive: SourceEntry;
  readonly diffFields: readonly SourceEntryField[];
};

export type CatchupGroups = {
  readonly newSources: readonly PendingCatchupEntry[];
  readonly destinationChanged: readonly PendingCatchupEntry[];
  readonly metadataOrPolicyChanged: readonly PendingCatchupEntry[];
  readonly restoredToReviewed: readonly PendingCatchupEntry[];
  readonly removedSinceReviewed: readonly SourceEntry[];
  readonly obsoleteProposals: readonly ObsoleteProposal[];
  readonly activeChangedSinceReviewed: readonly ActiveCumulativeChange[];
};

export type RevisionCatchup = {
  readonly reviewedRevision: number;
  readonly currentRevision: number;
  readonly historyComplete: boolean;
  readonly historyGaps: readonly HistoryGap[];
  readonly currentSummary: SourceChangeSummary;
  readonly groups: CatchupGroups;
  readonly interveningChanges: readonly InterveningChange[];
};

const COMPARED_FIELDS: readonly SourceEntryField[] = [
  "name",
  "connector",
  "baseUrl",
  "enabled",
  "saveResults",
  "dailyLimit",
];

function cloneSnapshot(snapshot: SourceReviewSnapshot): SourceReviewSnapshot {
  return {
    state: structuredClone(snapshot.state),
    notices: structuredClone([...snapshot.notices]),
    ...(snapshot.optIns !== undefined
      ? { optIns: new Set(snapshot.optIns) }
      : {}),
  };
}

function diffEntryFields(
  left: SourceEntry,
  right: SourceEntry,
): SourceEntryField[] {
  const changed: SourceEntryField[] = [];
  for (const field of COMPARED_FIELDS) {
    if (left[field] !== right[field]) {
      changed.push(field);
    }
  }
  return changed;
}

function indexById(entries: readonly SourceEntry[]): Map<string, SourceEntry> {
  return new Map(entries.map((entry) => [entry.id, entry]));
}

function effectiveEntryForSource(
  snapshot: SourceReviewSnapshot,
  sourceId: string,
): { entry: SourceEntry; lane: "active" | "waiting" } | null {
  const waiting = snapshot.state.waiting.find((item) => item.id === sourceId);
  if (waiting !== undefined) return { entry: waiting, lane: "waiting" };
  const active = snapshot.state.list.sources.find(
    (item) => item.id === sourceId,
  );
  if (active !== undefined) return { entry: active, lane: "active" };
  return null;
}

function buildSnapshotChain(
  reviewed: SourceReviewSnapshot,
  current: SourceReviewSnapshot,
  history: readonly SourceReviewSnapshot[],
): SourceReviewSnapshot[] {
  const minRev = reviewed.state.list.revision;
  const maxRev = current.state.list.revision;
  if (maxRev <= minRev) return [reviewed, current];

  const byRevision = new Map<number, SourceReviewSnapshot>();
  for (const snap of history) {
    const rev = snap.state.list.revision;
    if (rev > minRev && rev < maxRev && !byRevision.has(rev)) {
      byRevision.set(rev, snap);
    }
  }

  const ordered = [...byRevision.entries()]
    .sort((left, right) => left[0] - right[0])
    .map(([, snap]) => snap);

  return [reviewed, ...ordered, current];
}

function computeHistoryAndChanges(chain: readonly SourceReviewSnapshot[]): {
  historyGaps: HistoryGap[];
  interveningChanges: InterveningChange[];
} {
  const historyGaps: HistoryGap[] = [];
  const interveningChanges: InterveningChange[] = [];

  for (let i = 0; i < chain.length - 1; i += 1) {
    const prev = chain[i];
    const next = chain[i + 1];
    const fromRevision = prev.state.list.revision;
    const toRevision = next.state.list.revision;

    if (toRevision <= fromRevision) {
      continue;
    }

    if (toRevision - fromRevision > 1) {
      historyGaps.push({
        fromRevision,
        toRevision,
        missingRevisions: toRevision - fromRevision - 1,
      });
      // Do not fabricate intervening transitions across missing revisions.
      continue;
    }

    const ids = new Set<string>([
      ...prev.state.list.sources.map((entry) => entry.id),
      ...prev.state.waiting.map((entry) => entry.id),
      ...next.state.list.sources.map((entry) => entry.id),
      ...next.state.waiting.map((entry) => entry.id),
    ]);

    for (const sourceId of [...ids].sort()) {
      const before = effectiveEntryForSource(prev, sourceId);
      const after = effectiveEntryForSource(next, sourceId);

      if (before === null && after !== null) {
        interveningChanges.push({
          fromRevision,
          revision: toRevision,
          sourceId,
          kind: "added",
          lane: after.lane,
          fields: [...COMPARED_FIELDS],
          before: null,
          after: structuredClone(after.entry),
        });
      } else if (before !== null && after === null) {
        interveningChanges.push({
          fromRevision,
          revision: toRevision,
          sourceId,
          kind: "removed",
          lane: before.lane,
          fields: [...COMPARED_FIELDS],
          before: structuredClone(before.entry),
          after: null,
        });
      } else if (before !== null && after !== null) {
        const fields = diffEntryFields(before.entry, after.entry);
        if (fields.length > 0) {
          interveningChanges.push({
            fromRevision,
            revision: toRevision,
            sourceId,
            kind: "updated",
            lane: after.lane,
            fields,
            before: structuredClone(before.entry),
            after: structuredClone(after.entry),
          });
        }
      }
    }
  }

  return { historyGaps, interveningChanges };
}

function collectObsoleteProposals(
  chain: readonly SourceReviewSnapshot[],
  reviewedActiveById: ReadonlyMap<string, SourceEntry>,
  currentActiveById: ReadonlyMap<string, SourceEntry>,
  currentWaitingById: ReadonlyMap<string, SourceEntry>,
): ObsoleteProposal[] {
  const seenWaiting = new Map<
    string,
    { firstRev: number; lastRev: number; lastEntry: SourceEntry }
  >();

  // Exclude the final (authoritative current) snapshot when scanning for obsolete proposals.
  for (let i = 0; i < chain.length - 1; i += 1) {
    const snap = chain[i];
    const rev = snap.state.list.revision;
    for (const entry of snap.state.waiting) {
      const existing = seenWaiting.get(entry.id);
      if (existing === undefined) {
        seenWaiting.set(entry.id, {
          firstRev: rev,
          lastRev: rev,
          lastEntry: structuredClone(entry),
        });
      } else {
        existing.lastRev = rev;
        existing.lastEntry = structuredClone(entry);
      }
    }
  }

  const obsolete: ObsoleteProposal[] = [];
  for (const [sourceId, info] of seenWaiting) {
    if (currentWaitingById.has(sourceId)) continue;
    const inCurrentActive = currentActiveById.has(sourceId);
    const inReviewedActive = reviewedActiveById.has(sourceId);
    if (!inCurrentActive && !inReviewedActive) {
      obsolete.push({
        sourceId,
        reason: "added-then-removed",
        firstSeenRevision: info.firstRev,
        lastSeenRevision: info.lastRev,
        lastEntry: info.lastEntry,
      });
    } else if (!inCurrentActive && inReviewedActive) {
      obsolete.push({
        sourceId,
        reason: "superseded-proposal",
        firstSeenRevision: info.firstRev,
        lastSeenRevision: info.lastRev,
        lastEntry: info.lastEntry,
      });
    }
  }

  return obsolete.sort((left, right) =>
    left.sourceId.localeCompare(right.sourceId),
  );
}

/**
 * Compute a read-only cumulative catch-up between an earlier reviewed snapshot
 * and the authoritative current inbox snapshot without mutating any input.
 */
export function buildRevisionCatchup(
  input: RevisionCatchupInput,
): RevisionCatchup {
  const reviewed = cloneSnapshot(input.reviewed);
  const current = cloneSnapshot(input.current);
  const history = (input.history ?? []).map(cloneSnapshot);

  const chain = buildSnapshotChain(reviewed, current, history);
  const { historyGaps, interveningChanges } = computeHistoryAndChanges(chain);
  const currentSummary = summarizeSourceChanges(current.state);

  const reviewedActiveById = indexById(reviewed.state.list.sources);
  const currentActiveById = indexById(current.state.list.sources);
  const currentWaitingById = indexById(current.state.waiting);

  const changesBySource = new Map<string, InterveningChange[]>();
  for (const change of interveningChanges) {
    const list = changesBySource.get(change.sourceId);
    if (list === undefined) {
      changesBySource.set(change.sourceId, [change]);
    } else {
      list.push(change);
    }
  }

  const newSources: PendingCatchupEntry[] = [];
  const destinationChanged: PendingCatchupEntry[] = [];
  const metadataOrPolicyChanged: PendingCatchupEntry[] = [];
  const restoredToReviewed: PendingCatchupEntry[] = [];

  for (const proposed of current.state.waiting) {
    const reviewedEntry = reviewedActiveById.get(proposed.id) ?? null;
    const currentActive = currentActiveById.get(proposed.id) ?? null;
    const itemChanges = changesBySource.get(proposed.id) ?? [];

    if (reviewedEntry === null) {
      newSources.push({
        sourceId: proposed.id,
        reviewed: null,
        currentActive,
        proposed,
        diffFields: [...COMPARED_FIELDS],
        interveningChanges: itemChanges,
      });
      continue;
    }

    const diffFields = diffEntryFields(reviewedEntry, proposed);
    const entry: PendingCatchupEntry = {
      sourceId: proposed.id,
      reviewed: reviewedEntry,
      currentActive,
      proposed,
      diffFields,
      interveningChanges: itemChanges,
    };

    if (diffFields.length === 0) {
      restoredToReviewed.push(entry);
    } else if (
      diffFields.includes("baseUrl") ||
      diffFields.includes("connector")
    ) {
      destinationChanged.push(entry);
    } else {
      metadataOrPolicyChanged.push(entry);
    }
  }

  const removedSinceReviewed: SourceEntry[] = [];
  const activeChangedSinceReviewed: ActiveCumulativeChange[] = [];

  for (const reviewedEntry of reviewed.state.list.sources) {
    const currentActive = currentActiveById.get(reviewedEntry.id);
    if (currentActive === undefined) {
      if (!currentWaitingById.has(reviewedEntry.id)) {
        removedSinceReviewed.push(reviewedEntry);
      }
      continue;
    }
    const diffFields = diffEntryFields(reviewedEntry, currentActive);
    if (diffFields.length > 0) {
      activeChangedSinceReviewed.push({
        sourceId: reviewedEntry.id,
        reviewed: reviewedEntry,
        currentActive,
        diffFields,
      });
    }
  }

  const obsoleteProposals = collectObsoleteProposals(
    chain,
    reviewedActiveById,
    currentActiveById,
    currentWaitingById,
  );

  return {
    reviewedRevision: reviewed.state.list.revision,
    currentRevision: current.state.list.revision,
    historyComplete: historyGaps.length === 0,
    historyGaps,
    currentSummary,
    groups: {
      newSources,
      destinationChanged,
      metadataOrPolicyChanged,
      restoredToReviewed,
      removedSinceReviewed,
      obsoleteProposals,
      activeChangedSinceReviewed,
    },
    interveningChanges,
  };
}

function effectiveOptIns(input: RevisionCatchupInput): ReadonlySet<string> {
  return new Set(input.optIns ?? input.current.optIns ?? []);
}

function countPhrase(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

function renderInterveningList(
  changes: readonly InterveningChange[],
): ViewNode[] {
  if (changes.length === 0) return [];
  return [
    el(
      "ul",
      {},
      ...changes.map((change) => {
        if (change.kind === "added" && change.after !== null) {
          return el(
            "li",
            {},
            `Revision ${change.fromRevision} → ${change.revision}: added as ${change.after.name} (${change.after.baseUrl}).`,
          );
        }
        if (change.kind === "removed" && change.before !== null) {
          return el(
            "li",
            {},
            `Revision ${change.fromRevision} → ${change.revision}: removed (${change.before.name}).`,
          );
        }
        const details = change.fields
          .map((field) => {
            const beforeVal = change.before?.[field] ?? "none";
            const afterVal = change.after?.[field] ?? "none";
            return `${field}: ${String(beforeVal)} → ${String(afterVal)}`;
          })
          .join(", ");
        return el(
          "li",
          {},
          `Revision ${change.fromRevision} → ${change.revision}: ${details}.`,
        );
      }),
    ),
  ];
}

function renderPendingGroup(
  title: string,
  entries: readonly PendingCatchupEntry[],
  optIns: ReadonlySet<string>,
): ViewNode | null {
  if (entries.length === 0) return null;
  return el(
    "section",
    { "aria-label": title },
    el("h3", {}, title),
    el(
      "ul",
      {},
      ...entries.map((item) => {
        const diffText =
          item.diffFields.length === 0
            ? "Matches reviewed copy."
            : `Differs in: ${item.diffFields.join(", ")}.`;
        return el(
          "li",
          {},
          el("strong", {}, item.proposed.name),
          " (",
          el("code", {}, item.sourceId),
          ") — ",
          diffText,
          " Proposed status: ",
          enabledLabel(item.proposed, optIns),
          ".",
          ...renderInterveningList(item.interveningChanges),
        );
      }),
    ),
  );
}

/**
 * Render a cumulative catch-up summary paired with authoritative action forms
 * derived exclusively from the current inbox snapshot.
 */
export function sourceReviewRevisionCatchupView(
  input: RevisionCatchupInput,
): PickerView {
  const catchup = buildRevisionCatchup(input);
  const optIns = effectiveOptIns(input);
  const current = cloneSnapshot(input.current);

  const summaryChildren: ViewNode[] = [
    el("h2", {}, "Revision catch-up summary"),
    el(
      "p",
      {},
      `Comparing reviewed revision ${catchup.reviewedRevision} to current revision ${catchup.currentRevision}.`,
    ),
  ];

  if (catchup.historyGaps.length > 0) {
    summaryChildren.push(
      el(
        "section",
        { "aria-label": "History gaps" },
        el("h3", {}, "History gaps"),
        el(
          "ul",
          {},
          ...catchup.historyGaps.map((gap) =>
            el(
              "li",
              {},
              `${countPhrase(gap.missingRevisions, "missing revision", "missing revisions")} between revisions ${gap.fromRevision} and ${gap.toRevision}. Intervening changes in that range are unknown.`,
            ),
          ),
        ),
      ),
    );
  }

  const groupSections = [
    renderPendingGroup(
      "New sources since reviewed copy",
      catchup.groups.newSources,
      optIns,
    ),
    renderPendingGroup(
      "Destination or connector changes since reviewed copy",
      catchup.groups.destinationChanged,
      optIns,
    ),
    renderPendingGroup(
      "Name or policy changes since reviewed copy",
      catchup.groups.metadataOrPolicyChanged,
      optIns,
    ),
    renderPendingGroup(
      "Restored to reviewed copy",
      catchup.groups.restoredToReviewed,
      optIns,
    ),
  ].filter((section): section is ViewNode => section !== null);

  summaryChildren.push(...groupSections);

  if (catchup.groups.removedSinceReviewed.length > 0) {
    summaryChildren.push(
      el(
        "section",
        { "aria-label": "Removed since reviewed copy" },
        el("h3", {}, "Removed since reviewed copy"),
        el(
          "ul",
          {},
          ...catchup.groups.removedSinceReviewed.map((entry) =>
            el(
              "li",
              {},
              el("strong", {}, entry.name),
              " (",
              el("code", {}, entry.id),
              ") is no longer in the active or pending list.",
            ),
          ),
        ),
      ),
    );
  }

  if (catchup.groups.obsoleteProposals.length > 0) {
    summaryChildren.push(
      el(
        "section",
        { "aria-label": "Obsolete proposals" },
        el("h3", {}, "Obsolete proposals"),
        el(
          "ul",
          {},
          ...catchup.groups.obsoleteProposals.map((item) =>
            el(
              "li",
              {},
              el("strong", {}, item.lastEntry.name),
              " (",
              el("code", {}, item.sourceId),
              `) — ${item.reason === "added-then-removed" ? "added and later removed" : "superseded before review"} (last seen at revision ${item.lastSeenRevision}). No action needed.`,
            ),
          ),
        ),
      ),
    );
  }

  const authoritativeView = sourceReviewView({
    state: current.state,
    notices: current.notices,
    optIns,
  });

  return {
    title: authoritativeView.title,
    body: [
      el("section", { "aria-label": "Revision catch-up" }, ...summaryChildren),
      ...authoritativeView.body,
    ],
    announcement: authoritativeView.announcement,
  };
}

/**
 * Validate and resolve a review action strictly against the authoritative
 * current inbox snapshot while preserving supplied or snapshot opt-ins.
 */
export function resolveCatchupReviewAction(
  values: ActionValues,
  current: SourceReviewSnapshot,
  options?: SourceReviewOptions,
): SourceReviewActionResult {
  const snapshot = cloneSnapshot(current);
  const optIns = new Set(options?.optIns ?? snapshot.optIns ?? []);
  return resolveSourceReviewAction(values, snapshot.state, { optIns });
}
