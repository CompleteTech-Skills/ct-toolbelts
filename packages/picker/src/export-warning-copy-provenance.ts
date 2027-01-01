import type { BeltOrigin } from "../../core/src/belt-library.ts";
import type { LibraryOriginCopyComparison } from "../../core/src/library-origin-copy-comparison.ts";
import {
  reviewExportPortability,
  type ExportPortabilityReview,
  type ExportPortabilityWarning,
  type RepositoryVisibilityFacts,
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

/**
 * Compare export portability warnings for the saved and imported copies in a
 * read-only library comparison. Visibility facts are applied to both copies.
 */
export function compareCopyExportWarnings(
  comparison: LibraryOriginCopyComparison,
  options: { readonly repositoryVisibility?: RepositoryVisibilityFacts } = {},
): ExportWarningCopyProvenanceResult {
  const savedEntry = entryForOrigin(comparison, "saved");
  const importedEntry = entryForOrigin(comparison, "imported");
  const review = (entry: NonNullable<typeof savedEntry>) => {
    const result = reviewExportPortability({
      entry,
      repositoryVisibility: options.repositoryVisibility,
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
