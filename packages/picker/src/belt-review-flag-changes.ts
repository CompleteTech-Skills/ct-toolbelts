/**
 * Read-only comparison of flags and trust labels between two supplied snapshots
 * of the same belt approval request. Matches items by stable identifier only,
 * keeps provider grouping and current decisions visible, distinguishes trust
 * label changes from version changes, and renders alongside beltApprovalView
 * without making decisions, collecting answers, or altering settings.
 */

import type { ApprovalDecision } from "../../core/src/approval-decisions.ts";
import type { ChangedItem } from "../../core/src/update-notice.ts";
import {
  beltApprovalView,
  sortForApproval,
  type ApprovalItem,
  type ApprovalOrigin,
  type ApprovalRequest,
} from "./belt-approval.ts";
import {
  compareBeltReviewSnapshots,
  type ApprovalBucket,
} from "./belt-review-changes.ts";
import type { NoticeReviewBinding } from "./notice-review-binding.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";

const UNKNOWN_PROVIDER_LABEL = "Provider not known";

export type FlagAndTrustItemStatus =
  "changed" | "unchanged" | "added" | "removed";

export type FlagAndTrustItemChange = {
  readonly id: string;
  readonly kind: ApprovalItem["kind"];
  readonly name: string;
  readonly status: FlagAndTrustItemStatus;
  readonly provider: string | null;
  readonly previousProvider: string | null;
  readonly currentProvider: string | null;
  readonly origin: ApprovalOrigin | null;
  readonly originKnown: boolean;
  readonly previousBucket: ApprovalBucket | null;
  readonly currentBucket: ApprovalBucket | null;
  readonly bucketChanged: boolean;
  readonly previousDecision: ApprovalDecision | null;
  readonly currentDecision: ApprovalDecision | null;
  readonly previousVersion: string | null;
  readonly currentVersion: string | null;
  readonly versionChanged: boolean;
  readonly previousTrust: string | null;
  readonly currentTrust: string | null;
  readonly trustChanged: boolean;
  readonly previousFlags: readonly string[];
  readonly currentFlags: readonly string[];
  readonly addedFlags: readonly string[];
  readonly clearedFlags: readonly string[];
  readonly flagsChanged: boolean;
  readonly flagsReorderedOnly: boolean;
  readonly hasLabelChanges: boolean;
};

export type FlagChangeProviderGroup = {
  readonly provider: string | null;
  readonly label: string;
  readonly items: readonly FlagAndTrustItemChange[];
};

export type BeltReviewFlagComparison =
  | {
      readonly status: "compared";
      readonly readOnly: true;
      readonly requestId: string;
      readonly belt: string;
      readonly hasLabelChanges: boolean;
      readonly hasVersionChanges: boolean;
      readonly hasChanges: boolean;
      readonly reorderedFlagsOnly: boolean;
      readonly requiresFreshView: false;
      readonly providers: readonly FlagChangeProviderGroup[];
      readonly items: readonly FlagAndTrustItemChange[];
      readonly flagChanged: readonly FlagAndTrustItemChange[];
      readonly trustChanged: readonly FlagAndTrustItemChange[];
      readonly versionChanged: readonly FlagAndTrustItemChange[];
      readonly added: readonly FlagAndTrustItemChange[];
      readonly removed: readonly FlagAndTrustItemChange[];
      readonly reorderedOnly: readonly FlagAndTrustItemChange[];
      readonly unchangedCount: number;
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
      readonly providers: readonly [];
      readonly items: readonly [];
      readonly flagChanged: readonly [];
      readonly trustChanged: readonly [];
      readonly versionChanged: readonly [];
      readonly added: readonly [];
      readonly removed: readonly [];
      readonly reorderedOnly: readonly [];
    }
  | {
      readonly status: "ambiguous-snapshot";
      readonly readOnly: true;
      readonly reason: string;
      readonly requiresFreshView: true;
      readonly requestId: string;
      readonly belt: string;
      readonly duplicateIds: readonly string[];
      readonly providers: readonly [];
      readonly items: readonly [];
      readonly flagChanged: readonly [];
      readonly trustChanged: readonly [];
      readonly versionChanged: readonly [];
      readonly added: readonly [];
      readonly removed: readonly [];
      readonly reorderedOnly: readonly [];
    };

type IndexedItem = {
  readonly item: ApprovalItem;
  readonly bucket: ApprovalBucket;
};

const emptyList: readonly [] = Object.freeze([]);

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function providerLabel(provider: string | null): string {
  return provider ?? UNKNOWN_PROVIDER_LABEL;
}

