import {
  checkIndexEntry,
  type FieldOrigin,
  type IndexEntry,
} from "./index-entry.ts";
import { diffIndexEntryProvenance } from "./index-entry-provenance-diff.ts";
import { searchIndex, type IndexQuery } from "./index-search.ts";
import {
  openLocalIndex,
  type IndexFile,
  type ScopeReplacement,
} from "./local-index.ts";

export const INDEX_REBUILD_SCOPE_OMISSION_ENTRY_COUNT = 10_000;

export type NamedIndexQuery = {
  label: string;
  query: IndexQuery;
};

export const DEFAULT_SCOPE_OMISSION_QUERIES: readonly NamedIndexQuery[] = [
  { label: "all-fixture-text", query: { text: "omissioncost", limit: 32 } },
  {
    label: "measure-task",
    query: { text: "measure index", filters: { task: "measure" }, limit: 32 },
  },
  {
    label: "testing-skills",
    query: {
      filters: { kind: "skill", category: "testing-and-quality" },
      limit: 32,
    },
  },
];

export type IdentityDifferenceKind = "version" | "provenance" | "private";

export type ProvenanceFieldName =
  "tasks" | "category" | "useCases" | "kind" | "provider" | "sources";

export type ProvenanceOriginChange = {
  from: FieldOrigin;
  to: FieldOrigin;
};

export type OmittedScopeIdentityChange = {
  id: string;
  changes: IdentityDifferenceKind[];
  versionChanged: boolean;
  provenanceChanged: boolean;
  privateChanged: boolean;
  version?: { before?: string; after?: string };
  private?: { before: boolean; after: boolean };
  provenanceOrigins?: Partial<
    Record<ProvenanceFieldName, ProvenanceOriginChange>
  >;
  lostSources?: string[];
  shareableBefore: boolean;
  shareableAfter: boolean;
};

export type LocalSearchTiming = {
  label: string;
  elapsedMs: number;
  totalHits: number;
  shareableHits: number;
};

export type IndexRebuildSnapshotSummary = {
  distinctEntries: number;
  shareableEntries: number;
  serializedBytes: number;
  savedRecords: number;
  memoryOnlyEntries: number;
  searchTiming: LocalSearchTiming[];
};

export type ScopeOmissionCounts = {
  missing: number;
  surviving: number;
  unchanged: number;
  changed: number;
  changedVersion: number;
  changedProvenance: number;
  changedPrivate: number;
  shareableMissing: number;
  newlyShareable: number;
  noLongerShareable: number;
};

export type ScopeOmissionReport = {
  omittedScope: string;
  distinctEntries: number;
  shareableEntries: number;
  serializedBytes: number;
  savedRecords: number;
  memoryOnlyEntries: number;
  searchTiming: LocalSearchTiming[];
  missingIds: string[];
  shareableMissingIds: string[];
  newlyShareableIds: string[];
  noLongerShareableIds: string[];
  changedVersionIds: string[];
  changedProvenanceIds: string[];
  changedPrivateIds: string[];
  changedIds: string[];
  changedEntries: OmittedScopeIdentityChange[];
  unchangedCount: number;
  counts: ScopeOmissionCounts;
};

export type FullRebuildVerification = {
  restoredAllIdsMatch: boolean;
  restoredShareableIdsMatch: boolean;
  restoredEntriesMatch: boolean;
  restoredShareableMatch: boolean;
  restoredSerializedBytes: number;
  restoredSavedRecords: number;
  missingAfterRestoreIds: string[];
  extraAfterRestoreIds: string[];
  changedAfterRestoreIds: string[];
};

export type ScopeOmissionCostReport = {
  scopes: string[];
  reference: IndexRebuildSnapshotSummary;
  omissions: ScopeOmissionReport[];
  restored: FullRebuildVerification;
};

export type MeasureScopeOmissionOptions = {
  queries?: readonly NamedIndexQuery[];
  clock?: () => number;
};

export type FixtureOptions = {
  entryCount?: number;
};

