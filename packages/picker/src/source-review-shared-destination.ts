/**
 * Offline helper for source review that associates each waiting proposal in an
 * injected SourceState with other active or waiting entries sharing its exact
 * baseUrl. Distinguishes a source's own previous active entry from another
 * listing, preserves disabled labels, and shows names, connector types, and
 * independent review status without implying that acceptance of one covers
 * another. Never routes, fetches, or changes configuration.
 */

import type {
  ConnectorType,
  SourceEntry,
  SourceState,
} from "../../connectors/src/source-list.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";
import { activeEnabledLabel, enabledLabel } from "./source-entry-labels.ts";

export type SourceEntryScope = "active" | "waiting";
export type ProposalChangeKind = "new-source" | "address-changed";

export type SourceDestinationEntry = {
  readonly id: string;
  readonly name: string;
  readonly connector: ConnectorType;
  readonly baseUrl: string;
  readonly scope: SourceEntryScope;
  readonly enabled: boolean;
  readonly enabledLabel: string;
  readonly reviewStatus: string;
};

export type OwnPreviousSourceEntry = SourceDestinationEntry & {
  readonly scope: "active";
  readonly sharesBaseUrl: boolean;
};

export type WaitingProposalAssociation = {
  readonly proposal: SourceDestinationEntry & { readonly scope: "waiting" };
  readonly changeKind: ProposalChangeKind;
  readonly ownPreviousEntry: OwnPreviousSourceEntry | null;
  readonly otherListings: readonly SourceDestinationEntry[];
  readonly sharedActiveIds: readonly string[];
  readonly sharedWaitingIds: readonly string[];
  readonly hasSharedDestination: boolean;
  readonly independentReviewNote: string;
};

export type SharedDestinationGroup = {
  readonly baseUrl: string;
  readonly entries: readonly SourceDestinationEntry[];
  readonly activeIds: readonly string[];
  readonly waitingIds: readonly string[];
  readonly independentReviewNote: string;
};

export type SharedDestinationReport = {
  readonly revision: number;
  readonly proposals: readonly WaitingProposalAssociation[];
  readonly sharedGroups: readonly SharedDestinationGroup[];
  readonly independentReviewNotice: string;
};

export type SharedDestinationOptions = {
  readonly optIns?: ReadonlySet<string>;
};

const INDEPENDENT_REVIEW_NOTICE =
  "Each source listing requires its own independent review. Accepting one proposal does not cover, accept, or enable another listing sharing the same destination.";

function reviewStatusForActive(entry: SourceEntry): string {
  return entry.enabled
    ? "Active on the current list (separate listing; not covered by accepting this proposal)"
    : "Active on the current list — Disabled (separate listing; not covered by accepting this proposal)";
}

function reviewStatusForWaiting(): string {
  return "Waiting for separate review (independent; accepting one proposal does not cover another)";
}

function toActiveSummary(entry: SourceEntry): SourceDestinationEntry & {
  readonly scope: "active";
} {
  return {
    id: entry.id,
    name: entry.name,
    connector: entry.connector,
    baseUrl: entry.baseUrl,
    scope: "active",
    enabled: entry.enabled,
    enabledLabel: activeEnabledLabel(entry),
    reviewStatus: reviewStatusForActive(entry),
  };
}

function toWaitingSummary(
  entry: SourceEntry,
  optIns: ReadonlySet<string>,
): SourceDestinationEntry & { readonly scope: "waiting" } {
  return {
    id: entry.id,
    name: entry.name,
    connector: entry.connector,
    baseUrl: entry.baseUrl,
    scope: "waiting",
    enabled: entry.enabled,
    enabledLabel: enabledLabel(entry, optIns),
    reviewStatus: reviewStatusForWaiting(),
  };
}

function sharedNoteForProposal(proposalId: string, otherCount: number): string {
  if (otherCount === 0) {
    return `Proposal ${proposalId} is reviewed independently. No other active or waiting source lists this exact destination.`;
  }
  const listingWord = otherCount === 1 ? "listing shares" : "listings share";
  return `Proposal ${proposalId} shares this exact destination with ${otherCount} other ${listingWord}. Each source is reviewed independently; accepting one does not cover, accept, or enable another.`;
}

