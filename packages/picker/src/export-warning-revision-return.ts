/**
 * Keep an export warning review bound to the exact saved library copy the
 * person intends to export.
 *
 * Uses export-portability-preflight and reconcileLibraryRevisionSelection to
 * decide whether a prior reviewed selection can be returned unchanged, whether
 * warnings must be shown again with affected items identified, or whether
 * library data is incomplete/missing so the person can cancel or review again.
 *
 * Never serializes belt content, writes files, reads credentials, or performs
 * external lookups.
 */

import type { LibraryEntry } from "../../core/src/belt-library.ts";
import { readBelt, type BeltProblem } from "../../core/src/belt-reader.ts";
import {
  reconcileLibraryRevisionSelection,
  type LibraryRevisionReader,
} from "../../core/src/library-revision-selection.ts";
import {
  cancelExportPortabilityReview,
  reviewExportPortability,
  verifyExportPreflightRevision,
  type ExportPortabilityPreflightResult,
  type ExportPortabilityWarning,
  type RepositoryVisibility,
  type RepositoryVisibilityFacts,
  type ReviewedServerEntry,
  type ReviewedSkillEntry,
  type SelectedLibraryEntry,
  type ServerOriginKind,
} from "./export-portability-preflight.ts";

export type ExportWarningRevisionChangeFlags = {
  readonly version: boolean;
  readonly origin: boolean;
  readonly text: boolean;
  readonly visibility: boolean;
  readonly revision: boolean;
};

export type ExportWarningAffectedSkillReason =
  | "added"
  | "removed"
  | "name_changed"
  | "commit_changed"
  | "visibility_changed";

export type ExportWarningAffectedServerReason =
  "added" | "removed" | "origin_changed" | "tools_changed";

export type AffectedSkillItem = {
  readonly kind: "skill";
  readonly name: string;
  readonly repo: string;
  readonly path: string;
  readonly commit: string;
  readonly previousVisibility: RepositoryVisibility | null;
  readonly currentVisibility: RepositoryVisibility | null;
  readonly reasons: readonly ExportWarningAffectedSkillReason[];
  readonly warningCodes: readonly (
    "private_repository_skill" | "unknown_repository_visibility"
  )[];
};

export type AffectedServerItem = {
  readonly kind: "server";
  readonly server: string;
  readonly previousOriginKind: ServerOriginKind | null;
  readonly currentOriginKind: ServerOriginKind | null;
  readonly affectedTools: readonly string[];
  readonly reasons: readonly ExportWarningAffectedServerReason[];
  readonly warningCodes: readonly "non_portable_server_origin"[];
};

export type AffectedExportWarningItem = AffectedSkillItem | AffectedServerItem;

export type ExportWarningRevisionReview = {
  readonly selected: LibraryEntry;
  readonly preflight: ExportPortabilityPreflightResult;
  readonly repositoryVisibility?: RepositoryVisibilityFacts;
};

export type StartExportWarningRevisionReviewResult =
  | {
      readonly ok: true;
      readonly review: ExportWarningRevisionReview;
    }
  | {
      readonly ok: false;
      readonly problems: readonly BeltProblem[];
    };

export type CompletedReviewedExportSelection = {
  readonly entry: LibraryEntry;
  readonly preflight: ExportPortabilityPreflightResult;
  readonly exported: false;
};

export type ExportWarningRevisionReturnAction =
  "cancel" | "retry" | "review-again";

export type ExportWarningRevisionReturnOptions = {
  readonly repositoryVisibility?: RepositoryVisibilityFacts;
  readonly signal?: AbortSignal;
  readonly cancel?: boolean;
};

export type ExportWarningRevisionReturnCompleted = {
  readonly status: "completed";
  readonly completed: true;
  readonly selection: CompletedReviewedExportSelection;
  readonly previousPreflight: ExportPortabilityPreflightResult;
  readonly currentPreflight: ExportPortabilityPreflightResult;
  readonly warnings: readonly ExportPortabilityWarning[];
  readonly changes: ExportWarningRevisionChangeFlags;
  readonly affectedItems: readonly [];
  readonly actions: readonly [];
  readonly exported: false;
  readonly summary: string;
};

