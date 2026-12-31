import type { ApprovalItem, ApprovalRequest } from "./belt-approval.ts";

export type BeltReviewVersionEntry = {
  readonly key: string;
  readonly targetId: string;
  readonly kind: ApprovalItem["kind"];
  readonly name: string;
  readonly scope: string;
  readonly version: string;
  readonly trust: string;
  readonly flags: readonly string[];
  readonly pending: boolean;
};

export type BeltReviewVersionGroup = {
  readonly provider: string;
  readonly entries: readonly BeltReviewVersionEntry[];
};

export type BeltReviewVersionNavigation = {
  readonly requestId: string;
  readonly readOnly: true;
  readonly groups: readonly BeltReviewVersionGroup[];
  readonly entries: readonly BeltReviewVersionEntry[];
  readonly questionIds: readonly string[];
  readonly rows: ReadonlyMap<string, ApprovalItem>;
};

export type BeltReviewVersionNavigationResult =
  | {
      readonly status: "selected";
      readonly item: ApprovalItem;
      readonly focusId: string;
      readonly pending: boolean;
    }
  | { readonly status: "stale" };

function compare(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function providerLabel(provider: string | null): string {
  return provider ?? "Provider not known";
}

function itemScope(item: ApprovalItem): string {
  if (item.kind === "skill" && item.origin?.kind === "skill") {
    return `${item.origin.repo} · ${item.origin.path}`;
  }
  if (item.kind === "tool" && item.origin?.kind === "tool") {
    return item.origin.server;
  }
  return "Scope not known";
}

function needsApproval(item: ApprovalItem): boolean {
  return item.decision.outcome === "approval-required";
}

/** Build a read-only, current-snapshot directory. Keys bind to request, row, and full version. */
export function createBeltReviewVersionNavigation(
  request: ApprovalRequest,
): BeltReviewVersionNavigation {
  const seen = new Set<string>();
  const seenIds = new Set<string>();
  const rows = new Map<string, ApprovalItem>();
  const entries = request.items.map((item) => {
    const key = JSON.stringify([request.requestId, item.id, item.version]);
    if (seen.has(key) || seenIds.has(item.id))
      throw new TypeError("Review rows must have unique identities");
    seen.add(key);
    seenIds.add(item.id);
    rows.set(item.id, item);
    return Object.freeze({
      key,
      targetId: item.id,
      kind: item.kind,
      name: item.name,
      scope: itemScope(item),
      version: item.version,
      trust: item.trust,
      flags: Object.freeze([...item.flags]),
      pending: needsApproval(item),
    });
  });

  entries.sort(
    (left, right) =>
      compare(
        providerLabel(rows.get(left.targetId)!.provider),
        providerLabel(rows.get(right.targetId)!.provider),
      ) ||
      compare(left.scope, right.scope) ||
      compare(left.version, right.version) ||
      compare(left.targetId, right.targetId),
  );

  const grouped = new Map<string, BeltReviewVersionEntry[]>();
  for (const entry of entries) {
    const provider = providerLabel(rows.get(entry.targetId)!.provider);
    const group = grouped.get(provider) ?? [];
    group.push(entry);
    grouped.set(provider, group);
  }

  return Object.freeze({
    requestId: request.requestId,
    readOnly: true as const,
    groups: Object.freeze(
      [...grouped].map(([provider, groupedEntries]) =>
        Object.freeze({ provider, entries: Object.freeze(groupedEntries) }),
      ),
    ),
    entries: Object.freeze(entries),
    questionIds: Object.freeze(
      entries.filter((entry) => entry.pending).map((entry) => entry.targetId),
    ),
    rows,
  });
}

/** Resolve a directory keyboard action against this snapshot only. */
export function navigateBeltReviewVersionEntry(
  navigation: BeltReviewVersionNavigation,
  key: string,
): BeltReviewVersionNavigationResult {
  const entry = navigation.entries.find((candidate) => candidate.key === key);
  if (entry === undefined) return { status: "stale" };
  const item = navigation.rows.get(entry.targetId);
  if (item === undefined || item.version !== entry.version) {
    return { status: "stale" };
  }
  return {
    status: "selected",
    item,
    focusId: entry.targetId,
    pending: entry.pending,
  };
}