/**
 * Inspect an injected SourceState and associate each waiting proposal with
 * other active or waiting entries that share its exact baseUrl.
 */
export function buildSharedDestinationReport(
  state: SourceState,
  options?: SharedDestinationOptions,
): SharedDestinationReport {
  const optIns = options?.optIns ?? new Set<string>();
  const activeById = new Map<string, SourceEntry>(
    state.list.sources.map((entry) => [entry.id, entry]),
  );

  const activeByUrl = new Map<string, SourceEntry[]>();
  for (const entry of state.list.sources) {
    const bucket = activeByUrl.get(entry.baseUrl);
    if (bucket !== undefined) bucket.push(entry);
    else activeByUrl.set(entry.baseUrl, [entry]);
  }

  const waitingByUrl = new Map<
    string,
    { entry: SourceEntry; index: number }[]
  >();
  for (let index = 0; index < state.waiting.length; index += 1) {
    const entry = state.waiting[index];
    const bucket = waitingByUrl.get(entry.baseUrl);
    if (bucket !== undefined) bucket.push({ entry, index });
    else waitingByUrl.set(entry.baseUrl, [{ entry, index }]);
  }

  const proposals: WaitingProposalAssociation[] = state.waiting.map(
    (entry, index) => {
      const proposal = toWaitingSummary(entry, optIns);
      const previous = activeById.get(entry.id);
      const changeKind: ProposalChangeKind =
        previous === undefined ? "new-source" : "address-changed";
      const ownPreviousEntry: OwnPreviousSourceEntry | null =
        previous === undefined
          ? null
          : {
              ...toActiveSummary(previous),
              sharesBaseUrl: previous.baseUrl === entry.baseUrl,
            };

      const matchingActive = (activeByUrl.get(entry.baseUrl) ?? [])
        .filter((other) => other.id !== entry.id)
        .map(toActiveSummary);

      const matchingWaiting = (waitingByUrl.get(entry.baseUrl) ?? [])
        .filter((other) => other.index !== index)
        .map((other) => toWaitingSummary(other.entry, optIns));

      const otherListings: readonly SourceDestinationEntry[] = [
        ...matchingActive,
        ...matchingWaiting,
      ];

      return {
        proposal,
        changeKind,
        ownPreviousEntry,
        otherListings,
        sharedActiveIds: matchingActive.map((item) => item.id),
        sharedWaitingIds: matchingWaiting.map((item) => item.id),
        hasSharedDestination: otherListings.length > 0,
        independentReviewNote: sharedNoteForProposal(
          entry.id,
          otherListings.length,
        ),
      };
    },
  );

  const groupUrls = new Set<string>();
  for (const association of proposals) {
    if (association.hasSharedDestination) {
      groupUrls.add(association.proposal.baseUrl);
    }
  }

  const sharedGroups: SharedDestinationGroup[] = [];
  for (const baseUrl of groupUrls) {
    const activeEntries = (activeByUrl.get(baseUrl) ?? []).map(toActiveSummary);
    const waitingEntries = (waitingByUrl.get(baseUrl) ?? []).map((item) =>
      toWaitingSummary(item.entry, optIns),
    );
    const entries: readonly SourceDestinationEntry[] = [
      ...activeEntries,
      ...waitingEntries,
    ];
    sharedGroups.push({
      baseUrl,
      entries,
      activeIds: activeEntries.map((item) => item.id),
      waitingIds: waitingEntries.map((item) => item.id),
      independentReviewNote: INDEPENDENT_REVIEW_NOTICE,
    });
  }

  return {
    revision: state.list.revision,
    proposals,
    sharedGroups,
    independentReviewNotice: INDEPENDENT_REVIEW_NOTICE,
  };
}

