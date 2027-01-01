/**
 * Read-only comparison of provider group assignments between two presentations
 * of the same belt approval request. Matches strictly by stable item identifier
 * and supplied provider label, distinguishes an unknown provider becoming known
 * from a move between two known groups, and renders once alongside
 * beltApprovalView without inferring ownership, changing trust, asking again
 * about covered items, or submitting an answer.
 */

import type { ApprovalDecision } from "../../core/src/approval-decisions.ts";
import type { ChangedItem } from "../../core/src/update-notice.ts";
import {
  beltApprovalView,
  providerDisplayLabels,
  providerGroupKey,
  sortForApproval,
  type ApprovalItem,
  type ApprovalOrigin,
  type ApprovalRequest,
} from "./belt-approval.ts";
import type { NoticeReviewBinding } from "./notice-review-binding.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";

export type ApprovalBucket = "ask" | "covered" | "blocked";

export type ProviderChangeKind =
  "unknown-to-known" | "known-to-known" | "known-to-unknown";

export type ProviderReassignmentEntry = {
  readonly id: string;
  readonly kind: ApprovalItem["kind"];
  readonly name: string;
  readonly changeKind: ProviderChangeKind;
  readonly previousProvider: string | null;
  readonly currentProvider: string | null;
  readonly previousProviderLabel: string;
  readonly currentProviderLabel: string;
  readonly previousBucket: ApprovalBucket;
  readonly currentBucket: ApprovalBucket;
  readonly bucketChanged: boolean;
  readonly newlyBlocked: boolean;
  readonly isCovered: boolean;
  readonly previousVersion: string;
  readonly version: string;
  readonly versionChanged: boolean;
  readonly previousTrust: string;
  readonly trust: string;
  readonly trustChanged: boolean;
  readonly previousFlags: readonly string[];
  readonly flags: readonly string[];
  readonly previousDecision: ApprovalDecision;
  readonly decision: ApprovalDecision;
  readonly origin: ApprovalOrigin | null;
};

export type BeltReviewProviderReassignment =
  | {
      readonly status: "compared";
      readonly readOnly: true;
      readonly requestId: string;
      readonly belt: string;
      readonly hasReassignments: boolean;
      readonly providerOrderChanged: boolean;
      readonly requiresFreshView: false;
      readonly reassignments: readonly ProviderReassignmentEntry[];
      readonly unknownToKnown: readonly ProviderReassignmentEntry[];
      readonly knownToKnown: readonly ProviderReassignmentEntry[];
      readonly knownToUnknown: readonly ProviderReassignmentEntry[];
      readonly newlyBlockedReassignments: readonly ProviderReassignmentEntry[];
      readonly unchangedProviderCount: number;
      readonly addedIds: readonly string[];
      readonly removedIds: readonly string[];
      readonly currentCounts: {
        readonly ask: number;
        readonly covered: number;
        readonly blocked: number;
      };
    }
  | {
      readonly status: "different-request";
      readonly readOnly: true;
      readonly reason: string;
      readonly requiresFreshView: true;
      readonly previousRequestId: string;
      readonly previousBelt: string;
      readonly currentRequestId: string;
      readonly currentBelt: string;
      readonly reassignments: readonly [];
      readonly unknownToKnown: readonly [];
      readonly knownToKnown: readonly [];
      readonly knownToUnknown: readonly [];
      readonly newlyBlockedReassignments: readonly [];
      readonly addedIds: readonly [];
      readonly removedIds: readonly [];
    }
  | {
      readonly status: "ambiguous-snapshot";
      readonly readOnly: true;
      readonly reason: string;
      readonly requiresFreshView: true;
      readonly requestId: string;
      readonly belt: string;
      readonly duplicateIds: readonly string[];
      readonly reassignments: readonly [];
      readonly unknownToKnown: readonly [];
      readonly knownToKnown: readonly [];
      readonly knownToUnknown: readonly [];
      readonly newlyBlockedReassignments: readonly [];
      readonly addedIds: readonly [];
      readonly removedIds: readonly [];
    };

type IndexedItem = {
  readonly item: ApprovalItem;
  readonly bucket: ApprovalBucket;
};

