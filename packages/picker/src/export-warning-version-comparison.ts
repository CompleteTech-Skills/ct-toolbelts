/**
 * Read-only comparison between two export portability preflight results.
 *
 * Matches skills by repository and folder, servers by identity, and tools
 * within their server. Separates shared warnings, warnings introduced by
 * additions or changes, warnings lost because items were removed, and
 * warnings resolved on retained items (such as a private skill whose
 * repository is now known to be public, or an addressless server gaining a
 * portable origin). Keeps unknown visibility explicit.
 *
 * Never reveals addresses, exports files, mutates inputs, or contacts
 * repositories.
 */

import type {
  ExportPortabilityPreflightResult,
  ExportPortabilityReview,
  ExportPortabilityWarning,
  RepositoryVisibility,
  ReviewedServerEntry,
  ReviewedSkillEntry,
  ServerOriginKind,
} from "./export-portability-preflight.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";

export type ComparisonStatus = "comparable" | "unavailable";

export type CancelledSide = "previous" | "current" | "both" | null;

export type ItemPresence = "retained" | "added" | "removed";

export type SkillVisibilityOutcome =
  | "unchanged_public"
  | "unchanged_private"
  | "unchanged_unknown"
  | "added_public"
  | "added_private"
  | "added_unknown"
  | "removed_public"
  | "removed_private"
  | "removed_unknown"
  | "became_public_from_private"
  | "became_public_from_unknown"
  | "became_private_from_public"
  | "became_private_from_unknown"
  | "became_unknown_from_public"
  | "became_unknown_from_private";

export type WarningOutcome =
  "none" | "shared" | "changed" | "introduced" | "lost";

export type SkillWarningReason =
  | "item_added"
  | "item_removed"
  | "visibility_became_public"
  | "visibility_became_private"
  | "visibility_became_unknown"
  | "visibility_changed_private_to_unknown"
  | "visibility_changed_unknown_to_private";

export type ServerWarningReason =
  | "item_added"
  | "item_removed"
  | "origin_became_portable"
  | "origin_became_non_portable"
  | "origin_kind_changed";

export type RevisionSummaryRef = {
  readonly entryId: string;
  readonly entryName: string;
  readonly entryVersion: string;
  readonly entryRevision: string;
  readonly status: ExportPortabilityPreflightResult["status"];
  readonly warningCount: number;
};

export type SkillComparisonEntry = {
  readonly repo: string;
  readonly path: string;
  readonly presence: ItemPresence;
  readonly previousName: string | null;
  readonly currentName: string | null;
  readonly nameChanged: boolean;
  readonly previousCommit: string | null;
  readonly currentCommit: string | null;
  readonly commitChanged: boolean;
  readonly previousVisibility: RepositoryVisibility | null;
  readonly currentVisibility: RepositoryVisibility | null;
  readonly visibilityOutcome: SkillVisibilityOutcome;
  readonly warningOutcome: WarningOutcome;
  readonly warningReason: SkillWarningReason | null;
  readonly previousWarningCode:
    "private_repository_skill" | "unknown_repository_visibility" | null;
  readonly currentWarningCode:
    "private_repository_skill" | "unknown_repository_visibility" | null;
};

export type ServerComparisonEntry = {
  readonly server: string;
  readonly presence: ItemPresence;
  readonly previousOriginKind: ServerOriginKind | null;
  readonly currentOriginKind: ServerOriginKind | null;
  readonly previousPortableOrigin: boolean | null;
  readonly currentPortableOrigin: boolean | null;
  readonly originChanged: boolean;
  readonly previousTools: readonly string[];
  readonly currentTools: readonly string[];
  readonly retainedTools: readonly string[];
  readonly addedTools: readonly string[];
  readonly removedTools: readonly string[];
  readonly toolsPartiallyReplaced: boolean;
  readonly warningOutcome: WarningOutcome;
  readonly warningReason: ServerWarningReason | null;
  readonly previousWarningCode: "non_portable_server_origin" | null;
  readonly currentWarningCode: "non_portable_server_origin" | null;
};

export type SkillSharedWarning = {
  readonly kind: "skill";
  readonly code: "private_repository_skill" | "unknown_repository_visibility";
  readonly repo: string;
  readonly path: string;
  readonly previousName: string;
  readonly currentName: string;
  readonly nameChanged: boolean;
  readonly previousCommit: string;
  readonly currentCommit: string;
  readonly commitChanged: boolean;
  readonly visibility: "private" | "unknown";
  readonly message: string;
};

export type ServerSharedWarning = {
  readonly kind: "server";
  readonly code: "non_portable_server_origin";
  readonly server: string;
  readonly originKind: "missing" | "conflicting";
  readonly retainedTools: readonly string[];
  readonly addedTools: readonly string[];
  readonly removedTools: readonly string[];
  readonly toolsPartiallyReplaced: boolean;
  readonly message: string;
};

export type SharedWarningEntry = SkillSharedWarning | ServerSharedWarning;

export type SkillChangedWarning = {
  readonly kind: "skill";
  readonly previousCode:
    "private_repository_skill" | "unknown_repository_visibility";
  readonly currentCode:
    "private_repository_skill" | "unknown_repository_visibility";
  readonly reason:
    | "visibility_changed_private_to_unknown"
    | "visibility_changed_unknown_to_private";
  readonly repo: string;
  readonly path: string;
  readonly previousName: string;
  readonly currentName: string;
  readonly nameChanged: boolean;
  readonly previousCommit: string;
  readonly currentCommit: string;
  readonly commitChanged: boolean;
  readonly previousVisibility: "private" | "unknown";
  readonly currentVisibility: "private" | "unknown";
  readonly message: string;
};

