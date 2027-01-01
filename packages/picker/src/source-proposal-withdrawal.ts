/**
 * Informational offline helper for source review that explains what happened
 * to proposals that were waiting for review and vanished or changed in the
 * next source list revision.
 *
 * Compares successive SourceState snapshots and their notices to distinguish:
 * - a withdrawn new proposal
 * - an address or connector change reverted to the active destination
 * - a replacement proposal still awaiting review
 * - removal of the underlying active source
 * - a proposal now on the active list (accepted locally, not withdrawn)
 *
 * Does not infer withdrawal from a failed update or an unchanged/older
 * revision. Always shows both source names and identifiers so reviewers can
 * distinguish multiple proposals with similar labels. Purely informational:
 * never accepts changes, contacts remote sites, or edits configuration.
 */

import type {
  ConnectorType,
  SourceEntry,
  SourceNotice,
  SourceState,
} from "../../connectors/src/source-list.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";
import { activeEnabledLabel, enabledLabel } from "./source-entry-labels.ts";

export type SourceEntryField =
  "name" | "connector" | "baseUrl" | "enabled" | "saveResults" | "dailyLimit";

export type SourceProposalSnapshot = {
  readonly state: SourceState;
  readonly notices?: readonly SourceNotice[];
};

export type ProposalComparisonStatus =
  "compared" | "update-failed" | "unchanged-revision" | "older-revision";

export type WaitingProposalOutcomeKind =
  | "withdrawn-new"
  | "reverted-to-active"
  | "replacement-waiting"
  | "underlying-source-removed"
  | "accepted-into-active"
  | "indeterminate";

export type SourceProposalSummary = {
  readonly id: string;
  readonly name: string;
  readonly connector: ConnectorType;
  readonly baseUrl: string;
  readonly enabled: boolean;
  readonly enabledLabel: string;
  readonly saveResults: boolean;
  readonly dailyLimit?: number;
};

export type WaitingProposalOutcome = {
  readonly id: string;
  readonly name: string;
  readonly kind: WaitingProposalOutcomeKind;
  readonly label: string;
  readonly explanation: string;
  readonly previousProposal: SourceProposalSummary;
  readonly previousActive: SourceProposalSummary | null;
  readonly nextProposal: SourceProposalSummary | null;
  readonly nextActive: SourceProposalSummary | null;
  readonly changedFields: readonly SourceEntryField[];
  readonly relatedNotice: SourceNotice | null;
  readonly revisionGap: boolean;
  readonly inferred: boolean;
  readonly similarLabelWarning: boolean;
};

export type WithdrawalOutcomeCounts = {
  readonly withdrawnNew: number;
  readonly revertedToActive: number;
  readonly replacementWaiting: number;
  readonly underlyingSourceRemoved: number;
  readonly acceptedIntoActive: number;
  readonly indeterminate: number;
};

export type SourceProposalWithdrawalReport = {
  readonly previousRevision: number;
  readonly nextRevision: number;
  readonly comparisonStatus: ProposalComparisonStatus;
  readonly inferred: boolean;
  readonly statusMessage: string;
  readonly hasRevisionGap: boolean;
  readonly missingRevisions: number;
  readonly gapNotice: string | null;
  readonly hasSimilarLabels: boolean;
  readonly outcomes: readonly WaitingProposalOutcome[];
  readonly stillWaiting: readonly SourceProposalSummary[];
  readonly counts: WithdrawalOutcomeCounts;
};

export type SourceProposalWithdrawalOptions = {
  readonly optIns?: ReadonlySet<string>;
};

const COMPARED_FIELDS: readonly SourceEntryField[] = [
  "name",
  "connector",
  "baseUrl",
  "enabled",
  "saveResults",
  "dailyLimit",
];

const OUTCOME_LABELS: Readonly<Record<WaitingProposalOutcomeKind, string>> = {
  "withdrawn-new": "Withdrawn new proposal",
  "reverted-to-active": "Reverted to active destination",
  "replacement-waiting": "Replaced by a newer proposal still awaiting review",
  "underlying-source-removed": "Underlying active source removed",
  "accepted-into-active": "Now active (not withdrawn)",
  indeterminate: "Outcome not inferred",
};

function remoteEnabled(
  entry: SourceEntry,
  availability?: Readonly<Record<string, boolean>>,
): boolean {
  return entry.connector === "lobehub"
    ? (availability?.[entry.id] ?? entry.enabled)
    : entry.enabled;
}