const emptyList: readonly [] = Object.freeze([]);
const FALLBACK_PROVIDER_LABEL = "Provider not known";

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function compareProviders(left: string | null, right: string | null): number {
  const leftUnknown = left === null;
  const rightUnknown = right === null;
  if (leftUnknown !== rightUnknown) return leftUnknown ? 1 : -1;
  return compareCodeUnits(left ?? "", right ?? "");
}

function sortEntry(
  left: ProviderReassignmentEntry,
  right: ProviderReassignmentEntry,
): number {
  return (
    compareProviders(left.currentProvider, right.currentProvider) ||
    compareCodeUnits(left.name, right.name) ||
    compareCodeUnits(left.id, right.id)
  );
}

function freezeList<T>(items: readonly T[]): readonly T[] {
  return Object.freeze([...items]);
}

function freezeDecision(decision: ApprovalDecision): ApprovalDecision {
  return Object.freeze({
    outcome: decision.outcome,
    reason: decision.reason,
    requiresHumanApproval: decision.requiresHumanApproval,
  });
}

function validOrigin(item: ApprovalItem): ApprovalOrigin | null {
  if (item.kind === "skill" && item.origin?.kind === "skill") {
    return Object.freeze({
      kind: "skill",
      repo: item.origin.repo,
      path: item.origin.path,
    });
  }
  if (item.kind === "tool" && item.origin?.kind === "tool") {
    return Object.freeze({
      kind: "tool",
      server: item.origin.server,
    });
  }
  return null;
}

function indexSnapshot(items: readonly ApprovalItem[]): {
  readonly map: Map<string, IndexedItem>;
  readonly duplicateIds: string[];
  readonly counts: {
    readonly ask: number;
    readonly covered: number;
    readonly blocked: number;
  };
} {
  const sorted = sortForApproval(items);
  const map = new Map<string, IndexedItem>();
  const duplicates = new Set<string>();

  const record = (bucket: ApprovalBucket, list: readonly ApprovalItem[]) => {
    for (const item of list) {
      if (map.has(item.id)) {
        duplicates.add(item.id);
      } else {
        map.set(item.id, { item, bucket });
      }
    }
  };

  record("ask", sorted.ask);
  record("covered", sorted.covered);
  record("blocked", sorted.blocked);

  return {
    map,
    duplicateIds: [...duplicates].sort(compareCodeUnits),
    counts: Object.freeze({
      ask: sorted.ask.length,
      covered: sorted.covered.length,
      blocked: sorted.blocked.length,
    }),
  };
}

function providerOrder(items: readonly ApprovalItem[]): string[] {
  const seen = new Set<string>();
  const order: string[] = [];
  for (const item of items) {
    const key = providerGroupKey(item.provider);
    if (!seen.has(key)) {
      seen.add(key);
      order.push(key);
    }
  }
  return order;
}

function hasCommonProviderOrderChanged(
  previousItems: readonly ApprovalItem[],
  currentItems: readonly ApprovalItem[],
): boolean {
  const prevOrder = providerOrder(previousItems);
  const currOrder = providerOrder(currentItems);
  const currSet = new Set(currOrder);
  const prevSet = new Set(prevOrder);

  const prevCommon = prevOrder.filter((key) => currSet.has(key));
  const currCommon = currOrder.filter((key) => prevSet.has(key));

  if (prevCommon.length !== currCommon.length) return false;
  for (let i = 0; i < prevCommon.length; i += 1) {
    if (prevCommon[i] !== currCommon[i]) return true;
  }
  return false;
}

function classifyProviderChange(
  previousProvider: string | null,
  currentProvider: string | null,
): ProviderChangeKind | null {
  if (previousProvider === currentProvider) return null;
  if (previousProvider === null && currentProvider !== null) {
    return "unknown-to-known";
  }
  if (previousProvider !== null && currentProvider === null) {
    return "known-to-unknown";
  }
  return "known-to-known";
}

function bucketLabel(bucket: ApprovalBucket): string {
  if (bucket === "ask") return "Items needing approval";
  if (bucket === "covered") return "Covered items";
  return "Blocked items";
}

