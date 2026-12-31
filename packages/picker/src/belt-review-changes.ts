/**
 * Read-only comparison between two supplied snapshots of a belt approval
 * request. Reuses sortForApproval and beltApprovalView without mutating
 * snapshots, carrying answers forward, granting permissions, or running scans.
 */

import type { ChangedItem } from "../../core/src/update-notice.ts";
import {
  beltApprovalView,
  sortForApproval,
  type ApprovalItem,
  type ApprovalRequest,
} from "./belt-approval.ts";
import type { NoticeReviewBinding } from "./notice-review-binding.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";

export type ApprovalBucket = "ask" | "covered" | "blocked";

export type ItemPresence =
  "added" | "removed" | "version-changed" | "same-version";

export type SnapshotItemChange = {
  readonly id: string;
  readonly kind: ApprovalItem["kind"];
  readonly name: string;
  readonly presence: ItemPresence;
  readonly provider: string | null;
  readonly previousProvider: string | null;
  readonly currentProvider: string | null;
  readonly previousVersion: string | null;
  readonly currentVersion: string | null;
  readonly versionChanged: boolean;
  readonly previousBucket: ApprovalBucket | null;
  readonly currentBucket: ApprovalBucket | null;
  readonly previousOutcome: string | null;
  readonly currentOutcome: string | null;
  readonly bucketChanged: boolean;
  readonly outcomeChanged: boolean;
  readonly previousReason: string | null;
  readonly currentReason: string | null;
};

export type BeltReviewComparison =
  | {
      readonly status: "compared";
      readonly readOnly: true;
      readonly requestId: string;
      readonly belt: string;
      readonly hasChanges: boolean;
      readonly reordered: boolean;
      readonly requiresFreshView: false;
      readonly newlyAsk: readonly SnapshotItemChange[];
      readonly newlyCovered: readonly SnapshotItemChange[];
      readonly nowPaused: readonly SnapshotItemChange[];
      readonly newlyBlocked: readonly SnapshotItemChange[];
      readonly outcomeChanged: readonly SnapshotItemChange[];
      readonly versionChanged: readonly SnapshotItemChange[];
      readonly added: readonly SnapshotItemChange[];
      readonly removed: readonly SnapshotItemChange[];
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
      readonly newlyAsk: readonly [];
      readonly newlyCovered: readonly [];
      readonly nowPaused: readonly [];
      readonly newlyBlocked: readonly [];
      readonly outcomeChanged: readonly [];
      readonly versionChanged: readonly [];
      readonly added: readonly [];
      readonly removed: readonly [];
    }
  | {
      readonly status: "ambiguous-snapshot";
      readonly readOnly: true;
      readonly reason: string;
      readonly requiresFreshView: true;
      readonly requestId: string;
      readonly belt: string;
      readonly duplicateIds: readonly string[];
      readonly newlyAsk: readonly [];
      readonly newlyCovered: readonly [];
      readonly nowPaused: readonly [];
      readonly newlyBlocked: readonly [];
      readonly outcomeChanged: readonly [];
      readonly versionChanged: readonly [];
      readonly added: readonly [];
      readonly removed: readonly [];
    };

type IndexedItem = {
  readonly item: ApprovalItem;
  readonly bucket: ApprovalBucket;
};

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function providerLabel(provider: string | null): string {
  return provider ?? "Provider not known";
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
  const leftUnknown = left.provider === null;
  const rightUnknown = right.provider === null;
  if (leftUnknown !== rightUnknown) return leftUnknown ? 1 : -1;
  return (
    compareCodeUnits(
      providerLabel(left.provider),
      providerLabel(right.provider),
    ) ||
    compareCodeUnits(left.name, right.name) ||
    compareCodeUnits(left.id, right.id)
  );
}

function indexSnapshot(items: readonly ApprovalItem[]): {
  readonly map: Map<string, IndexedItem>;
  readonly duplicateIds: string[];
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
  };
}

function isReordered(
  previousItems: readonly ApprovalItem[],
  currentItems: readonly ApprovalItem[],
): boolean {
  if (previousItems.length !== currentItems.length) return false;
  for (let i = 0; i < previousItems.length; i += 1) {
    if (previousItems[i].id !== currentItems[i].id) return true;
  }
  return false;
}