function sameEntry(
  left: SourceEntry,
  right: SourceEntry,
  leftAvailability?: Readonly<Record<string, boolean>>,
  rightAvailability?: Readonly<Record<string, boolean>>,
): boolean {
  return (
    left.id === right.id &&
    left.name === right.name &&
    left.connector === right.connector &&
    left.baseUrl === right.baseUrl &&
    remoteEnabled(left, leftAvailability) ===
      remoteEnabled(right, rightAvailability) &&
    left.saveResults === right.saveResults &&
    left.dailyLimit === right.dailyLimit
  );
}

function diffFields(
  before: SourceEntry,
  after: SourceEntry,
  beforeAvailability?: Readonly<Record<string, boolean>>,
  afterAvailability?: Readonly<Record<string, boolean>>,
): readonly SourceEntryField[] {
  const fields: SourceEntryField[] = [];
  for (const field of COMPARED_FIELDS) {
    if (
      field === "enabled"
        ? remoteEnabled(before, beforeAvailability) !==
          remoteEnabled(after, afterAvailability)
        : before[field] !== after[field]
    ) {
      fields.push(field);
    }
  }
  return fields;
}

function toProposalSummary(
  entry: SourceEntry,
  optIns: ReadonlySet<string>,
): SourceProposalSummary {
  return {
    id: entry.id,
    name: entry.name,
    connector: entry.connector,
    baseUrl: entry.baseUrl,
    enabled: entry.enabled,
    enabledLabel: enabledLabel(entry, optIns),
    saveResults: entry.saveResults,
    ...(entry.dailyLimit === undefined ? {} : { dailyLimit: entry.dailyLimit }),
  };
}

function toActiveSummary(entry: SourceEntry): SourceProposalSummary {
  return {
    id: entry.id,
    name: entry.name,
    connector: entry.connector,
    baseUrl: entry.baseUrl,
    enabled: entry.enabled,
    enabledLabel: activeEnabledLabel(entry),
    saveResults: entry.saveResults,
    ...(entry.dailyLimit === undefined ? {} : { dailyLimit: entry.dailyLimit }),
  };
}

function normalizeName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, " ");
}

function emptyCounts(): WithdrawalOutcomeCounts {
  return {
    withdrawnNew: 0,
    revertedToActive: 0,
    replacementWaiting: 0,
    underlyingSourceRemoved: 0,
    acceptedIntoActive: 0,
    indeterminate: 0,
  };
}

function findRelatedNotice(
  notices: readonly SourceNotice[],
  id: string,
  preferredKinds: readonly SourceNotice["kind"][],
): SourceNotice | null {
  for (const kind of preferredKinds) {
    const match = notices.find(
      (notice) => notice.id === id && notice.kind === kind,
    );
    if (match !== undefined) return match;
  }
  return null;
}

function formatRevisionGapSuffix(
  hasRevisionGap: boolean,
  previousRevision: number,
  nextRevision: number,
): string {
  if (!hasRevisionGap) return "";
  return ` Revisions between ${previousRevision} and ${nextRevision} were not supplied, so intermediate changes cannot be verified.`;
}

function formatCounts(
  outcomes: readonly WaitingProposalOutcome[],
): WithdrawalOutcomeCounts {
  let withdrawnNew = 0;
  let revertedToActive = 0;
  let replacementWaiting = 0;
  let underlyingSourceRemoved = 0;
  let acceptedIntoActive = 0;
  let indeterminate = 0;
  for (const outcome of outcomes) {
    switch (outcome.kind) {
      case "withdrawn-new":
        withdrawnNew += 1;
        break;
      case "reverted-to-active":
        revertedToActive += 1;
        break;
      case "replacement-waiting":
        replacementWaiting += 1;
        break;
      case "underlying-source-removed":
        underlyingSourceRemoved += 1;
        break;
      case "accepted-into-active":
        acceptedIntoActive += 1;
        break;
      case "indeterminate":
        indeterminate += 1;
        break;
    }
  }
  return {
    withdrawnNew,
    revertedToActive,
    replacementWaiting,
    underlyingSourceRemoved,
    acceptedIntoActive,
    indeterminate,
  };
}

