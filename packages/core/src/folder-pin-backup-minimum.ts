import type { OfflineFolderPinResult } from "./folder-pin-offline-inventory.ts";
import {
  canonicalRepository,
  type SkillFolderIdentity,
} from "./skill-folder-cache.ts";

export type FolderPinBackupRequirement = {
  /** Label referring to this required exact folder pin. */
  label: string;
  /** Exact repository, folder, and commit identity required. */
  identity: SkillFolderIdentity;
};

export type FolderPinBackupInventoryEntry = {
  /** Exact pin identity recorded by the offline inventory. */
  identity: SkillFolderIdentity;
  /** Offline inventory outcome for that pin in this cache. */
  result: OfflineFolderPinResult;
};

export type FolderPinBackupCache = {
  /** Unique identifier for this offline cache copy. */
  id: string;
  /** Existing offline inventory results for this cache. */
  entries: readonly FolderPinBackupInventoryEntry[];
};

export type AnalyzeFolderPinBackupMinimumOptions = {
  requirements: readonly FolderPinBackupRequirement[];
  caches: readonly FolderPinBackupCache[];
};

export type FolderPinCacheUncheckedReason =
  "not-inventoried" | "error" | "identity-mismatch" | "conflicting-entries";

type CacheCopyOutcome =
  | { status: "usable" }
  | { status: "missing" }
  | {
      status: "unchecked";
      reason: FolderPinCacheUncheckedReason;
      error?: unknown;
    };

export type FolderPinCacheCopyStatus = CacheCopyOutcome & { cacheId: string };

export type FolderPinBackupStatus =
  | "confirmed-sole-copy"
  | "sole-usable-unchecked"
  | "redundant"
  | "already-missing"
  | "unchecked";

export type FolderPinBackupRequirementReport = {
  /** Full canonicalized identity retained for this requirement. */
  identity: SkillFolderIdentity;
  /** Deduplicated sorted labels referring to this shared requirement. */
  labels: string[];
  /** Number of requirement entries that mapped to this exact pin. */
  requestCount: number;
  /** Overall backup status across all supplied caches. */
  status: FolderPinBackupStatus;
  /** Cache IDs with a confirmed usable copy matching the exact identity. */
  usableCaches: string[];
  /** Cache IDs where the pin was explicitly confirmed missing. */
  missingCaches: string[];
  /** Cache IDs whose status could not be confirmed usable or missing. */
  uncheckedCaches: string[];
  /** Sole cache holding the confirmed usable copy when status is sole/at-risk. */
  soleUsableCache: string | null;
  /** Per-cache copy status for every supplied cache, sorted by cacheId. */
  copies: FolderPinCacheCopyStatus[];
};

export type FolderPinBackupCacheLossReport = {
  cacheId: string;
  /** Shared requirements confirmed to lose their last usable copy if this cache is lost. */
  confirmedSoleCopyPins: FolderPinBackupRequirementReport[];
  /**
   * Shared requirements where this cache holds the only confirmed usable copy,
   * while at least one other cache is unchecked.
   */
  atRiskWithUncheckedPins: FolderPinBackupRequirementReport[];
  /** All requirements where this cache is the only confirmed usable copy. */
  atRiskPins: FolderPinBackupRequirementReport[];
};

export type FolderPinBackupMinimumReport = {
  /** Deduplicated requirement reports sorted by repository, folder, commit. */
  requirements: FolderPinBackupRequirementReport[];
  /** Requirements already confirmed missing across every cache. */
  alreadyMissing: FolderPinBackupRequirementReport[];
  /** Requirements with no confirmed usable copy and at least one unchecked cache. */
  unchecked: FolderPinBackupRequirementReport[];
  /** Requirements confirmed to have only one usable copy and no unchecked caches. */
  confirmedSoleCopies: FolderPinBackupRequirementReport[];
  /** Requirements with one confirmed usable copy and at least one unchecked cache. */
  soleUsableWithUnchecked: FolderPinBackupRequirementReport[];
  /** Requirements with at least two confirmed usable copies. */
  redundant: FolderPinBackupRequirementReport[];
  /** Loss impact for each supplied cache, sorted by cacheId. */
  byCache: FolderPinBackupCacheLossReport[];
  totals: {
    requestedCount: number;
    uniqueRequirementCount: number;
    cacheCount: number;
    confirmedSoleCopyCount: number;
    soleUsableWithUncheckedCount: number;
    redundantCount: number;
    alreadyMissingCount: number;
    uncheckedCount: number;
  };
};