function flagsText(flags: readonly string[]): string {
  return flags.length === 0 ? "No flags" : flags.join(", ");
}

function originText(origin: ApprovalOrigin | null): string {
  if (origin === null) return "Origin not supplied";
  return origin.kind === "skill"
    ? `${origin.repo} (${origin.path})`
    : origin.server;
}

/**
 * Compare provider group assignments between two presentations of the same
 * belt approval request. Matches strictly by stable item identity and supplied
 * provider labels, never inferring ownership or changing trust.
 */
export function compareBeltReviewProviders(
  previous: ApprovalRequest,
  current: ApprovalRequest,
): BeltReviewProviderReassignment {
  const currIndexed = indexSnapshot(current.items);
  if (currIndexed.duplicateIds.length > 0) {
    return Object.freeze({
      status: "ambiguous-snapshot" as const,
      readOnly: true as const,
      reason:
        "The current snapshot contains duplicate item identifiers and cannot be compared unambiguously.",
      requiresFreshView: true as const,
      requestId: current.requestId,
      belt: current.belt,
      duplicateIds: freezeList(currIndexed.duplicateIds),
      reassignments: emptyList,
      unknownToKnown: emptyList,
      knownToKnown: emptyList,
      knownToUnknown: emptyList,
      newlyBlockedReassignments: emptyList,
      addedIds: emptyList,
      removedIds: emptyList,
    });
  }

  if (
    previous.requestId !== current.requestId ||
    previous.belt !== current.belt
  ) {
    return Object.freeze({
      status: "different-request" as const,
      readOnly: true as const,
      reason:
        "The supplied snapshots belong to different approval requests. Open a fresh review view instead of comparing them.",
      requiresFreshView: true as const,
      previousRequestId: previous.requestId,
      previousBelt: previous.belt,
      currentRequestId: current.requestId,
      currentBelt: current.belt,
      reassignments: emptyList,
      unknownToKnown: emptyList,
      knownToKnown: emptyList,
      knownToUnknown: emptyList,
      newlyBlockedReassignments: emptyList,
      addedIds: emptyList,
      removedIds: emptyList,
    });
  }

  const prevIndexed = indexSnapshot(previous.items);
  if (prevIndexed.duplicateIds.length > 0) {
    return Object.freeze({
      status: "ambiguous-snapshot" as const,
      readOnly: true as const,
      reason:
        "The previous snapshot contains duplicate item identifiers and cannot be compared unambiguously.",
      requiresFreshView: true as const,
      requestId: current.requestId,
      belt: current.belt,
      duplicateIds: freezeList(prevIndexed.duplicateIds),
      reassignments: emptyList,
      unknownToKnown: emptyList,
      knownToKnown: emptyList,
      knownToUnknown: emptyList,
      newlyBlockedReassignments: emptyList,
      addedIds: emptyList,
      removedIds: emptyList,
    });
  }

  const prevLabels = providerDisplayLabels(previous.items);
  const currLabels = providerDisplayLabels(current.items);

  const reassignments: ProviderReassignmentEntry[] = [];
  const unknownToKnown: ProviderReassignmentEntry[] = [];
  const knownToKnown: ProviderReassignmentEntry[] = [];
  const knownToUnknown: ProviderReassignmentEntry[] = [];
  const newlyBlockedReassignments: ProviderReassignmentEntry[] = [];
  const addedIds: string[] = [];
  const removedIds: string[] = [];
  let unchangedProviderCount = 0;

  for (const [id, prev] of prevIndexed.map) {
    const curr = currIndexed.map.get(id);
    if (curr === undefined) {
      removedIds.push(id);
      continue;
    }

    const changeKind = classifyProviderChange(
      prev.item.provider,
      curr.item.provider,
    );
    if (changeKind === null) {
      unchangedProviderCount += 1;
      continue;
    }

    const previousProviderLabel =
      prevLabels.get(providerGroupKey(prev.item.provider)) ??
      FALLBACK_PROVIDER_LABEL;
    const currentProviderLabel =
      currLabels.get(providerGroupKey(curr.item.provider)) ??
      FALLBACK_PROVIDER_LABEL;

    const entry: ProviderReassignmentEntry = Object.freeze({
      id,
      kind: curr.item.kind,
      name: curr.item.name,
      changeKind,
      previousProvider: prev.item.provider,
      currentProvider: curr.item.provider,
      previousProviderLabel,
      currentProviderLabel,
      previousBucket: prev.bucket,
      currentBucket: curr.bucket,
      bucketChanged: prev.bucket !== curr.bucket,
      newlyBlocked: curr.bucket === "blocked" && prev.bucket !== "blocked",
      isCovered: curr.bucket === "covered",
      previousVersion: prev.item.version,
      version: curr.item.version,
      versionChanged: prev.item.version !== curr.item.version,
      previousTrust: prev.item.trust,
      trust: curr.item.trust,
      trustChanged: prev.item.trust !== curr.item.trust,
      previousFlags: freezeList(prev.item.flags),
      flags: freezeList(curr.item.flags),
      previousDecision: freezeDecision(prev.item.decision),
      decision: freezeDecision(curr.item.decision),
      origin: validOrigin(curr.item),
    });

    reassignments.push(entry);
    if (changeKind === "unknown-to-known") unknownToKnown.push(entry);
    else if (changeKind === "known-to-known") knownToKnown.push(entry);
    else knownToUnknown.push(entry);

    if (entry.newlyBlocked) newlyBlockedReassignments.push(entry);
  }

  for (const id of currIndexed.map.keys()) {
    if (!prevIndexed.map.has(id)) {
      addedIds.push(id);
    }
  }

  reassignments.sort(sortEntry);
  unknownToKnown.sort(sortEntry);
  knownToKnown.sort(sortEntry);
  knownToUnknown.sort(sortEntry);
  newlyBlockedReassignments.sort(sortEntry);
  addedIds.sort(compareCodeUnits);
  removedIds.sort(compareCodeUnits);

  return Object.freeze({
    status: "compared" as const,
    readOnly: true as const,
    requestId: current.requestId,
    belt: current.belt,
    hasReassignments: reassignments.length > 0,
    providerOrderChanged: hasCommonProviderOrderChanged(
      previous.items,
      current.items,
    ),
    requiresFreshView: false as const,
    reassignments: freezeList(reassignments),
    unknownToKnown: freezeList(unknownToKnown),
    knownToKnown: freezeList(knownToKnown),
    knownToUnknown: freezeList(knownToUnknown),
    newlyBlockedReassignments: freezeList(newlyBlockedReassignments),
    unchangedProviderCount,
    addedIds: freezeList(addedIds),
    removedIds: freezeList(removedIds),
    currentCounts: currIndexed.counts,
  });
}