export type ExportWarningRevisionReturnReReview = {
  readonly status: "re-review-required";
  readonly completed: false;
  readonly selection: null;
  readonly entry: LibraryEntry;
  readonly previousPreflight: ExportPortabilityPreflightResult;
  readonly currentPreflight: ExportPortabilityPreflightResult;
  readonly warnings: readonly ExportPortabilityWarning[];
  readonly changes: ExportWarningRevisionChangeFlags;
  readonly affectedItems: readonly AffectedExportWarningItem[];
  readonly actions: readonly ExportWarningRevisionReturnAction[];
  readonly exported: false;
  readonly summary: string;
};

export type ExportWarningRevisionReturnAlternative = {
  readonly status: "alternative";
  readonly completed: false;
  readonly selection: null;
  readonly alternative: LibraryEntry;
  readonly previousPreflight: ExportPortabilityPreflightResult;
  readonly currentPreflight: ExportPortabilityPreflightResult | null;
  readonly warnings: readonly ExportPortabilityWarning[];
  readonly changes: ExportWarningRevisionChangeFlags;
  readonly affectedItems: readonly AffectedExportWarningItem[];
  readonly actions: readonly ExportWarningRevisionReturnAction[];
  readonly exported: false;
  readonly summary: string;
};

export type ExportWarningRevisionReturnMissing = {
  readonly status: "missing";
  readonly completed: false;
  readonly selection: null;
  readonly previousPreflight: ExportPortabilityPreflightResult;
  readonly currentPreflight: null;
  readonly warnings: readonly ExportPortabilityWarning[];
  readonly affectedItems: readonly [];
  readonly actions: readonly ExportWarningRevisionReturnAction[];
  readonly exported: false;
  readonly summary: string;
};

export type ExportWarningRevisionReturnIncomplete = {
  readonly status: "incomplete";
  readonly completed: false;
  readonly selection: null;
  readonly reason: "read-failed" | "unreadable-records";
  readonly unreadable: readonly string[];
  readonly previousPreflight: ExportPortabilityPreflightResult;
  readonly currentPreflight: null;
  readonly warnings: readonly ExportPortabilityWarning[];
  readonly affectedItems: readonly [];
  readonly actions: readonly ExportWarningRevisionReturnAction[];
  readonly exported: false;
  readonly summary: string;
};

export type ExportWarningRevisionReturnInvalid = {
  readonly status: "invalid";
  readonly completed: false;
  readonly selection: null;
  readonly problems: readonly BeltProblem[];
  readonly previousPreflight: ExportPortabilityPreflightResult;
  readonly currentPreflight: null;
  readonly warnings: readonly ExportPortabilityWarning[];
  readonly affectedItems: readonly [];
  readonly actions: readonly ExportWarningRevisionReturnAction[];
  readonly exported: false;
  readonly summary: string;
};

export type ExportWarningRevisionReturnCancelled = {
  readonly status: "cancelled";
  readonly completed: false;
  readonly selection: null;
  readonly previousPreflight: ExportPortabilityPreflightResult;
  readonly currentPreflight: ExportPortabilityPreflightResult;
  readonly warnings: readonly [];
  readonly affectedItems: readonly [];
  readonly actions: readonly [];
  readonly exported: false;
  readonly summary: string;
};

export type ExportWarningRevisionReturnResult =
  | ExportWarningRevisionReturnCompleted
  | ExportWarningRevisionReturnReReview
  | ExportWarningRevisionReturnAlternative
  | ExportWarningRevisionReturnMissing
  | ExportWarningRevisionReturnIncomplete
  | ExportWarningRevisionReturnInvalid
  | ExportWarningRevisionReturnCancelled;

function parseEntryBelt(entry: LibraryEntry) {
  const mode = entry.origin === "saved" ? "local" : "portable";
  return readBelt(entry.text, mode);
}

