/**
 * Read-only comparison of supplied item origins between two snapshots of the
 * same belt approval request. Highlights when an item keeps its stable ID and
 * visible version while changing repository/folder (skill) or server (tool),
 * separates actual moves from newly supplied or missing origin details, and
 * reuses compareBeltReviewSnapshots for request identity, ambiguous IDs,
 * additions, and removals. Never mutates inputs or carries answers forward.
 */

import type { ApprovalDecision } from "../../core/src/approval-decisions.ts";
import type { ChangedItem } from "../../core/src/update-notice.ts";
import {
  beltApprovalView,
  providerDisplayLabels,
  providerGroupKey,
  sortForApproval,
  type ApprovalItem,
  type ApprovalRequest,
} from "./belt-approval.ts";
import {
  compareBeltReviewSnapshots,
  type ApprovalBucket,
  type SnapshotItemChange,
} from "./belt-review-changes.ts";
import type { NoticeReviewBinding } from "./notice-review-binding.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";

const FALLBACK_PROVIDER_LABEL = "Provider not known";

export type OriginChangeKind =
  "moved" | "newly-supplied" | "became-missing" | "both-missing" | "unchanged";

export type QuestionStatusLabel = "Needs decision" | "Covered" | "Blocked";

export type OriginSnapshot =
  | {
      readonly kind: "skill";
      readonly missing: false;
      readonly repo: string;
      readonly path: string;
      readonly label: string;
    }
  | {
      readonly kind: "tool";
      readonly missing: false;
      readonly server: string;
      readonly label: string;
    }
  | {
      readonly kind: ApprovalItem["kind"];
      readonly missing: true;
      readonly reason: string;
      readonly label: string;
    };

export type OriginItemChange = {
  readonly id: string;
  readonly kind: ApprovalItem["kind"];
  readonly name: string;
  readonly originChange: OriginChangeKind;
  readonly previousOrigin: OriginSnapshot;
  readonly currentOrigin: OriginSnapshot;
  readonly repoChanged: boolean;
  readonly pathChanged: boolean;
  readonly serverChanged: boolean;
  readonly kindChanged: boolean;
  readonly previousVersion: string;
  readonly currentVersion: string;
  readonly versionChanged: boolean;
  readonly sameVersion: boolean;
  readonly provider: string | null;
  readonly previousProvider: string | null;
  readonly currentProvider: string | null;
  readonly previousProviderLabel: string;
  readonly currentProviderLabel: string;
  readonly providerChanged: boolean;
  readonly previousTrust: string;
  readonly currentTrust: string;
  readonly trustChanged: boolean;
  readonly flags: readonly string[];
  readonly previousBucket: ApprovalBucket;
  readonly currentBucket: ApprovalBucket;
  readonly bucketChanged: boolean;
  readonly questionStatus: ApprovalBucket;
  readonly questionStatusLabel: QuestionStatusLabel;
  readonly previousDecision: ApprovalDecision;
  readonly currentDecision: ApprovalDecision;
  readonly requiresReReview: boolean;
  readonly carriesPreviousAnswer: false;
};