function compareProviders(left: string | null, right: string | null): number {
  const leftUnknown = left === null;
  const rightUnknown = right === null;
  if (leftUnknown !== rightUnknown) return leftUnknown ? 1 : -1;
  return compareCodeUnits(providerLabel(left), providerLabel(right));
}

function sortKeyCompare(
  left: {
    readonly provider: string | null;
    readonly name: string;
    readonly id: string;
  },
  right: {
    readonly provider: string | null;
    readonly name: string;
    readonly id: string;
  },
): number {
  return (
    compareProviders(left.provider, right.provider) ||
    compareCodeUnits(left.name, right.name) ||
    compareCodeUnits(left.id, right.id)
  );
}

function indexById(items: readonly ApprovalItem[]): Map<string, IndexedItem> {
  const sorted = sortForApproval(items);
  const map = new Map<string, IndexedItem>();
  const record = (bucket: ApprovalBucket, list: readonly ApprovalItem[]) => {
    for (const item of list) {
      map.set(item.id, { item, bucket });
    }
  };
  record("ask", sorted.ask);
  record("covered", sorted.covered);
  record("blocked", sorted.blocked);
  return map;
}

function freezeDecision(
  decision: ApprovalDecision | undefined,
): ApprovalDecision | null {
  if (decision === undefined) return null;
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

function uniqueSortedFlags(flags: readonly string[]): readonly string[] {
  return Object.freeze([...new Set(flags)].sort(compareCodeUnits));
}

function arraysEqual(
  left: readonly string[],
  right: readonly string[],
): boolean {
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    if (left[i] !== right[i]) return false;
  }
  return true;
}

function describeFlagChange(
  previous: IndexedItem | undefined,
  current: IndexedItem | undefined,
): FlagAndTrustItemChange {
  const ref = current?.item ?? previous!.item;
  const previousFlags = previous
    ? uniqueSortedFlags(previous.item.flags)
    : emptyList;
  const currentFlags = current
    ? uniqueSortedFlags(current.item.flags)
    : emptyList;
  const previousSet = new Set(previousFlags);
  const currentSet = new Set(currentFlags);

  const addedFlags =
    previous !== undefined && current !== undefined
      ? Object.freeze(currentFlags.filter((flag) => !previousSet.has(flag)))
      : emptyList;
  const clearedFlags =
    previous !== undefined && current !== undefined
      ? Object.freeze(previousFlags.filter((flag) => !currentSet.has(flag)))
      : emptyList;
  const flagsChanged = addedFlags.length > 0 || clearedFlags.length > 0;
  const flagsReorderedOnly =
    previous !== undefined &&
    current !== undefined &&
    !flagsChanged &&
    !arraysEqual(previous.item.flags, current.item.flags);

  const trustChanged =
    previous !== undefined &&
    current !== undefined &&
    previous.item.trust !== current.item.trust;
  const versionChanged =
    previous !== undefined &&
    current !== undefined &&
    previous.item.version !== current.item.version;
  const hasLabelChanges = flagsChanged || trustChanged;

  const status: FlagAndTrustItemStatus =
    previous === undefined
      ? "added"
      : current === undefined
        ? "removed"
        : hasLabelChanges || versionChanged
          ? "changed"
          : "unchanged";

  const origin = validOrigin(ref);
  const previousBucket = previous?.bucket ?? null;
  const currentBucket = current?.bucket ?? null;

  return Object.freeze({
    id: ref.id,
    kind: ref.kind,
    name: ref.name,
    status,
    provider: current ? current.item.provider : previous!.item.provider,
    previousProvider: previous ? previous.item.provider : null,
    currentProvider: current ? current.item.provider : null,
    origin,
    originKnown: origin !== null,
    previousBucket,
    currentBucket,
    bucketChanged: previousBucket !== currentBucket,
    previousDecision: freezeDecision(previous?.item.decision),
    currentDecision: freezeDecision(current?.item.decision),
    previousVersion: previous ? previous.item.version : null,
    currentVersion: current ? current.item.version : null,
    versionChanged,
    previousTrust: previous ? previous.item.trust : null,
    currentTrust: current ? current.item.trust : null,
    trustChanged,
    previousFlags,
    currentFlags,
    addedFlags,
    clearedFlags,
    flagsChanged,
    flagsReorderedOnly,
    hasLabelChanges,
  });
}

function freezeList(
  entries: FlagAndTrustItemChange[],
): readonly FlagAndTrustItemChange[] {
  return Object.freeze([...entries].sort(sortKeyCompare));
}