type DisposableIndexSnapshot = {
  allEntries: IndexEntry[];
  shareableEntries: IndexEntry[];
  serializedBytes: number;
  savedRecords: number;
  summary: IndexRebuildSnapshotSummary;
};

const PROVENANCE_FIELDS: readonly ProvenanceFieldName[] = [
  "tasks",
  "category",
  "useCases",
  "kind",
  "provider",
  "sources",
];

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function createMemoryIndexFile(): {
  file: IndexFile;
  stats: () => { serializedBytes: number; savedRecords: number };
} {
  let content: string | undefined;
  let serializedBytes = 0;
  let savedRecords = 0;
  return {
    file: {
      async read() {
        return content;
      },
      async replace(text) {
        content = text;
        serializedBytes = Buffer.byteLength(text, "utf8");
        const parsed = JSON.parse(text) as { records?: unknown };
        savedRecords = Array.isArray(parsed.records)
          ? parsed.records.length
          : 0;
      },
    },
    stats: () => ({ serializedBytes, savedRecords }),
  };
}

function validateBatches(
  batches: readonly ScopeReplacement[],
): ScopeReplacement[] {
  if (!Array.isArray(batches) || batches.length === 0) {
    throw new TypeError("batches must be a non-empty array");
  }
  const seen = new Set<string>();
  const validated: ScopeReplacement[] = [];
  for (const batch of batches) {
    if (batch === null || typeof batch !== "object" || Array.isArray(batch)) {
      throw new TypeError("each scope batch must be an object");
    }
    if (typeof batch.scope !== "string" || batch.scope.trim().length === 0) {
      throw new TypeError("scope must be a non-empty string");
    }
    if (seen.has(batch.scope)) {
      throw new TypeError(`duplicate scope in batches: ${batch.scope}`);
    }
    seen.add(batch.scope);
    if (!Array.isArray(batch.entries)) {
      throw new TypeError("batch entries must be an array");
    }
    validated.push({
      scope: batch.scope,
      entries: (batch.entries as readonly unknown[]).map((entry) =>
        checkIndexEntry(entry),
      ),
    });
  }
  return validated;
}

function extractRemovedStrings(change: unknown): string[] {
  if (
    change === null ||
    typeof change !== "object" ||
    !("removed" in change) ||
    !Array.isArray(change.removed)
  ) {
    return [];
  }
  const removed: string[] = [];
  for (const item of change.removed) {
    if (typeof item === "string") removed.push(item);
  }
  return removed.sort(compareText);
}

function measureQueries(
  allEntries: readonly IndexEntry[],
  shareableEntries: readonly IndexEntry[],
  queries: readonly NamedIndexQuery[],
  clock: () => number,
): LocalSearchTiming[] {
  return queries.map(({ label, query }) => {
    const start = clock();
    const allResult = searchIndex(allEntries, query);
    const shareableResult = searchIndex(shareableEntries, query);
    const elapsedMs = clock() - start;
    return {
      label,
      elapsedMs,
      totalHits: allResult.total,
      shareableHits: shareableResult.total,
    };
  });
}

async function rebuildDisposableIndex(
  batches: readonly ScopeReplacement[],
  queries: readonly NamedIndexQuery[],
  clock: () => number,
): Promise<DisposableIndexSnapshot> {
  const backing = createMemoryIndexFile();
  const index = await openLocalIndex(backing.file);
  if (batches.length > 0) {
    await index.replaceScopes(batches);
  }
  const allEntries = index.all();
  const shareableEntries = index.shareable();
  const { serializedBytes, savedRecords } = backing.stats();
  const memoryOnlyEntries = allEntries.filter(
    (entry) => !entry.mayBeSaved,
  ).length;
  const searchTiming = measureQueries(
    allEntries,
    shareableEntries,
    queries,
    clock,
  );
  return {
    allEntries,
    shareableEntries,
    serializedBytes,
    savedRecords,
    summary: {
      distinctEntries: allEntries.length,
      shareableEntries: shareableEntries.length,
      serializedBytes,
      savedRecords,
      memoryOnlyEntries,
      searchTiming,
    },
  };
}

