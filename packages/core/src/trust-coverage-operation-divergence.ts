/** Pure read-only comparison of download and load trust decisions. */

import type {
  ApprovalDecision,
  ApprovalEvidence,
  ApprovalScope,
} from "./approval-decisions.ts";
import {
  decideByTrust,
  trustWarning,
  type TrustedItem,
  type TrustLevel,
  type TrustWarning,
} from "./trust-levels.ts";

export type TrustDivergenceItem = Readonly<Omit<TrustedItem, "operation">>;

export type OperationDivergenceKind =
  "none" | "outcome-differs" | "download-only-covered" | "load-only-covered";

export interface ScopeTrustWarning {
  readonly scope: ApprovalScope;
  readonly scopeId: string;
  readonly warning: TrustWarning | null;
}

export interface TrustOperationDivergence {
  readonly itemId: string;
  readonly version: string;
  readonly source: string | null;
  readonly download: ApprovalDecision | null;
  readonly load: ApprovalDecision | null;
  readonly diverges: boolean;
  readonly divergenceKind: OperationDivergenceKind;
  readonly noMatchingScope: boolean;
  readonly scopeWarnings: readonly ScopeTrustWarning[];
}

function isTrustLevel(scope: ApprovalScope): scope is TrustLevel {
  return scope === "skill" || scope === "provider" || scope === "source";
}

function collectScopeWarnings(
  grants: readonly ApprovalEvidence[],
): readonly ScopeTrustWarning[] {
  const seen = new Map<string, ScopeTrustWarning>();
  for (const grant of grants) {
    const key = `${grant.scope}\0${grant.scopeId}`;
    if (seen.has(key)) continue;
    const warning = isTrustLevel(grant.scope)
      ? Object.freeze(trustWarning(grant.scope, grant.scopeId))
      : null;
    seen.set(
      key,
      Object.freeze({
        scope: grant.scope,
        scopeId: grant.scopeId,
        warning,
      }),
    );
  }
  const entries = [...seen.values()].sort((a, b) => {
    if (a.scope !== b.scope) return a.scope < b.scope ? -1 : 1;
    if (a.scopeId !== b.scopeId) return a.scopeId < b.scopeId ? -1 : 1;
    return 0;
  });
  return Object.freeze(entries);
}

function classifyDivergence(
  download: ApprovalDecision | null,
  load: ApprovalDecision | null,
): OperationDivergenceKind {
  if (download === null && load === null) return "none";
  if (download !== null && load === null) return "download-only-covered";
  if (download === null && load !== null) return "load-only-covered";
  if (download !== null && load !== null && download.outcome !== load.outcome) {
    return "outcome-differs";
  }
  return "none";
}

/**
 * Compare download and load outcomes by applying `decideByTrust` twice to the
 * same item with the supplied grants. Does not save trust, access accounts, or
 * perform any download or load.
 */
export function compareTrustOperationDivergence(
  item: TrustDivergenceItem,
  grants: readonly ApprovalEvidence[],
): TrustOperationDivergence {
  const download = decideByTrust({ ...item, operation: "download" }, grants);
  const load = decideByTrust({ ...item, operation: "load" }, grants);
  const divergenceKind = classifyDivergence(download, load);
  const noMatchingScope = download === null || load === null;

  return Object.freeze({
    itemId: item.itemId,
    version: item.version,
    source: item.source,
    download,
    load,
    diverges: divergenceKind !== "none",
    divergenceKind,
    noMatchingScope,
    scopeWarnings: collectScopeWarnings(grants),
  });
}