function groupByProvider(
  entries: readonly FlagAndTrustItemChange[],
): readonly FlagChangeProviderGroup[] {
  const byProvider = new Map<
    string,
    { provider: string | null; items: FlagAndTrustItemChange[] }
  >();
  for (const entry of entries) {
    const key = entry.provider === null ? "\0unknown" : `p:${entry.provider}`;
    let group = byProvider.get(key);
    if (group === undefined) {
      group = { provider: entry.provider, items: [] };
      byProvider.set(key, group);
    }
    group.items.push(entry);
  }
  return Object.freeze(
    [...byProvider.values()]
      .sort((left, right) => compareProviders(left.provider, right.provider))
      .map((group) =>
        Object.freeze({
          provider: group.provider,
          label: providerLabel(group.provider),
          items: freezeList(group.items),
        }),
      ),
  );
}

/**
 * Compare flags, trust labels, and versions between two snapshots of the same
 * belt approval request. Matches strictly by stable item identifier.
 */
export function compareBeltReviewFlags(
  previous: ApprovalRequest,
  current: ApprovalRequest,
): BeltReviewFlagComparison {
  const base = compareBeltReviewSnapshots(previous, current);

  if (base.status === "ambiguous-snapshot") {
    return Object.freeze({
      status: "ambiguous-snapshot" as const,
      readOnly: true as const,
      reason: base.reason,
      requiresFreshView: true as const,
      requestId: base.requestId,
      belt: base.belt,
      duplicateIds: base.duplicateIds,
      providers: emptyList,
      items: emptyList,
      flagChanged: emptyList,
      trustChanged: emptyList,
      versionChanged: emptyList,
      added: emptyList,
      removed: emptyList,
      reorderedOnly: emptyList,
    });
  }

  if (base.status === "different-request") {
    return Object.freeze({
      status: "different-request" as const,
      readOnly: true as const,
      reason: base.reason,
      requiresFreshView: true as const,
      previousRequestId: base.previousRequestId,
      previousBelt: base.previousBelt,
      currentRequestId: base.currentRequestId,
      currentBelt: base.currentBelt,
      providers: emptyList,
      items: emptyList,
      flagChanged: emptyList,
      trustChanged: emptyList,
      versionChanged: emptyList,
      added: emptyList,
      removed: emptyList,
      reorderedOnly: emptyList,
    });
  }

  const prevIndexed = indexById(previous.items);
  const currIndexed = indexById(current.items);
  const allIds = new Set<string>([
    ...prevIndexed.keys(),
    ...currIndexed.keys(),
  ]);

  const items: FlagAndTrustItemChange[] = [];
  const flagChanged: FlagAndTrustItemChange[] = [];
  const trustChanged: FlagAndTrustItemChange[] = [];
  const versionChanged: FlagAndTrustItemChange[] = [];
  const added: FlagAndTrustItemChange[] = [];
  const removed: FlagAndTrustItemChange[] = [];
  const reorderedOnly: FlagAndTrustItemChange[] = [];
  let unchangedCount = 0;

  for (const id of allIds) {
    const entry = describeFlagChange(prevIndexed.get(id), currIndexed.get(id));
    items.push(entry);

    if (entry.status === "added") {
      added.push(entry);
    } else if (entry.status === "removed") {
      removed.push(entry);
    } else if (entry.status === "unchanged") {
      unchangedCount += 1;
      if (entry.flagsReorderedOnly) {
        reorderedOnly.push(entry);
      }
    }

    if (entry.flagsChanged) flagChanged.push(entry);
    if (entry.trustChanged) trustChanged.push(entry);
    if (entry.versionChanged) versionChanged.push(entry);
  }

  const sortedItems = freezeList(items);
  const hasLabelChanges = flagChanged.length > 0 || trustChanged.length > 0;
  const hasVersionChanges = versionChanged.length > 0;
  const hasChanges =
    hasLabelChanges ||
    hasVersionChanges ||
    added.length > 0 ||
    removed.length > 0;

  return Object.freeze({
    status: "compared" as const,
    readOnly: true as const,
    requestId: current.requestId,
    belt: current.belt,
    hasLabelChanges,
    hasVersionChanges,
    hasChanges,
    reorderedFlagsOnly: !hasChanges && reorderedOnly.length > 0,
    requiresFreshView: false as const,
    providers: groupByProvider(sortedItems),
    items: sortedItems,
    flagChanged: freezeList(flagChanged),
    trustChanged: freezeList(trustChanged),
    versionChanged: freezeList(versionChanged),
    added: freezeList(added),
    removed: freezeList(removed),
    reorderedOnly: freezeList(reorderedOnly),
    unchangedCount,
    currentCounts: base.currentCounts,
  });
}

function originText(origin: ApprovalOrigin | null): string {
  if (origin === null) return "Origin not supplied";
  return origin.kind === "skill"
    ? `${origin.repo} (${origin.path})`
    : origin.server;
}