function canonicalEntry(entry: IndexEntry): string {
  return JSON.stringify(entry);
}

function compareOmission(
  omittedScope: string,
  reference: DisposableIndexSnapshot,
  rebuilt: DisposableIndexSnapshot,
): ScopeOmissionReport {
  const refShareableIds = new Set(reference.shareableEntries.map((e) => e.id));
  const rebuiltById = new Map(rebuilt.allEntries.map((e) => [e.id, e]));
  const rebuiltShareableIds = new Set(
    rebuilt.shareableEntries.map((e) => e.id),
  );

  const missingIds: string[] = [];
  const shareableMissingIds: string[] = [];
  const newlyShareableIds: string[] = [];
  const noLongerShareableIds: string[] = [];
  const changedVersionIds: string[] = [];
  const changedProvenanceIds: string[] = [];
  const changedPrivateIds: string[] = [];
  const changedIds: string[] = [];
  const changedEntries: OmittedScopeIdentityChange[] = [];
  let unchangedCount = 0;

  for (const before of reference.allEntries) {
    const after = rebuiltById.get(before.id);
    const shareableBefore = refShareableIds.has(before.id);
    if (after === undefined) {
      missingIds.push(before.id);
      if (shareableBefore) shareableMissingIds.push(before.id);
      continue;
    }

    const shareableAfter = rebuiltShareableIds.has(before.id);
    if (!shareableBefore && shareableAfter) newlyShareableIds.push(before.id);
    if (shareableBefore && !shareableAfter) {
      noLongerShareableIds.push(before.id);
    }

    const versionChanged = before.version !== after.version;
    const privateChanged = before.private !== after.private;
    const diff = diffIndexEntryProvenance(before, after);
    const provenanceOrigins: Partial<
      Record<ProvenanceFieldName, ProvenanceOriginChange>
    > = {};
    let hasProvenanceOriginChange = false;
    let hasProvenanceValueChange = false;
    for (const field of PROVENANCE_FIELDS) {
      const originChange = diff.origins[field];
      if (originChange !== undefined) {
        provenanceOrigins[field] = {
          from: originChange.from,
          to: originChange.to,
        };
        hasProvenanceOriginChange = true;
      }
      if (diff.values[field] !== undefined) {
        hasProvenanceValueChange = true;
      }
    }
    const lostSources = extractRemovedStrings(diff.values.sources);
    const provenanceChanged =
      hasProvenanceOriginChange || hasProvenanceValueChange;

    const changes: IdentityDifferenceKind[] = [];
    if (versionChanged) {
      changes.push("version");
      changedVersionIds.push(before.id);
    }
    if (provenanceChanged) {
      changes.push("provenance");
      changedProvenanceIds.push(before.id);
    }
    if (privateChanged) {
      changes.push("private");
      changedPrivateIds.push(before.id);
    }

    if (changes.length === 0) {
      unchangedCount += 1;
      continue;
    }

    changedIds.push(before.id);
    const changeRecord: OmittedScopeIdentityChange = {
      id: before.id,
      changes,
      versionChanged,
      provenanceChanged,
      privateChanged,
      shareableBefore,
      shareableAfter,
    };
    if (versionChanged) {
      changeRecord.version = {
        ...(before.version !== undefined ? { before: before.version } : {}),
        ...(after.version !== undefined ? { after: after.version } : {}),
      };
    }
    if (privateChanged) {
      changeRecord.private = { before: before.private, after: after.private };
    }
    if (hasProvenanceOriginChange) {
      changeRecord.provenanceOrigins = provenanceOrigins;
    }
    if (lostSources.length > 0) {
      changeRecord.lostSources = lostSources;
    }
    changedEntries.push(changeRecord);
  }

  return {
    omittedScope,
    distinctEntries: rebuilt.summary.distinctEntries,
    shareableEntries: rebuilt.summary.shareableEntries,
    serializedBytes: rebuilt.summary.serializedBytes,
    savedRecords: rebuilt.summary.savedRecords,
    memoryOnlyEntries: rebuilt.summary.memoryOnlyEntries,
    searchTiming: rebuilt.summary.searchTiming,
    missingIds,
    shareableMissingIds,
    newlyShareableIds,
    noLongerShareableIds,
    changedVersionIds,
    changedProvenanceIds,
    changedPrivateIds,
    changedIds,
    changedEntries,
    unchangedCount,
    counts: {
      missing: missingIds.length,
      surviving: rebuilt.allEntries.length,
      unchanged: unchangedCount,
      changed: changedIds.length,
      changedVersion: changedVersionIds.length,
      changedProvenance: changedProvenanceIds.length,
      changedPrivate: changedPrivateIds.length,
      shareableMissing: shareableMissingIds.length,
      newlyShareable: newlyShareableIds.length,
      noLongerShareable: noLongerShareableIds.length,
    },
  };
}

