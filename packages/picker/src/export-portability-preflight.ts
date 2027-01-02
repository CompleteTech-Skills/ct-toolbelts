/**
 * Read-only portability review step run before exporting a selected library entry.
 *
 * Uses only parsed belt data and caller-supplied repository visibility facts.
 * Never handles credentials, downloads, writes, field filtering, or serialization.
 */

import { createHash } from "node:crypto";
import type { BeltOrigin } from "../../core/src/belt-library.ts";
import type {
  Belt,
  SkillItem,
  ToolServerItem,
} from "../../core/src/belt-reader.ts";

export type RepositoryVisibility = "public" | "private" | "unknown";

export type RepositoryVisibilityFacts =
  | Readonly<Record<string, RepositoryVisibility>>
  | ReadonlyMap<string, RepositoryVisibility>;

export type SelectedLibraryEntry = {
  readonly id: string;
  readonly origin: BeltOrigin;
  readonly name: string;
  readonly version: string;
  readonly storedAt: string;
  readonly belt: Belt;
};

export type ExportPortabilityPreflightRequest = {
  readonly entry: SelectedLibraryEntry;
  readonly repositoryVisibility?: RepositoryVisibilityFacts;
  readonly signal?: AbortSignal;
};

export type ReviewedSkillEntry = {
  readonly name: string;
  readonly repo: string;
  readonly path: string;
  readonly commit: string;
  readonly visibility: RepositoryVisibility;
};

export type ServerOriginKind = "package" | "url" | "missing" | "conflicting";

export type ReviewedServerEntry = {
  readonly server: string;
  readonly originKind: ServerOriginKind;
  readonly portableOrigin: boolean;
  readonly affectedTools: readonly string[];
};

export type PrivateRepositorySkillWarning = {
  readonly code: "private_repository_skill";
  readonly severity: "warning";
  readonly skillName: string;
  readonly repo: string;
  readonly path: string;
  readonly commit: string;
  readonly visibility: "private";
  readonly message: string;
};

export type UnknownVisibilitySkillWarning = {
  readonly code: "unknown_repository_visibility";
  readonly severity: "warning";
  readonly skillName: string;
  readonly repo: string;
  readonly path: string;
  readonly commit: string;
  readonly visibility: "unknown";
  readonly message: string;
};

export type NonPortableServerOriginWarning = {
  readonly code: "non_portable_server_origin";
  readonly severity: "warning";
  readonly server: string;
  readonly originKind: "missing" | "conflicting";
  readonly affectedTools: readonly string[];
  readonly toolCount: number;
  readonly message: string;
};

export type ExportPortabilityWarning =
  | PrivateRepositorySkillWarning
  | UnknownVisibilitySkillWarning
  | NonPortableServerOriginWarning;

export type ExportPortabilityReview = {
  readonly status: "clear" | "warnings";
  readonly exported: false;
  readonly entryId: string;
  readonly entryOrigin: BeltOrigin;
  readonly entryName: string;
  readonly entryVersion: string;
  readonly entryRevision: string;
  readonly entryLicense: string | null;
  readonly skills: readonly ReviewedSkillEntry[];
  readonly servers: readonly ReviewedServerEntry[];
  readonly privateSkills: readonly ReviewedSkillEntry[];
  readonly unknownVisibilitySkills: readonly ReviewedSkillEntry[];
  readonly nonPortableServers: readonly ReviewedServerEntry[];
  readonly warnings: readonly ExportPortabilityWarning[];
  readonly hasWarnings: boolean;
  readonly summary: string;
};

export type ExportPortabilityCancelledReview = {
  readonly status: "cancelled";
  readonly exported: false;
  readonly entryId: string;
  readonly entryOrigin: BeltOrigin;
  readonly entryName: string;
  readonly entryVersion: string;
  readonly entryRevision: string;
  readonly entryLicense: string | null;
  readonly skills: readonly [];
  readonly servers: readonly [];
  readonly privateSkills: readonly [];
  readonly unknownVisibilitySkills: readonly [];
  readonly nonPortableServers: readonly [];
  readonly warnings: readonly [];
  readonly hasWarnings: false;
  readonly summary: string;
};

export type ExportPortabilityPreflightResult =
  ExportPortabilityReview | ExportPortabilityCancelledReview;

export type ExportPreflightRevisionCheck =
  | {
      readonly ok: true;
      readonly reason: "matched";
      readonly revision: string;
      readonly exported: false;
      readonly hasWarnings: boolean;
      readonly message: string;
    }
  | {
      readonly ok: false;
      readonly reason: "cancelled" | "entry_replaced";
      readonly expectedRevision: string;
      readonly currentRevision: string;
      readonly exported: false;
      readonly message: string;
    };