function renderEntrySummaryList(
  entry: SourceDestinationEntry,
  extraLabel?: string,
): ViewNode {
  const details: ViewNode[] = [
    el("dt", {}, "Source ID"),
    el("dd", {}, el("code", {}, entry.id)),
    el("dt", {}, "List status"),
    el(
      "dd",
      {},
      entry.scope === "active" ? "Active source list" : "Waiting for review",
    ),
    el("dt", {}, "Connector"),
    el("dd", {}, el("code", {}, entry.connector)),
    el("dt", {}, "Address"),
    el("dd", {}, el("code", {}, entry.baseUrl)),
    el("dt", {}, "Enabled state"),
    el("dd", {}, entry.enabledLabel),
    el("dt", {}, "Review status"),
    el("dd", {}, entry.reviewStatus),
  ];
  if (extraLabel !== undefined) {
    details.unshift(el("dt", {}, "Relation"), el("dd", {}, extraLabel));
  }
  return el(
    "li",
    {},
    el("strong", {}, entry.name),
    " (",
    el("code", {}, entry.id),
    ")",
    el("dl", {}, ...details),
  );
}

function renderProposalAssociation(
  association: WaitingProposalAssociation,
): ViewNode {
  const { proposal, ownPreviousEntry, otherListings } = association;
  const children: ViewNode[] = [
    el("h3", {}, `${proposal.name} (${proposal.id})`),
    el(
      "dl",
      {},
      el("dt", {}, "Change type"),
      el(
        "dd",
        {},
        association.changeKind === "new-source"
          ? "New source proposal"
          : "Address or settings change for existing source",
      ),
      el("dt", {}, "Proposed address"),
      el("dd", {}, el("code", {}, proposal.baseUrl)),
      el("dt", {}, "Connector"),
      el("dd", {}, el("code", {}, proposal.connector)),
      el("dt", {}, "Enabled state"),
      el("dd", {}, proposal.enabledLabel),
      el("dt", {}, "Review status"),
      el("dd", {}, proposal.reviewStatus),
    ),
  ];

  if (ownPreviousEntry !== null) {
    const relation = ownPreviousEntry.sharesBaseUrl
      ? "Own previous entry (same exact address; not another listing)"
      : "Own previous entry (different address; not another listing)";
    children.push(
      el("h4", {}, "Own previous entry"),
      el("ul", {}, renderEntrySummaryList(ownPreviousEntry, relation)),
    );
  }

  children.push(el("h4", {}, "Other listings sharing this exact destination"));
  if (otherListings.length === 0) {
    children.push(
      el(
        "p",
        {},
        "No other active or waiting source lists this exact destination.",
      ),
    );
  } else {
    children.push(
      el("p", {}, association.independentReviewNote),
      el(
        "ul",
        {},
        ...otherListings.map((item) => renderEntrySummaryList(item)),
      ),
    );
  }

  return el(
    "section",
    { "aria-label": `Proposal ${proposal.id}` },
    ...children,
  );
}

/**
 * Render an informational PickerView showing shared-destination associations
 * for every waiting proposal in an injected SourceState.
 */
export function sourceReviewSharedDestinationView(
  state: SourceState,
  options?: SharedDestinationOptions,
): PickerView {
  const report = buildSharedDestinationReport(state, options);
  const body: ViewNode[] = [
    el("h2", {}, `Shared destinations at revision ${report.revision}`),
    el("p", {}, report.independentReviewNotice),
  ];

  if (report.proposals.length === 0) {
    body.push(el("p", {}, "No pending source proposals to compare."));
    return {
      title: `Source review shared destinations (revision ${report.revision})`,
      body,
      announcement: null,
    };
  }

  for (const association of report.proposals) {
    body.push(renderProposalAssociation(association));
  }

  const sharedCount = report.sharedGroups.length;
  const announcement =
    sharedCount === 0
      ? `Revision ${report.revision}: no waiting proposals share an exact destination with another listing.`
      : `Revision ${report.revision}: ${sharedCount} shared destination ${sharedCount === 1 ? "group" : "groups"} found. Review each source independently.`;

  return {
    title: `Source review shared destinations (revision ${report.revision})`,
    body,
    announcement,
  };
}