function compareText(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function assertNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new TypeError(`${field} must be a non-empty string`);
  }
  return value;
}

function normalizeIdentity(
  identity: SkillFolderIdentity,
  context: string,
): { key: string; normalized: SkillFolderIdentity } {
  if (!identity || typeof identity !== "object") {
    throw new TypeError(`${context} identity must be an object`);
  }
  if (
    typeof identity.repository !== "string" ||
    typeof identity.folder !== "string" ||
    typeof identity.commit !== "string"
  ) {
    throw new TypeError(
      `${context} identity must have string repository, folder, and commit`,
    );
  }
  if (
    typeof identity.commit === "string" &&
    /^(?:[a-f\d]{40}|[a-f\d]{64})$/i.test(identity.commit)
  ) {
    try {
      const repository = canonicalRepository(identity.repository);
      const commit = identity.commit.toLowerCase();
      const folder = identity.folder;
      return {
        key: JSON.stringify(["canonical", repository, folder, commit]),
        normalized: { repository, folder, commit },
      };
    } catch {
      // Fall through to raw exact identity key below.
    }
  }
  const raw: SkillFolderIdentity = {
    repository: identity.repository,
    folder: identity.folder,
    commit: identity.commit,
  };
  return {
    key: JSON.stringify(["raw", raw.repository, raw.folder, raw.commit]),
    normalized: raw,
  };
}

function cloneIdentity(identity: SkillFolderIdentity): SkillFolderIdentity {
  return {
    repository: identity.repository,
    folder: identity.folder,
    commit: identity.commit,
  };
}

function classifySingleEntry(
  expectedKey: string,
  result: OfflineFolderPinResult,
):
  | { status: "usable" }
  | { status: "missing" }
  | {
      status: "unchecked";
      reason: FolderPinCacheUncheckedReason;
      error?: unknown;
    } {
  if (!result || typeof result !== "object") {
    return {
      status: "unchecked",
      reason: "error",
      error: new TypeError("Offline inventory result must be an object"),
    };
  }
  if (result.status === "missing") {
    return { status: "missing" };
  }
  if (result.status === "error") {
    return { status: "unchecked", reason: "error", error: result.error };
  }
  if (result.status === "available") {
    try {
      const actual = normalizeIdentity(
        result.folder.identity,
        "inventory result folder",
      );
      if (actual.key !== expectedKey) {
        return {
          status: "unchecked",
          reason: "identity-mismatch",
          error: new Error(
            "Available cache folder identity does not match requested pin",
          ),
        };
      }
      return { status: "usable" };
    } catch (error) {
      return { status: "unchecked", reason: "identity-mismatch", error };
    }
  }
  return {
    status: "unchecked",
    reason: "error",
    error: new Error("Unknown offline inventory result status"),
  };
}

function compareIdentities(
  left: SkillFolderIdentity,
  right: SkillFolderIdentity,
): number {
  return (
    compareText(left.repository, right.repository) ||
    compareText(left.folder, right.folder) ||
    compareText(left.commit, right.commit)
  );
}

function cloneReport(
  report: FolderPinBackupRequirementReport,
): FolderPinBackupRequirementReport {
  return {
    identity: cloneIdentity(report.identity),
    labels: [...report.labels],
    requestCount: report.requestCount,
    status: report.status,
    usableCaches: [...report.usableCaches],
    missingCaches: [...report.missingCaches],
    uncheckedCaches: [...report.uncheckedCaches],
    soleUsableCache: report.soleUsableCache,
    copies: report.copies.map((copy) =>
      copy.status === "unchecked"
        ? copy.error !== undefined
          ? {
              cacheId: copy.cacheId,
              status: "unchecked",
              reason: copy.reason,
              error: copy.error,
            }
          : {
              cacheId: copy.cacheId,
              status: "unchecked",
              reason: copy.reason,
            }
        : { cacheId: copy.cacheId, status: copy.status },
    ),
  };
}

/**
 * Analyze offline cache inventories to identify required exact folder pins that
 * would lose their last usable copy if a single cache became unavailable.
 *
 * This analysis is strictly read-only: it does not access the network, execute
 * code, delete files, or perform backup operations.
 */
