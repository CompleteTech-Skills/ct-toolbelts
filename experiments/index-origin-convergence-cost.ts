import { deepStrictEqual } from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import {
  CATEGORIES,
  checkIndexEntry,
  type Category,
  type IndexEntry,
} from "../packages/core/src/index-entry.ts";
import {
  nodeIndexFile,
  openLocalIndex,
  type LocalIndex,
  type ScopeReplacement,
} from "../packages/core/src/local-index.ts";

export const DEFAULT_ENTRY_COUNT = 10_000;
export const DEFAULT_SCOPE_COUNT = 4;
export const DEFAULT_OVERLAP_FACTOR = 2;
export const DEFAULT_SAMPLE_SIZE = 200;
export const DEFAULT_PRIVATE_EVERY = 20;

const ENTRY_KINDS = ["skill", "belt", "tool"] as const;

export type StageName =
  "disjoint" | "overlapping" | "after-remove-scope" | "reopened";

export type OriginConvergenceOptions = {
  entryCount?: number;
  scopeCount?: number;
  overlapFactor?: number;
  sampleSize?: number;
  privateEvery?: number;
  removedScopeExclusiveCount?: number;
  clock?: () => number;
};

export type OperationTiming = {
  calls: number;
  hits: number;
  totalMs: number;
  meanMs: number;
};

export type StageTimings = {
  present: OperationTiming;
  missing: OperationTiming;
  getOutsideScope: OperationTiming;
  shareable: OperationTiming;
};

export type StageVerification = {
  allChecksPassed: true;
  uniqueVisibleMatches: boolean;
  presentChecked: number;
  missingChecked: number;
  outsideScopeChecked: number;
  outsideScopeSharedChecked: number;
  outsideScopeExclusiveChecked: number;
  outsideScopePrivateChecked: number;
  shareableCountMatches: boolean;
  shareableIdsMatch: boolean;
  shareableSampledChecked: number;
  privateExcludedFromShareable: number;
  removedScopeDroppedChecked: number;
};

export type ConvergenceStageResult = {
  stage: StageName;
  populatedScopeCount: number;
  persistedRecordCount: number;
  uniqueVisibleCount: number;
  privateVisibleCount: number;
  shareableCount: number;
  serializedUtf8Bytes: number;
  verification: StageVerification;
  timings: StageTimings;
};

export type OriginConvergenceReport = {
  entryCount: number;
  scopeCount: number;
  overlapFactor: number;
  sampleSize: number;
  privateEvery: number;
  removedScope: string;
  removedScopeExclusiveCount: number;
  stages: ConvergenceStageResult[];
};

export type ScopeMembership = {
  primaryScope: string;
  scopes: string[];
  isPrivate: boolean;
  exclusiveToRemovedScope: boolean;
  copies: { scope: string; entry: IndexEntry }[];
};

export type OwnershipFixture = {
  stage: StageName;
  removedScope: string;
  populatedScopeCount: number;
  persistedRecordCount: number;
  replacements: ScopeReplacement[];
  ownershipById: Map<string, ScopeMembership>;
  expectedGet: Map<string, IndexEntry>;
  expectedOutsideByScope: Map<string, Map<string, IndexEntry>>;
  expectedShareableIds: Set<string>;
  expectedPrivateVisibleIds: Set<string>;
  removedExclusiveIds: string[];
};

export type OriginConvergenceFixtures = {
  entryCount: number;
  scopeCount: number;
  overlapFactor: number;
  privateEvery: number;
  removedScope: string;
  removedScopeExclusiveCount: number;
  disjoint: OwnershipFixture;
  overlapping: OwnershipFixture;
  afterRemoveScope: OwnershipFixture;
};

function scopeNameFor(index: number): string {
  return `scope-${String(index).padStart(3, "0")}`;
}

function assertPositiveInt(value: number, name: string): void {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new RangeError(`${name} must be a positive safe integer`);
  }
}

