import {
  providerDisplayLabels,
  providerGroupKey,
  type ApprovalItem,
  type ApprovalRequest,
} from "./belt-approval.ts";

export type ReviewVersionProviderEntry = {
  readonly key: string;
  readonly targetId: string;
  readonly kind: ApprovalItem["kind"];
  readonly name: string;
  readonly scope: string;
  readonly version: string;
  readonly provider: string | null;
  readonly providerLabel: string;
  readonly trust: string;
  readonly flags: readonly string[];
  readonly pending: boolean;
};

export type ReviewVersionProviderProgress = {
  readonly key: string;
  readonly version: string;
  readonly providerTotal: number;
  readonly outstandingQuestions: readonly string[];
  readonly entries: readonly ReviewVersionProviderEntry[];
};

export type ReviewProviderProgress = {
  readonly provider: string | null;
  readonly label: string;
  readonly total: number;
  readonly outstanding: number;
};

export type ReviewVersionProviderOrder = "version" | "provider";

export type ReviewVersionProviderProgressView = {
  readonly requestId: string;
  readonly readOnly: true;
  readonly order: ReviewVersionProviderOrder;
  readonly providers: readonly ReviewProviderProgress[];
  readonly versions: readonly ReviewVersionProviderProgress[];
  readonly entries: readonly ReviewVersionProviderEntry[];
  readonly questionIds: readonly string[];
  readonly rows: ReadonlyMap<string, ApprovalItem>;
};

function compare(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function entryScope(item: ApprovalItem): string {
  if (item.kind === "skill" && item.origin?.kind === "skill") {
    return `${item.origin.repo} · ${item.origin.path}`;
  }
  if (item.kind === "tool" && item.origin?.kind === "tool") {
    return item.origin.server;
  }
  return "Scope not known";
}

/** Build a read-only version directory with provider totals from original rows. */
export function createReviewVersionProviderProgress(
  request: ApprovalRequest,
): ReviewVersionProviderProgressView {
  const labels = providerDisplayLabels(request.items);
  const rows = new Map<string, ApprovalItem>();
  const seen = new Set<string>();
  const providerCounts = new Map<
    string,
    { provider: string | null; total: number; outstanding: number }
  >();
  const entries = request.items.map((item): ReviewVersionProviderEntry => {
    if (seen.has(item.id)) {
      throw new TypeError("Review rows must have unique identities");
    }
    seen.add(item.id);
    rows.set(item.id, item);

    const providerKey = providerGroupKey(item.provider);
    const providerCount = providerCounts.get(providerKey) ?? {
      provider: item.provider,
      total: 0,
      outstanding: 0,
    };
    providerCount.total += 1;
    const pending = item.decision.outcome === "approval-required";
    if (pending) providerCount.outstanding += 1;
    providerCounts.set(providerKey, providerCount);

    return Object.freeze({
      key: JSON.stringify([request.requestId, item.id, item.version]),
      targetId: item.id,
      kind: item.kind,
      name: item.name,
      scope: entryScope(item),
      version: item.version,
      provider: item.provider,
      providerLabel: labels.get(providerKey) ?? "Provider not known",
      trust: item.trust,
      flags: Object.freeze([...item.flags]),
      pending,
    });
  });

  const providers = [...providerCounts.values()]
    .sort(
      (left, right) =>
        Number(left.provider === null) - Number(right.provider === null) ||
        compare(left.provider ?? "", right.provider ?? ""),
    )
    .map((provider): ReviewProviderProgress =>
      Object.freeze({
        provider: provider.provider,
        label:
          labels.get(providerGroupKey(provider.provider)) ??
          "Provider not known",
        total: provider.total,
        outstanding: provider.outstanding,
      }),
    );
  const providerTotals = new Map(
    providers.map((provider) => [
      providerGroupKey(provider.provider),
      provider.total,
    ]),
  );

  const byVersion = new Map<string, ReviewVersionProviderEntry[]>();
  for (const entry of entries) {
    const key = JSON.stringify([
      providerGroupKey(entry.provider),
      entry.version,
    ]);
    const group = byVersion.get(key) ?? [];
    group.push(entry);
    byVersion.set(key, group);
  }

  const versions = [...byVersion.entries()]
    .map(([key, groupedEntries]): ReviewVersionProviderProgress => {
      const first = groupedEntries[0]!;
      const orderedEntries = [...groupedEntries].sort(
        (left, right) =>
          compare(left.scope, right.scope) ||
          compare(left.name, right.name) ||
          compare(left.targetId, right.targetId),
      );
      return Object.freeze({
        key,
        version: first.version,
        providerTotal:
          providerTotals.get(providerGroupKey(first.provider)) ?? 0,
        outstandingQuestions: Object.freeze(
          orderedEntries
            .filter((entry) => entry.pending)
            .map((entry) => entry.targetId),
        ),
        entries: Object.freeze(orderedEntries),
      });
    })
    .sort(
      (left, right) =>
        compare(left.version, right.version) ||
        compare(
          left.entries[0]!.providerLabel,
          right.entries[0]!.providerLabel,
        ) ||
        compare(left.key, right.key),
    );

  return Object.freeze({
    requestId: request.requestId,
    readOnly: true as const,
    order: "version" as const,
    providers: Object.freeze(providers),
    versions: Object.freeze(versions),
    entries: Object.freeze(entries),
    questionIds: Object.freeze(
      entries.filter((entry) => entry.pending).map((entry) => entry.targetId),
    ),
    rows,
  });
}

/** Return the same snapshot in provider order without changing its questions. */
export function setReviewVersionProviderOrder(
  view: ReviewVersionProviderProgressView,
): ReviewVersionProviderProgressView {
  const entries = [...view.entries].sort(
    (left, right) =>
      compare(
        providerGroupKey(left.provider),
        providerGroupKey(right.provider),
      ) ||
      compare(left.scope, right.scope) ||
      compare(left.name, right.name) ||
      compare(left.targetId, right.targetId),
  );
  return Object.freeze({
    ...view,
    order: "provider" as const,
    entries: Object.freeze(entries),
  });
}