function toSelectedLibraryEntry(
  entry: LibraryEntry,
  belt: SelectedLibraryEntry["belt"],
): SelectedLibraryEntry {
  return {
    id: entry.id,
    origin: entry.origin,
    name: entry.name,
    version: entry.version,
    storedAt: entry.storedAt,
    belt,
  };
}

function normalizeVisibilityValue(raw: unknown): RepositoryVisibility {
  return raw === "public" || raw === "private" ? raw : "unknown";
}

function snapshotVisibilityFacts(
  facts: RepositoryVisibilityFacts | undefined,
): Readonly<Record<string, RepositoryVisibility>> {
  const entries = new Map<string, RepositoryVisibility>();
  if (facts instanceof Map) {
    for (const [key, value] of facts.entries()) {
      if (typeof key === "string") {
        entries.set(key.trim().toLowerCase(), normalizeVisibilityValue(value));
      }
    }
  } else if (facts) {
    const record = facts as Readonly<Record<string, unknown>>;
    for (const key of Object.keys(record)) {
      entries.set(
        key.trim().toLowerCase(),
        normalizeVisibilityValue(record[key]),
      );
    }
  }
  const sorted: Record<string, RepositoryVisibility> = {};
  for (const key of [...entries.keys()].sort()) {
    sorted[key] = entries.get(key)!;
  }
  return Object.freeze(sorted);
}

function visibilitySnapshotsEqual(
  left: Readonly<Record<string, RepositoryVisibility>>,
  right: Readonly<Record<string, RepositoryVisibility>>,
): boolean {
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  if (leftKeys.length !== rightKeys.length) return false;
  for (let i = 0; i < leftKeys.length; i += 1) {
    const key = leftKeys[i]!;
    if (key !== rightKeys[i] || left[key] !== right[key]) {
      return false;
    }
  }
  return true;
}

function skillKey(repo: string, path: string): string {
  return JSON.stringify([repo.trim().toLowerCase(), path.trim()]);
}

function serverKey(server: string): string {
  return server.trim();
}

function skillWarningCodesFor(
  visibility: RepositoryVisibility,
): readonly ("private_repository_skill" | "unknown_repository_visibility")[] {
  if (visibility === "private") {
    return Object.freeze(["private_repository_skill"] as const);
  }
  if (visibility === "unknown") {
    return Object.freeze(["unknown_repository_visibility"] as const);
  }
  return Object.freeze([] as const);
}

function serverWarningCodesFor(
  originKind: ServerOriginKind,
): readonly "non_portable_server_origin"[] {
  if (originKind === "missing" || originKind === "conflicting") {
    return Object.freeze(["non_portable_server_origin"] as const);
  }
  return Object.freeze([] as const);
}

function toolsEqual(
  left: readonly string[],
  right: readonly string[],
): boolean {
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    if (left[i] !== right[i]) return false;
  }
  return true;
}

