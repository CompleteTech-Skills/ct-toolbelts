import {
  decideApproval,
  type ApprovalDecision,
  type ApprovalFacts,
  type ApprovalOperation,
  type ApprovalScope,
  type ApprovalSetting,
} from "./approval-decisions.ts";

export interface ScopedApprovalDecision {
  readonly scope: ApprovalScope;
  readonly scopeId: string;
  readonly operation: ApprovalOperation | string | undefined;
  readonly outcome: ApprovalDecision["outcome"];
  readonly requiresHumanApproval: boolean;
}

export interface DetailedScopedApprovalDecision extends ScopedApprovalDecision {
  readonly setting: ApprovalSetting;
  readonly reason: ApprovalDecision["reason"];
}

export interface ApprovalScopeComparison {
  readonly itemId?: string;
  readonly operation?: ApprovalOperation;
  readonly currentVersion?: string;
  readonly status: "agreement" | "disagreement" | "unresolved";
  readonly records: readonly ScopedApprovalDecision[];
}

export interface DetailedApprovalScopeComparison extends Omit<
  ApprovalScopeComparison,
  "records"
> {
  readonly records: readonly DetailedScopedApprovalDecision[];
}

interface ComparisonRecord extends ScopedApprovalDecision {
  readonly setting?: ApprovalSetting;
  readonly reason?: ApprovalDecision["reason"];
}

const operations: readonly ApprovalOperation[] = [
  "search",
  "download",
  "load",
  "unload",
];

function nonblank(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareRecords(a: ComparisonRecord, b: ComparisonRecord): number {
  return (
    compareText(a.scope, b.scope) ||
    compareText(a.scopeId, b.scopeId) ||
    compareText(a.operation ?? "", b.operation ?? "") ||
    compareText(a.outcome, b.outcome) ||
    Number(a.requiresHumanApproval) - Number(b.requiresHumanApproval) ||
    compareText(a.setting ?? "", b.setting ?? "") ||
    compareText(a.reason ?? "", b.reason ?? "")
  );
}

function compareScopes(
  supplied: readonly ApprovalFacts[],
  detailed: boolean,
): (ApprovalScopeComparison | DetailedApprovalScopeComparison)[] {
  const grouped = new Map<string, ApprovalScopeComparison>();
  const incomplete: ApprovalScopeComparison[] = [];

  for (const facts of supplied) {
    // Runtime callers can have partial data even though valid typed callers
    // provide ApprovalFacts. Keep those records visible and unresolved.
    const raw = facts as ApprovalFacts & {
      readonly operation?: string;
      readonly itemId?: string;
      readonly currentVersion?: string;
    };
    const decision = decideApproval(raw);
    const operation = operations.includes(raw.operation as ApprovalOperation)
      ? (raw.operation as ApprovalOperation)
      : undefined;
    const itemId = nonblank(raw.itemId) ? raw.itemId : undefined;
    const currentVersion = nonblank(raw.currentVersion)
      ? raw.currentVersion
      : undefined;
    const comparedVersion = operation === "search" ? undefined : currentVersion;
    const record: ComparisonRecord = {
      scope: raw.scope,
      scopeId: raw.scopeId,
      operation: raw.operation,
      outcome: decision.outcome,
      requiresHumanApproval: decision.requiresHumanApproval,
      ...(detailed ? { setting: raw.setting, reason: decision.reason } : {}),
    };

    const needsItemAndVersion = operation !== "search";
    if (
      operation === undefined ||
      (needsItemAndVersion &&
        (itemId === undefined || currentVersion === undefined))
    ) {
      incomplete.push({
        ...(itemId === undefined ? {} : { itemId }),
        ...(operation === undefined ? {} : { operation }),
        ...(currentVersion === undefined ? {} : { currentVersion }),
        status: "unresolved",
        records: [record],
      });
      continue;
    }

    const key = JSON.stringify([
      itemId ?? null,
      operation,
      comparedVersion ?? null,
    ]);
    const existing = grouped.get(key);
    if (existing) {
      (existing.records as ComparisonRecord[]).push(record);
    } else {
      grouped.set(key, {
        ...(itemId === undefined ? {} : { itemId }),
        operation,
        ...(comparedVersion === undefined
          ? {}
          : { currentVersion: comparedVersion }),
        status: "agreement",
        records: [record],
      });
    }
  }

  const comparisons = [...grouped.values()];
  for (const group of comparisons) {
    const records = group.records as ComparisonRecord[];
    records.sort(compareRecords);
    const first = records[0];
    if (
      records.some(
        (record) =>
          record.outcome !== first.outcome ||
          record.requiresHumanApproval !== first.requiresHumanApproval,
      )
    ) {
      (group as { status: ApprovalScopeComparison["status"] }).status =
        "disagreement";
    }
  }

  comparisons.sort(
    (a, b) =>
      compareText(a.itemId ?? "", b.itemId ?? "") ||
      compareText(a.operation ?? "", b.operation ?? "") ||
      compareText(a.currentVersion ?? "", b.currentVersion ?? ""),
  );
  incomplete.sort((a, b) => {
    const ar = a.records[0];
    const br = b.records[0];
    return (
      compareText(a.itemId ?? "", b.itemId ?? "") ||
      compareText(a.operation ?? "", b.operation ?? "") ||
      compareText(a.currentVersion ?? "", b.currentVersion ?? "") ||
      compareRecords(ar, br)
    );
  });
  return [...comparisons, ...incomplete];
}

/**
 * Evaluate each supplied scope independently, then compare decisions for the
 * same item, operation, and current version. This function grants nothing.
 */
export function compareApprovalScopes(
  supplied: readonly ApprovalFacts[],
): ApprovalScopeComparison[] {
  return compareScopes(supplied, false) as ApprovalScopeComparison[];
}

/** Return the summary comparison with each supplied setting and decision reason. */
export function compareApprovalScopesDetailed(
  supplied: readonly ApprovalFacts[],
): DetailedApprovalScopeComparison[] {
  return compareScopes(supplied, true) as DetailedApprovalScopeComparison[];
}