function formatReassignmentLine(
  entry: ProviderReassignmentEntry,
  duplicateNameCount: ReadonlyMap<string, number>,
): ViewNode {
  const showOrigin = (duplicateNameCount.get(entry.name) ?? 0) > 1;
  const parts: string[] = [
    `Provider: ${entry.previousProviderLabel} → ${entry.currentProviderLabel}`,
  ];

  if (showOrigin) {
    parts.push(`Origin: ${originText(entry.origin)}`);
  }

  const categoryDetail = entry.newlyBlocked
    ? `Category: ${bucketLabel(entry.currentBucket)} (newly blocked; was ${bucketLabel(entry.previousBucket)})`
    : entry.isCovered
      ? `Category: ${bucketLabel(entry.currentBucket)} (not asked again)`
      : entry.bucketChanged
        ? `Category: ${bucketLabel(entry.currentBucket)} (was ${bucketLabel(entry.previousBucket)})`
        : `Category: ${bucketLabel(entry.currentBucket)}`;
  parts.push(categoryDetail);

  parts.push(
    entry.versionChanged
      ? `Version: ${entry.previousVersion} → ${entry.version}`
      : `Version: ${entry.version}`,
  );
  parts.push(
    entry.trustChanged
      ? `Trust: ${entry.previousTrust} → ${entry.trust}`
      : `Trust: ${entry.trust}`,
  );
  parts.push(`Flags: ${flagsText(entry.flags)}`);
  parts.push(
    `Current decision: ${entry.decision.outcome} (${entry.decision.reason})`,
  );

  return el(
    "li",
    {},
    `${entry.kind}: `,
    el("strong", {}, entry.name),
    ` (${entry.id}) — ${parts.join(" — ")}`,
  );
}

