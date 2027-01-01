import type { BeltOrigin } from "../../core/src/belt-library.ts";
import type { LibraryOriginCopyComparison } from "../../core/src/library-origin-copy-comparison.ts";
import {
  reviewExportPortability,
  type ExportPortabilityReview,
  type ExportPortabilityWarning,
  type RepositoryVisibility,
  type RepositoryVisibilityFacts,
  type SelectedLibraryEntry,
} from "./export-portability-preflight.ts";

export type CopyWarningProvenance = {
  readonly origin: BeltOrigin | "both";
  readonly warning: ExportPortabilityWarning;
};

export type CopyWarningIncompleteOrigins = Readonly<
  Partial<Record<BeltOrigin, "missing" | "empty" | "unreadable">>
>;

export type ExportWarningCopyProvenanceResult = {
  readonly status: "complete" | "incomplete";
  readonly exported: false;
  readonly name: string;
  readonly savedReview?: ExportPortabilityReview;
  readonly importedReview?: ExportPortabilityReview;
  readonly savedOnly: readonly CopyWarningProvenance[];
  readonly importedOnly: readonly CopyWarningProvenance[];
  readonly common: readonly CopyWarningProvenance[];
  readonly incomplete: CopyWarningIncompleteOrigins;
  readonly summary: string;
};

function warningIdentity(warning: ExportPortabilityWarning): string {
  if (warning.code === "private_repository_skill") {
    return JSON.stringify([
      warning.code,
      warning.skillName,
      warning.repo,
      warning.path,
      warning.commit,
    ]);
  }
  if (warning.code === "unknown_repository_visibility") {
    return JSON.stringify([
      warning.code,
      warning.skillName,
      warning.repo,
      warning.path,
      warning.commit,
    ]);
  }
  return JSON.stringify([warning.code, warning.server]);
}

function entryForOrigin(
  comparison: LibraryOriginCopyComparison,
  origin: BeltOrigin,
) {
  const state = comparison[origin];
  if (state.status !== "present") return undefined;
  return {
    id: state.id,
    origin: state.origin,
    name: state.name,
    version: state.version,
    storedAt: state.storedAt,
    belt: state.belt,
  };
}

function isVisibilityMap(
  facts: RepositoryVisibilityFacts,
): facts is ReadonlyMap<string, RepositoryVisibility> {
  return (
    facts instanceof Map ||
    (typeof facts.has === "function" &&
      typeof facts.get === "function" &&
      typeof facts.entries === "function")
  );
}

function snapshotVisibility(
  facts: RepositoryVisibilityFacts,
  entries: readonly SelectedLibraryEntry[],
): ReadonlyMap<string, RepositoryVisibility> {
  const repos = new Set<string>();
  for (const entry of entries) {
    for (const item of entry.belt.items) {
      if (item.kind === "skill") repos.add(item.repo);
    }
  }

  const snapshot = new Map<string, RepositoryVisibility>();
  if (!repos.size) return snapshot;

  const isMap = isVisibilityMap(facts);
  const missing = new Set<string>();
  const capture = (key: string) => {
    if (snapshot.has(key) || missing.has(key)) return true;
    const exists = isMap ? facts.has(key) : Object.hasOwn(facts, key);
    if (!exists) return false;
    const value = isMap ? facts.get(key) : facts[key];
    snapshot.set(key, value ?? "unknown");
    return true;
  };

  // Match preflight's exact, normalized, then first enumerable alias order.
  for (const repo of repos) {
    if (capture(repo)) continue;
    const normalized = repo.trim().toLowerCase();
    if (normalized !== repo && capture(normalized)) continue;
    missing.add(normalized);
  }

  if (!missing.size) return snapshot;
  if (isMap) {
    for (const [key, value] of facts.entries()) {
      if (typeof key !== "string") continue;
      const target = key.trim().toLowerCase();
      if (!missing.delete(target)) continue;
      snapshot.set(target, snapshot.get(key) ?? value);
      if (!missing.size) break;
    }
  } else {
    for (const key of Object.keys(facts)) {
      const target = key.trim().toLowerCase();
      if (!missing.delete(target)) continue;
      snapshot.set(target, snapshot.get(key) ?? facts[key]);
      if (!missing.size) break;
    }
  }
  // An exact non-enumerable record key must never become a fallback alias.
  for (const key of missing) snapshot.set(key, "unknown");
  return snapshot;
}