function flagsText(flags: readonly string[]): string {
  return flags.length === 0 ? "No flags" : flags.join(", ");
}

function formatItemEntry(entry: FlagAndTrustItemChange): ViewNode {
  const details: string[] = [`Origin: ${originText(entry.origin)}`];

  if (entry.status === "removed") {
    details.push("Removed from request");
    if (entry.previousDecision !== null) {
      details.push(
        `Previous decision: ${entry.previousDecision.outcome} (${entry.previousDecision.reason})`,
      );
    }
    details.push(`Previous version: ${entry.previousVersion}`);
    details.push(`Previous trust: ${entry.previousTrust}`);
    details.push(`Previous flags: ${flagsText(entry.previousFlags)}`);
  } else if (entry.status === "added") {
    details.push("Added to request");
    if (entry.currentDecision !== null) {
      details.push(
        `Current decision: ${entry.currentDecision.outcome} (${entry.currentDecision.reason})`,
      );
    }
    details.push(`Version: ${entry.currentVersion}`);
    details.push(`Trust: ${entry.currentTrust}`);
    details.push(`Flags: ${flagsText(entry.currentFlags)}`);
  } else {
    if (entry.currentDecision !== null) {
      details.push(
        `Current decision: ${entry.currentDecision.outcome} (${entry.currentDecision.reason})`,
      );
    }
    if (!entry.bucketChanged && entry.currentBucket !== null) {
      details.push(`Review group unchanged: ${entry.currentBucket}`);
    }
    if (entry.addedFlags.length > 0) {
      details.push(`Added flags: ${entry.addedFlags.join(", ")}`);
    }
    if (entry.clearedFlags.length > 0) {
      details.push(`Cleared flags: ${entry.clearedFlags.join(", ")}`);
    }
    if (!entry.flagsChanged && entry.flagsReorderedOnly) {
      details.push("Flags reordered only");
    }
    if (entry.trustChanged) {
      details.push(
        `Trust changed: ${entry.previousTrust} → ${entry.currentTrust}`,
      );
    } else {
      details.push(`Trust unchanged: ${entry.currentTrust}`);
    }
    if (entry.versionChanged) {
      details.push(
        `Version changed: ${entry.previousVersion} → ${entry.currentVersion}`,
      );
    } else {
      details.push(`Version unchanged: ${entry.currentVersion}`);
    }
  }

  return el(
    "li",
    {},
    `${entry.kind}: `,
    el("strong", {}, entry.name),
    ` (${entry.id}) — ${details.join(" — ")}`,
  );
}

function flagSummarySection(comparison: BeltReviewFlagComparison): ViewNode {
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
      el("h2", {}, "Review comparison unavailable"),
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
    "This summary is read-only. No decisions were made, no previous answers were carried forward, and no settings were altered.",
  );

  if (!comparison.hasChanges) {
    const detail = comparison.reorderedFlagsOnly
      ? "Flags were only reordered. No flags were added or cleared, and no trust labels or versions changed."
      : "No flag, trust label, or version changes between the two snapshots.";
    return el(
      "section",
      {},
      el("h2", {}, "Flag and trust label changes"),
      readOnlyNote,
      el("p", {}, detail),
    );
  }

  const groupNodes: ViewNode[] = [];
  for (const group of comparison.providers) {
    const visibleItems = group.items.filter(
      (entry) => entry.status !== "unchanged",
    );
    if (visibleItems.length === 0) continue;
    groupNodes.push(
      el("h3", {}, group.label),
      el("ul", {}, ...visibleItems.map(formatItemEntry)),
    );
  }

  return el(
    "section",
    {},
    el("h2", {}, "Flag and trust label changes"),
    readOnlyNote,
    ...groupNodes,
  );
}

/**
 * Render the existing provider-grouped beltApprovalView intact alongside a
 * read-only comparison of flags, trust labels, and versions between two
 * snapshots of the same request. Fails closed on duplicate item identifiers.
 */
export function beltReviewFlagChangesView(
  previous: ApprovalRequest,
  current: ApprovalRequest,
  choices: readonly ViewNode[] = [],
  details: ReadonlyMap<string, ChangedItem> | NoticeReviewBinding = new Map(),
): PickerView {
  const comparison = compareBeltReviewFlags(previous, current);

  if (comparison.status === "ambiguous-snapshot") {
    return {
      title: "Approve belt items",
      body: [flagSummarySection(comparison)],
      announcement: comparison.reason,
    };
  }

  const currentView = beltApprovalView(current, choices, details);
  const summary = flagSummarySection(comparison);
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