/**
 * Compare two successive SourceState snapshots and notices to explain what
 * happened to proposals that were waiting for review in the earlier snapshot.
 */
export function buildSourceProposalWithdrawalReport(
  previous: SourceProposalSnapshot,
  next: SourceProposalSnapshot,
  options?: SourceProposalWithdrawalOptions,
): SourceProposalWithdrawalReport {
  const optIns = options?.optIns ?? new Set<string>();
  const previousRevision = previous.state.list.revision;
  const nextRevision = next.state.list.revision;
  const nextNotices = next.notices ?? [];

  const nameCounts = new Map<string, number>();
  for (const entry of previous.state.waiting) {
    const key = normalizeName(entry.name);
    nameCounts.set(key, (nameCounts.get(key) ?? 0) + 1);
  }
  const hasSimilarLabels = [...nameCounts.values()].some((count) => count > 1);

  const hasUpdateFailed = nextNotices.some(
    (notice) => notice.kind === "update-failed",
  );

  const previousActiveById = new Map<string, SourceEntry>(
    previous.state.list.sources.map((entry) => [entry.id, entry]),
  );
  const nextActiveById = new Map<string, SourceEntry>(
    next.state.list.sources.map((entry) => [entry.id, entry]),
  );
  const nextWaitingById = new Map<string, SourceEntry>(
    next.state.waiting.map((entry) => [entry.id, entry]),
  );

  if (hasUpdateFailed) {
    const stillWaiting = previous.state.waiting.map((entry) =>
      toProposalSummary(entry, optIns),
    );
    return {
      previousRevision,
      nextRevision,
      comparisonStatus: "update-failed",
      inferred: false,
      statusMessage:
        "The refresh failed; proposal withdrawal is not inferred from a failed update.",
      hasRevisionGap: false,
      missingRevisions: 0,
      gapNotice: null,
      hasSimilarLabels,
      outcomes: [],
      stillWaiting,
      counts: emptyCounts(),
    };
  }

  if (nextRevision === previousRevision) {
    const stillWaiting = next.state.waiting.map((entry) =>
      toProposalSummary(entry, optIns),
    );
    return {
      previousRevision,
      nextRevision,
      comparisonStatus: "unchanged-revision",
      inferred: false,
      statusMessage: `The source list stayed at revision ${nextRevision}; proposal withdrawal is not inferred from an unchanged revision.`,
      hasRevisionGap: false,
      missingRevisions: 0,
      gapNotice: null,
      hasSimilarLabels,
      outcomes: [],
      stillWaiting,
      counts: emptyCounts(),
    };
  }

  if (nextRevision < previousRevision) {
    const stillWaiting = previous.state.waiting.map((entry) =>
      toProposalSummary(entry, optIns),
    );
    return {
      previousRevision,
      nextRevision,
      comparisonStatus: "older-revision",
      inferred: false,
      statusMessage: `The supplied snapshot moved backward from revision ${previousRevision} to ${nextRevision}; proposal withdrawal is not inferred from an older revision.`,
      hasRevisionGap: false,
      missingRevisions: 0,
      gapNotice: null,
      hasSimilarLabels,
      outcomes: [],
      stillWaiting,
      counts: emptyCounts(),
    };
  }

  const missingRevisions = Math.max(0, nextRevision - previousRevision - 1);
  const hasRevisionGap = missingRevisions > 0;
  const gapNotice = hasRevisionGap
    ? `Revision gap detected: moved from revision ${previousRevision} to ${nextRevision} (${missingRevisions} intermediate ${missingRevisions === 1 ? "revision" : "revisions"} missing). Intermediate proposals or transitions are not visible here.`
    : null;
  const gapSuffix = formatRevisionGapSuffix(
    hasRevisionGap,
    previousRevision,
    nextRevision,
  );

  const outcomes: WaitingProposalOutcome[] = [];
  const stillWaiting: SourceProposalSummary[] = [];

  for (const priorWaiting of previous.state.waiting) {
    const priorActive = previousActiveById.get(priorWaiting.id) ?? null;
    const nextActive = nextActiveById.get(priorWaiting.id) ?? null;
    const nextWaiting = nextWaitingById.get(priorWaiting.id) ?? null;
    const similarLabelWarning =
      (nameCounts.get(normalizeName(priorWaiting.name)) ?? 0) > 1;
    const previousProposalSummary = toProposalSummary(priorWaiting, optIns);
    const previousActiveSummary =
      priorActive === null ? null : toActiveSummary(priorActive);
    const nextProposalSummary =
      nextWaiting === null ? null : toProposalSummary(nextWaiting, optIns);
    const nextActiveSummary =
      nextActive === null ? null : toActiveSummary(nextActive);

    if (nextWaiting !== null) {
      if (sameEntry(priorWaiting, nextWaiting)) {
        stillWaiting.push(nextProposalSummary!);
        continue;
      }
      const changedFields = diffFields(priorWaiting, nextWaiting);
      const relatedNotice = findRelatedNotice(nextNotices, priorWaiting.id, [
        "address-changed",
        "new-source",
      ]);
      outcomes.push({
        id: priorWaiting.id,
        name: priorWaiting.name,
        kind: "replacement-waiting",
        label: OUTCOME_LABELS["replacement-waiting"],
        explanation: `${priorWaiting.name} (${priorWaiting.id}) had its pending proposal replaced in revision ${nextRevision}; the replacement is still waiting for review (changed: ${changedFields.join(", ")}).${gapSuffix}`,
        previousProposal: previousProposalSummary,
        previousActive: previousActiveSummary,
        nextProposal: nextProposalSummary,
        nextActive: nextActiveSummary,
        changedFields,
        relatedNotice,
        revisionGap: hasRevisionGap,
        inferred: true,
        similarLabelWarning,
      });
      continue;
    }

    if (priorActive === null) {
      if (nextActive !== null) {
        outcomes.push({
          id: priorWaiting.id,
          name: priorWaiting.name,
          kind: "accepted-into-active",
          label: OUTCOME_LABELS["accepted-into-active"],
          explanation: `${priorWaiting.name} (${priorWaiting.id}) is no longer waiting because it is now on the active source list at revision ${nextRevision}; it was not withdrawn.${gapSuffix}`,
          previousProposal: previousProposalSummary,
          previousActive: null,
          nextProposal: null,
          nextActive: nextActiveSummary,
          changedFields: diffFields(
            priorWaiting,
            nextActive,
            undefined,
            next.state.lobehubAvailability,
          ),
          relatedNotice: null,
          revisionGap: hasRevisionGap,
          inferred: true,
          similarLabelWarning,
        });
      } else {
        const relatedNotice = findRelatedNotice(nextNotices, priorWaiting.id, [
          "removed",
        ]);
        const wasRemovedAfterAcceptance = relatedNotice !== null;
        const outcomeIsUnknown = hasRevisionGap && !wasRemovedAfterAcceptance;
        const kind: WaitingProposalOutcomeKind = wasRemovedAfterAcceptance
          ? "underlying-source-removed"
          : outcomeIsUnknown
            ? "indeterminate"
            : "withdrawn-new";
        outcomes.push({
          id: priorWaiting.id,
          name: priorWaiting.name,
          kind,
          label: OUTCOME_LABELS[kind],
          explanation: wasRemovedAfterAcceptance
            ? `New source proposal ${priorWaiting.name} (${priorWaiting.id}) was accepted locally, then removed from the active source list in revision ${nextRevision}.${gapSuffix}`
            : outcomeIsUnknown
              ? `New source proposal ${priorWaiting.name} (${priorWaiting.id}) for ${priorWaiting.baseUrl} is no longer waiting in revision ${nextRevision}; acceptance or withdrawal during the missing revisions cannot be determined.${gapSuffix}`
              : `New source proposal ${priorWaiting.name} (${priorWaiting.id}) for ${priorWaiting.baseUrl} vanished in revision ${nextRevision} before being accepted and was never active.`,
          previousProposal: previousProposalSummary,
          previousActive: null,
          nextProposal: null,
          nextActive: null,
          changedFields: [],
          relatedNotice,
          revisionGap: hasRevisionGap,
          inferred: !outcomeIsUnknown,
          similarLabelWarning,
        });
      }
      continue;
    }

    if (nextActive === null) {
      const relatedNotice = findRelatedNotice(nextNotices, priorWaiting.id, [
        "removed",
      ]);
      outcomes.push({
        id: priorWaiting.id,
        name: priorWaiting.name,
        kind: "underlying-source-removed",
        label: OUTCOME_LABELS["underlying-source-removed"],
        explanation: `Pending change for ${priorWaiting.name} (${priorWaiting.id}) vanished in revision ${nextRevision} because the underlying active source was removed from the list.${gapSuffix}`,
        previousProposal: previousProposalSummary,
        previousActive: previousActiveSummary,
        nextProposal: null,
        nextActive: null,
        changedFields: [],
        relatedNotice,
        revisionGap: hasRevisionGap,
        inferred: true,
        similarLabelWarning,
      });
      continue;
    }

    if (
      sameEntry(
        priorWaiting,
        nextActive,
        undefined,
        next.state.lobehubAvailability,
      )
    ) {
      outcomes.push({
        id: priorWaiting.id,
        name: priorWaiting.name,
        kind: "accepted-into-active",
        label: OUTCOME_LABELS["accepted-into-active"],
        explanation: `${priorWaiting.name} (${priorWaiting.id}) is no longer waiting because its active entry at revision ${nextRevision} matches the previously proposed entry; it was not withdrawn.${gapSuffix}`,
        previousProposal: previousProposalSummary,
        previousActive: previousActiveSummary,
        nextProposal: null,
        nextActive: nextActiveSummary,
        changedFields: [],
        relatedNotice: null,
        revisionGap: hasRevisionGap,
        inferred: true,
        similarLabelWarning,
      });
      continue;
    }

    if (
      nextActive.baseUrl === priorActive.baseUrl &&
      nextActive.connector === priorActive.connector
    ) {
      const changedFields = diffFields(
        priorActive,
        nextActive,
        previous.state.lobehubAvailability,
        next.state.lobehubAvailability,
      );
      const metadataNote =
        changedFields.length > 0
          ? ` Non-destination fields updated on the active entry: ${changedFields.join(", ")}.`
          : "";
      outcomes.push({
        id: priorWaiting.id,
        name: priorWaiting.name,
        kind: "reverted-to-active",
        label: OUTCOME_LABELS["reverted-to-active"],
        explanation: `Pending change for ${priorWaiting.name} (${priorWaiting.id}) to ${priorWaiting.baseUrl} (${priorWaiting.connector}) vanished in revision ${nextRevision} because the list reverted to the active destination ${nextActive.baseUrl} (${nextActive.connector}).${metadataNote}${gapSuffix}`,
        previousProposal: previousProposalSummary,
        previousActive: previousActiveSummary,
        nextProposal: null,
        nextActive: nextActiveSummary,
        changedFields,
        relatedNotice: null,
        revisionGap: hasRevisionGap,
        inferred: true,
        similarLabelWarning,
      });
      continue;
    }

    outcomes.push({
      id: priorWaiting.id,
      name: priorWaiting.name,
      kind: "indeterminate",
      label: OUTCOME_LABELS.indeterminate,
      explanation: `${priorWaiting.name} (${priorWaiting.id}) is no longer waiting in revision ${nextRevision}, and its active entry (${nextActive.baseUrl}, ${nextActive.connector}) differs from both the previous active entry and the previous proposal.${gapSuffix}`,
      previousProposal: previousProposalSummary,
      previousActive: previousActiveSummary,
      nextProposal: null,
      nextActive: nextActiveSummary,
      changedFields: diffFields(
        priorActive,
        nextActive,
        previous.state.lobehubAvailability,
        next.state.lobehubAvailability,
      ),
      relatedNotice: null,
      revisionGap: hasRevisionGap,
      inferred: false,
      similarLabelWarning,
    });
  }

  return {
    previousRevision,
    nextRevision,
    comparisonStatus: "compared",
    inferred: true,
    statusMessage: `Compared waiting proposals from revision ${previousRevision} to revision ${nextRevision}.`,
    hasRevisionGap,
    missingRevisions,
    gapNotice,
    hasSimilarLabels,
    outcomes,
    stillWaiting,
    counts: formatCounts(outcomes),
  };
}

