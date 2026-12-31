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
import {
  readBelt,
  type Belt,
  type BeltProblem,
  type SkillItem,
  type ToolServerItem,
} from "../../core/src/belt-reader.ts";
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
  | "found_on_changed"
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

// Read every library field, including values supplied by accessors.
function snapshotEntry({
  id,
  origin,
  name,
  version,
  storedAt,
  text,
}: LibraryEntry): Readonly<LibraryEntry> {
  return Object.freeze({ id, origin, name, version, storedAt, text });
}

function parseEntryBelt(entry: LibraryEntry) {
  const mode = entry.origin === "saved" ? "local" : "portable";
  return readBelt(entry.text, mode);
}

type VisibilitySnapshot = Readonly<Record<string, RepositoryVisibility>>;

// The preflight digest omits raw text, discovery sources and visibility.
// Keep those inputs private and tied to the frozen preflight, even if a caller
// puts it in a new review object. A standalone preflight has no such evidence.
const snapshots = new WeakMap<
  ExportPortabilityPreflightResult,
  {
    text: string;
    belt: Belt;
    visibility: VisibilitySnapshot;
  }
>();

function reviewWithSnapshot(
  selected: Readonly<LibraryEntry>,
  belt: Belt,
  visibility: VisibilitySnapshot,
  signal?: AbortSignal,
): ExportPortabilityPreflightResult {
  const { id, origin, name, version, storedAt } = selected;
  const preflight = reviewExportPortability({
    entry: { id, origin, name, version, storedAt, belt },
    repositoryVisibility: visibility,
    signal,
  });
  snapshots.set(preflight, { text: selected.text, belt, visibility });
  return preflight;
}

function normalizeVisibilityValue(raw: unknown): RepositoryVisibility {
  return raw === "public" || raw === "private" ? raw : "unknown";
}

function isVisibilityMap(
  facts: RepositoryVisibilityFacts,
): facts is ReadonlyMap<string, RepositoryVisibility> {
  return (
    typeof facts.get === "function" &&
    typeof facts.has === "function" &&
    typeof facts.keys === "function"
  );
}

function snapshotVisibilityFacts(
  facts: RepositoryVisibilityFacts | undefined,
): VisibilitySnapshot {
  if (!facts) return Object.freeze({});
  const entries = new Map<string, RepositoryVisibility>();
  const isMap = isVisibilityMap(facts);
  const keys = isMap ? facts.keys() : Object.getOwnPropertyNames(facts);
  for (const key of keys) {
    if (typeof key !== "string") continue;
    const repo = key.trim().toLowerCase();
    if (entries.has(repo)) continue;

    // Preflight reads an exact own key even if it is non-enumerable.
    // Only the fallback search for aliases is limited to enumerable keys.
    if (isMap) {
      entries.set(
        repo,
        normalizeVisibilityValue(facts.get(facts.has(repo) ? repo : key)),
      );
    } else if (Object.hasOwn(facts, repo)) {
      entries.set(repo, normalizeVisibilityValue(facts[repo]));
    } else if (Object.prototype.propertyIsEnumerable.call(facts, key)) {
      entries.set(repo, normalizeVisibilityValue(facts[key]));
    }
  }
  return Object.freeze(Object.fromEntries(entries));
}

function visibilitySnapshotsEqual(
  left: VisibilitySnapshot,
  right: VisibilitySnapshot,
): boolean {
  const keys = Object.keys(left);
  return (
    keys.length === Object.keys(right).length &&
    keys.every((key) => Object.hasOwn(right, key) && left[key] === right[key])
  );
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

function stringsEqual(
  left: readonly string[] | undefined,
  right: readonly string[] | undefined,
): boolean {
  if (!left || !right) return left === right;
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    if (left[i] !== right[i]) return false;
  }
  return true;
}