export function analyzeFolderPinBackupMinimum(
  options: AnalyzeFolderPinBackupMinimumOptions,
): FolderPinBackupMinimumReport {
  if (!options || typeof options !== "object") {
    throw new TypeError("options must be an object");
  }
  if (!Array.isArray(options.requirements)) {
    throw new TypeError("requirements must be an array");
  }
  if (!Array.isArray(options.caches)) {
    throw new TypeError("caches must be an array");
  }

  // Group repeated requirements by exact canonical identity.
  const requirementMap = new Map<
    string,
    {
      identity: SkillFolderIdentity;
      labels: Set<string>;
      requestCount: number;
    }
  >();

  for (let i = 0; i < options.requirements.length; i++) {
    const req = options.requirements[i]!;
    if (!req || typeof req !== "object") {
      throw new TypeError(`requirements[${i}] must be an object`);
    }
    const label = assertNonEmptyString(req.label, `requirements[${i}].label`);
    const { key, normalized } = normalizeIdentity(
      req.identity,
      `requirements[${i}]`,
    );
    let group = requirementMap.get(key);
    if (!group) {
      group = {
        identity: normalized,
        labels: new Set<string>(),
        requestCount: 0,
      };
      requirementMap.set(key, group);
    }
    group.labels.add(label);
    group.requestCount += 1;
  }

  // Validate and index each cache's offline inventory entries.
  const cacheIds = new Set<string>();
  const cacheIndexes = new Array<{
    cacheId: string;
    byKey: Map<string, CacheCopyOutcome>;
  }>();

  for (let i = 0; i < options.caches.length; i++) {
    const cache = options.caches[i]!;
    if (!cache || typeof cache !== "object") {
      throw new TypeError(`caches[${i}] must be an object`);
    }
    const cacheId = assertNonEmptyString(cache.id, `caches[${i}].id`);
    if (cacheIds.has(cacheId)) {
      throw new Error(`Duplicate cache id: ${cacheId}`);
    }
    if (!Array.isArray(cache.entries)) {
      throw new TypeError(`caches[${i}].entries must be an array`);
    }
    cacheIds.add(cacheId);

    const byKey = new Map<string, CacheCopyOutcome>();
    for (let j = 0; j < cache.entries.length; j++) {
      const entry = cache.entries[j]!;
      if (!entry || typeof entry !== "object") {
        throw new TypeError(`caches[${i}].entries[${j}] must be an object`);
      }
      const { key } = normalizeIdentity(
        entry.identity,
        `caches[${i}].entries[${j}]`,
      );
      const outcome = classifySingleEntry(key, entry.result);
      const previous = byKey.get(key);
      if (!previous) {
        byKey.set(key, outcome);
        continue;
      }
      // Keep matching repeated entries; treat disagreements conservatively.
      if (previous.status !== outcome.status) {
        byKey.set(key, {
          status: "unchecked",
          reason: "conflicting-entries",
          error: new Error(
            `Conflicting inventory entries for pin in cache ${cacheId}`,
          ),
        });
      } else if (
        previous.status === "unchecked" &&
        outcome.status === "unchecked" &&
        previous.reason !== outcome.reason
      ) {
        byKey.set(key, {
          status: "unchecked",
          reason: "conflicting-entries",
          error: new Error(
            `Conflicting inventory entries for pin in cache ${cacheId}`,
          ),
        });
      }
    }

    cacheIndexes.push({ cacheId, byKey });
  }

  cacheIndexes.sort((left, right) => compareText(left.cacheId, right.cacheId));

  const sortedEntries = [...requirementMap.entries()].sort((left, right) =>
    compareIdentities(left[1].identity, right[1].identity),
  );

  const requirements: FolderPinBackupRequirementReport[] = [];
  const alreadyMissing: FolderPinBackupRequirementReport[] = [];
  const unchecked: FolderPinBackupRequirementReport[] = [];
  const confirmedSoleCopies: FolderPinBackupRequirementReport[] = [];
  const soleUsableWithUnchecked: FolderPinBackupRequirementReport[] = [];
  const redundant: FolderPinBackupRequirementReport[] = [];

  const confirmedByCache = new Map<
    string,
    FolderPinBackupRequirementReport[]
  >();
  const atRiskUncheckedByCache = new Map<
    string,
    FolderPinBackupRequirementReport[]
  >();
  for (const cache of cacheIndexes) {
    confirmedByCache.set(cache.cacheId, []);
    atRiskUncheckedByCache.set(cache.cacheId, []);
  }

  for (const [key, group] of sortedEntries) {
    const usableCaches: string[] = [];
    const missingCaches: string[] = [];
    const uncheckedCaches: string[] = [];
    const copies: FolderPinCacheCopyStatus[] = [];

    for (const cache of cacheIndexes) {
      const state = cache.byKey.get(key);
      if (!state) {
        uncheckedCaches.push(cache.cacheId);
        copies.push({
          cacheId: cache.cacheId,
          status: "unchecked",
          reason: "not-inventoried",
        });
        continue;
      }
      if (state.status === "usable") {
        usableCaches.push(cache.cacheId);
        copies.push({ cacheId: cache.cacheId, status: "usable" });
      } else if (state.status === "missing") {
        missingCaches.push(cache.cacheId);
        copies.push({ cacheId: cache.cacheId, status: "missing" });
      } else {
        uncheckedCaches.push(cache.cacheId);
        copies.push(
          state.error !== undefined
            ? {
                cacheId: cache.cacheId,
                status: "unchecked",
                reason: state.reason,
                error: state.error,
              }
            : {
                cacheId: cache.cacheId,
                status: "unchecked",
                reason: state.reason,
              },
        );
      }
    }

    let status: FolderPinBackupStatus;
    let soleUsableCache: string | null = null;
    if (usableCaches.length === 0) {
      status = uncheckedCaches.length > 0 ? "unchecked" : "already-missing";
    } else if (usableCaches.length === 1) {
      soleUsableCache = usableCaches[0]!;
      status =
        uncheckedCaches.length > 0
          ? "sole-usable-unchecked"
          : "confirmed-sole-copy";
    } else {
      status = "redundant";
    }

    const report: FolderPinBackupRequirementReport = {
      identity: cloneIdentity(group.identity),
      labels: [...group.labels].sort(compareText),
      requestCount: group.requestCount,
      status,
      usableCaches,
      missingCaches,
      uncheckedCaches,
      soleUsableCache,
      copies,
    };

    requirements.push(report);
    if (status === "already-missing") {
      alreadyMissing.push(cloneReport(report));
    } else if (status === "unchecked") {
      unchecked.push(cloneReport(report));
    } else if (status === "confirmed-sole-copy") {
      confirmedSoleCopies.push(cloneReport(report));
      confirmedByCache.get(soleUsableCache!)!.push(cloneReport(report));
    } else if (status === "sole-usable-unchecked") {
      soleUsableWithUnchecked.push(cloneReport(report));
      atRiskUncheckedByCache.get(soleUsableCache!)!.push(cloneReport(report));
    } else {
      redundant.push(cloneReport(report));
    }
  }

  const byCache: FolderPinBackupCacheLossReport[] = cacheIndexes.map(
    (cache) => {
      const confirmedSoleCopyPins = confirmedByCache.get(cache.cacheId)!;
      const atRiskWithUncheckedPins = atRiskUncheckedByCache.get(
        cache.cacheId,
      )!;
      const atRiskPins = [
        ...confirmedSoleCopyPins,
        ...atRiskWithUncheckedPins,
      ].sort((left, right) => compareIdentities(left.identity, right.identity));
      return {
        cacheId: cache.cacheId,
        confirmedSoleCopyPins: confirmedSoleCopyPins.map(cloneReport),
        atRiskWithUncheckedPins: atRiskWithUncheckedPins.map(cloneReport),
        atRiskPins: atRiskPins.map(cloneReport),
      };
    },
  );

  return {
    requirements,
    alreadyMissing,
    unchecked,
    confirmedSoleCopies,
    soleUsableWithUnchecked,
    redundant,
    byCache,
    totals: {
      requestedCount: options.requirements.length,
      uniqueRequirementCount: requirements.length,
      cacheCount: cacheIndexes.length,
      confirmedSoleCopyCount: confirmedSoleCopies.length,
      soleUsableWithUncheckedCount: soleUsableWithUnchecked.length,
      redundantCount: redundant.length,
      alreadyMissingCount: alreadyMissing.length,
      uncheckedCount: unchecked.length,
    },
  };
}