function renderEntryDetails(entry: SourceProposalSummary): ViewNode {
  const details: ViewNode[] = [
    el("dt", {}, "Identifier"),
    el("dd", {}, el("code", {}, entry.id)),
    el("dt", {}, "Name"),
    el("dd", {}, entry.name),
    el("dt", {}, "Connector"),
    el("dd", {}, el("code", {}, entry.connector)),
    el("dt", {}, "Address"),
    el("dd", {}, el("code", {}, entry.baseUrl)),
    el("dt", {}, "Enabled state"),
    el("dd", {}, entry.enabledLabel),
  ];
  if (entry.dailyLimit !== undefined) {
    details.push(
      el("dt", {}, "Daily limit"),
      el("dd", {}, String(entry.dailyLimit)),
    );
  }
  return el("dl", {}, ...details);
}

function renderOutcome(outcome: WaitingProposalOutcome): ViewNode {
  const children: ViewNode[] = [
    el("h3", {}, `${outcome.name} (${outcome.id}) — ${outcome.label}`),
    el("p", {}, outcome.explanation),
  ];
  if (outcome.similarLabelWarning) {
    children.push(
      el(
        "p",
        {},
        `Multiple proposals share a similar name. Check identifier ${outcome.id} and its destination address carefully.`,
      ),
    );
  }
  if (outcome.relatedNotice !== null) {
    children.push(
      el(
        "p",
        {},
        `Notice (${outcome.relatedNotice.kind}): ${outcome.relatedNotice.message}`,
      ),
    );
  }
  children.push(
    el("h4", {}, "Previous waiting proposal"),
    renderEntryDetails(outcome.previousProposal),
  );
  if (outcome.previousActive !== null) {
    children.push(
      el("h4", {}, "Previous active entry"),
      renderEntryDetails(outcome.previousActive),
    );
  }
  if (outcome.nextProposal !== null) {
    children.push(
      el("h4", {}, "Replacement proposal awaiting review"),
      renderEntryDetails(outcome.nextProposal),
    );
  }
  if (outcome.nextActive !== null) {
    children.push(
      el("h4", {}, "Current active entry"),
      renderEntryDetails(outcome.nextActive),
    );
  }
  return el(
    "section",
    { "aria-label": `${outcome.name} (${outcome.id})` },
    ...children,
  );
}