function findAffectedItems(
  previous: ExportPortabilityPreflightResult,
  current: ExportPortabilityPreflightResult,
): readonly AffectedExportWarningItem[] {
  const affected: AffectedExportWarningItem[] = [];

  const prevSkills = new Map<string, ReviewedSkillEntry>();
  for (const skill of previous.skills) {
    prevSkills.set(skillKey(skill.repo, skill.path), skill);
  }
  const currSkills = new Map<string, ReviewedSkillEntry>();
  for (const skill of current.skills) {
    currSkills.set(skillKey(skill.repo, skill.path), skill);
  }

  const allSkillKeys = [
    ...new Set([...prevSkills.keys(), ...currSkills.keys()]),
  ].sort();
  for (const key of allSkillKeys) {
    const prev = prevSkills.get(key) ?? null;
    const curr = currSkills.get(key) ?? null;
    const reasons: ExportWarningAffectedSkillReason[] = [];

    if (!prev && curr) {
      reasons.push("added");
    } else if (prev && !curr) {
      reasons.push("removed");
    } else if (prev && curr) {
      if (prev.name !== curr.name) reasons.push("name_changed");
      if (prev.commit !== curr.commit) reasons.push("commit_changed");
      if (prev.visibility !== curr.visibility) {
        reasons.push("visibility_changed");
      }
    }

    if (reasons.length > 0) {
      const target = curr ?? prev!;
      affected.push(
        Object.freeze({
          kind: "skill",
          name: target.name,
          repo: target.repo,
          path: target.path,
          commit: target.commit,
          previousVisibility: prev ? prev.visibility : null,
          currentVisibility: curr ? curr.visibility : null,
          reasons: Object.freeze(reasons),
          warningCodes: skillWarningCodesFor(target.visibility),
        }),
      );
    }
  }

  const prevServers = new Map<string, ReviewedServerEntry>();
  for (const server of previous.servers) {
    prevServers.set(serverKey(server.server), server);
  }
  const currServers = new Map<string, ReviewedServerEntry>();
  for (const server of current.servers) {
    currServers.set(serverKey(server.server), server);
  }

  const allServerKeys = [
    ...new Set([...prevServers.keys(), ...currServers.keys()]),
  ].sort();
  for (const key of allServerKeys) {
    const prev = prevServers.get(key) ?? null;
    const curr = currServers.get(key) ?? null;
    const reasons: ExportWarningAffectedServerReason[] = [];

    if (!prev && curr) {
      reasons.push("added");
    } else if (prev && !curr) {
      reasons.push("removed");
    } else if (prev && curr) {
      if (prev.originKind !== curr.originKind) reasons.push("origin_changed");
      if (!toolsEqual(prev.affectedTools, curr.affectedTools)) {
        reasons.push("tools_changed");
      }
    }

    if (reasons.length > 0) {
      const target = curr ?? prev!;
      affected.push(
        Object.freeze({
          kind: "server",
          server: target.server,
          previousOriginKind: prev ? prev.originKind : null,
          currentOriginKind: curr ? curr.originKind : null,
          affectedTools: target.affectedTools,
          reasons: Object.freeze(reasons),
          warningCodes: serverWarningCodesFor(target.originKind),
        }),
      );
    }
  }

  return Object.freeze(affected);
}

function freezeChanges(
  changes: ExportWarningRevisionChangeFlags,
): ExportWarningRevisionChangeFlags {
  return Object.freeze({
    version: changes.version,
    origin: changes.origin,
    text: changes.text,
    visibility: changes.visibility,
    revision: changes.revision,
  });
}

function describeChanges(changes: ExportWarningRevisionChangeFlags): string {
  const parts: string[] = [];
  if (changes.version) parts.push("version");
  if (changes.origin) parts.push("origin");
  if (changes.text) parts.push("text");
  if (changes.visibility) parts.push("repository visibility facts");
  if (changes.revision && parts.length === 0) parts.push("saved revision");
  return parts.length > 0 ? parts.join(", ") : "review state";
}

function makeCancelledReturn(
  review: ExportWarningRevisionReview,
): ExportWarningRevisionReturnCancelled {
  const cancelledPreflight = cancelExportPortabilityReview(review.preflight);
  return Object.freeze({
    status: "cancelled",
    completed: false,
    selection: null,
    previousPreflight: review.preflight,
    currentPreflight: cancelledPreflight,
    warnings: Object.freeze([] as const),
    affectedItems: Object.freeze([] as const),
    actions: Object.freeze([] as const),
    exported: false,
    summary:
      "Export warning review was cancelled. No selection was completed and nothing was exported.",
  });
}

/**
 * Start a warning review bound to one saved library entry and a snapshot of
 * caller-supplied repository visibility facts.
 */
export function startExportWarningRevisionReview(
  selected: LibraryEntry,
  repositoryVisibility?: RepositoryVisibilityFacts,
  signal?: AbortSignal,
): StartExportWarningRevisionReviewResult {
  const parsed = parseEntryBelt(selected);
  if (!parsed.ok) {
    return Object.freeze({
      ok: false,
      problems: Object.freeze([...parsed.problems]),
    });
  }

  const visibilitySnapshot = snapshotVisibilityFacts(repositoryVisibility);
  const preflight = reviewExportPortability({
    entry: toSelectedLibraryEntry(selected, parsed.belt),
    repositoryVisibility: visibilitySnapshot,
    signal,
  });

  return Object.freeze({
    ok: true,
    review: Object.freeze({
      selected: Object.freeze({ ...selected }),
      preflight,
      repositoryVisibility: visibilitySnapshot,
    }),
  });
}