/**
 * Compare export portability warnings for the saved and imported copies in a
 * read-only library comparison. Both reviews share one visibility snapshot.
 */
export function compareCopyExportWarnings(
  comparison: LibraryOriginCopyComparison,
  options: { readonly repositoryVisibility?: RepositoryVisibilityFacts } = {},
): ExportWarningCopyProvenanceResult {
  const savedEntry = entryForOrigin(comparison, "saved");
  const importedEntry = entryForOrigin(comparison, "imported");
  const facts =
    savedEntry || importedEntry ? options.repositoryVisibility : undefined;
  const repositoryVisibility =
    facts && savedEntry && importedEntry
      ? snapshotVisibility(facts, [savedEntry, importedEntry])
      : facts;
  const review = (entry: SelectedLibraryEntry) => {
    const result = reviewExportPortability({
      entry,
      repositoryVisibility,
    });
    return result.status === "cancelled" ? undefined : result;
  };
  const savedReview = savedEntry ? review(savedEntry) : undefined;
  const importedReview = importedEntry ? review(importedEntry) : undefined;

  const savedWarnings = (savedReview?.warnings ?? []).map((warning) => ({
    origin: "saved" as const,
    warning,
  }));
  const importedWarnings = (importedReview?.warnings ?? []).map((warning) => ({
    origin: "imported" as const,
    warning,
  }));
  const importedByIdentity = new Map<string, number[]>();
  importedWarnings.forEach((item, index) => {
    const key = warningIdentity(item.warning);
    const indices = importedByIdentity.get(key) ?? [];
    indices.push(index);
    importedByIdentity.set(key, indices);
  });

  const common: CopyWarningProvenance[] = [];
  const savedOnly: CopyWarningProvenance[] = [];
  const matchedImported = new Set<number>();
  for (const item of savedWarnings) {
    const indices = importedByIdentity.get(warningIdentity(item.warning));
    const index = indices?.find((candidate) => !matchedImported.has(candidate));
    if (index === undefined) {
      savedOnly.push(item);
    } else {
      matchedImported.add(index);
      common.push({ origin: "both", warning: item.warning });
    }
  }
  const importedOnly = importedWarnings.filter(
    (_item, index) => !matchedImported.has(index),
  );

  const incomplete: Partial<
    Record<BeltOrigin, "missing" | "empty" | "unreadable">
  > = {};
  if (comparison.saved.status !== "present") {
    incomplete.saved = comparison.saved.status;
  }
  if (comparison.imported.status !== "present") {
    incomplete.imported = comparison.imported.status;
  }
  const isIncomplete = Object.keys(incomplete).length > 0;
  const warningCount = savedOnly.length + importedOnly.length + common.length;
  const summary = isIncomplete
    ? `Portability warning comparison for ${comparison.name} is incomplete. Saved is ${comparison.saved.status} and imported is ${comparison.imported.status}; an unavailable copy cannot be treated as portable.`
    : `Compared ${warningCount} portability warning${warningCount === 1 ? "" : "s"} across the saved and imported copies of ${comparison.name}: ${savedOnly.length} saved-only, ${importedOnly.length} imported-only, and ${common.length} common.`;

  return Object.freeze({
    status: isIncomplete ? "incomplete" : "complete",
    exported: false,
    name: comparison.name,
    ...(savedReview ? { savedReview } : {}),
    ...(importedReview ? { importedReview } : {}),
    savedOnly: Object.freeze(savedOnly),
    importedOnly: Object.freeze(importedOnly),
    common: Object.freeze(common),
    incomplete: Object.freeze(incomplete),
    summary,
  });
}