/**
 * Render an informational PickerView explaining what happened to proposals
 * that were waiting for review between two successive SourceState snapshots.
 * Never accepts changes, contacts remote sites, or edits configuration.
 */
export function sourceProposalWithdrawalView(
  previous: SourceProposalSnapshot,
  next: SourceProposalSnapshot,
  options?: SourceProposalWithdrawalOptions,
): PickerView {
  const report = buildSourceProposalWithdrawalReport(previous, next, options);
  const body: ViewNode[] = [
    el(
      "h2",
      {},
      `Proposal changes from revision ${report.previousRevision} to ${report.nextRevision}`,
    ),
    el(
      "p",
      {},
      "This view is informational only. It does not accept changes, contact sites, or edit source configuration.",
    ),
    el("p", {}, report.statusMessage),
  ];

  if (report.gapNotice !== null) {
    body.push(el("p", {}, el("strong", {}, report.gapNotice)));
  }

  if (report.hasSimilarLabels) {
    body.push(
      el(
        "p",
        {},
        "Some waiting proposals share the same display name. Use each source identifier and address to tell them apart.",
      ),
    );
  }

  if (!report.inferred) {
    return {
      title: `Source proposal changes (revision ${report.previousRevision} to ${report.nextRevision})`,
      body,
      announcement: report.statusMessage,
    };
  }

  if (report.outcomes.length === 0) {
    body.push(
      el(
        "p",
        {},
        "No waiting proposals vanished or were replaced between these revisions.",
      ),
    );
  } else {
    for (const outcome of report.outcomes) {
      body.push(renderOutcome(outcome));
    }
  }

  if (report.stillWaiting.length > 0) {
    body.push(
      el("h3", {}, "Still waiting unchanged"),
      el(
        "ul",
        {},
        ...report.stillWaiting.map((entry) =>
          el(
            "li",
            {},
            el("strong", {}, entry.name),
            " (",
            el("code", {}, entry.id),
            ") — ",
            el("code", {}, entry.baseUrl),
          ),
        ),
      ),
    );
  }

  const announcement =
    report.outcomes.length === 0
      ? `Revision ${report.previousRevision} to ${report.nextRevision}: no waiting proposals vanished or were replaced.`
      : `Revision ${report.previousRevision} to ${report.nextRevision}: ${report.outcomes.length} waiting proposal ${report.outcomes.length === 1 ? "change" : "changes"} explained.`;

  return {
    title: `Source proposal changes (revision ${report.previousRevision} to ${report.nextRevision})`,
    body,
    announcement,
  };
}