export type BeltReviewOriginComparison =
  | {
      readonly status: "compared";
      readonly readOnly: true;
      readonly answersCarriedForward: 0;
      readonly requestId: string;
      readonly belt: string;
      readonly hasOriginChanges: boolean;
      readonly hasMovedOrigins: boolean;
      readonly hasSameVersionOriginMoves: boolean;
      readonly reordered: boolean;
      readonly requiresFreshView: false;
      readonly moved: readonly OriginItemChange[];
      readonly movedSameVersion: readonly OriginItemChange[];
      readonly newlySupplied: readonly OriginItemChange[];
      readonly becameMissing: readonly OriginItemChange[];
      readonly bothMissing: readonly OriginItemChange[];
      readonly unchangedOrigin: readonly OriginItemChange[];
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
      readonly answersCarriedForward: 0;
      readonly reason: string;
      readonly requiresFreshView: true;
      readonly previousRequestId: string;
      readonly previousBelt: string;
      readonly currentRequestId: string;
      readonly currentBelt: string;
      readonly moved: readonly [];
      readonly movedSameVersion: readonly [];
      readonly newlySupplied: readonly [];
      readonly becameMissing: readonly [];
      readonly bothMissing: readonly [];
      readonly unchangedOrigin: readonly [];
      readonly added: readonly [];
      readonly removed: readonly [];
    }
  | {
      readonly status: "ambiguous-snapshot";
      readonly readOnly: true;
      readonly answersCarriedForward: 0;
      readonly reason: string;
      readonly requiresFreshView: true;
      readonly requestId: string;
      readonly belt: string;
      readonly duplicateIds: readonly string[];
      readonly moved: readonly [];
      readonly movedSameVersion: readonly [];
      readonly newlySupplied: readonly [];
      readonly becameMissing: readonly [];
      readonly bothMissing: readonly [];
      readonly unchangedOrigin: readonly [];
      readonly added: readonly [];
      readonly removed: readonly [];
    };

type IndexedItem = {
  readonly item: ApprovalItem;
  readonly bucket: ApprovalBucket;
};

const emptyList: readonly [] = Object.freeze([]);

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function compareProviders(left: string | null, right: string | null): number {
  const leftUnknown = left === null;
  const rightUnknown = right === null;
  if (leftUnknown !== rightUnknown) return leftUnknown ? 1 : -1;
  return compareCodeUnits(left ?? "", right ?? "");
}

function sortEntry(left: OriginItemChange, right: OriginItemChange): number {
  return (
    compareProviders(left.currentProvider, right.currentProvider) ||
    compareCodeUnits(left.name, right.name) ||
    compareCodeUnits(left.id, right.id)
  );
}

function freezeList(
  entries: readonly OriginItemChange[],
): readonly OriginItemChange[] {
  return Object.freeze([...entries].sort(sortEntry));
}

function freezeDecision(decision: ApprovalDecision): ApprovalDecision {
  return Object.freeze({
    outcome: decision.outcome,
    reason: decision.reason,
    requiresHumanApproval: decision.requiresHumanApproval,
  });
}

function hasText(value: string): boolean {
  return value.trim().length > 0;
}

function statusLabelFor(bucket: ApprovalBucket): QuestionStatusLabel {
  if (bucket === "ask") return "Needs decision";
  if (bucket === "covered") return "Covered";
  return "Blocked";
}

function describeOrigin(item: ApprovalItem): OriginSnapshot {
  const origin = item.origin;
  if (origin === undefined) {
    const reason = "Origin details were not supplied.";
    return Object.freeze({
      kind: item.kind,
      missing: true as const,
      reason,
      label: reason,
    });
  }

  if (origin.kind !== item.kind) {
    const reason = `Origin details do not match item kind (item is ${item.kind}, origin is ${origin.kind}).`;
    return Object.freeze({
      kind: item.kind,
      missing: true as const,
      reason,
      label: reason,
    });
  }

  if (origin.kind === "skill") {
    const hasRepo = hasText(origin.repo);
    const hasPath = hasText(origin.path);
    if (!hasRepo || !hasPath) {
      const missingPart =
        !hasRepo && !hasPath
          ? "repository and folder path"
          : !hasRepo
            ? "repository"
            : "folder path";
      const reason = `Skill origin is missing ${missingPart}.`;
      return Object.freeze({
        kind: "skill" as const,
        missing: true as const,
        reason,
        label: reason,
      });
    }
    return Object.freeze({
      kind: "skill" as const,
      missing: false as const,
      repo: origin.repo,
      path: origin.path,
      label: `Repository: ${origin.repo}, Folder: ${origin.path}`,
    });
  }

  if (!hasText(origin.server)) {
    const reason = "Tool origin is missing server name.";
    return Object.freeze({
      kind: "tool" as const,
      missing: true as const,
      reason,
      label: reason,
    });
  }

  return Object.freeze({
    kind: "tool" as const,
    missing: false as const,
    server: origin.server,
    label: `Server: ${origin.server}`,
  });
}

