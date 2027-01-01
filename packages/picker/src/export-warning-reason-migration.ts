/** Read-only warning comparison for two reviews of one saved library copy. */

import type {
  ExportPortabilityPreflightResult,
  RepositoryVisibility,
  ReviewedServerEntry,
  ReviewedSkillEntry,
} from "./export-portability-preflight.ts";

export type ExportWarningReason =
  "private_repository" | "unknown_visibility" | "non_portable_origin";

export type SkillWarningMigration = {
  readonly name: string;
  readonly path: string;
  readonly occurrence: number;
  readonly previousCommit: string | null;
  readonly currentCommit: string | null;
  readonly previousVisibility: RepositoryVisibility | null;
  readonly currentVisibility: RepositoryVisibility | null;
  readonly previousReason: ExportWarningReason | null;
  readonly currentReason: ExportWarningReason | null;
};

export type ServerToolWarningMigration = {
  readonly server: string;
  readonly tool: string;
  readonly occurrence: number;
  readonly previousReason: ExportWarningReason | null;
  readonly currentReason: ExportWarningReason | null;
};

type WarningReasonIdentity = {
  readonly kind: "skill" | "server_tool";
  readonly name?: string;
  readonly path?: string;
  readonly server?: string;
  readonly tool?: string;
  readonly occurrence: number;
};

export type WarningReasonChange = WarningReasonIdentity & {
  readonly previousReason: ExportWarningReason;
  readonly currentReason: ExportWarningReason;
};

export type NewlyAffectedWarning = WarningReasonIdentity & {
  readonly previousReason: null;
  readonly currentReason: ExportWarningReason;
};

export type ClearedWarning = WarningReasonIdentity & {
  readonly previousReason: ExportWarningReason;
  readonly currentReason: null;
};

export type ExportWarningReasonMigration = {
  readonly status: "comparable" | "unavailable";
  readonly reason: "cancelled_review" | "different_library_copy" | null;
  readonly previousVersion: string;
  readonly currentVersion: string;
  readonly skills: readonly SkillWarningMigration[];
  readonly serverTools: readonly ServerToolWarningMigration[];
  readonly changedReasons: readonly WarningReasonChange[];
  readonly newlyAffected: readonly NewlyAffectedWarning[];
  readonly cleared: readonly ClearedWarning[];
  readonly previousWarningCount: number;
  readonly currentWarningCount: number;
  readonly exported: false;
  readonly contactedRepositories: false;
  readonly addressesRevealed: false;
};

type SkillRow = ReviewedSkillEntry & { readonly occurrence: number };
type ToolRow = {
  readonly server: string;
  readonly tool: string;
  readonly reason: ExportWarningReason | null;
  readonly occurrence: number;
};

function skillReason(
  visibility: RepositoryVisibility,
): ExportWarningReason | null {
  if (visibility === "private") return "private_repository";
  if (visibility === "unknown") return "unknown_visibility";
  return null;
}

function skillKey(skill: ReviewedSkillEntry): string {
  return JSON.stringify([skill.repo, skill.path]);
}

function serverKey(server: string, tool: string): string {
  return JSON.stringify([server, tool]);
}

function numberedSkills(
  skills: readonly ReviewedSkillEntry[],
): readonly SkillRow[] {
  const counts = new Map<string, number>();
  return [...skills]
    .sort(
      (left, right) =>
        skillKey(left).localeCompare(skillKey(right)) ||
        left.name.localeCompare(right.name) ||
        left.commit.localeCompare(right.commit),
    )
    .map((skill) => {
      const key = skillKey(skill);
      const occurrence = counts.get(key) ?? 0;
      counts.set(key, occurrence + 1);
      return { ...skill, occurrence };
    });
}

function serverToolRows(
  servers: readonly ReviewedServerEntry[],
): readonly ToolRow[] {
  const counts = new Map<string, number>();
  const rows: ToolRow[] = [];
  for (const server of servers) {
    const reason = server.portableOrigin ? null : "non_portable_origin";
    for (const tool of server.affectedTools) {
      const key = serverKey(server.server, tool);
      const occurrence = counts.get(key) ?? 0;
      counts.set(key, occurrence + 1);
      rows.push({ server: server.server, tool, reason, occurrence });
    }
  }
  return rows.sort(
    (left, right) =>
      left.server.localeCompare(right.server) ||
      left.tool.localeCompare(right.tool),
  );
}

function warningChange(
  kind: WarningReasonChange["kind"],
  identity: Omit<WarningReasonIdentity, "kind">,
  previousReason: ExportWarningReason | null,
  currentReason: ExportWarningReason | null,
): WarningReasonChange | NewlyAffectedWarning | ClearedWarning | null {
  if (previousReason === currentReason) return null;
  if (previousReason !== null && currentReason !== null) {
    return { kind, ...identity, previousReason, currentReason };
  }
  if (previousReason === null && currentReason !== null) {
    return { kind, ...identity, previousReason, currentReason };
  }
  if (previousReason !== null && currentReason === null) {
    return { kind, ...identity, previousReason, currentReason };
  }
  return null;
}