function hasNonBlankText(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function classifyServerOrigin(item: ToolServerItem): ServerOriginKind {
  const hasPackage = hasNonBlankText(item.package);
  const hasUrl = hasNonBlankText(item.url);
  if (hasPackage && hasUrl) return "conflicting";
  if (hasPackage) return "package";
  if (hasUrl) return "url";
  return "missing";
}

function isReadonlyMap(
  facts: RepositoryVisibilityFacts,
): facts is ReadonlyMap<string, RepositoryVisibility> {
  if (facts instanceof Map) return true;
  const candidate = facts as Partial<ReadonlyMap<string, RepositoryVisibility>>;
  return (
    typeof candidate.has === "function" &&
    typeof candidate.get === "function" &&
    typeof candidate.entries === "function"
  );
}

function lookupVisibility(
  repo: string,
  facts: RepositoryVisibilityFacts | undefined,
): RepositoryVisibility {
  if (!facts) return "unknown";
  const target = repo.trim().toLowerCase();
  let raw: unknown;
  if (isReadonlyMap(facts)) {
    if (facts.has(repo)) {
      raw = facts.get(repo);
    } else if (facts.has(target)) {
      raw = facts.get(target);
    } else {
      for (const [key, value] of facts.entries()) {
        if (typeof key === "string" && key.trim().toLowerCase() === target) {
          raw = value;
          break;
        }
      }
    }
  } else {
    const record = facts as Readonly<Record<string, unknown>>;
    if (Object.hasOwn(record, repo)) {
      raw = record[repo];
    } else if (Object.hasOwn(record, target)) {
      raw = record[target];
    } else {
      for (const key of Object.keys(record)) {
        if (key.trim().toLowerCase() === target) {
          raw = record[key];
          break;
        }
      }
    }
  }
  return raw === "public" || raw === "private" ? raw : "unknown";
}

function canonicalItemPayload(item: SkillItem | ToolServerItem): unknown {
  if (item.kind === "skill") {
    return {
      kind: "skill",
      name: item.name,
      repo: item.repo,
      path: item.path,
      commit: item.commit,
    };
  }
  return {
    kind: "tool",
    server: item.server,
    package: hasNonBlankText(item.package) ? item.package : null,
    url: hasNonBlankText(item.url) ? item.url : null,
    tools: item.tools.map((tool) => ({
      name: tool.name,
      fingerprint: tool.fingerprint,
    })),
  };
}

/**
 * Compute a deterministic revision digest bound to the exact library entry
 * identity and allowed parsed belt fields. Extra or unknown fields are ignored.
 */
export function computeExportEntryRevision(
  entry: SelectedLibraryEntry,
): string {
  const payload = {
    id: entry.id,
    origin: entry.origin,
    name: entry.name,
    version: entry.version,
    storedAt: entry.storedAt,
    belt: {
      format_version: entry.belt.format_version,
      name: entry.belt.name,
      version: entry.belt.version,
      license: hasNonBlankText(entry.belt.license) ? entry.belt.license : null,
      items: entry.belt.items.map(canonicalItemPayload),
    },
  };
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

function declaredLicense(license: string | undefined): string | null {
  return hasNonBlankText(license) ? license : null;
}

function makeCancelledReview(
  entry: Pick<SelectedLibraryEntry, "id" | "origin" | "name" | "version">,
  entryRevision: string,
  entryLicense: string | null,
): ExportPortabilityCancelledReview {
  return Object.freeze({
    status: "cancelled",
    exported: false,
    entryId: entry.id,
    entryOrigin: entry.origin,
    entryName: entry.name,
    entryVersion: entry.version,
    entryRevision,
    entryLicense,
    skills: Object.freeze([] as const),
    servers: Object.freeze([] as const),
    privateSkills: Object.freeze([] as const),
    unknownVisibilitySkills: Object.freeze([] as const),
    nonPortableServers: Object.freeze([] as const),
    warnings: Object.freeze([] as const),
    hasWarnings: false,
    summary:
      "Export portability review was cancelled before export. Nothing was exported.",
  });
}

function buildSummary(warnings: readonly ExportPortabilityWarning[]): string {
  if (warnings.length === 0) {
    return "No portability warnings were found in this review. The belt has not been exported yet.";
  }
  const noun = warnings.length === 1 ? "warning" : "warnings";
  return `Export review found ${warnings.length} portability ${noun}. The belt has not been exported yet; review each warning before exporting.`;
}

/**
 * Review a selected library entry's portability before export.
 *
 * Returns only a frozen review result with warnings and revision binding, never
 * serialized belt content or raw server URLs.
 */
export function reviewExportPortability(
  request: ExportPortabilityPreflightRequest,
): ExportPortabilityPreflightResult {
  const { entry, repositoryVisibility, signal } = request;
  const entryRevision = computeExportEntryRevision(entry);
  const entryLicense = declaredLicense(entry.belt.license);

  if (signal?.aborted) {
    return makeCancelledReview(entry, entryRevision, entryLicense);
  }

  const skills: ReviewedSkillEntry[] = [];
  const servers: ReviewedServerEntry[] = [];
  const privateSkills: ReviewedSkillEntry[] = [];
  const unknownVisibilitySkills: ReviewedSkillEntry[] = [];
  const nonPortableServers: ReviewedServerEntry[] = [];
  const warnings: ExportPortabilityWarning[] = [];

  const visibilityByRepo = new Map<string, RepositoryVisibility>();

  for (const item of entry.belt.items) {
    if (item.kind === "skill") {
      let visibility = visibilityByRepo.get(item.repo);
      if (visibility === undefined) {
        visibility = lookupVisibility(item.repo, repositoryVisibility);
        visibilityByRepo.set(item.repo, visibility);
      }
      const reviewed: ReviewedSkillEntry = Object.freeze({
        name: item.name,
        repo: item.repo,
        path: item.path,
        commit: item.commit,
        visibility,
      });
      skills.push(reviewed);

      if (visibility === "private") {
        privateSkills.push(reviewed);
        warnings.push(
          Object.freeze({
            code: "private_repository_skill",
            severity: "warning",
            skillName: item.name,
            repo: item.repo,
            path: item.path,
            commit: item.commit,
            visibility: "private",
            message: `Skill "${item.name}" at folder "${item.path}" references private repository "${item.repo}".`,
          }),
        );
      } else if (visibility === "unknown") {
        unknownVisibilitySkills.push(reviewed);
        warnings.push(
          Object.freeze({
            code: "unknown_repository_visibility",
            severity: "warning",
            skillName: item.name,
            repo: item.repo,
            path: item.path,
            commit: item.commit,
            visibility: "unknown",
            message: `Skill "${item.name}" at folder "${item.path}" references repository "${item.repo}" with unknown visibility.`,
          }),
        );
      }
      continue;
    }

    const originKind = classifyServerOrigin(item);
    const portableOrigin = originKind === "package" || originKind === "url";
    const affectedTools = Object.freeze(item.tools.map((tool) => tool.name));
    const reviewedServer: ReviewedServerEntry = Object.freeze({
      server: item.server,
      originKind,
      portableOrigin,
      affectedTools,
    });
    servers.push(reviewedServer);

    if (!portableOrigin) {
      nonPortableServers.push(reviewedServer);
      const toolList =
        affectedTools.length > 0 ? affectedTools.join(", ") : "(none)";
      const reason =
        originKind === "conflicting"
          ? "has both a package and a URL origin instead of one portable origin"
          : "has no portable package or URL origin";
      warnings.push(
        Object.freeze({
          code: "non_portable_server_origin",
          severity: "warning",
          server: item.server,
          originKind,
          affectedTools,
          toolCount: affectedTools.length,
          message: `Server "${item.server}" ${reason}. Affected tools: ${toolList}.`,
        }),
      );
    }
  }

  const hasWarnings = warnings.length > 0;
  return Object.freeze({
    status: hasWarnings ? "warnings" : "clear",
    exported: false,
    entryId: entry.id,
    entryOrigin: entry.origin,
    entryName: entry.name,
    entryVersion: entry.version,
    entryRevision,
    entryLicense,
    skills: Object.freeze(skills),
    servers: Object.freeze(servers),
    privateSkills: Object.freeze(privateSkills),
    unknownVisibilitySkills: Object.freeze(unknownVisibilitySkills),
    nonPortableServers: Object.freeze(nonPortableServers),
    warnings: Object.freeze(warnings),
    hasWarnings,
    summary: buildSummary(warnings),
  });
}

/**
 * Mark an export portability review as cancelled without mutating it.
 */
export function cancelExportPortabilityReview(
  review: ExportPortabilityPreflightResult,
): ExportPortabilityCancelledReview {
  return makeCancelledReview(
    {
      id: review.entryId,
      origin: review.entryOrigin,
      name: review.entryName,
      version: review.entryVersion,
    },
    review.entryRevision,
    review.entryLicense,
  );
}

/**
 * Verify that a prior review is neither cancelled nor stale for the currently
 * selected library entry. Does not export or mutate either argument.
 */
export function verifyExportPreflightRevision(
  review: ExportPortabilityPreflightResult,
  currentEntry: SelectedLibraryEntry,
): ExportPreflightRevisionCheck {
  const currentRevision = computeExportEntryRevision(currentEntry);

  if (review.status === "cancelled") {
    return Object.freeze({
      ok: false,
      reason: "cancelled",
      expectedRevision: review.entryRevision,
      currentRevision,
      exported: false,
      message:
        "This export review was cancelled. Start a new review before exporting.",
    });
  }

  if (
    review.entryId !== currentEntry.id ||
    review.entryOrigin !== currentEntry.origin ||
    review.entryRevision !== currentRevision
  ) {
    return Object.freeze({
      ok: false,
      reason: "entry_replaced",
      expectedRevision: review.entryRevision,
      currentRevision,
      exported: false,
      message:
        "The selected library entry changed after this review. Re-review before exporting.",
    });
  }

  return Object.freeze({
    ok: true,
    reason: "matched",
    revision: currentRevision,
    exported: false,
    hasWarnings: review.hasWarnings,
    message: review.hasWarnings
      ? "Review matches the selected entry revision, with portability warnings to acknowledge before export."
      : "Review matches the selected entry revision with no portability warnings. Export has not occurred yet.",
  });
}