function classifyOriginChange(
  previous: OriginSnapshot,
  current: OriginSnapshot,
): OriginChangeKind {
  if (previous.missing && current.missing) return "both-missing";
  if (previous.missing && !current.missing) return "newly-supplied";
  if (!previous.missing && current.missing) return "became-missing";
  if (previous.missing || current.missing) return "moved";

  if (previous.kind !== current.kind) return "moved";
  if (previous.kind === "skill" && current.kind === "skill") {
    return previous.repo === current.repo && previous.path === current.path
      ? "unchanged"
      : "moved";
  }
  if (previous.kind === "tool" && current.kind === "tool") {
    return previous.server === current.server ? "unchanged" : "moved";
  }
  return "moved";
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

/**
 * Compare supplied origins across two snapshots of the same belt approval
 * request. Reuses compareBeltReviewSnapshots for request identity, ambiguous
 * IDs, additions, removals, and row reordering.
 */
export function compareBeltReviewOrigins(
  previous: ApprovalRequest,
  current: ApprovalRequest,
): BeltReviewOriginComparison {
  const base = compareBeltReviewSnapshots(previous, current);

  if (base.status === "ambiguous-snapshot") {
    return Object.freeze({
      status: "ambiguous-snapshot" as const,
      readOnly: true as const,
      answersCarriedForward: 0 as const,
      reason: base.reason,
      requiresFreshView: true as const,
      requestId: base.requestId,
      belt: base.belt,
      duplicateIds: base.duplicateIds,
      moved: emptyList,
      movedSameVersion: emptyList,
      newlySupplied: emptyList,
      becameMissing: emptyList,
      bothMissing: emptyList,
      unchangedOrigin: emptyList,
      added: emptyList,
      removed: emptyList,
    });
  }

  if (base.status === "different-request") {
    return Object.freeze({
      status: "different-request" as const,
      readOnly: true as const,
      answersCarriedForward: 0 as const,
      reason: base.reason,
      requiresFreshView: true as const,
      previousRequestId: base.previousRequestId,
      previousBelt: base.previousBelt,
      currentRequestId: base.currentRequestId,
      currentBelt: base.currentBelt,
      moved: emptyList,
      movedSameVersion: emptyList,
      newlySupplied: emptyList,
      becameMissing: emptyList,
      bothMissing: emptyList,
      unchangedOrigin: emptyList,
      added: emptyList,
      removed: emptyList,
    });
  }

  const prevIndexed = indexById(previous.items);
  const currIndexed = indexById(current.items);
  const prevLabels = providerDisplayLabels(previous.items);
  const currLabels = providerDisplayLabels(current.items);

  const moved: OriginItemChange[] = [];
  const movedSameVersion: OriginItemChange[] = [];
  const newlySupplied: OriginItemChange[] = [];
  const becameMissing: OriginItemChange[] = [];
  const bothMissing: OriginItemChange[] = [];
  const unchangedOrigin: OriginItemChange[] = [];
  let unchangedCount = 0;

  for (const [id, prev] of prevIndexed) {
    const curr = currIndexed.get(id);
    if (curr === undefined) continue;

    const previousOrigin = describeOrigin(prev.item);
    const currentOrigin = describeOrigin(curr.item);
    const originChange = classifyOriginChange(previousOrigin, currentOrigin);
    const versionChanged = prev.item.version !== curr.item.version;
    const kindChanged = prev.item.kind !== curr.item.kind;
    const bucketChanged = prev.bucket !== curr.bucket;
    const outcomeChanged =
      prev.item.decision.outcome !== curr.item.decision.outcome;

    const repoChanged =
      !previousOrigin.missing &&
      !currentOrigin.missing &&
      previousOrigin.kind === "skill" &&
      currentOrigin.kind === "skill" &&
      previousOrigin.repo !== currentOrigin.repo;
    const pathChanged =
      !previousOrigin.missing &&
      !currentOrigin.missing &&
      previousOrigin.kind === "skill" &&
      currentOrigin.kind === "skill" &&
      previousOrigin.path !== currentOrigin.path;
    const serverChanged =
      !previousOrigin.missing &&
      !currentOrigin.missing &&
      previousOrigin.kind === "tool" &&
      currentOrigin.kind === "tool" &&
      previousOrigin.server !== currentOrigin.server;

    const entry: OriginItemChange = Object.freeze({
      id,
      kind: curr.item.kind,
      name: curr.item.name,
      originChange,
      previousOrigin,
      currentOrigin,
      repoChanged,
      pathChanged,
      serverChanged,
      kindChanged,
      previousVersion: prev.item.version,
      currentVersion: curr.item.version,
      versionChanged,
      sameVersion: !versionChanged,
      provider: curr.item.provider,
      previousProvider: prev.item.provider,
      currentProvider: curr.item.provider,
      previousProviderLabel:
        prevLabels.get(providerGroupKey(prev.item.provider)) ??
        FALLBACK_PROVIDER_LABEL,
      currentProviderLabel:
        currLabels.get(providerGroupKey(curr.item.provider)) ??
        FALLBACK_PROVIDER_LABEL,
      providerChanged: prev.item.provider !== curr.item.provider,
      previousTrust: prev.item.trust,
      currentTrust: curr.item.trust,
      trustChanged: prev.item.trust !== curr.item.trust,
      flags: Object.freeze([...curr.item.flags]),
      previousBucket: prev.bucket,
      currentBucket: curr.bucket,
      bucketChanged,
      questionStatus: curr.bucket,
      questionStatusLabel: statusLabelFor(curr.bucket),
      previousDecision: freezeDecision(prev.item.decision),
      currentDecision: freezeDecision(curr.item.decision),
      requiresReReview:
        (originChange !== "unchanged" && originChange !== "both-missing") ||
        versionChanged ||
        kindChanged,
      carriesPreviousAnswer: false as const,
    });

    if (originChange === "moved") {
      moved.push(entry);
      if (entry.sameVersion) movedSameVersion.push(entry);
    } else if (originChange === "newly-supplied") {
      newlySupplied.push(entry);
    } else if (originChange === "became-missing") {
      becameMissing.push(entry);
    } else if (originChange === "both-missing") {
      bothMissing.push(entry);
    } else {
      unchangedOrigin.push(entry);
      if (
        !versionChanged &&
        !kindChanged &&
        !bucketChanged &&
        !outcomeChanged
      ) {
        unchangedCount += 1;
      }
    }
  }

  const hasOriginChanges =
    moved.length > 0 || newlySupplied.length > 0 || becameMissing.length > 0;

  return Object.freeze({
    status: "compared" as const,
    readOnly: true as const,
    answersCarriedForward: 0 as const,
    requestId: current.requestId,
    belt: current.belt,
    hasOriginChanges,
    hasMovedOrigins: moved.length > 0,
    hasSameVersionOriginMoves: movedSameVersion.length > 0,
    reordered: base.reordered,
    requiresFreshView: false as const,
    moved: freezeList(moved),
    movedSameVersion: freezeList(movedSameVersion),
    newlySupplied: freezeList(newlySupplied),
    becameMissing: freezeList(becameMissing),
    bothMissing: freezeList(bothMissing),
    unchangedOrigin: freezeList(unchangedOrigin),
    added: base.added,
    removed: base.removed,
    unchangedCount,
    currentCounts: base.currentCounts,
  });
}

function formatOriginEntry(entry: OriginItemChange): ViewNode {
  const details: string[] = [
    `Previous origin: ${entry.previousOrigin.label}`,
    `Current origin: ${entry.currentOrigin.label}`,
    entry.providerChanged
      ? `Provider: ${entry.previousProviderLabel} → ${entry.currentProviderLabel}`
      : `Provider: ${entry.currentProviderLabel}`,
    `Question status: ${entry.questionStatusLabel} (${entry.currentDecision.outcome}: ${entry.currentDecision.reason})`,
    entry.versionChanged
      ? `Version: ${entry.previousVersion} → ${entry.currentVersion}`
      : `Version unchanged: ${entry.currentVersion}`,
    entry.trustChanged
      ? `Trust: ${entry.previousTrust} → ${entry.currentTrust}`
      : `Trust: ${entry.currentTrust}`,
    `Flags: ${entry.flags.length === 0 ? "No flags" : entry.flags.join(", ")}`,
  ];

  return el(
    "li",
    {},
    `${entry.kind}: `,
    el("strong", {}, entry.name),
    ` (${entry.id}) — ${details.join(" — ")}`,
  );
}

function originGroup(
  heading: string,
  entries: readonly OriginItemChange[],
): ViewNode[] {
  if (entries.length === 0) return [];
  return [
    el("h3", {}, `${heading}: ${entries.length}`),
    el("ul", {}, ...entries.map(formatOriginEntry)),
  ];
}

function snapshotChangeGroup(
  heading: string,
  items: readonly SnapshotItemChange[],
): ViewNode[] {
  if (items.length === 0) return [];
  return [
    el("h3", {}, `${heading}: ${items.length}`),
    el(
      "ul",
      {},
      ...items.map((item) => {
        const provider = item.provider ?? FALLBACK_PROVIDER_LABEL;
        const version =
          item.presence === "removed"
            ? `Previous version: ${item.previousVersion}`
            : `Version: ${item.currentVersion}`;
        return el(
          "li",
          {},
          `${item.kind}: `,
          el("strong", {}, item.name),
          ` (${item.id}) — Provider: ${provider} — ${version}`,
        );
      }),
    ),
  ];
}

function summarySection(comparison: BeltReviewOriginComparison): ViewNode {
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
      el("h2", {}, "Origin comparison unavailable"),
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
    "This summary is read-only. No previous answers were carried forward and no permissions were granted.",
  );

  const hasAnyDisclosure =
    comparison.hasOriginChanges ||
    comparison.bothMissing.length > 0 ||
    comparison.added.length > 0 ||
    comparison.removed.length > 0;

  if (!hasAnyDisclosure) {
    const detail = comparison.reordered
      ? "Items were only reordered. No supplied origins changed between the two snapshots."
      : "No supplied origin changes between the two snapshots.";
    return el(
      "section",
      {},
      el("h2", {}, "Item origin changes"),
      readOnlyNote,
      el("p", {}, detail),
    );
  }

  const movedWithVersionChange = comparison.moved.filter(
    (entry) => entry.versionChanged,
  );

  return el(
    "section",
    {},
    el("h2", {}, "Item origin changes"),
    readOnlyNote,
    ...originGroup(
      "Origin moved with same version",
      comparison.movedSameVersion,
    ),
    ...originGroup("Origin moved with version change", movedWithVersionChange),
    ...originGroup("Origin details newly supplied", comparison.newlySupplied),
    ...originGroup("Origin details missing", comparison.becameMissing),
    ...originGroup(
      "Origin details absent in both snapshots",
      comparison.bothMissing,
    ),
    ...snapshotChangeGroup("Added to request", comparison.added),
    ...snapshotChangeGroup("Removed from request", comparison.removed),
  );
}

/**
 * Render the existing provider-grouped beltApprovalView intact alongside a
 * read-only summary of origin changes between two snapshots of the same
 * request. Fails closed when duplicate item identifiers prevent an unambiguous
 * comparison.
 */
export function beltReviewOriginChangesView(
  previous: ApprovalRequest,
  current: ApprovalRequest,
  choices: readonly ViewNode[] = [],
  details: ReadonlyMap<string, ChangedItem> | NoticeReviewBinding = new Map(),
): PickerView {
  const comparison = compareBeltReviewOrigins(previous, current);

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