export type ServerChangedWarning = {
  readonly kind: "server";
  readonly previousCode: "non_portable_server_origin";
  readonly currentCode: "non_portable_server_origin";
  readonly reason: "origin_kind_changed";
  readonly server: string;
  readonly previousOriginKind: "missing" | "conflicting";
  readonly currentOriginKind: "missing" | "conflicting";
  readonly retainedTools: readonly string[];
  readonly addedTools: readonly string[];
  readonly removedTools: readonly string[];
  readonly toolsPartiallyReplaced: boolean;
  readonly message: string;
};

export type ChangedWarningEntry = SkillChangedWarning | ServerChangedWarning;

export type SkillIntroducedWarning = {
  readonly kind: "skill";
  readonly code: "private_repository_skill" | "unknown_repository_visibility";
  readonly reason:
    "item_added" | "visibility_became_private" | "visibility_became_unknown";
  readonly repo: string;
  readonly path: string;
  readonly skillName: string;
  readonly previousName: string | null;
  readonly commit: string;
  readonly previousVisibility: RepositoryVisibility | null;
  readonly currentVisibility: "private" | "unknown";
  readonly message: string;
};

export type ServerIntroducedWarning = {
  readonly kind: "server";
  readonly code: "non_portable_server_origin";
  readonly reason: "item_added" | "origin_became_non_portable";
  readonly server: string;
  readonly previousOriginKind: ServerOriginKind | null;
  readonly currentOriginKind: "missing" | "conflicting";
  readonly affectedTools: readonly string[];
  readonly addedTools: readonly string[];
  readonly removedTools: readonly string[];
  readonly retainedTools: readonly string[];
  readonly message: string;
};

export type IntroducedWarningEntry =
  SkillIntroducedWarning | ServerIntroducedWarning;

export type SkillLostWarning = {
  readonly kind: "skill";
  readonly code: "private_repository_skill" | "unknown_repository_visibility";
  readonly reason: "item_removed" | "visibility_became_public";
  readonly repo: string;
  readonly path: string;
  readonly skillName: string;
  readonly currentName: string | null;
  readonly commit: string;
  readonly previousVisibility: "private" | "unknown";
  readonly currentVisibility: "public" | null;
  readonly message: string;
};

export type ServerLostWarning = {
  readonly kind: "server";
  readonly code: "non_portable_server_origin";
  readonly reason: "item_removed" | "origin_became_portable";
  readonly server: string;
  readonly previousOriginKind: "missing" | "conflicting";
  readonly currentOriginKind: "package" | "url" | null;
  readonly previousAffectedTools: readonly string[];
  readonly retainedTools: readonly string[];
  readonly addedTools: readonly string[];
  readonly removedTools: readonly string[];
  readonly message: string;
};

export type LostWarningEntry = SkillLostWarning | ServerLostWarning;

export type UnknownVisibilitySummary = {
  readonly previous: number;
  readonly current: number;
  readonly shared: number;
  readonly added: number;
  readonly removed: number;
  readonly becameUnknownFromPublic: number;
  readonly becameUnknownFromPrivate: number;
  readonly resolvedToPublic: number;
  readonly resolvedToPrivate: number;
};

export type WarningComparisonCounts = {
  readonly shared: number;
  readonly changed: number;
  readonly introduced: number;
  readonly introducedByAddition: number;
  readonly introducedByTransition: number;
  readonly lost: number;
  readonly lostByRemoval: number;
  readonly lostByResolution: number;
  readonly removedPrivateSkills: number;
  readonly retainedSkillsNowPublic: number;
  readonly serversGainedPortableOrigin: number;
  readonly partiallyReplacedToolServers: number;
};

export type ExportWarningVersionComparison = {
  readonly status: ComparisonStatus;
  readonly cancelledSide: CancelledSide;
  readonly readOnly: true;
  readonly exported: false;
  readonly contactedRepositories: false;
  readonly addressesRevealed: false;
  readonly previous: RevisionSummaryRef;
  readonly current: RevisionSummaryRef;
  readonly reordered: boolean;
  readonly hasDifferences: boolean;
  readonly skills: readonly SkillComparisonEntry[];
  readonly servers: readonly ServerComparisonEntry[];
  readonly sharedWarnings: readonly SharedWarningEntry[];
  readonly changedWarnings: readonly ChangedWarningEntry[];
  readonly introducedWarnings: readonly IntroducedWarningEntry[];
  readonly lostWarnings: readonly LostWarningEntry[];
  readonly unknownVisibility: UnknownVisibilitySummary;
  readonly counts: WarningComparisonCounts;
  readonly summary: string;
};

export type ExportWarningVersionComparisonView = {
  readonly readOnly: true;
  readonly exported: false;
  readonly contactedRepositories: false;
  readonly addressesRevealed: false;
  readonly comparison: ExportWarningVersionComparison;
  readonly view: PickerView;
};

const unsafeTextPattern =
  /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu;
const urlSchemePattern = /\b(?:https?|ssh|git|ftp):\/\/\S+/gi;

function sanitizeText(value: string): string {
  return value
    .replace(unsafeTextPattern, "")
    .replace(urlSchemePattern, "[address omitted]")
    .trim();
}