function reassignmentGroup(
  heading: string,
  entries: readonly ProviderReassignmentEntry[],
  duplicateNameCount: ReadonlyMap<string, number>,
): ViewNode[] {
  if (entries.length === 0) return [];
  return [
    el("h3", {}, `${heading}: ${entries.length}`),
    el(
      "ul",
      {},
      ...entries.map((entry) =>
        formatReassignmentLine(entry, duplicateNameCount),
      ),
    ),
  ];
}

function summarySection(
  comparison: BeltReviewProviderReassignment,
  currentItems: readonly ApprovalItem[],
): ViewNode {
  if (comparison.status === "different-request") {
    return el(
      "section",
      {},
      el("h2", {}, "Fresh review view required"),
      el("p", {}, comparison.reason),
      el(
        "p",
        {},
        `Previous request: ${comparison.previousBelt} (${comparison.previousRequestId}). Current request: ${comparison.currentBelt} (${comparison.currentRequestId}).`,
      ),
    );
  }

  if (comparison.status === "ambiguous-snapshot") {
    return el(
      "section",
      {},
      el("h2", {}, "Provider reassignment review unavailable"),
      el("p", {}, comparison.reason),
      el(
        "p",
        {},
        `Duplicate item identifiers: ${comparison.duplicateIds.join(", ")}.`,
      ),
    );
  }

  const readOnlyNote = el(
    "p",
    {},
    "This summary is read-only. No ownership was inferred, no trust labels were changed, and no answers were submitted.",
  );

  if (!comparison.hasReassignments) {
    const detail = comparison.providerOrderChanged
      ? "Provider order changed without any item moving between provider groups."
      : "No items changed provider groups between the two presentations.";
    return el(
      "section",
      {},
      el("h2", {}, "Provider group changes"),
      readOnlyNote,
      el("p", {}, detail),
    );
  }

  const nameCounts = new Map<string, number>();
  for (const item of currentItems) {
    nameCounts.set(item.name, (nameCounts.get(item.name) ?? 0) + 1);
  }

  return el(
    "section",
    {},
    el("h2", {}, "Provider group changes"),
    readOnlyNote,
    ...reassignmentGroup(
      "Unknown provider became known",
      comparison.unknownToKnown,
      nameCounts,
    ),
    ...reassignmentGroup(
      "Moved between known providers",
      comparison.knownToKnown,
      nameCounts,
    ),
    ...reassignmentGroup(
      "Known provider became unknown",
      comparison.knownToUnknown,
      nameCounts,
    ),
  );
}

/**
 * Render the existing provider-grouped beltApprovalView intact alongside a
 * single read-only summary of provider group changes. Fails closed when
 * duplicate item identifiers prevent an unambiguous comparison.
 */
export function beltReviewProviderReassignmentView(
  previous: ApprovalRequest,
  current: ApprovalRequest,
  choices: readonly ViewNode[] = [],
  details: ReadonlyMap<string, ChangedItem> | NoticeReviewBinding = new Map(),
): PickerView {
  const comparison = compareBeltReviewProviders(previous, current);

  if (comparison.status === "ambiguous-snapshot") {
    return {
      title: "Approve belt items",
      body: [summarySection(comparison, current.items)],
      announcement: comparison.reason,
    };
  }

  const currentView = beltApprovalView(current, choices, details);
  const summary = summarySection(comparison, current.items);
  const announcement =
    comparison.status === "different-request"
      ? `${comparison.reason} ${currentView.announcement ?? ""}`.trim()
      : currentView.announcement;

  return {
    title: currentView.title,
    body: [summary, ...currentView.body],
    announcement:
      announcement !== null && announcement.length > 0 ? announcement : null,
  };
}
