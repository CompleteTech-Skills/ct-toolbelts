/** Pure derivation of ChangedItem and UpdateNotice data from approval evidence. */

import {
  decideApproval,
  type ApprovalDecision,
  type ApprovalEvidence,
  type ApprovalFacts,
  type ApprovalScope,
} from "./approval-decisions.ts";
import {
  createUpdateNotice,
  type ChangedItem,
  type UpdateNotice,
} from "./update-notice.ts";

export type CurrentVersionedItem =
  | {
      readonly kind: "skill";
      readonly itemId: string;
      readonly name: string;
      readonly repository: string;
      readonly currentCommit: string;
    }
  | {
      readonly kind: "tool";
      readonly itemId: string;
      readonly name: string;
      readonly server: string;
      readonly currentFingerprint: string;
      readonly changedFields?: readonly string[];
    };

export type VersionSource = "exact-item" | "observed-scope";

export type VersionNoticeEvidenceResult = {
  readonly decision: ApprovalDecision;
  readonly itemId: string;
  readonly scope: ApprovalScope;
  readonly scopeId: string;
  readonly kind: "skill" | "tool";
  readonly name: string;
  readonly server: string | null;
  readonly repository: string | null;
  readonly previousVersion: string | null;
  readonly currentVersion: string;
  readonly versionSource: VersionSource | null;
  readonly changedItem: ChangedItem | null;
  readonly notice: UpdateNotice | null;
};

const commitPattern = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const fingerprintPattern = /^sha256:[0-9a-f]{64}$/;

type ResolvedPreviousVersion = {
  readonly version: string;
  readonly source: VersionSource;
};

function nonblank(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function itemCurrentVersion(item: CurrentVersionedItem): string {
  return item.kind === "skill" ? item.currentCommit : item.currentFingerprint;
}

function isValidVersionForKind(
  kind: "skill" | "tool",
  version: string,
): boolean {
  return kind === "skill"
    ? commitPattern.test(version)
    : fingerprintPattern.test(version);
}

/**
 * Resolve the previous version strictly following `decideApproval`'s exact-item
 * and `never-ask` `observedVersions` rules. Never infers history from display names.
 */
function resolvePreviousVersion(
  facts: ApprovalFacts,
  evidence: ApprovalEvidence | undefined,
): ResolvedPreviousVersion | null {
  if (facts.operation !== "download" && facts.operation !== "load") return null;
  if (!evidence || evidence.valid !== true) return null;

  const scopeGrant = facts.setting === "never-ask";
  let resolved: ResolvedPreviousVersion | null =
    evidence.itemId === facts.itemId && nonblank(evidence.approvedVersion)
      ? { version: evidence.approvedVersion, source: "exact-item" }
      : null;

  if (scopeGrant && evidence.observedVersions !== undefined) {
    if (
      !Array.isArray(evidence.observedVersions) ||
      !evidence.observedVersions.every(
        (entry) => entry && nonblank(entry.itemId) && nonblank(entry.version),
      )
    ) {
      return null;
    }
    const matches = evidence.observedVersions.filter(
      (entry) => entry.itemId === facts.itemId,
    );
    if (matches.length > 1) return null;
    if (matches.length === 1) {
      resolved = { version: matches[0].version, source: "observed-scope" };
    }
  }

  return resolved;
}

function buildChangedItem(
  item: CurrentVersionedItem,
  previousVersion: string,
): ChangedItem {
  if (item.kind === "skill") {
    return Object.freeze({
      kind: "skill",
      name: item.name,
      repository: item.repository,
      previousCommit: previousVersion,
      currentCommit: item.currentCommit,
    });
  }
  const changedFields =
    item.changedFields === undefined
      ? undefined
      : Object.freeze([...item.changedFields]);
  return Object.freeze({
    kind: "tool",
    name: item.name,
    server: item.server,
    previousFingerprint: previousVersion,
    currentFingerprint: item.currentFingerprint,
    ...(changedFields === undefined ? {} : { changedFields }),
  });
}

function deriveWithDecision(
  decision: ApprovalDecision,
  facts: ApprovalFacts,
  item: CurrentVersionedItem,
): {
  readonly previousVersion: string | null;
  readonly versionSource: VersionSource | null;
  readonly changedItem: ChangedItem | null;
  readonly notice: UpdateNotice | null;
} {
  const empty = {
    previousVersion: null,
    versionSource: null,
    changedItem: null,
    notice: null,
  };
  if (decision.outcome !== "soft-warning") return empty;
  if (facts.operation !== "download" && facts.operation !== "load")
    return empty;

  const currentVersion = itemCurrentVersion(item);
  if (facts.itemId !== item.itemId || facts.currentVersion !== currentVersion) {
    return empty;
  }

  const resolved = resolvePreviousVersion(facts, facts.evidence);
  if (
    resolved === null ||
    resolved.version === currentVersion ||
    !isValidVersionForKind(item.kind, resolved.version)
  ) {
    return empty;
  }

  const changedItem = buildChangedItem(item, resolved.version);
  const notice = createUpdateNotice(decision, changedItem);
  if (notice === null) return empty;

  return {
    previousVersion: resolved.version,
    versionSource: resolved.source,
    changedItem,
    notice,
  };
}

/**
 * Derive `ChangedItem` data for `createUpdateNotice` from approval facts and
 * the corresponding current item, or `null` unless the decision is a soft
 * warning with a verifiable previous version.
 */
export function deriveChangedItemFromEvidence(
  facts: ApprovalFacts,
  item: CurrentVersionedItem,
): ChangedItem | null {
  const decision = decideApproval(facts);
  return deriveWithDecision(decision, facts, item).changedItem;
}

/**
 * Evaluate `facts` with `decideApproval` and derive any update notice while
 * keeping full item, server, repository, and version identifiers intact for review.
 */
export function createUpdateNoticeFromEvidence(
  facts: ApprovalFacts,
  item: CurrentVersionedItem,
): VersionNoticeEvidenceResult {
  const decision = decideApproval(facts);
  const derived = deriveWithDecision(decision, facts, item);
  return Object.freeze({
    decision,
    itemId: item.itemId,
    scope: facts.scope,
    scopeId: facts.scopeId,
    kind: item.kind,
    name: item.name,
    server: item.kind === "tool" ? item.server : null,
    repository: item.kind === "skill" ? item.repository : null,
    previousVersion: derived.previousVersion,
    currentVersion: itemCurrentVersion(item),
    versionSource: derived.versionSource,
    changedItem: derived.changedItem,
    notice: derived.notice,
  });
}