function describeItem(
  previous: IndexedItem | undefined,
  current: IndexedItem | undefined,
): SnapshotItemChange {
  const ref = current?.item ?? previous!.item;
  const versionChanged =
    previous !== undefined &&
    current !== undefined &&
    previous.item.version !== current.item.version;
  const presence: ItemPresence =
    previous === undefined
      ? "added"
      : current === undefined
        ? "removed"
        : versionChanged
          ? "version-changed"
          : "same-version";

  const previousBucket = previous?.bucket ?? null;
  const currentBucket = current?.bucket ?? null;
  const previousOutcome = previous?.item.decision.outcome ?? null;
  const currentOutcome = current?.item.decision.outcome ?? null;

  return Object.freeze({
    id: ref.id,
    kind: ref.kind,
    name: ref.name,
    presence,
    provider: current ? current.item.provider : previous!.item.provider,
    previousProvider: previous ? previous.item.provider : null,
    currentProvider: current ? current.item.provider : null,
    previousVersion: previous ? previous.item.version : null,
    currentVersion: current ? current.item.version : null,
    versionChanged,
    previousBucket,
    currentBucket,
    previousOutcome,
    currentOutcome,
    bucketChanged: previousBucket !== currentBucket,
    outcomeChanged: previousOutcome !== currentOutcome,
    previousReason: previous ? previous.item.decision.reason : null,
    currentReason: current ? current.item.decision.reason : null,
  });
}

function freezeList(
  items: SnapshotItemChange[],
): readonly SnapshotItemChange[] {
  return Object.freeze([...items].sort(sortKeyCompare));
}

const emptyList: readonly [] = Object.freeze([]);

/**
 * Compare two snapshots of a belt approval request by stable item identifier
 * and version. Never matches by name alone and never carries answers forward.
 */
export function compareBeltReviewSnapshots(
  previous: ApprovalRequest,
  current: ApprovalRequest,
): BeltReviewComparison {
  const currIndexed = indexSnapshot(current.items);
  if (currIndexed.duplicateIds.length > 0) {
    return Object.freeze({
      status: "ambiguous-snapshot" as const,
      readOnly: true as const,
      reason:
        "The current snapshot contains duplicate item identifiers and cannot be reviewed unambiguously.",
      requiresFreshView: true as const,
      requestId: current.requestId,
      belt: current.belt,
      duplicateIds: Object.freeze(currIndexed.duplicateIds),
      newlyAsk: emptyList,
      newlyCovered: emptyList,
      nowPaused: emptyList,
      newlyBlocked: emptyList,
      outcomeChanged: emptyList,
      versionChanged: emptyList,
      added: emptyList,
      removed: emptyList,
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
      newlyAsk: emptyList,
      newlyCovered: emptyList,
      nowPaused: emptyList,
      newlyBlocked: emptyList,
      outcomeChanged: emptyList,
      versionChanged: emptyList,
      added: emptyList,
      removed: emptyList,
    });
  }

  const prevIndexed = indexSnapshot(previous.items);
  const allDuplicates = [
    ...new Set([...prevIndexed.duplicateIds, ...currIndexed.duplicateIds]),
  ].sort(compareCodeUnits);

  if (allDuplicates.length > 0) {
    return Object.freeze({
      status: "ambiguous-snapshot" as const,
      readOnly: true as const,
      reason:
        "One or both snapshots contain duplicate item identifiers and cannot be compared.",
      requiresFreshView: true as const,
      requestId: current.requestId,
      belt: current.belt,
      duplicateIds: Object.freeze(allDuplicates),
      newlyAsk: emptyList,
      newlyCovered: emptyList,
      nowPaused: emptyList,
      newlyBlocked: emptyList,
      outcomeChanged: emptyList,
      versionChanged: emptyList,
      added: emptyList,
      removed: emptyList,
    });
  }

  const allIds = new Set<string>([
    ...prevIndexed.map.keys(),
    ...currIndexed.map.keys(),
  ]);

  const newlyAsk: SnapshotItemChange[] = [];
  const newlyCovered: SnapshotItemChange[] = [];
  const nowPaused: SnapshotItemChange[] = [];
  const newlyBlocked: SnapshotItemChange[] = [];
  const outcomeChanged: SnapshotItemChange[] = [];
  const versionChanged: SnapshotItemChange[] = [];
  const added: SnapshotItemChange[] = [];
  const removed: SnapshotItemChange[] = [];
  let unchangedCount = 0;

  for (const id of allIds) {
    const prev = prevIndexed.map.get(id);
    const curr = currIndexed.map.get(id);
    const change = describeItem(prev, curr);

    if (change.presence === "added") {
      added.push(change);
    } else if (change.presence === "removed") {
      removed.push(change);
    } else if (change.versionChanged) {
      versionChanged.push(change);
    }

    if (curr !== undefined) {
      if (curr.bucket === "ask" && prev?.bucket !== "ask") {
        newlyAsk.push(change);
      }
      if (curr.bucket === "covered" && prev?.bucket !== "covered") {
        newlyCovered.push(change);
      }
      if (curr.bucket === "blocked" && prev?.bucket !== "blocked") {
        newlyBlocked.push(change);
      }
      if (
        curr.item.decision.outcome === "paused" &&
        prev?.item.decision.outcome !== "paused"
      ) {
        nowPaused.push(change);
      }
    }

    if (
      change.presence === "same-version" &&
      !change.bucketChanged &&
      !change.outcomeChanged
    ) {
      unchangedCount += 1;
    }
    if (
      change.presence === "same-version" &&
      !change.bucketChanged &&
      change.outcomeChanged
    ) {
      outcomeChanged.push(change);
    }
  }

  const sortedCurrent = sortForApproval(current.items);
  const reordered = isReordered(previous.items, current.items);
  const hasChanges =
    newlyAsk.length > 0 ||
    newlyCovered.length > 0 ||
    nowPaused.length > 0 ||
    newlyBlocked.length > 0 ||
    outcomeChanged.length > 0 ||
    versionChanged.length > 0 ||
    added.length > 0 ||
    removed.length > 0;

  return Object.freeze({
    status: "compared" as const,
    readOnly: true as const,
    requestId: current.requestId,
    belt: current.belt,
    hasChanges,
    reordered,
    requiresFreshView: false as const,
    newlyAsk: freezeList(newlyAsk),
    newlyCovered: freezeList(newlyCovered),
    nowPaused: freezeList(nowPaused),
    newlyBlocked: freezeList(newlyBlocked),
    outcomeChanged: freezeList(outcomeChanged),
    versionChanged: freezeList(versionChanged),
    added: freezeList(added),
    removed: freezeList(removed),
    unchangedCount,
    currentCounts: Object.freeze({
      ask: sortedCurrent.ask.length,
      covered: sortedCurrent.covered.length,
      blocked: sortedCurrent.blocked.length,
    }),
  });
}