/**
 * Cancel an in-progress export warning return without completing a selection.
 */
export function cancelExportWarningRevisionReturn(
  review: ExportWarningRevisionReview,
): ExportWarningRevisionReturnCancelled {
  return makeCancelledReturn(review);
}

/**
 * Reconcile a previously reviewed library copy against one read-only library
 * snapshot and current visibility facts before returning a reviewed selection.
 */
export async function returnReviewedExportSelection(
  review: ExportWarningRevisionReview,
  library: LibraryRevisionReader,
  options: ExportWarningRevisionReturnOptions = {},
): Promise<ExportWarningRevisionReturnResult> {
  if (options.cancel === true || options.signal?.aborted) {
    return makeCancelledReturn(review);
  }

  const reconciliation = await reconcileLibraryRevisionSelection(
    review.selected,
    library,
  );

  if (options.signal?.aborted) {
    return makeCancelledReturn(review);
  }

  if (reconciliation.status === "incomplete") {
    const detail =
      reconciliation.reason === "read-failed"
        ? "The library could not be read, so this review is incomplete."
        : `Some library records could not be read (${reconciliation.unreadable.join(", ")}), so this review is incomplete.`;
    return Object.freeze({
      status: "incomplete",
      completed: false,
      selection: null,
      reason: reconciliation.reason,
      unreadable: Object.freeze([...reconciliation.unreadable]),
      previousPreflight: review.preflight,
      currentPreflight: null,
      warnings: review.preflight.warnings,
      affectedItems: Object.freeze([] as const),
      actions: Object.freeze(["cancel", "retry"] as const),
      exported: false,
      summary: `${detail} Cancel or run another review before returning a selection.`,
    });
  }

  if (reconciliation.status === "missing") {
    return Object.freeze({
      status: "missing",
      completed: false,
      selection: null,
      previousPreflight: review.preflight,
      currentPreflight: null,
      warnings: review.preflight.warnings,
      affectedItems: Object.freeze([] as const),
      actions: Object.freeze(["cancel", "retry"] as const),
      exported: false,
      summary:
        "The previously reviewed library copy is no longer present. Cancel or run another review before returning a selection.",
    });
  }

  const previousVisibility = snapshotVisibilityFacts(
    review.repositoryVisibility,
  );
  const currentVisibilityInput = Object.hasOwn(options, "repositoryVisibility")
    ? options.repositoryVisibility
    : review.repositoryVisibility;
  const currentVisibility = snapshotVisibilityFacts(currentVisibilityInput);
  const visibilityChanged = !visibilitySnapshotsEqual(
    previousVisibility,
    currentVisibility,
  );

  if (reconciliation.status === "alternative") {
    const alternative = reconciliation.alternative;
    const parsedAlt = parseEntryBelt(alternative);
    if (!parsedAlt.ok) {
      return Object.freeze({
        status: "invalid",
        completed: false,
        selection: null,
        problems: Object.freeze([...parsedAlt.problems]),
        previousPreflight: review.preflight,
        currentPreflight: null,
        warnings: review.preflight.warnings,
        affectedItems: Object.freeze([] as const),
        actions: Object.freeze(["cancel", "retry"] as const),
        exported: false,
        summary:
          "The selected copy is missing and an alternative copy could not be parsed. Cancel or run another review.",
      });
    }

    const altPreflight = reviewExportPortability({
      entry: toSelectedLibraryEntry(alternative, parsedAlt.belt),
      repositoryVisibility: currentVisibility,
      signal: options.signal,
    });
    if (altPreflight.status === "cancelled") {
      return makeCancelledReturn(review);
    }

    const changes = freezeChanges({
      version: alternative.version !== review.selected.version,
      origin: alternative.origin !== review.selected.origin,
      text: alternative.text !== review.selected.text,
      visibility: visibilityChanged,
      revision: true,
    });
    const affectedItems = findAffectedItems(review.preflight, altPreflight);

    return Object.freeze({
      status: "alternative",
      completed: false,
      selection: null,
      alternative: Object.freeze({ ...alternative }),
      previousPreflight: review.preflight,
      currentPreflight: altPreflight,
      warnings: altPreflight.warnings,
      changes,
      affectedItems,
      actions: Object.freeze(["review-again", "cancel"] as const),
      exported: false,
      summary: `The selected ${review.selected.origin} copy is missing, and a separate ${alternative.origin} copy exists. Review the current warnings again before proceeding.`,
    });
  }

  const currentEntry = reconciliation.entry;
  const parsedCurrent = parseEntryBelt(currentEntry);
  if (!parsedCurrent.ok) {
    return Object.freeze({
      status: "invalid",
      completed: false,
      selection: null,
      problems: Object.freeze([...parsedCurrent.problems]),
      previousPreflight: review.preflight,
      currentPreflight: null,
      warnings: review.preflight.warnings,
      affectedItems: Object.freeze([] as const),
      actions: Object.freeze(["cancel", "retry"] as const),
      exported: false,
      summary:
        "The current library copy could not be parsed. Cancel or run another review before returning a selection.",
    });
  }

  const currentSelected = toSelectedLibraryEntry(
    currentEntry,
    parsedCurrent.belt,
  );
  const currentPreflight = reviewExportPortability({
    entry: currentSelected,
    repositoryVisibility: currentVisibility,
    signal: options.signal,
  });
  if (currentPreflight.status === "cancelled") {
    return makeCancelledReturn(review);
  }

  const revisionCheck = verifyExportPreflightRevision(
    review.preflight,
    currentSelected,
  );
  const changes = freezeChanges({
    version:
      reconciliation.differences.version ||
      currentEntry.version !== review.selected.version,
    origin:
      reconciliation.differences.origin ||
      currentEntry.origin !== review.selected.origin,
    text:
      reconciliation.differences.text ||
      currentEntry.text !== review.selected.text,
    visibility: visibilityChanged,
    revision: !revisionCheck.ok,
  });

  const needsReReview =
    changes.version ||
    changes.origin ||
    changes.text ||
    changes.visibility ||
    changes.revision ||
    review.preflight.status === "cancelled";

  if (needsReReview) {
    const affectedItems = findAffectedItems(review.preflight, currentPreflight);
    const whatChanged = describeChanges(changes);
    const warningNote =
      currentPreflight.warnings.length > 0
        ? ` Showing ${currentPreflight.warnings.length} current warning(s).`
        : " No portability warnings remain in the current review.";
    return Object.freeze({
      status: "re-review-required",
      completed: false,
      selection: null,
      entry: Object.freeze({ ...currentEntry }),
      previousPreflight: review.preflight,
      currentPreflight,
      warnings: currentPreflight.warnings,
      changes,
      affectedItems,
      actions: Object.freeze(["review-again", "cancel"] as const),
      exported: false,
      summary: `The export review must be repeated because ${whatChanged} changed.${warningNote}`,
    });
  }

  return Object.freeze({
    status: "completed",
    completed: true,
    selection: Object.freeze({
      entry: Object.freeze({ ...currentEntry }),
      preflight: currentPreflight,
      exported: false,
    }),
    previousPreflight: review.preflight,
    currentPreflight,
    warnings: currentPreflight.warnings,
    changes,
    affectedItems: Object.freeze([] as const),
    actions: Object.freeze([] as const),
    exported: false,
    summary:
      currentPreflight.warnings.length > 0
        ? `Selection confirmed for the exact reviewed copy with ${currentPreflight.warnings.length} preserved warning(s). Nothing was exported.`
        : "Selection confirmed for the exact reviewed copy with no portability warnings. Nothing was exported.",
  });
}