function assertNonNegativeInt(value: number, name: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative safe integer`);
  }
}

function makeBaseEntry(
  number: number,
  primaryScope: string,
  privateEvery: number,
): IndexEntry {
  const kind = ENTRY_KINDS[number % ENTRY_KINDS.length]!;
  const category: Category = CATEGORIES[number % CATEGORIES.length]!;
  const padded = String(number).padStart(5, "0");
  return checkIndexEntry({
    id: `${kind}:convergence-${padded}`,
    name: `Convergence Fixture Entry ${padded}`,
    description: `Deterministic ${kind} entry ${padded} assigned to ${primaryScope}.`,
    version: "1.0.0",
    kind: { value: kind, origin: "stated" },
    category: { value: category, origin: "stated" },
    tasks: {
      value: [{ verb: "lookup", object: `${kind} entry ${padded}` }],
      origin: "stated",
    },
    provider: { value: `provider-${number % 7}`, origin: "stated" },
    sources: { value: [`synthetic:${primaryScope}`], origin: "stated" },
    sourceTags: [kind, "origin-convergence-fixture"],
    private: number % privateEvery === 0,
    mayBeSaved: true,
  });
}

function makeScopeCopy(base: IndexEntry, scope: string): IndexEntry {
  return checkIndexEntry({
    ...structuredClone(base),
    sources: {
      value: [`synthetic:overlap:${scope}`],
      origin: "stated",
    },
  });
}

function expectedMergedEntry(copies: readonly IndexEntry[]): IndexEntry {
  const merged = structuredClone(copies[0]!);
  const sources = new Set<string>();
  let isPrivate = false;
  for (const entry of copies) {
    isPrivate ||= entry.private;
    for (const source of entry.sources.value) sources.add(source);
    for (const key of Object.keys(entry) as (keyof IndexEntry)[]) {
      if (
        key === "id" ||
        key === "private" ||
        key === "mayBeSaved" ||
        key === "sources"
      ) {
        continue;
      }
      const value = entry[key];
      if (value !== undefined) {
        (merged as unknown as Record<string, unknown>)[key] =
          structuredClone(value);
      }
    }
  }
  merged.sources = {
    value: [...sources].slice(0, 20),
    origin: copies.at(-1)!.sources.origin,
  };
  merged.private = isPrivate;
  merged.mayBeSaved = copies.some((entry) => entry.mayBeSaved);
  return merged;
}

function buildFixtureFromBuckets(
  stage: StageName,
  scopeCount: number,
  removedScope: string,
  buckets: readonly IndexEntry[][],
  primaryScopeById: Map<string, string>,
  removedExclusiveSet: ReadonlySet<string>,
): OwnershipFixture {
  const bucketOrder = new Map<string, number>();
  const replacements: ScopeReplacement[] = [];
  for (let i = 0; i < scopeCount; i++) {
    const scope = scopeNameFor(i);
    bucketOrder.set(scope, i);
    const entries = buckets[i] ?? [];
    if (entries.length > 0) {
      replacements.push({ scope, entries });
    }
  }

  const ownershipById = new Map<string, ScopeMembership>();
  for (const replacement of replacements) {
    for (const entry of replacement.entries) {
      let membership = ownershipById.get(entry.id);
      if (!membership) {
        membership = {
          primaryScope: primaryScopeById.get(entry.id)!,
          scopes: [],
          isPrivate: false,
          exclusiveToRemovedScope: removedExclusiveSet.has(entry.id),
          copies: [],
        };
        ownershipById.set(entry.id, membership);
      }
      membership.scopes.push(replacement.scope);
      membership.isPrivate ||= entry.private;
      membership.copies.push({ scope: replacement.scope, entry });
    }
  }

  const expectedGet = new Map<string, IndexEntry>();
  const expectedOutsideByScope = new Map<string, Map<string, IndexEntry>>();
  const expectedShareableIds = new Set<string>();
  const expectedPrivateVisibleIds = new Set<string>();

  for (const [id, membership] of ownershipById) {
    membership.scopes.sort((a, b) => bucketOrder.get(a)! - bucketOrder.get(b)!);
    membership.copies.sort(
      (a, b) => bucketOrder.get(a.scope)! - bucketOrder.get(b.scope)!,
    );
    const merged = expectedMergedEntry(
      membership.copies.map((item) => item.entry),
    );
    expectedGet.set(id, merged);
    if (merged.private) {
      expectedPrivateVisibleIds.add(id);
    } else {
      expectedShareableIds.add(id);
    }

    for (const excludedScope of membership.scopes) {
      const outsideCopies = membership.copies
        .filter((item) => item.scope !== excludedScope)
        .map((item) => item.entry);
      if (outsideCopies.length > 0) {
        let byId = expectedOutsideByScope.get(excludedScope);
        if (!byId) {
          byId = new Map<string, IndexEntry>();
          expectedOutsideByScope.set(excludedScope, byId);
        }
        byId.set(id, expectedMergedEntry(outsideCopies));
      }
    }
  }

  const persistedRecordCount = replacements.reduce(
    (sum, item) => sum + item.entries.length,
    0,
  );

  return {
    stage,
    removedScope,
    populatedScopeCount: replacements.length,
    persistedRecordCount,
    replacements,
    ownershipById,
    expectedGet,
    expectedOutsideByScope,
    expectedShareableIds,
    expectedPrivateVisibleIds,
    removedExclusiveIds: [...removedExclusiveSet],
  };
}

function validateFixtureParams(
  entryCount: number,
  scopeCount: number,
  overlapFactor: number,
  privateEvery: number,
  removedScopeExclusiveCount?: number,
): number {
  assertPositiveInt(entryCount, "entryCount");
  assertPositiveInt(scopeCount, "scopeCount");
  assertPositiveInt(overlapFactor, "overlapFactor");
  assertPositiveInt(privateEvery, "privateEvery");
  if (scopeCount < 2) {
    throw new RangeError("scopeCount must be at least 2");
  }
  if (scopeCount > entryCount) {
    throw new RangeError("scopeCount must not exceed entryCount");
  }
  if (overlapFactor < 2) {
    throw new RangeError("overlapFactor must be at least 2");
  }
  if (overlapFactor > scopeCount) {
    throw new RangeError("overlapFactor must not exceed scopeCount");
  }
  const removedScopeCapacity = Math.ceil(entryCount / scopeCount);
  const defaultExclusive = Math.min(
    Math.max(1, Math.floor(removedScopeCapacity / 10)),
    removedScopeCapacity,
  );
  const resolvedExclusive = removedScopeExclusiveCount ?? defaultExclusive;
  assertNonNegativeInt(resolvedExclusive, "removedScopeExclusiveCount");
  if (resolvedExclusive > removedScopeCapacity) {
    throw new RangeError(
      "removedScopeExclusiveCount must not exceed entries assigned to scope-000",
    );
  }
  return resolvedExclusive;
}

/**
 * Build deterministic fixtures for the disjoint, overlapping, and
 * after-remove-scope stages using a shared set of synthetic entry identities.
 */
export function buildOriginConvergenceFixtures(
  options: Pick<
    OriginConvergenceOptions,
    | "entryCount"
    | "scopeCount"
    | "overlapFactor"
    | "privateEvery"
    | "removedScopeExclusiveCount"
  > = {},
): OriginConvergenceFixtures {
  const entryCount = options.entryCount ?? DEFAULT_ENTRY_COUNT;
  const scopeCount = options.scopeCount ?? DEFAULT_SCOPE_COUNT;
  const overlapFactor = options.overlapFactor ?? DEFAULT_OVERLAP_FACTOR;
  const privateEvery = options.privateEvery ?? DEFAULT_PRIVATE_EVERY;
  const removedScopeExclusiveCount = validateFixtureParams(
    entryCount,
    scopeCount,
    overlapFactor,
    privateEvery,
    options.removedScopeExclusiveCount,
  );
  const removedScope = scopeNameFor(0);

  const disjointBuckets: IndexEntry[][] = Array.from(
    { length: scopeCount },
    () => [],
  );
  const overlappingBuckets: IndexEntry[][] = Array.from(
    { length: scopeCount },
    () => [],
  );
  const primaryScopeById = new Map<string, string>();
  const removedExclusiveSet = new Set<string>();

  let exclusiveAssigned = 0;
  for (let number = 0; number < entryCount; number++) {
    const primaryIndex = number % scopeCount;
    const primaryScope = scopeNameFor(primaryIndex);
    const entry = makeBaseEntry(number, primaryScope, privateEvery);
    primaryScopeById.set(entry.id, primaryScope);

    disjointBuckets[primaryIndex]!.push(entry);
    overlappingBuckets[primaryIndex]!.push(entry);

    const isExclusiveToRemoved =
      primaryIndex === 0 && exclusiveAssigned < removedScopeExclusiveCount;
    if (isExclusiveToRemoved) {
      removedExclusiveSet.add(entry.id);
      exclusiveAssigned++;
      continue;
    }

    for (let offset = 1; offset < overlapFactor; offset++) {
      const secondaryIndex = (primaryIndex + offset) % scopeCount;
      const secondaryScope = scopeNameFor(secondaryIndex);
      overlappingBuckets[secondaryIndex]!.push(
        makeScopeCopy(entry, secondaryScope),
      );
    }
  }

  const afterRemoveBuckets = overlappingBuckets.map((entries, index) =>
    index === 0 ? [] : entries,
  );

  return {
    entryCount,
    scopeCount,
    overlapFactor,
    privateEvery,
    removedScope,
    removedScopeExclusiveCount,
    disjoint: buildFixtureFromBuckets(
      "disjoint",
      scopeCount,
      removedScope,
      disjointBuckets,
      primaryScopeById,
      removedExclusiveSet,
    ),
    overlapping: buildFixtureFromBuckets(
      "overlapping",
      scopeCount,
      removedScope,
      overlappingBuckets,
      primaryScopeById,
      removedExclusiveSet,
    ),
    afterRemoveScope: buildFixtureFromBuckets(
      "after-remove-scope",
      scopeCount,
      removedScope,
      afterRemoveBuckets,
      primaryScopeById,
      removedExclusiveSet,
    ),
  };
}

function sampleEvenly<T>(items: readonly T[], count: number): T[] {
  if (items.length <= count) return [...items];
  const sampled: T[] = [];
  const step = items.length / count;
  for (let i = 0; i < count; i++) {
    sampled.push(items[Math.floor(i * step)]!);
  }
  return sampled;
}

function buildMissingBatch(sampleSize: number): string[] {
  return Array.from(
    { length: sampleSize },
    (_, i) => `skill:missing-${String(i).padStart(5, "0")}`,
  );
}

type OutsideLookupProbe = {
  scope: string;
  id: string;
  kind: "shared" | "exclusive" | "private";
};

function buildOutsideLookupBatch(
  fixture: OwnershipFixture,
  sampleSize: number,
): OutsideLookupProbe[] {
  const shared: OutsideLookupProbe[] = [];
  const exclusive: OutsideLookupProbe[] = [];
  const priv: OutsideLookupProbe[] = [];

  for (const [id, membership] of fixture.ownershipById) {
    const scope = membership.scopes[0]!;
    if (membership.isPrivate) {
      priv.push({ scope, id, kind: "private" });
    }
    if (membership.scopes.length > 1) {
      shared.push({ scope, id, kind: "shared" });
    } else {
      exclusive.push({ scope, id, kind: "exclusive" });
    }
  }

  const perBucket = Math.max(1, Math.floor(sampleSize / 3));
  const combined: OutsideLookupProbe[] = [
    ...sampleEvenly(shared, perBucket),
    ...sampleEvenly(exclusive, perBucket),
    ...sampleEvenly(priv, sampleSize - perBucket * 2),
  ];

  // Fill up to sampleSize if any bucket had fewer items than requested.
  if (combined.length < sampleSize) {
    const fallback = [...shared, ...exclusive, ...priv];
    const seen = new Set(combined.map((item) => `${item.scope}\0${item.id}`));
    for (const candidate of fallback) {
      if (combined.length >= sampleSize) break;
      const key = `${candidate.scope}\0${candidate.id}`;
      if (!seen.has(key)) {
        seen.add(key);
        combined.push(candidate);
      }
    }
  }

  return combined;
}

function measureOperation(
  calls: number,
  clock: () => number,
  run: () => number,
): OperationTiming {
  const started = clock();
  const hits = run();
  const totalMs = clock() - started;
  return {
    calls,
    hits,
    totalMs,
    meanMs: calls === 0 ? 0 : totalMs / calls,
  };
}

function verifyAndMeasureStage(
  index: LocalIndex,
  fixture: OwnershipFixture,
  stage: StageName,
  serializedUtf8Bytes: number,
  sampleSize: number,
  clock: () => number,
  removedScopeDropped: boolean,
): ConvergenceStageResult {
  const visibleIds = [...fixture.expectedGet.keys()];
  const presentBatch = sampleEvenly(visibleIds, sampleSize);
  const missingBatch = buildMissingBatch(sampleSize);
  const outsideBatch = buildOutsideLookupBatch(fixture, sampleSize);

  // Deterministic assertions separated from timings.
  const allEntries = index.all();
  const uniqueVisibleMatches = allEntries.length === fixture.ownershipById.size;
  if (!uniqueVisibleMatches) {
    throw new Error(
      `Unique visible count mismatch at ${stage}: expected ${fixture.ownershipById.size}, got ${allEntries.length}`,
    );
  }

  for (const id of presentBatch) {
    deepStrictEqual(
      index.get(id),
      fixture.expectedGet.get(id),
      `get(${id}) mismatch at ${stage}`,
    );
  }

  for (const id of missingBatch) {
    if (index.get(id) !== undefined) {
      throw new Error(`Expected undefined for missing get(${id}) at ${stage}`);
    }
  }

  let outsideScopeSharedChecked = 0;
  let outsideScopeExclusiveChecked = 0;
  let outsideScopePrivateChecked = 0;
  for (const probe of outsideBatch) {
    const actual = index.getOutsideScope(probe.scope, probe.id);
    const expected = fixture.expectedOutsideByScope
      .get(probe.scope)
      ?.get(probe.id);
    deepStrictEqual(
      actual,
      expected,
      `getOutsideScope(${probe.scope}, ${probe.id}) mismatch at ${stage} (${probe.kind})`,
    );
    if (probe.kind === "shared") outsideScopeSharedChecked++;
    else if (probe.kind === "exclusive") outsideScopeExclusiveChecked++;
    else outsideScopePrivateChecked++;
  }

  let removedScopeDroppedChecked = 0;
  if (removedScopeDropped) {
    for (const id of fixture.removedExclusiveIds) {
      if (index.get(id) !== undefined) {
        throw new Error(
          `Expected removed-scope exclusive entry ${id} to be absent at ${stage}`,
        );
      }
      if (index.getOutsideScope(fixture.removedScope, id) !== undefined) {
        throw new Error(
          `Expected removed-scope exclusive entry ${id} outside ${fixture.removedScope} to be absent at ${stage}`,
        );
      }
      removedScopeDroppedChecked++;
    }
  }

  const shareableEntries = index.shareable();
  const shareableCountMatches =
    shareableEntries.length === fixture.expectedShareableIds.size;
  if (!shareableCountMatches) {
    throw new Error(
      `shareable() count mismatch at ${stage}: expected ${fixture.expectedShareableIds.size}, got ${shareableEntries.length}`,
    );
  }

  const actualShareableById = new Map<string, IndexEntry>();
  for (const entry of shareableEntries) {
    if (entry.private || fixture.expectedPrivateVisibleIds.has(entry.id)) {
      throw new Error(
        `Private entry ${entry.id} leaked into shareable() at ${stage}`,
      );
    }
    actualShareableById.set(entry.id, entry);
  }

  let shareableIdsMatch =
    actualShareableById.size === fixture.expectedShareableIds.size;
  if (shareableIdsMatch) {
    for (const expectedId of fixture.expectedShareableIds) {
      if (!actualShareableById.has(expectedId)) {
        shareableIdsMatch = false;
        break;
      }
    }
  }
  if (!shareableIdsMatch) {
    throw new Error(`shareable() ID set mismatch at ${stage}`);
  }

  const shareableSampleIds = sampleEvenly(
    [...fixture.expectedShareableIds],
    sampleSize,
  );
  for (const id of shareableSampleIds) {
    deepStrictEqual(
      actualShareableById.get(id),
      fixture.expectedGet.get(id),
      `shareable() entry mismatch for ${id} at ${stage}`,
    );
  }

  // Observed timings on public lookup methods only.
  const presentTiming = measureOperation(presentBatch.length, clock, () => {
    let hits = 0;
    for (const id of presentBatch) {
      if (index.get(id) !== undefined) hits++;
    }
    return hits;
  });

  const missingTiming = measureOperation(missingBatch.length, clock, () => {
    let hits = 0;
    for (const id of missingBatch) {
      if (index.get(id) !== undefined) hits++;
    }
    return hits;
  });

  const outsideTiming = measureOperation(outsideBatch.length, clock, () => {
    let hits = 0;
    for (const probe of outsideBatch) {
      if (index.getOutsideScope(probe.scope, probe.id) !== undefined) hits++;
    }
    return hits;
  });

  const shareableTiming = measureOperation(1, clock, () => {
    return index.shareable().length;
  });

  return {
    stage,
    populatedScopeCount: fixture.populatedScopeCount,
    persistedRecordCount: fixture.persistedRecordCount,
    uniqueVisibleCount: allEntries.length,
    privateVisibleCount: fixture.expectedPrivateVisibleIds.size,
    shareableCount: shareableEntries.length,
    serializedUtf8Bytes,
    verification: {
      allChecksPassed: true,
      uniqueVisibleMatches,
      presentChecked: presentBatch.length,
      missingChecked: missingBatch.length,
      outsideScopeChecked: outsideBatch.length,
      outsideScopeSharedChecked,
      outsideScopeExclusiveChecked,
      outsideScopePrivateChecked,
      shareableCountMatches,
      shareableIdsMatch,
      shareableSampledChecked: shareableSampleIds.length,
      privateExcludedFromShareable: fixture.expectedPrivateVisibleIds.size,
      removedScopeDroppedChecked,
    },
    timings: {
      present: presentTiming,
      missing: missingTiming,
      getOutsideScope: outsideTiming,
      shareable: shareableTiming,
    },
  };
}

/**
 * Measure serialized byte counts, unique visible counts, and public lookup
 * timings as the same distinct synthetic entries move from disjoint scopes to
 * overlapping scopes, then after removing a complete scope and reopening.
 */
export async function runOriginConvergenceCostExperiment(
  options: OriginConvergenceOptions = {},
): Promise<OriginConvergenceReport> {
  const sampleSize = options.sampleSize ?? DEFAULT_SAMPLE_SIZE;
  assertPositiveInt(sampleSize, "sampleSize");
  const clock = options.clock ?? (() => performance.now());

  const fixtures = buildOriginConvergenceFixtures(options);
  const base = await realpath(os.tmpdir());
  const directory = await realpath(
    await mkdtemp(path.join(base, "ct-index-origin-convergence-")),
  );

  try {
    const filename = path.join(directory, "index-convergence.json");
    const stages: ConvergenceStageResult[] = [];

    // Stage 1: disjoint layout
    const index = await openLocalIndex(nodeIndexFile(filename));
    await index.replaceScopes(fixtures.disjoint.replacements);
    const disjointBytes = Buffer.byteLength(
      await readFile(filename, "utf8"),
      "utf8",
    );
    stages.push(
      verifyAndMeasureStage(
        index,
        fixtures.disjoint,
        "disjoint",
        disjointBytes,
        sampleSize,
        clock,
        false,
      ),
    );

    // Stage 2: overlapping layout with the same distinct identities
    await index.replaceScopes(fixtures.overlapping.replacements);
    const overlappingBytes = Buffer.byteLength(
      await readFile(filename, "utf8"),
      "utf8",
    );
    stages.push(
      verifyAndMeasureStage(
        index,
        fixtures.overlapping,
        "overlapping",
        overlappingBytes,
        sampleSize,
        clock,
        false,
      ),
    );

    // Stage 3: remove a complete scope
    await index.replaceScope(fixtures.removedScope, []);
    const afterRemoveBytes = Buffer.byteLength(
      await readFile(filename, "utf8"),
      "utf8",
    );
    stages.push(
      verifyAndMeasureStage(
        index,
        fixtures.afterRemoveScope,
        "after-remove-scope",
        afterRemoveBytes,
        sampleSize,
        clock,
        true,
      ),
    );

    // Stage 4: reopen from disk
    const reopenedIndex = await openLocalIndex(nodeIndexFile(filename));
    const reopenedBytes = Buffer.byteLength(
      await readFile(filename, "utf8"),
      "utf8",
    );
    if (reopenedBytes !== afterRemoveBytes) {
      throw new Error(
        `Serialized byte count changed on reopen: ${afterRemoveBytes} -> ${reopenedBytes}`,
      );
    }
    stages.push(
      verifyAndMeasureStage(
        reopenedIndex,
        fixtures.afterRemoveScope,
        "reopened",
        reopenedBytes,
        sampleSize,
        clock,
        true,
      ),
    );

    return {
      entryCount: fixtures.entryCount,
      scopeCount: fixtures.scopeCount,
      overlapFactor: fixtures.overlapFactor,
      sampleSize,
      privateEvery: fixtures.privateEvery,
      removedScope: fixtures.removedScope,
      removedScopeExclusiveCount: fixtures.removedScopeExclusiveCount,
      stages,
    };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export function formatOriginConvergenceMarkdown(
  report: OriginConvergenceReport,
): string {
  const lines = [
    "# Local index origin convergence cost",
    "",
    `- Distinct entries: ${report.entryCount}`,
    `- Source scopes: ${report.scopeCount}`,
    `- Overlap factor (copies per shared identity): ${report.overlapFactor}`,
    `- Sample size per lookup probe: ${report.sampleSize}`,
    `- Private entry cadence: every ${report.privateEvery}th entry`,
    `- Removed scope: ${report.removedScope} (${report.removedScopeExclusiveCount} exclusive entries)`,
    "",
    "## Deterministic storage and ownership checks",
    "",
    "| Stage | Populated scopes | Persisted records | Unique visible | Private visible | Shareable | UTF-8 bytes | Outside-scope checked | Removed dropped | Verified |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |",
  ];
  for (const stage of report.stages) {
    const v = stage.verification;
    lines.push(
      `| ${stage.stage} | ${stage.populatedScopeCount} | ${stage.persistedRecordCount} | ${stage.uniqueVisibleCount} | ${stage.privateVisibleCount} | ${stage.shareableCount} | ${stage.serializedUtf8Bytes} | ${v.outsideScopeChecked} | ${v.removedScopeDroppedChecked} | ${v.allChecksPassed ? "yes" : "no"} |`,
    );
  }
  lines.push(
    "",
    "## Observed local timings (single run, non-deterministic)",
    "",
    "| Stage | get present total/mean (ms) | get missing total/mean (ms) | getOutsideScope total/mean (ms) | shareable total (ms) |",
    "| --- | ---: | ---: | ---: | ---: |",
  );
  for (const stage of report.stages) {
    const t = stage.timings;
    lines.push(
      `| ${stage.stage} | ${t.present.totalMs.toFixed(3)} / ${t.present.meanMs.toFixed(4)} | ${t.missing.totalMs.toFixed(3)} / ${t.missing.meanMs.toFixed(4)} | ${t.getOutsideScope.totalMs.toFixed(3)} / ${t.getOutsideScope.meanMs.toFixed(4)} | ${t.shareable.totalMs.toFixed(3)} |`,
    );
  }
  lines.push(
    "",
    "Note: Observed timings reflect this single local run only and are separated from deterministic assertions; no claims are made about other machines.",
  );
  return `${lines.join("\n")}\n`;
}

async function main(): Promise<void> {
  const report = await runOriginConvergenceCostExperiment();
  process.stdout.write(formatOriginConvergenceMarkdown(report));
}

const currentFile = path.resolve(fileURLToPath(import.meta.url));
const entryFile = process.argv[1] ? path.resolve(process.argv[1]) : "";
if (entryFile === currentFile) {
  await main();
}