function compareCodeUnits(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function skillKey(repo: string, path: string): string {
  return JSON.stringify([repo.trim().toLowerCase(), path.trim()]);
}

function serverKey(server: string): string {
  return server.trim();
}

function sortedUniqueTools(tools: readonly string[]): readonly string[] {
  const seen = new Set<string>();
  const cleaned: string[] = [];
  for (const tool of tools) {
    const name = sanitizeText(tool);
    if (!seen.has(name)) {
      seen.add(name);
      cleaned.push(name);
    }
  }
  cleaned.sort(compareCodeUnits);
  return Object.freeze(cleaned);
}

function makeRevisionRef(
  result: ExportPortabilityPreflightResult,
): RevisionSummaryRef {
  return Object.freeze({
    entryId: sanitizeText(result.entryId),
    entryName: sanitizeText(result.entryName),
    entryVersion: sanitizeText(result.entryVersion),
    entryRevision: sanitizeText(result.entryRevision),
    status: result.status,
    warningCount: result.warnings.length,
  });
}

function skillWarningCode(
  visibility: RepositoryVisibility,
): "private_repository_skill" | "unknown_repository_visibility" | null {
  if (visibility === "private") return "private_repository_skill";
  if (visibility === "unknown") return "unknown_repository_visibility";
  return null;
}

function isNonPortableOrigin(
  kind: ServerOriginKind,
): kind is "missing" | "conflicting" {
  return kind === "missing" || kind === "conflicting";
}

function isPortableOrigin(kind: ServerOriginKind): kind is "package" | "url" {
  return kind === "package" || kind === "url";
}

function detectReordered(
  previousOrder: readonly string[],
  currentOrder: readonly string[],
): boolean {
  const currentSet = new Set(currentOrder);
  const previousShared = previousOrder.filter((key) => currentSet.has(key));
  const previousSet = new Set(previousOrder);
  const currentShared = currentOrder.filter((key) => previousSet.has(key));
  if (previousShared.length !== currentShared.length) return false;
  for (let i = 0; i < previousShared.length; i += 1) {
    if (previousShared[i] !== currentShared[i]) return true;
  }
  return false;
}

function describeOriginKind(kind: ServerOriginKind): string {
  switch (kind) {
    case "missing":
      return "missing origin";
    case "conflicting":
      return "conflicting package and URL origin";
    case "package":
      return "portable package origin";
    case "url":
      return "portable HTTPS origin";
  }
}

function formatToolsClause(
  retainedTools: readonly string[],
  addedTools: readonly string[],
  removedTools: readonly string[],
): string {
  const parts: string[] = [];
  if (retainedTools.length > 0) {
    parts.push(`retained tools: ${retainedTools.join(", ")}`);
  }
  if (addedTools.length > 0) {
    parts.push(`added tools: ${addedTools.join(", ")}`);
  }
  if (removedTools.length > 0) {
    parts.push(`removed tools: ${removedTools.join(", ")}`);
  }
  return parts.length > 0 ? parts.join("; ") : "no tools listed";
}

function classifyVisibilityOutcome(
  prevVis: RepositoryVisibility | null,
  currVis: RepositoryVisibility | null,
): SkillVisibilityOutcome {
  if (prevVis === null && currVis !== null) {
    if (currVis === "public") return "added_public";
    if (currVis === "private") return "added_private";
    return "added_unknown";
  }
  if (prevVis !== null && currVis === null) {
    if (prevVis === "public") return "removed_public";
    if (prevVis === "private") return "removed_private";
    return "removed_unknown";
  }
  if (prevVis === currVis) {
    if (prevVis === "public") return "unchanged_public";
    if (prevVis === "private") return "unchanged_private";
    return "unchanged_unknown";
  }
  if (prevVis === "private" && currVis === "public") {
    return "became_public_from_private";
  }
  if (prevVis === "unknown" && currVis === "public") {
    return "became_public_from_unknown";
  }
  if (prevVis === "public" && currVis === "private") {
    return "became_private_from_public";
  }
  if (prevVis === "unknown" && currVis === "private") {
    return "became_private_from_unknown";
  }
  if (prevVis === "public" && currVis === "unknown") {
    return "became_unknown_from_public";
  }
  return "became_unknown_from_private";
}

function emptyUnknownSummary(): UnknownVisibilitySummary {
  return Object.freeze({
    previous: 0,
    current: 0,
    shared: 0,
    added: 0,
    removed: 0,
    becameUnknownFromPublic: 0,
    becameUnknownFromPrivate: 0,
    resolvedToPublic: 0,
    resolvedToPrivate: 0,
  });
}

function emptyCounts(): WarningComparisonCounts {
  return Object.freeze({
    shared: 0,
    changed: 0,
    introduced: 0,
    introducedByAddition: 0,
    introducedByTransition: 0,
    lost: 0,
    lostByRemoval: 0,
    lostByResolution: 0,
    removedPrivateSkills: 0,
    retainedSkillsNowPublic: 0,
    serversGainedPortableOrigin: 0,
    partiallyReplacedToolServers: 0,
  });
}

function makeUnavailableComparison(
  previous: ExportPortabilityPreflightResult,
  current: ExportPortabilityPreflightResult,
): ExportWarningVersionComparison {
  const prevCancelled = previous.status === "cancelled";
  const currCancelled = current.status === "cancelled";
  const cancelledSide: CancelledSide =
    prevCancelled && currCancelled
      ? "both"
      : prevCancelled
        ? "previous"
        : "current";
  const reason =
    cancelledSide === "both"
      ? "Both export portability reviews were cancelled, so their warnings cannot be compared."
      : cancelledSide === "previous"
        ? "The earlier export portability review was cancelled, so warnings cannot be compared."
        : "The newer export portability review was cancelled, so warnings cannot be compared.";
  return Object.freeze({
    status: "unavailable",
    cancelledSide,
    readOnly: true,
    exported: false,
    contactedRepositories: false,
    addressesRevealed: false,
    previous: makeRevisionRef(previous),
    current: makeRevisionRef(current),
    reordered: false,
    hasDifferences: false,
    skills: Object.freeze([] as const),
    servers: Object.freeze([] as const),
    sharedWarnings: Object.freeze([] as const),
    changedWarnings: Object.freeze([] as const),
    introducedWarnings: Object.freeze([] as const),
    lostWarnings: Object.freeze([] as const),
    unknownVisibility: emptyUnknownSummary(),
    counts: emptyCounts(),
    summary: `${reason} Nothing was exported and no repositories were contacted.`,
  });
}

function indexSkills(skills: readonly ReviewedSkillEntry[]): {
  readonly map: Map<string, ReviewedSkillEntry>;
  readonly order: string[];
} {
  const map = new Map<string, ReviewedSkillEntry>();
  const order: string[] = [];
  for (const skill of skills) {
    const key = skillKey(skill.repo, skill.path);
    if (!map.has(key)) {
      map.set(key, skill);
      order.push(key);
    }
  }
  return { map, order };
}

function indexServers(servers: readonly ReviewedServerEntry[]): {
  readonly map: Map<string, ReviewedServerEntry>;
  readonly order: string[];
} {
  const map = new Map<string, ReviewedServerEntry>();
  const order: string[] = [];
  for (const server of servers) {
    const key = serverKey(server.server);
    if (!map.has(key)) {
      map.set(key, server);
      order.push(key);
    }
  }
  return { map, order };
}

function hasWarningOfCode(
  review: ExportPortabilityReview,
  predicate: (warning: ExportPortabilityWarning) => boolean,
): boolean {
  return review.warnings.some(predicate);
}

/**
 * Compare two export portability preflight results without mutating them,
 * revealing raw addresses, exporting files, or contacting repositories.
 */
export function compareExportWarningVersions(
  previous: ExportPortabilityPreflightResult,
  current: ExportPortabilityPreflightResult,
): ExportWarningVersionComparison {
  if (previous.status === "cancelled" || current.status === "cancelled") {
    return makeUnavailableComparison(previous, current);
  }

  const prevSkills = indexSkills(previous.skills);
  const currSkills = indexSkills(current.skills);
  const prevServers = indexServers(previous.servers);
  const currServers = indexServers(current.servers);

  let reordered =
    detectReordered(prevSkills.order, currSkills.order) ||
    detectReordered(prevServers.order, currServers.order);

  const skillKeys = Array.from(
    new Set([...prevSkills.map.keys(), ...currSkills.map.keys()]),
  ).sort(compareCodeUnits);
  const serverKeys = Array.from(
    new Set([...prevServers.map.keys(), ...currServers.map.keys()]),
  ).sort(compareCodeUnits);

  const skills: SkillComparisonEntry[] = [];
  const servers: ServerComparisonEntry[] = [];
  const sharedWarnings: SharedWarningEntry[] = [];
  const changedWarnings: ChangedWarningEntry[] = [];
  const introducedWarnings: IntroducedWarningEntry[] = [];
  const lostWarnings: LostWarningEntry[] = [];

  let unknownPrev = 0;
  let unknownCurr = 0;
  let unknownShared = 0;
  let unknownAdded = 0;
  let unknownRemoved = 0;
  let unknownFromPublic = 0;
  let unknownFromPrivate = 0;
  let unknownToPublic = 0;
  let unknownToPrivate = 0;

  let introducedByAddition = 0;
  let introducedByTransition = 0;
  let lostByRemoval = 0;
  let lostByResolution = 0;
  let removedPrivateSkills = 0;
  let retainedSkillsNowPublic = 0;
  let serversGainedPortableOrigin = 0;
  let partiallyReplacedToolServers = 0;

  for (const key of skillKeys) {
    const prev = prevSkills.map.get(key) ?? null;
    const curr = currSkills.map.get(key) ?? null;
    const repo = sanitizeText((curr ?? prev)!.repo.trim().toLowerCase());
    const path = sanitizeText((curr ?? prev)!.path.trim());
    const previousName = prev ? sanitizeText(prev.name) : null;
    const currentName = curr ? sanitizeText(curr.name) : null;
    const nameChanged =
      previousName !== null &&
      currentName !== null &&
      previousName !== currentName;
    const previousCommit = prev ? sanitizeText(prev.commit) : null;
    const currentCommit = curr ? sanitizeText(curr.commit) : null;
    const commitChanged =
      previousCommit !== null &&
      currentCommit !== null &&
      previousCommit !== currentCommit;
    const previousVisibility = prev ? prev.visibility : null;
    const currentVisibility = curr ? curr.visibility : null;

    if (previousVisibility === "unknown") unknownPrev += 1;
    if (currentVisibility === "unknown") unknownCurr += 1;

    const visibilityOutcome = classifyVisibilityOutcome(
      previousVisibility,
      currentVisibility,
    );
    const previousWarningCode =
      prev !== null ? skillWarningCode(prev.visibility) : null;
    const currentWarningCode =
      curr !== null ? skillWarningCode(curr.visibility) : null;

    let presence: ItemPresence;
    let warningOutcome: WarningOutcome = "none";
    let warningReason: SkillWarningReason | null = null;

    if (prev !== null && curr === null) {
      presence = "removed";
      if (prev.visibility === "private") {
        warningOutcome = "lost";
        warningReason = "item_removed";
        lostByRemoval += 1;
        removedPrivateSkills += 1;
        lostWarnings.push(
          Object.freeze({
            kind: "skill",
            code: "private_repository_skill",
            reason: "item_removed",
            repo,
            path,
            skillName: previousName!,
            currentName: null,
            commit: previousCommit!,
            previousVisibility: "private",
            currentVisibility: null,
            message: `Private skill "${previousName}" at "${path}" (${repo}) was removed; its warning is no longer present because the item was removed.`,
          }),
        );
      } else if (prev.visibility === "unknown") {
        warningOutcome = "lost";
        warningReason = "item_removed";
        lostByRemoval += 1;
        unknownRemoved += 1;
        lostWarnings.push(
          Object.freeze({
            kind: "skill",
            code: "unknown_repository_visibility",
            reason: "item_removed",
            repo,
            path,
            skillName: previousName!,
            currentName: null,
            commit: previousCommit!,
            previousVisibility: "unknown",
            currentVisibility: null,
            message: `Skill "${previousName}" at "${path}" (${repo}) with unknown visibility was removed; its warning is no longer present because the item was removed.`,
          }),
        );
      }
    } else if (prev === null && curr !== null) {
      presence = "added";
      if (curr.visibility === "private") {
        warningOutcome = "introduced";
        warningReason = "item_added";
        introducedByAddition += 1;
        introducedWarnings.push(
          Object.freeze({
            kind: "skill",
            code: "private_repository_skill",
            reason: "item_added",
            repo,
            path,
            skillName: currentName!,
            previousName: null,
            commit: currentCommit!,
            previousVisibility: null,
            currentVisibility: "private",
            message: `Added private skill "${currentName}" at "${path}" (${repo}), introducing a private repository warning.`,
          }),
        );
      } else if (curr.visibility === "unknown") {
        warningOutcome = "introduced";
        warningReason = "item_added";
        introducedByAddition += 1;
        unknownAdded += 1;
        introducedWarnings.push(
          Object.freeze({
            kind: "skill",
            code: "unknown_repository_visibility",
            reason: "item_added",
            repo,
            path,
            skillName: currentName!,
            previousName: null,
            commit: currentCommit!,
            previousVisibility: null,
            currentVisibility: "unknown",
            message: `Added skill "${currentName}" at "${path}" (${repo}) with unknown repository visibility.`,
          }),
        );
      }
    } else {
      presence = "retained";
      if (prev!.visibility === "private" && curr!.visibility === "private") {
        warningOutcome = "shared";
        const labelNote = nameChanged
          ? ` (renamed from "${previousName}")`
          : "";
        const commitNote = commitChanged
          ? ` (commit updated from ${previousCommit} to ${currentCommit})`
          : "";
        sharedWarnings.push(
          Object.freeze({
            kind: "skill",
            code: "private_repository_skill",
            repo,
            path,
            previousName: previousName!,
            currentName: currentName!,
            nameChanged,
            previousCommit: previousCommit!,
            currentCommit: currentCommit!,
            commitChanged,
            visibility: "private",
            message: `Private skill "${currentName}"${labelNote} at "${path}" (${repo}) remains private in both revisions${commitNote}.`,
          }),
        );
      } else if (
        prev!.visibility === "unknown" &&
        curr!.visibility === "unknown"
      ) {
        warningOutcome = "shared";
        unknownShared += 1;
        const labelNote = nameChanged
          ? ` (renamed from "${previousName}")`
          : "";
        const commitNote = commitChanged
          ? ` (commit updated from ${previousCommit} to ${currentCommit})`
          : "";
        sharedWarnings.push(
          Object.freeze({
            kind: "skill",
            code: "unknown_repository_visibility",
            repo,
            path,
            previousName: previousName!,
            currentName: currentName!,
            nameChanged,
            previousCommit: previousCommit!,
            currentCommit: currentCommit!,
            commitChanged,
            visibility: "unknown",
            message: `Skill "${currentName}"${labelNote} at "${path}" (${repo}) still has unknown repository visibility in both revisions${commitNote}.`,
          }),
        );
      } else if (
        prev!.visibility === "private" &&
        curr!.visibility === "public"
      ) {
        warningOutcome = "lost";
        warningReason = "visibility_became_public";
        lostByResolution += 1;
        retainedSkillsNowPublic += 1;
        lostWarnings.push(
          Object.freeze({
            kind: "skill",
            code: "private_repository_skill",
            reason: "visibility_became_public",
            repo,
            path,
            skillName: currentName!,
            currentName: currentName!,
            commit: currentCommit!,
            previousVisibility: "private",
            currentVisibility: "public",
            message: `Retained skill "${currentName}" at "${path}" (${repo}) is now known to be public; it was not removed.`,
          }),
        );
      } else if (
        prev!.visibility === "unknown" &&
        curr!.visibility === "public"
      ) {
        warningOutcome = "lost";
        warningReason = "visibility_became_public";
        lostByResolution += 1;
        unknownToPublic += 1;
        retainedSkillsNowPublic += 1;
        lostWarnings.push(
          Object.freeze({
            kind: "skill",
            code: "unknown_repository_visibility",
            reason: "visibility_became_public",
            repo,
            path,
            skillName: currentName!,
            currentName: currentName!,
            commit: currentCommit!,
            previousVisibility: "unknown",
            currentVisibility: "public",
            message: `Retained skill "${currentName}" at "${path}" (${repo}) moved from unknown visibility to known public; it was not removed.`,
          }),
        );
      } else if (
        prev!.visibility === "public" &&
        curr!.visibility === "private"
      ) {
        warningOutcome = "introduced";
        warningReason = "visibility_became_private";
        introducedByTransition += 1;
        introducedWarnings.push(
          Object.freeze({
            kind: "skill",
            code: "private_repository_skill",
            reason: "visibility_became_private",
            repo,
            path,
            skillName: currentName!,
            previousName,
            commit: currentCommit!,
            previousVisibility: "public",
            currentVisibility: "private",
            message: `Retained skill "${currentName}" at "${path}" (${repo}) changed from public to private.`,
          }),
        );
      } else if (
        prev!.visibility === "public" &&
        curr!.visibility === "unknown"
      ) {
        warningOutcome = "introduced";
        warningReason = "visibility_became_unknown";
        introducedByTransition += 1;
        unknownFromPublic += 1;
        introducedWarnings.push(
          Object.freeze({
            kind: "skill",
            code: "unknown_repository_visibility",
            reason: "visibility_became_unknown",
            repo,
            path,
            skillName: currentName!,
            previousName,
            commit: currentCommit!,
            previousVisibility: "public",
            currentVisibility: "unknown",
            message: `Retained skill "${currentName}" at "${path}" (${repo}) changed from public to unknown visibility.`,
          }),
        );
      } else if (
        prev!.visibility === "private" &&
        curr!.visibility === "unknown"
      ) {
        warningOutcome = "changed";
        warningReason = "visibility_changed_private_to_unknown";
        unknownFromPrivate += 1;
        changedWarnings.push(
          Object.freeze({
            kind: "skill",
            previousCode: "private_repository_skill",
            currentCode: "unknown_repository_visibility",
            reason: "visibility_changed_private_to_unknown",
            repo,
            path,
            previousName: previousName!,
            currentName: currentName!,
            nameChanged,
            previousCommit: previousCommit!,
            currentCommit: currentCommit!,
            commitChanged,
            previousVisibility: "private",
            currentVisibility: "unknown",
            message: `Retained skill "${currentName}" at "${path}" (${repo}) changed from private to unknown visibility; visibility is still unconfirmed.`,
          }),
        );
      } else if (
        prev!.visibility === "unknown" &&
        curr!.visibility === "private"
      ) {
        warningOutcome = "changed";
        warningReason = "visibility_changed_unknown_to_private";
        unknownToPrivate += 1;
        changedWarnings.push(
          Object.freeze({
            kind: "skill",
            previousCode: "unknown_repository_visibility",
            currentCode: "private_repository_skill",
            reason: "visibility_changed_unknown_to_private",
            repo,
            path,
            previousName: previousName!,
            currentName: currentName!,
            nameChanged,
            previousCommit: previousCommit!,
            currentCommit: currentCommit!,
            commitChanged,
            previousVisibility: "unknown",
            currentVisibility: "private",
            message: `Retained skill "${currentName}" at "${path}" (${repo}) changed from unknown visibility to known private.`,
          }),
        );
      }
    }

    skills.push(
      Object.freeze({
        repo,
        path,
        presence,
        previousName,
        currentName,
        nameChanged,
        previousCommit,
        currentCommit,
        commitChanged,
        previousVisibility,
        currentVisibility,
        visibilityOutcome,
        warningOutcome,
        warningReason,
        previousWarningCode,
        currentWarningCode,
      }),
    );
  }

  for (const key of serverKeys) {
    const prev = prevServers.map.get(key) ?? null;
    const curr = currServers.map.get(key) ?? null;
    const server = sanitizeText((curr ?? prev)!.server.trim());
    const previousRawTools = prev ? prev.affectedTools.map(sanitizeText) : [];
    const currentRawTools = curr ? curr.affectedTools.map(sanitizeText) : [];

    if (prev !== null && curr !== null) {
      if (detectReordered(previousRawTools, currentRawTools)) {
        reordered = true;
      }
    }

    const previousTools = sortedUniqueTools(previousRawTools);
    const currentTools = sortedUniqueTools(currentRawTools);
    const prevToolSet = new Set(previousTools);
    const currToolSet = new Set(currentTools);
    const retainedTools = Object.freeze(
      currentTools.filter((tool) => prevToolSet.has(tool)),
    );
    const addedTools = Object.freeze(
      currentTools.filter((tool) => !prevToolSet.has(tool)),
    );
    const removedTools = Object.freeze(
      previousTools.filter((tool) => !currToolSet.has(tool)),
    );
    const toolsPartiallyReplaced =
      prev !== null &&
      curr !== null &&
      retainedTools.length > 0 &&
      (addedTools.length > 0 || removedTools.length > 0);
    if (toolsPartiallyReplaced) {
      partiallyReplacedToolServers += 1;
    }

    const previousOriginKind = prev ? prev.originKind : null;
    const currentOriginKind = curr ? curr.originKind : null;
    const previousPortableOrigin = prev ? prev.portableOrigin : null;
    const currentPortableOrigin = curr ? curr.portableOrigin : null;
    const originChanged =
      previousOriginKind !== null &&
      currentOriginKind !== null &&
      previousOriginKind !== currentOriginKind;

    const previousWarningCode =
      prev !== null &&
      (!prev.portableOrigin ||
        hasWarningOfCode(
          previous,
          (w) =>
            w.code === "non_portable_server_origin" && w.server === prev.server,
        ))
        ? ("non_portable_server_origin" as const)
        : null;
    const currentWarningCode =
      curr !== null &&
      (!curr.portableOrigin ||
        hasWarningOfCode(
          current,
          (w) =>
            w.code === "non_portable_server_origin" && w.server === curr.server,
        ))
        ? ("non_portable_server_origin" as const)
        : null;

    let presence: ItemPresence;
    let warningOutcome: WarningOutcome = "none";
    let warningReason: ServerWarningReason | null = null;

    if (prev !== null && curr === null) {
      presence = "removed";
      if (isNonPortableOrigin(prev.originKind)) {
        warningOutcome = "lost";
        warningReason = "item_removed";
        lostByRemoval += 1;
        lostWarnings.push(
          Object.freeze({
            kind: "server",
            code: "non_portable_server_origin",
            reason: "item_removed",
            server,
            previousOriginKind: prev.originKind,
            currentOriginKind: null,
            previousAffectedTools: previousTools,
            retainedTools,
            addedTools,
            removedTools,
            message: `Server "${server}" (${describeOriginKind(prev.originKind)}) was removed; its warning is no longer present because the server was removed (${formatToolsClause(retainedTools, addedTools, removedTools)}).`,
          }),
        );
      }
    } else if (prev === null && curr !== null) {
      presence = "added";
      if (isNonPortableOrigin(curr.originKind)) {
        warningOutcome = "introduced";
        warningReason = "item_added";
        introducedByAddition += 1;
        introducedWarnings.push(
          Object.freeze({
            kind: "server",
            code: "non_portable_server_origin",
            reason: "item_added",
            server,
            previousOriginKind: null,
            currentOriginKind: curr.originKind,
            affectedTools: currentTools,
            addedTools,
            removedTools,
            retainedTools,
            message: `Added server "${server}" with ${describeOriginKind(curr.originKind)} (${formatToolsClause(retainedTools, addedTools, removedTools)}).`,
          }),
        );
      }
    } else {
      presence = "retained";
      const prevNonPortable = isNonPortableOrigin(prev!.originKind);
      const currNonPortable = isNonPortableOrigin(curr!.originKind);

      if (prevNonPortable && currNonPortable) {
        if (prev!.originKind === curr!.originKind) {
          warningOutcome = "shared";
          sharedWarnings.push(
            Object.freeze({
              kind: "server",
              code: "non_portable_server_origin",
              server,
              originKind: curr!.originKind as "missing" | "conflicting",
              retainedTools,
              addedTools,
              removedTools,
              toolsPartiallyReplaced,
              message: `Server "${server}" still has ${describeOriginKind(curr!.originKind)} (${formatToolsClause(retainedTools, addedTools, removedTools)}).`,
            }),
          );
        } else {
          warningOutcome = "changed";
          warningReason = "origin_kind_changed";
          changedWarnings.push(
            Object.freeze({
              kind: "server",
              previousCode: "non_portable_server_origin",
              currentCode: "non_portable_server_origin",
              reason: "origin_kind_changed",
              server,
              previousOriginKind: prev!.originKind as "missing" | "conflicting",
              currentOriginKind: curr!.originKind as "missing" | "conflicting",
              retainedTools,
              addedTools,
              removedTools,
              toolsPartiallyReplaced,
              message: `Server "${server}" changed from ${describeOriginKind(prev!.originKind)} to ${describeOriginKind(curr!.originKind)} (${formatToolsClause(retainedTools, addedTools, removedTools)}).`,
            }),
          );
        }
      } else if (prevNonPortable && isPortableOrigin(curr!.originKind)) {
        warningOutcome = "lost";
        warningReason = "origin_became_portable";
        lostByResolution += 1;
        serversGainedPortableOrigin += 1;
        lostWarnings.push(
          Object.freeze({
            kind: "server",
            code: "non_portable_server_origin",
            reason: "origin_became_portable",
            server,
            previousOriginKind: prev!.originKind as "missing" | "conflicting",
            currentOriginKind: curr!.originKind,
            previousAffectedTools: previousTools,
            retainedTools,
            addedTools,
            removedTools,
            message: `Retained server "${server}" changed from ${describeOriginKind(prev!.originKind)} to a ${describeOriginKind(curr!.originKind)}; it was not removed (${formatToolsClause(retainedTools, addedTools, removedTools)}).`,
          }),
        );
      } else if (isPortableOrigin(prev!.originKind) && currNonPortable) {
        warningOutcome = "introduced";
        warningReason = "origin_became_non_portable";
        introducedByTransition += 1;
        introducedWarnings.push(
          Object.freeze({
            kind: "server",
            code: "non_portable_server_origin",
            reason: "origin_became_non_portable",
            server,
            previousOriginKind: prev!.originKind,
            currentOriginKind: curr!.originKind as "missing" | "conflicting",
            affectedTools: currentTools,
            addedTools,
            removedTools,
            retainedTools,
            message: `Retained server "${server}" changed from a ${describeOriginKind(prev!.originKind)} to ${describeOriginKind(curr!.originKind)} (${formatToolsClause(retainedTools, addedTools, removedTools)}).`,
          }),
        );
      }
    }

    servers.push(
      Object.freeze({
        server,
        presence,
        previousOriginKind,
        currentOriginKind,
        previousPortableOrigin,
        currentPortableOrigin,
        originChanged,
        previousTools,
        currentTools,
        retainedTools,
        addedTools,
        removedTools,
        toolsPartiallyReplaced,
        warningOutcome,
        warningReason,
        previousWarningCode,
        currentWarningCode,
      }),
    );
  }

  const unknownVisibility: UnknownVisibilitySummary = Object.freeze({
    previous: unknownPrev,
    current: unknownCurr,
    shared: unknownShared,
    added: unknownAdded,
    removed: unknownRemoved,
    becameUnknownFromPublic: unknownFromPublic,
    becameUnknownFromPrivate: unknownFromPrivate,
    resolvedToPublic: unknownToPublic,
    resolvedToPrivate: unknownToPrivate,
  });

  const counts: WarningComparisonCounts = Object.freeze({
    shared: sharedWarnings.length,
    changed: changedWarnings.length,
    introduced: introducedWarnings.length,
    introducedByAddition,
    introducedByTransition,
    lost: lostWarnings.length,
    lostByRemoval,
    lostByResolution,
    removedPrivateSkills,
    retainedSkillsNowPublic,
    serversGainedPortableOrigin,
    partiallyReplacedToolServers,
  });

  const hasDifferences =
    changedWarnings.length > 0 ||
    introducedWarnings.length > 0 ||
    lostWarnings.length > 0 ||
    skills.some(
      (s) => s.presence !== "retained" || s.nameChanged || s.commitChanged,
    ) ||
    servers.some(
      (s) =>
        s.presence !== "retained" ||
        s.originChanged ||
        s.addedTools.length > 0 ||
        s.removedTools.length > 0,
    );

  const summaryParts = [
    `${counts.shared} shared`,
    `${counts.changed} changed`,
    `${counts.introduced} introduced`,
    `${counts.lost} no longer warned`,
  ];
  const summary = `Compared saved revisions: ${summaryParts.join(", ")}. Read-only view: no addresses revealed, nothing exported, and no repositories contacted.`;

  return Object.freeze({
    status: "comparable",
    cancelledSide: null,
    readOnly: true,
    exported: false,
    contactedRepositories: false,
    addressesRevealed: false,
    previous: makeRevisionRef(previous),
    current: makeRevisionRef(current),
    reordered,
    hasDifferences,
    skills: Object.freeze(skills),
    servers: Object.freeze(servers),
    sharedWarnings: Object.freeze(sharedWarnings),
    changedWarnings: Object.freeze(changedWarnings),
    introducedWarnings: Object.freeze(introducedWarnings),
    lostWarnings: Object.freeze(lostWarnings),
    unknownVisibility,
    counts,
    summary,
  });
}

function renderListSection(
  heading: string,
  emptyText: string,
  items: readonly string[],
): ViewNode {
  return el(
    "section",
    {},
    el("h2", {}, heading),
    items.length === 0
      ? el("p", {}, emptyText)
      : el("ul", {}, ...items.map((text) => el("li", {}, sanitizeText(text)))),
  );
}

/**
 * Render a read-only picker view comparing portability warnings between two
 * saved revisions without revealing addresses, exporting files, or contacting
 * repositories.
 */
export function renderExportWarningVersionComparison(
  comparison: ExportWarningVersionComparison,
): PickerView {
  const title = "Compare export portability warnings";
  if (comparison.status === "unavailable") {
    return {
      title,
      body: [
        el("p", {}, sanitizeText(comparison.summary)),
        el(
          "p",
          {},
          `Earlier revision: ${comparison.previous.entryName} ${comparison.previous.entryVersion} (${comparison.previous.status}).`,
        ),
        el(
          "p",
          {},
          `Newer revision: ${comparison.current.entryName} ${comparison.current.entryVersion} (${comparison.current.status}).`,
        ),
      ],
      announcement: sanitizeText(comparison.summary),
    };
  }

  const lostRemoved = comparison.lostWarnings.filter(
    (w) => w.reason === "item_removed",
  );
  const lostResolved = comparison.lostWarnings.filter(
    (w) => w.reason !== "item_removed",
  );
  const introducedAdded = comparison.introducedWarnings.filter(
    (w) => w.reason === "item_added",
  );
  const introducedChanged = comparison.introducedWarnings.filter(
    (w) => w.reason !== "item_added",
  );

  const body: ViewNode[] = [
    el("p", {}, sanitizeText(comparison.summary)),
    el(
      "dl",
      {},
      el("dt", {}, "Earlier revision"),
      el(
        "dd",
        {},
        `${comparison.previous.entryName} ${comparison.previous.entryVersion} — ${comparison.previous.warningCount} warning(s)`,
      ),
      el("dt", {}, "Newer revision"),
      el(
        "dd",
        {},
        `${comparison.current.entryName} ${comparison.current.entryVersion} — ${comparison.current.warningCount} warning(s)`,
      ),
      el("dt", {}, "Unknown visibility"),
      el(
        "dd",
        {},
        `${comparison.unknownVisibility.previous} before, ${comparison.unknownVisibility.current} after (${comparison.unknownVisibility.shared} shared, ${comparison.unknownVisibility.added} added, ${comparison.unknownVisibility.removed} removed)`,
      ),
      el("dt", {}, "Read-only status"),
      el(
        "dd",
        {},
        "Read-only comparison. No addresses shown, nothing exported, and no repositories contacted.",
      ),
    ),
    renderListSection(
      "Shared warnings",
      "No warnings are shared across both revisions.",
      comparison.sharedWarnings.map((w) => w.message),
    ),
    renderListSection(
      "Changed warnings on retained items",
      "No retained items changed warning type.",
      comparison.changedWarnings.map((w) => w.message),
    ),
    renderListSection(
      "Warnings introduced by additions",
      "No warnings were introduced by newly added items.",
      introducedAdded.map((w) => w.message),
    ),
    renderListSection(
      "Warnings introduced on retained items",
      "No retained items gained a new warning.",
      introducedChanged.map((w) => w.message),
    ),
    renderListSection(
      "Warnings lost because items were removed",
      "No warnings were lost due to removed items.",
      lostRemoved.map((w) => w.message),
    ),
    renderListSection(
      "Warnings resolved on retained items",
      "No warnings were resolved on retained items.",
      lostResolved.map((w) => w.message),
    ),
  ];

  return {
    title,
    body,
    announcement: sanitizeText(comparison.summary),
  };
}

/**
 * Convenience helper returning both the structured comparison and its rendered
 * read-only picker view.
 */
export function buildExportWarningVersionComparisonView(
  previous: ExportPortabilityPreflightResult,
  current: ExportPortabilityPreflightResult,
): ExportWarningVersionComparisonView {
  const comparison = compareExportWarningVersions(previous, current);
  const view = renderExportWarningVersionComparison(comparison);
  return Object.freeze({
    readOnly: true,
    exported: false,
    contactedRepositories: false,
    addressesRevealed: false,
    comparison,
    view,
  });
}