// Retained text can help explain changes after a review is restored. Never
// register it as a snapshot or use it to authorize completion.
function recoverComparisonBelt(
  selected: LibraryEntry,
  previous: ExportPortabilityPreflightResult,
): Belt | undefined {
  if (
    previous.status === "cancelled" ||
    selected.name !== previous.entryName ||
    selected.version !== previous.entryVersion
  )
    return undefined;
  const parsed = parseEntryBelt(selected);
  if (!parsed.ok) return undefined;
  const check = verifyExportPreflightRevision(previous, {
    ...selected,
    belt: parsed.belt,
  });
  return check.ok ? parsed.belt : undefined;
}

function parsedItems(belt: Belt | undefined) {
  const skills = new Map<string, SkillItem>();
  const servers = new Map<string, ToolServerItem>();
  for (const item of belt?.items ?? []) {
    if (item.kind === "skill") skills.set(skillKey(item.repo, item.path), item);
    else servers.set(serverKey(item.server), item);
  }
  return { skills, servers };
}

function findAffectedItems(
  previous: ExportPortabilityPreflightResult,
  current: ExportPortabilityPreflightResult,
  previousBelt: Belt | undefined,
  currentBelt: Belt,
): readonly AffectedExportWarningItem[] {
  if (previous.status === "cancelled") return Object.freeze([]);
  const before = parsedItems(previousBelt);
  const after = parsedItems(currentBelt);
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
      const original = before.skills.get(key);
      const updated = after.skills.get(key);
      if (
        original &&
        updated &&
        !stringsEqual(original.found_on, updated.found_on)
      ) {
        reasons.push("found_on_changed");
      }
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
      const original = before.servers.get(key);
      const updated = after.servers.get(key);
      if (
        prev.originKind !== curr.originKind ||
        (original &&
          updated &&
          (original.package !== updated.package ||
            original.url !== updated.url))
      ) {
        reasons.push("origin_changed");
      }
      if (
        !stringsEqual(prev.affectedTools, curr.affectedTools) ||
        (original &&
          updated &&
          original.tools.some(
            (tool, i) => tool.fingerprint !== updated.tools[i]?.fingerprint,
          ))
      ) {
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
  const entry = snapshotEntry(selected);
  const parsed = parseEntryBelt(entry);
  if (!parsed.ok) {
    return Object.freeze({
      ok: false,
      problems: Object.freeze([...parsed.problems]),
    });
  }

  const visibilitySnapshot = snapshotVisibilityFacts(repositoryVisibility);
  const preflight = reviewWithSnapshot(
    entry,
    parsed.belt,
    visibilitySnapshot,
    signal,
  );

  return Object.freeze({
    ok: true,
    review: Object.freeze({
      selected: entry,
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
 * Only preflights created here have a snapshot. Standalone or deserialized
 * preflights require a fresh review even when the parsed revision matches.
 */
export async function returnReviewedExportSelection(
  review: ExportWarningRevisionReview,
  library: LibraryRevisionReader,
  options: ExportWarningRevisionReturnOptions = {},
): Promise<ExportWarningRevisionReturnResult> {
  if (options.cancel === true || options.signal?.aborted) {
    return makeCancelledReturn(review);
  }

  const previousPreflight = review.preflight;
  const snapshot = snapshots.get(previousPreflight);
  const selected = snapshotEntry(review.selected);
  const reconciliation = await reconcileLibraryRevisionSelection(
    selected,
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
      previousPreflight,
      currentPreflight: null,
      warnings: previousPreflight.warnings,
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
      previousPreflight,
      currentPreflight: null,
      warnings: previousPreflight.warnings,
      affectedItems: Object.freeze([] as const),
      actions: Object.freeze(["cancel", "retry"] as const),
      exported: false,
      summary:
        "The previously reviewed library copy is no longer present. Cancel or run another review before returning a selection.",
    });
  }

  const isAlternative = reconciliation.status === "alternative";
  const currentEntry = snapshotEntry(
    isAlternative ? reconciliation.alternative : reconciliation.entry,
  );
  const parsed = parseEntryBelt(currentEntry);
  if (!parsed.ok) {
    return Object.freeze({
      status: "invalid",
      completed: false,
      selection: null,
      problems: Object.freeze([...parsed.problems]),
      previousPreflight,
      currentPreflight: null,
      warnings: previousPreflight.warnings,
      affectedItems: Object.freeze([] as const),
      actions: Object.freeze(["cancel", "retry"] as const),
      exported: false,
      summary: isAlternative
        ? "The selected copy is missing and an alternative copy could not be parsed. Cancel or run another review."
        : "The current library copy could not be parsed. Cancel or run another review before returning a selection.",
    });
  }

  const currentVisibility = snapshotVisibilityFacts(
    "repositoryVisibility" in options
      ? options.repositoryVisibility
      : review.repositoryVisibility,
  );
  const currentPreflight = reviewWithSnapshot(
    currentEntry,
    parsed.belt,
    currentVisibility,
    options.signal,
  );
  if (currentPreflight.status === "cancelled") {
    return makeCancelledReturn(review);
  }

  const previousBelt =
    snapshot?.belt ?? recoverComparisonBelt(selected, previousPreflight);
  const affectedItems = findAffectedItems(
    previousPreflight,
    currentPreflight,
    previousBelt,
    parsed.belt,
  );
  const changes = freezeChanges({
    version:
      currentEntry.version !== selected.version ||
      currentEntry.version !== previousPreflight.entryVersion,
    origin:
      currentEntry.origin !== selected.origin ||
      currentEntry.origin !== previousPreflight.entryOrigin,
    text:
      currentEntry.text !== selected.text ||
      (snapshot !== undefined && currentEntry.text !== snapshot.text),
    visibility:
      (snapshot !== undefined &&
        !visibilitySnapshotsEqual(snapshot.visibility, currentVisibility)) ||
      affectedItems.some(
        (item) =>
          item.kind === "skill" && item.reasons.includes("visibility_changed"),
      ),
    revision:
      currentEntry.id !== selected.id ||
      currentEntry.name !== selected.name ||
      currentEntry.storedAt !== selected.storedAt ||
      previousPreflight.entryRevision !== currentPreflight.entryRevision,
  });

  const cancelled = previousPreflight.status === "cancelled";
  let reviewNote = "";
  if (cancelled) {
    reviewNote = "The previous export warning review was cancelled. ";
  } else if (!snapshot) {
    reviewNote = "The original review snapshot is unavailable. ";
    if (!previousBelt) {
      reviewNote +=
        "The retained selection could not be verified. The item comparison may be incomplete. ";
    } else if (previousPreflight.skills.length > 0) {
      // The preflight revision does not cover found_on.
      reviewNote +=
        "Discovery sources cannot be verified against the original review. Their comparison uses the retained text. ";
    }
  }

  if (isAlternative) {
    return Object.freeze({
      status: "alternative",
      completed: false,
      selection: null,
      alternative: currentEntry,
      previousPreflight,
      currentPreflight,
      warnings: currentPreflight.warnings,
      changes,
      affectedItems,
      actions: Object.freeze(["review-again", "cancel"] as const),
      exported: false,
      summary: `${reviewNote}The selected ${selected.origin} copy is missing, and a separate ${currentEntry.origin} copy exists. Review the current warnings again before proceeding.`,
    });
  }

  const changed = Object.values(changes).some(Boolean);
  if (!snapshot || cancelled || changed) {
    const reason = changed
      ? ` because ${describeChanges(changes)} changed`
      : "";
    const warningNote =
      currentPreflight.warnings.length > 0
        ? ` Showing ${currentPreflight.warnings.length} current warning(s).`
        : " No portability warnings remain in the current review.";
    return Object.freeze({
      status: "re-review-required",
      completed: false,
      selection: null,
      entry: currentEntry,
      previousPreflight,
      currentPreflight,
      warnings: currentPreflight.warnings,
      changes,
      affectedItems,
      actions: Object.freeze(["review-again", "cancel"] as const),
      exported: false,
      summary: `${reviewNote}The export review must be repeated${reason}.${warningNote}`,
    });
  }

  return Object.freeze({
    status: "completed",
    completed: true,
    selection: Object.freeze({
      entry: currentEntry,
      preflight: currentPreflight,
      exported: false,
    }),
    previousPreflight,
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