function verifyRestoration(
  reference: DisposableIndexSnapshot,
  restored: DisposableIndexSnapshot,
): FullRebuildVerification {
  const refById = new Map(reference.allEntries.map((e) => [e.id, e]));
  const restoredById = new Map(restored.allEntries.map((e) => [e.id, e]));
  const missingAfterRestoreIds: string[] = [];
  const extraAfterRestoreIds: string[] = [];
  const changedAfterRestoreIds: string[] = [];

  for (const [id, entry] of refById) {
    const candidate = restoredById.get(id);
    if (candidate === undefined) {
      missingAfterRestoreIds.push(id);
    } else if (canonicalEntry(entry) !== canonicalEntry(candidate)) {
      changedAfterRestoreIds.push(id);
    }
  }
  for (const id of restoredById.keys()) {
    if (!refById.has(id)) extraAfterRestoreIds.push(id);
  }

  const refShareableIds = reference.shareableEntries.map((e) => e.id);
  const restoredShareableIds = restored.shareableEntries.map((e) => e.id);
  const restoredShareableIdsMatch =
    refShareableIds.length === restoredShareableIds.length &&
    refShareableIds.every((id, idx) => id === restoredShareableIds[idx]);
  const restoredShareableMatch =
    restoredShareableIdsMatch &&
    reference.shareableEntries.every(
      (entry, idx) =>
        canonicalEntry(entry) ===
        canonicalEntry(restored.shareableEntries[idx]!),
    );

  return {
    restoredAllIdsMatch:
      missingAfterRestoreIds.length === 0 && extraAfterRestoreIds.length === 0,
    restoredShareableIdsMatch,
    restoredEntriesMatch:
      missingAfterRestoreIds.length === 0 &&
      extraAfterRestoreIds.length === 0 &&
      changedAfterRestoreIds.length === 0,
    restoredShareableMatch,
    restoredSerializedBytes: restored.serializedBytes,
    restoredSavedRecords: restored.savedRecords,
    missingAfterRestoreIds,
    extraAfterRestoreIds,
    changedAfterRestoreIds,
  };
}

function makeFixtureEntry(
  number: number,
  options: {
    source: string;
    version?: string;
    origin?: FieldOrigin;
    isPrivate?: boolean;
    mayBeSaved?: boolean;
  },
): IndexEntry {
  const padded = String(number).padStart(5, "0");
  const origin = options.origin ?? "stated";
  return {
    id: `skill:omissioncost-${padded}`,
    name: `Omissioncost skill ${padded}`,
    description: `Synthetic fixture entry ${number} from ${options.source}`,
    version: options.version ?? "1.0.0",
    kind: { value: "skill", origin },
    category: { value: "testing-and-quality", origin },
    tasks: {
      value: [{ verb: "measure", object: "local index scope omission" }],
      origin: "worked-out",
    },
    useCases: { value: ["offline rebuild measurement"], origin },
    sources: { value: [options.source], origin },
    sourceTags: ["synthetic", options.source],
    private: options.isPrivate ?? false,
    mayBeSaved: options.mayBeSaved ?? true,
  };
}

/**
 * Build a deterministic fixture (10,000 entries by default) with overlapping
 * scopes, memory-only items, and a changed private copy.
 */