function pairByKey<T>(
  before: readonly T[],
  after: readonly T[],
  key: (row: T) => string,
): readonly (readonly [T | null, T | null])[] {
  const buckets = new Map<string, T[]>();
  for (const row of before) {
    const id = key(row);
    const bucket = buckets.get(id) ?? [];
    bucket.push(row);
    buckets.set(id, bucket);
  }
  const pairs: (readonly [T | null, T | null])[] = [];
  const used = new Map<string, number>();
  for (const row of after) {
    const id = key(row);
    const index = used.get(id) ?? 0;
    used.set(id, index + 1);
    pairs.push([buckets.get(id)?.[index] ?? null, row]);
  }
  for (const [id, bucket] of buckets) {
    const start = used.get(id) ?? 0;
    for (const row of bucket.slice(start)) pairs.push([row, null]);
  }
  return pairs;
}

function unavailable(
  previous: ExportPortabilityPreflightResult,
  current: ExportPortabilityPreflightResult,
  reason: NonNullable<ExportWarningReasonMigration["reason"]>,
): ExportWarningReasonMigration {
  return Object.freeze({
    status: "unavailable",
    reason,
    previousVersion: previous.entryVersion,
    currentVersion: current.entryVersion,
    skills: Object.freeze([]),
    serverTools: Object.freeze([]),
    changedReasons: Object.freeze([]),
    newlyAffected: Object.freeze([]),
    cleared: Object.freeze([]),
    previousWarningCount: previous.warnings.length,
    currentWarningCount: current.warnings.length,
    exported: false,
    contactedRepositories: false,
    addressesRevealed: false,
  });
}

/** Compare warning causes without serializing content or checking external sources. */
export function compareExportWarningReasonMigration(
  previous: ExportPortabilityPreflightResult,
  current: ExportPortabilityPreflightResult,
): ExportWarningReasonMigration {
  if (previous.status === "cancelled" || current.status === "cancelled") {
    return unavailable(previous, current, "cancelled_review");
  }
  if (
    previous.entryId !== current.entryId ||
    previous.entryOrigin !== current.entryOrigin
  ) {
    return unavailable(previous, current, "different_library_copy");
  }

  const previousSkills = numberedSkills(previous.skills);
  const currentSkills = numberedSkills(current.skills);
  const skillPairs = pairByKey(previousSkills, currentSkills, skillKey);
  const skills: SkillWarningMigration[] = [];
  const serverTools: ServerToolWarningMigration[] = [];
  const changedReasons: WarningReasonChange[] = [];
  const newlyAffected: NewlyAffectedWarning[] = [];
  const cleared: ClearedWarning[] = [];

  for (const [before, after] of skillPairs) {
    const row = after ?? before!;
    const previousReason = before ? skillReason(before.visibility) : null;
    const currentReason = after ? skillReason(after.visibility) : null;
    const identity = {
      name: row.name,
      path: row.path,
      occurrence: row.occurrence,
    };
    const migration: SkillWarningMigration = Object.freeze({
      ...identity,
      previousCommit: before?.commit ?? null,
      currentCommit: after?.commit ?? null,
      previousVisibility: before?.visibility ?? null,
      currentVisibility: after?.visibility ?? null,
      previousReason,
      currentReason,
    });
    skills.push(migration);
    const change = warningChange(
      "skill",
      identity,
      previousReason,
      currentReason,
    );
    if (change) {
      if (change.previousReason === null)
        newlyAffected.push(change as NewlyAffectedWarning);
      else if (change.currentReason === null)
        cleared.push(change as ClearedWarning);
      else changedReasons.push(change);
    }
  }

  const toolPairs = pairByKey(
    serverToolRows(previous.servers),
    serverToolRows(current.servers),
    (row) => serverKey(row.server, row.tool),
  );
  for (const [before, after] of toolPairs) {
    const row = after ?? before!;
    const previousReason = before?.reason ?? null;
    const currentReason = after?.reason ?? null;
    const identity = {
      server: row.server,
      tool: row.tool,
      occurrence: row.occurrence,
    };
    serverTools.push(
      Object.freeze({ ...identity, previousReason, currentReason }),
    );
    const change = warningChange(
      "server_tool",
      identity,
      previousReason,
      currentReason,
    );
    if (change) {
      if (change.previousReason === null)
        newlyAffected.push(change as NewlyAffectedWarning);
      else if (change.currentReason === null)
        cleared.push(change as ClearedWarning);
      else changedReasons.push(change);
    }
  }

  return Object.freeze({
    status: "comparable",
    reason: null,
    previousVersion: previous.entryVersion,
    currentVersion: current.entryVersion,
    skills: Object.freeze(skills),
    serverTools: Object.freeze(serverTools),
    changedReasons: Object.freeze(changedReasons),
    newlyAffected: Object.freeze(newlyAffected),
    cleared: Object.freeze(cleared),
    previousWarningCount: previous.warnings.length,
    currentWarningCount: current.warnings.length,
    exported: false,
    contactedRepositories: false,
    addressesRevealed: false,
  });
}
