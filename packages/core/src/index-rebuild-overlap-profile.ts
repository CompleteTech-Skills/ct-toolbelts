import { mkdtemp, readFile, realpath, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { searchIndex, type IndexQuery } from "./index-search.ts";
import type { IndexEntry } from "./index-entry.ts";
import {
  nodeIndexFile,
  openLocalIndex,
  type ScopeReplacement,
} from "./local-index.ts";

export const INDEX_REBUILD_OVERLAP_ENTRY_COUNT = 10_000;

export const INDEX_REBUILD_OVERLAP_SITES = [
  "skillsmp",
  "skills-sh",
  "skills-directory",
  "agentskill-sh",
] as const;

export type IndexRebuildOverlapQueryMeasurement = {
  label: string;
  elapsedMs: number;
  totalHits: number;
};

export type IndexRebuildOverlapScenarioMeasurement = {
  distinctIds: number;
  contributions: number;
  storedBytes: number;
  openingMs: number;
  lookupMs: number;
  lookups: IndexRebuildOverlapQueryMeasurement[];
};

export type IndexRebuildOverlapProfile = {
  distinctIds: number;
  sites: string[];
  overlapIds: number;
  oneContributionPerEntry: IndexRebuildOverlapScenarioMeasurement;
  overlappingContributions: IndexRebuildOverlapScenarioMeasurement;
  scopeRemoval: {
    removedScope: string;
    survivingDistinctIds: number;
    expectedSurvivingDistinctIds: number;
    removedExclusiveIds: number;
    exclusiveIdsAbsent: number;
    overlappingIdsPreserved: number;
  };
};

export type IndexRebuildOverlapProfileOptions = {
  entryCount?: number;
  clock?: () => number;
};

type Scenario = {
  replacements: ScopeReplacement[];
  allIds: Set<string>;
  overlapIds: Set<string>;
  exclusiveIdsByScope: Map<string, Set<string>>;
};

type NamedQuery = { label: string; query: IndexQuery };

const LOOKUPS: readonly NamedQuery[] = [
  { label: "all-skills-text", query: { text: "overlapprofile", limit: 32 } },
  {
    label: "catalog-task",
    query: { text: "measure catalog", filters: { task: "measure" }, limit: 32 },
  },
  {
    label: "testing-skills",
    query: {
      filters: { kind: "skill", category: "testing-and-quality" },
      limit: 32,
    },
  },
];

function fixtureEntry(number: number, site: string): IndexEntry {
  const id = `skill:overlapprofile-${String(number).padStart(5, "0")}`;
  return {
    id,
    name: `Overlapprofile skill ${String(number).padStart(5, "0")}`,
    description: `Deterministic local index entry ${number} for overlap measurement`,
    version: "1.0.0",
    kind: { value: "skill", origin: "stated" },
    category: { value: "testing-and-quality", origin: "stated" },
    tasks: {
      value: [{ verb: "measure", object: "catalog scope" }],
      origin: "worked-out",
    },
    useCases: { value: ["offline catalog lookup"], origin: "stated" },
    sources: { value: [site], origin: "stated" },
    sourceTags: ["synthetic", site],
    private: false,
    mayBeSaved: true,
  };
}

function makeScenario(entryCount: number, overlapping: boolean): Scenario {
  const entriesByScope = new Map<string, IndexEntry[]>(
    INDEX_REBUILD_OVERLAP_SITES.map((site) => [`site:${site}`, []]),
  );
  const exclusiveIdsByScope = new Map<string, Set<string>>(
    INDEX_REBUILD_OVERLAP_SITES.map((site) => [
      `site:${site}`,
      new Set<string>(),
    ]),
  );
  const overlapCount = overlapping
    ? Math.max(1, Math.floor(entryCount * 0.4))
    : 0;
  const allIds = new Set<string>();
  const overlapIds = new Set<string>();

  for (let number = 0; number < entryCount; number++) {
    const id = `skill:overlapprofile-${String(number).padStart(5, "0")}`;
    allIds.add(id);
    const isOverlapping = overlapping && number < overlapCount;
    if (isOverlapping) overlapIds.add(id);
    const assignedSites = isOverlapping
      ? INDEX_REBUILD_OVERLAP_SITES
      : [
          INDEX_REBUILD_OVERLAP_SITES[
            number % INDEX_REBUILD_OVERLAP_SITES.length
          ]!,
        ];
    for (const site of assignedSites) {
      const scope = `site:${site}`;
      entriesByScope.get(scope)!.push(fixtureEntry(number, site));
      if (overlapping && !isOverlapping)
        exclusiveIdsByScope.get(scope)!.add(id);
    }
  }

  return {
    replacements: [...entriesByScope].map(([scope, entries]) => ({
      scope,
      entries,
    })),
    allIds,
    overlapIds,
    exclusiveIdsByScope,
  };
}

async function writeScenario(
  filename: string,
  scenario: Scenario,
): Promise<void> {
  const index = await openLocalIndex(nodeIndexFile(filename));
  await index.replaceScopes(scenario.replacements);
}

async function measureScenario(
  filename: string,
  expectedDistinctIds: number,
  clock: () => number,
): Promise<IndexRebuildOverlapScenarioMeasurement> {
  const info = await stat(filename);
  const disk: unknown = JSON.parse(await readFile(filename, "utf8"));
  if (
    disk === null ||
    typeof disk !== "object" ||
    !Array.isArray((disk as { records?: unknown }).records)
  ) {
    throw new Error("local index file did not contain records");
  }
  const contributions = (disk as { records: unknown[] }).records.length;
  const openStart = clock();
  const index = await openLocalIndex(nodeIndexFile(filename));
  const openingMs = clock() - openStart;
  const distinctIds = index.all().length;
  if (distinctIds !== expectedDistinctIds) {
    throw new Error("reopened index did not retain the expected distinct IDs");
  }

  const lookups = LOOKUPS.map(({ label, query }) => {
    const start = clock();
    const result = searchIndex(index.all(), query);
    const elapsedMs = clock() - start;
    return { label, elapsedMs, totalHits: result.total };
  });
  return {
    distinctIds,
    contributions,
    storedBytes: info.size,
    openingMs,
    lookupMs: lookups.reduce((total, lookup) => total + lookup.elapsedMs, 0),
    lookups,
  };
}

/** Measure one-to-one and overlapping source contributions using temporary local index files. */
export async function profileIndexRebuildOverlap(
  options: IndexRebuildOverlapProfileOptions = {},
): Promise<IndexRebuildOverlapProfile> {
  const entryCount = options.entryCount ?? INDEX_REBUILD_OVERLAP_ENTRY_COUNT;
  const clock = options.clock ?? (() => performance.now());
  if (!Number.isSafeInteger(entryCount) || entryCount < 4) {
    throw new RangeError("entryCount must be an integer of at least four");
  }

  const base = await realpath(os.tmpdir());
  const folder = await realpath(
    await mkdtemp(path.join(base, "index-rebuild-overlap-")),
  );
  try {
    const oneToOne = makeScenario(entryCount, false);
    const overlapping = makeScenario(entryCount, true);
    const oneToOnePath = path.join(folder, "one-contribution.json");
    const overlappingPath = path.join(folder, "overlapping-contributions.json");
    await writeScenario(oneToOnePath, oneToOne);
    await writeScenario(overlappingPath, overlapping);

    const oneContributionPerEntry = await measureScenario(
      oneToOnePath,
      entryCount,
      clock,
    );
    const overlappingContributions = await measureScenario(
      overlappingPath,
      entryCount,
      clock,
    );

    const removedScope = `site:${INDEX_REBUILD_OVERLAP_SITES[0]}`;
    const removedExclusiveIds =
      overlapping.exclusiveIdsByScope.get(removedScope)!;
    const afterRemoval = await openLocalIndex(nodeIndexFile(overlappingPath));
    await afterRemoval.replaceScope(removedScope, []);
    const reopenedAfterRemoval = await openLocalIndex(
      nodeIndexFile(overlappingPath),
    );
    const survivingIds = new Set(
      reopenedAfterRemoval.all().map(({ id }) => id),
    );
    const exclusiveIdsAbsent = [...removedExclusiveIds].filter(
      (id) => !survivingIds.has(id),
    ).length;
    const overlappingIdsPreserved = [...overlapping.overlapIds].filter((id) =>
      survivingIds.has(id),
    ).length;
    const expectedSurvivingDistinctIds = entryCount - removedExclusiveIds.size;
    if (
      survivingIds.size !== expectedSurvivingDistinctIds ||
      exclusiveIdsAbsent !== removedExclusiveIds.size ||
      overlappingIdsPreserved !== overlapping.overlapIds.size
    ) {
      throw new Error(
        "scope removal did not preserve the expected surviving IDs",
      );
    }

    return {
      distinctIds: entryCount,
      sites: INDEX_REBUILD_OVERLAP_SITES.map((site) => site),
      overlapIds: overlapping.overlapIds.size,
      oneContributionPerEntry,
      overlappingContributions,
      scopeRemoval: {
        removedScope,
        survivingDistinctIds: survivingIds.size,
        expectedSurvivingDistinctIds,
        removedExclusiveIds: removedExclusiveIds.size,
        exclusiveIdsAbsent,
        overlappingIdsPreserved,
      },
    };
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