function formatChangeLine(change: SnapshotItemChange): ViewNode {
  const versionDetail =
    change.presence === "version-changed"
      ? `Version ${change.previousVersion} → ${change.currentVersion}`
      : change.presence === "removed"
        ? `Previous version ${change.previousVersion}`
        : `Version ${change.currentVersion}`;
  const stateDetail =
    change.presence === "removed"
      ? `Removed (was ${change.previousOutcome})`
      : change.presence === "added"
        ? `Added (${change.currentOutcome})`
        : change.outcomeChanged
          ? `${change.previousOutcome} → ${change.currentOutcome}`
          : `${change.currentOutcome}`;
  return el(
    "li",
    {},
    `${change.kind}: `,
    el("strong", {}, change.name),
    ` (${change.id}) — Provider: ${providerLabel(change.provider)} — ${versionDetail} — ${stateDetail}`,
  );
}

function changeGroup(
  heading: string,
  items: readonly SnapshotItemChange[],
): ViewNode[] {
  if (items.length === 0) return [];
  return [
    el("h3", {}, `${heading}: ${items.length}`),
    el("ul", {}, ...items.map(formatChangeLine)),
  ];
}

function summarySection(comparison: BeltReviewComparison): ViewNode {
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

  if (!comparison.hasChanges) {
    const detail = comparison.reordered
      ? "Items were only reordered. No items were added, removed, changed in version, or moved between review groups."
      : "No items changed between the two snapshots.";
    return el(
      "section",
      {},
      el("h2", {}, "Changes since previous snapshot"),
      el("p", {}, detail),
    );
  }

  const nowPausedIds = new Set(comparison.nowPaused.map((entry) => entry.id));
  const otherBlocked = comparison.newlyBlocked.filter(
    (entry) => !nowPausedIds.has(entry.id),
  );

  return el(
    "section",
    {},
    el("h2", {}, "Changes since previous snapshot"),
    el(
      "p",
      {},
      "This summary is read-only. No previous answers were carried forward and no permissions were granted.",
    ),
    ...changeGroup("Newly requiring approval", comparison.newlyAsk),
    ...changeGroup("Covered elsewhere", comparison.newlyCovered),
    ...changeGroup("Now paused", comparison.nowPaused),
    ...changeGroup("Now blocked (other)", otherBlocked),
    ...changeGroup(
      "Outcome changed within the same review group",
      comparison.outcomeChanged,
    ),
    ...changeGroup("Present at a different version", comparison.versionChanged),
    ...changeGroup("Removed from request", comparison.removed),
  );
}

/**
 * Render the current provider-grouped approval review intact alongside a
 * read-only comparison summary between the previous and current snapshots.
 * Fails closed when duplicate item identifiers prevent an unambiguous view.
 */
export function beltReviewChangesView(
  previous: ApprovalRequest,
  current: ApprovalRequest,
  choices: readonly ViewNode[] = [],
  details: ReadonlyMap<string, ChangedItem> | NoticeReviewBinding = new Map(),
): PickerView {
  const comparison = compareBeltReviewSnapshots(previous, current);

  if (comparison.status === "ambiguous-snapshot") {
    return {
      title: "Approve belt items",
      body: [summarySection(comparison)],
      announcement: comparison.reason,
    };
  }

  const currentView = beltApprovalView(current, choices, details);
  const summary = summarySection(comparison);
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