export function buildScopeOmissionFixture(
  options: FixtureOptions = {},
): ScopeReplacement[] {
  const entryCount =
    options.entryCount ?? INDEX_REBUILD_SCOPE_OMISSION_ENTRY_COUNT;
  if (!Number.isSafeInteger(entryCount) || entryCount < 10) {
    throw new RangeError("entryCount must be a safe integer of at least 10");
  }

  const skillsMp: IndexEntry[] = [];
  const skillsSh: IndexEntry[] = [];
  const privateOverlay: IndexEntry[] = [];
  const memoryCache: IndexEntry[] = [];

  for (let i = 0; i < entryCount; i++) {
    const bucket = i % 10;
    if (bucket === 0) {
      // Exclusive memory-only item.
      memoryCache.push(
        makeFixtureEntry(i, {
          source: "memory-cache",
          origin: "worked-out",
          mayBeSaved: false,
        }),
      );
    } else if (bucket === 1) {
      // Changed private copy overlapping a public saved entry.
      skillsMp.push(
        makeFixtureEntry(i, {
          source: "skillsmp",
          version: "1.0.0",
          origin: "worked-out",
          isPrivate: false,
        }),
      );
      privateOverlay.push(
        makeFixtureEntry(i, {
          source: "private-overlay",
          version: "2.0.0",
          origin: "stated",
          isPrivate: true,
        }),
      );
    } else if (bucket === 2 || bucket === 3) {
      // Overlapping public entries with version/provenance differences.
      skillsMp.push(
        makeFixtureEntry(i, {
          source: "skillsmp",
          version: "1.0.0",
          origin: "worked-out",
        }),
      );
      skillsSh.push(
        makeFixtureEntry(i, {
          source: "skills-sh",
          version: "1.1.0",
          origin: "stated",
        }),
      );
    } else if (bucket === 4) {
      // Exclusive to skills-sh.
      skillsSh.push(
        makeFixtureEntry(i, {
          source: "skills-sh",
          version: "1.0.0",
          origin: "stated",
        }),
      );
    } else if (bucket === 5) {
      // Exclusive to private-overlay.
      privateOverlay.push(
        makeFixtureEntry(i, {
          source: "private-overlay",
          version: "1.0.0",
          origin: "stated",
          isPrivate: true,
        }),
      );
    } else {
      // Exclusive to skillsmp.
      skillsMp.push(
        makeFixtureEntry(i, {
          source: "skillsmp",
          version: "1.0.0",
          origin: "stated",
        }),
      );
    }
  }

  return [
    { scope: "site:skillsmp", entries: skillsMp },
    { scope: "site:skills-sh", entries: skillsSh },
    { scope: "site:private-overlay", entries: privateOverlay },
    { scope: "memory:session-cache", entries: memoryCache },
  ];
}

/**
 * Compare a complete disposable local index against successive rebuilds that
 * omit one contributing scope at a time, then verify a full rebuild restores
 * the exact reference results. Entry descriptions are never included in output.
 */
export async function measureIndexRebuildScopeOmissionCost(
  batches: readonly ScopeReplacement[],
  options: MeasureScopeOmissionOptions = {},
): Promise<ScopeOmissionCostReport> {
  const validated = validateBatches(batches);
  const queries = options.queries ?? DEFAULT_SCOPE_OMISSION_QUERIES;
  const clock = options.clock ?? (() => performance.now());

  const reference = await rebuildDisposableIndex(validated, queries, clock);
  const omissions: ScopeOmissionReport[] = [];

  for (let i = 0; i < validated.length; i++) {
    const omittedScope = validated[i]!.scope;
    const remaining = validated.filter((_, index) => index !== i);
    const rebuilt = await rebuildDisposableIndex(remaining, queries, clock);
    omissions.push(compareOmission(omittedScope, reference, rebuilt));
  }

  const restoredSnapshot = await rebuildDisposableIndex(
    validated,
    queries,
    clock,
  );
  const restored = verifyRestoration(reference, restoredSnapshot);

  return {
    scopes: validated.map((batch) => batch.scope),
    reference: reference.summary,
    omissions,
    restored,
  };
}
