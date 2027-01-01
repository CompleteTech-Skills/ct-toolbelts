import { mkdtemp, realpath, rm, stat } from "node:fs/promises";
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
import { searchIndex } from "../packages/core/src/index-search.ts";
import {
  nodeIndexFile,
  openLocalIndex,
  type IndexFile,
  type ScopeReplacement,
} from "../packages/core/src/local-index.ts";

export type FileCounters = {
  reads: number;
  replacements: number;
  bytesWritten: number;
};

export type CountingIndexFile = {
  file: IndexFile;
  counters: FileCounters;
  snapshot(): FileCounters;
  reset(): void;
};

export type RefreshWorkload = {
  name: string;
  initial: ScopeReplacement[];
  updates: ScopeReplacement[];
  retiredScopes: string[];
  queries: string[];
};

export type ParitySummary = {
  matched: true;
  allCount: number;
  shareableCount: number;
  privateCount: number;
  queriesChecked: number;
};

export type ModeMeasurement = {
  mode: "individual" | "bulk";
  reads: number;
  replacements: number;
  bytesWritten: number;
  elapsedMs: number;
  finalDiskBytes: number;
  scopePublications: number;
};

export type ProfileResult = {
  workload: {
    name: string;
    initialScopes: number;
    initialEntries: number;
    updatedScopes: number;
    retiredScopes: number;
    finalEntries: number;
    finalShareable: number;
    finalPrivate: number;
  };
  individual: ModeMeasurement;
  bulk: ModeMeasurement;
  parity: ParitySummary;
};

type EntryKind = "skill" | "tool" | "belt";

const ENTRY_KINDS: readonly EntryKind[] = ["skill", "belt", "tool"];

const DEFAULT_SCOPE_COUNTS: readonly {
  kind: EntryKind;
  name: string;
  count: number;
}[] = [
  { kind: "skill", name: "skill-core", count: 800 },
  { kind: "skill", name: "skill-data", count: 700 },
  { kind: "skill", name: "skill-docs", count: 650 },
  { kind: "skill", name: "skill-media", count: 550 },
  { kind: "skill", name: "skill-search", count: 600 },
  { kind: "skill", name: "skill-quality", count: 700 },
  { kind: "belt", name: "belt-release", count: 500 },
  { kind: "belt", name: "belt-security", count: 450 },
  { kind: "belt", name: "belt-writing", count: 550 },
  { kind: "belt", name: "belt-analytics", count: 600 },
  { kind: "belt", name: "belt-infra", count: 400 },
  { kind: "tool", name: "tool-git", count: 750 },
  { kind: "tool", name: "tool-http", count: 650 },
  { kind: "tool", name: "tool-files", count: 700 },
  { kind: "tool", name: "tool-build", count: 600 },
  { kind: "tool", name: "tool-notes", count: 800 },
];

const DEFAULT_UPDATED_SCOPES = new Set([
  "skill:skill-core",
  "skill:skill-docs",
  "belt:belt-release",
  "belt:belt-analytics",
  "tool:tool-git",
  "tool:tool-notes",
]);

const DEFAULT_RETIRED_SCOPES: readonly string[] = [
  "skill:skill-media",
  "belt:belt-infra",
  "tool:tool-build",
];

function makeEntry(input: {
  id: string;
  name: string;
  description: string;
  version: string;
  kind: EntryKind;
  category: Category;
  source: string;
  isPrivate: boolean;
  tags: string[];
}): IndexEntry {
  return checkIndexEntry({
    id: input.id,
    name: input.name,
    description: input.description,
    version: input.version,
    kind: { value: input.kind, origin: "stated" },
    category: { value: input.category, origin: "stated" },
    sources: { value: [input.source], origin: "stated" },
    sourceTags: input.tags,
    private: input.isPrivate,
    mayBeSaved: true,
  });
}

function buildScopeEntries(
  scope: string,
  kind: EntryKind,
  count: number,
  revision: number,
): IndexEntry[] {
  const entries: IndexEntry[] = [];
  const scopeToken = scope.replace(/:/g, "-");
  for (let i = 0; i < count; i++) {
    const category = CATEGORIES[(i + revision) % CATEGORIES.length]!;
    const isPrivate = (i + revision) % 7 === 0;
    const version = revision === 0 ? "1.0.0" : `1.${revision}.0`;
    const tag = isPrivate ? "internal" : "catalog";
    entries.push(
      makeEntry({
        id: `${kind}:${scopeToken}:${String(i).padStart(5, "0")}`,
        name: `${scopeToken} item ${i}`,
        description: `Deterministic ${kind} entry ${i} in ${scope} revision ${revision} for ${category}`,
        version,
        kind,
        category,
        source: `https://example.test/${scopeToken}`,
        isPrivate,
        tags: [kind, tag, `rev-${revision}`],
      }),
    );
  }
  return entries;
}

export function wrapIndexFile(inner: IndexFile): CountingIndexFile {
  const counters: FileCounters = {
    reads: 0,
    replacements: 0,
    bytesWritten: 0,
  };
  const file: IndexFile = {
    async read() {
      counters.reads += 1;
      return inner.read();
    },
    async replace(text: string) {
      await inner.replace(text);
      counters.replacements += 1;
      counters.bytesWritten += Buffer.byteLength(text, "utf8");
    },
  };
  if (typeof inner.withLock === "function") {
    const innerWithLock = inner.withLock.bind(inner);
    file.withLock = (operation) => innerWithLock(operation);
  }
  return {
    file,
    counters,
    snapshot: () => ({ ...counters }),
    reset: () => {
      counters.reads = 0;
      counters.replacements = 0;
      counters.bytesWritten = 0;
    },
  };
}

export function createSmallFixture(): RefreshWorkload {
  const initial: ScopeReplacement[] = [
    {
      scope: "skill:alpha",
      entries: [
        makeEntry({
          id: "skill:alpha:01",
          name: "Alpha formatter",
          description: "Formats synthetic text files",
          version: "1.0.0",
          kind: "skill",
          category: "software-development",
          source: "https://example.test/alpha",
          isPrivate: false,
          tags: ["skill", "format"],
        }),
        makeEntry({
          id: "skill:alpha:02",
          name: "Alpha private helper",
          description: "Private synthetic helper entry",
          version: "1.0.0",
          kind: "skill",
          category: "security",
          source: "https://example.test/alpha",
          isPrivate: true,
          tags: ["skill", "private-note"],
        }),
        makeEntry({
          id: "skill:alpha:03",
          name: "Alpha retired",
          description: "Removed during scope update",
          version: "1.0.0",
          kind: "skill",
          category: "other",
          source: "https://example.test/alpha",
          isPrivate: false,
          tags: ["skill", "retired-marker"],
        }),
        makeEntry({
          id: "skill:alpha:04",
          name: "Alpha parser",
          description: "Parses synthetic records",
          version: "1.0.0",
          kind: "skill",
          category: "data-and-analysis",
          source: "https://example.test/alpha",
          isPrivate: false,
          tags: ["skill", "parse"],
        }),
        makeEntry({
          id: "skill:alpha:05",
          name: "Alpha writer",
          description: "Writes synthetic output",
          version: "1.0.0",
          kind: "skill",
          category: "writing-and-content",
          source: "https://example.test/alpha",
          isPrivate: false,
          tags: ["skill", "write"],
        }),
      ],
    },
    {
      scope: "belt:beta",
      entries: [
        makeEntry({
          id: "belt:beta:01",
          name: "Beta release belt",
          description: "Checks release notes and tags",
          version: "1.0.0",
          kind: "belt",
          category: "testing-and-quality",
          source: "https://example.test/beta",
          isPrivate: false,
          tags: ["belt", "release"],
        }),
        makeEntry({
          id: "belt:beta:02",
          name: "Beta private belt",
          description: "Internal belt kept private",
          version: "1.0.0",
          kind: "belt",
          category: "infrastructure",
          source: "https://example.test/beta",
          isPrivate: true,
          tags: ["belt", "internal"],
        }),
      ],
    },
    {
      scope: "tool:gamma",
      entries: [
        makeEntry({
          id: "tool:gamma:01",
          name: "Gamma inspector",
          description: "Inspects synthetic bundles",
          version: "1.0.0",
          kind: "tool",
          category: "documents-and-files",
          source: "https://example.test/gamma",
          isPrivate: false,
          tags: ["tool", "inspect"],
        }),
      ],
    },
    {
      scope: "skill:retire-me",
      entries: [
        makeEntry({
          id: "skill:retire-me:01",
          name: "Legacy skill",
          description: "Will be cleared by empty replacement",
          version: "0.9.0",
          kind: "skill",
          category: "other",
          source: "https://example.test/legacy",
          isPrivate: false,
          tags: ["skill", "legacy"],
        }),
        makeEntry({
          id: "skill:retire-me:02",
          name: "Legacy private skill",
          description: "Private legacy skill cleared by empty replacement",
          version: "0.9.0",
          kind: "skill",
          category: "security",
          source: "https://example.test/legacy",
          isPrivate: true,
          tags: ["skill", "legacy-private"],
        }),
      ],
    },
  ];

  const updates: ScopeReplacement[] = [
    {
      scope: "skill:alpha",
      entries: [
        makeEntry({
          id: "skill:alpha:01",
          name: "Alpha formatter v2",
          description: "Formats synthetic text files faster",
          version: "2.0.0",
          kind: "skill",
          category: "software-development",
          source: "https://example.test/alpha",
          isPrivate: false,
          tags: ["skill", "format", "v2"],
        }),
        makeEntry({
          id: "skill:alpha:02",
          name: "Alpha private helper",
          description: "Updated private synthetic helper entry",
          version: "2.0.0",
          kind: "skill",
          category: "security",
          source: "https://example.test/alpha",
          isPrivate: true,
          tags: ["skill", "private-note"],
        }),
      ],
    },
    {
      scope: "tool:gamma",
      entries: [
        makeEntry({
          id: "tool:gamma:01",
          name: "Gamma inspector",
          description: "Inspects synthetic bundles",
          version: "1.1.0",
          kind: "tool",
          category: "documents-and-files",
          source: "https://example.test/gamma",
          isPrivate: false,
          tags: ["tool", "inspect"],
        }),
        makeEntry({
          id: "tool:gamma:02",
          name: "Gamma summarizer",
          description: "Summarizes synthetic bundles",
          version: "1.0.0",
          kind: "tool",
          category: "documents-and-files",
          source: "https://example.test/gamma",
          isPrivate: false,
          tags: ["tool", "summary"],
        }),
      ],
    },
  ];

  const retiredScopes = ["skill:retire-me", "belt:never-existed"];
  const queries = [
    "alpha formatter",
    "private",
    "legacy",
    "gamma",
    "beta release",
  ];

  return {
    name: "small-unequal-empty",
    initial,
    updates,
    retiredScopes,
    queries,
  };
}

export function createMixedWorkload(totalEntries = 10_000): RefreshWorkload {
  if (!Number.isInteger(totalEntries) || totalEntries < 1) {
    throw new TypeError("totalEntries must be a positive integer");
  }

  const baseSum = DEFAULT_SCOPE_COUNTS.reduce(
    (sum, scope) => sum + scope.count,
    0,
  );
  const initial: ScopeReplacement[] = [];
  const updates: ScopeReplacement[] = [];

  if (totalEntries === baseSum) {
    for (const def of DEFAULT_SCOPE_COUNTS) {
      const scope = `${def.kind}:${def.name}`;
      initial.push({
        scope,
        entries: buildScopeEntries(scope, def.kind, def.count, 0),
      });
      if (DEFAULT_UPDATED_SCOPES.has(scope)) {
        // Keep a deterministic subset updated with slight size change.
        const updatedCount = Math.max(
          1,
          def.count - Math.floor(def.count / 10),
        );
        updates.push({
          scope,
          entries: buildScopeEntries(scope, def.kind, updatedCount, 1),
        });
      }
    }
    return {
      name: `mixed-${totalEntries}`,
      initial,
      updates,
      retiredScopes: [...DEFAULT_RETIRED_SCOPES],
      queries: [
        "skill-core",
        "belt-release",
        "tool-git",
        "skill-media",
        "belt-infra",
        "tool-build",
        "revision 1",
        "internal",
      ],
    };
  }

  // Fallback for arbitrary requested sizes: distribute deterministically across 6 mixed scopes.
  const scopeCount = Math.min(6, totalEntries);
  const base = Math.floor(totalEntries / scopeCount);
  let remainder = totalEntries - base * scopeCount;
  const retiredScopes: string[] = [];
  for (let i = 0; i < scopeCount; i++) {
    const kind = ENTRY_KINDS[i % ENTRY_KINDS.length]!;
    const count = base + (remainder > 0 ? 1 : 0);
    if (remainder > 0) remainder -= 1;
    const scope = `${kind}:group-${i}`;
    initial.push({
      scope,
      entries: buildScopeEntries(scope, kind, count, 0),
    });
    if (i === 0 || (i === 1 && scopeCount > 2)) {
      updates.push({
        scope,
        entries: buildScopeEntries(scope, kind, count, 1),
      });
    } else if (i === scopeCount - 1 && scopeCount > 1) {
      retiredScopes.push(scope);
    }
  }
  return {
    name: `mixed-${totalEntries}`,
    initial,
    updates,
    retiredScopes,
    queries: ["group-0", "revision 1", "internal"],
  };
}

function validateWorkload(workload: RefreshWorkload): ScopeReplacement[] {
  if (
    workload === null ||
    typeof workload !== "object" ||
    Array.isArray(workload)
  ) {
    throw new TypeError("workload must be an object");
  }
  if (typeof workload.name !== "string" || workload.name.trim().length === 0) {
    throw new TypeError("workload.name must be a non-empty string");
  }
  if (!Array.isArray(workload.initial)) {
    throw new TypeError("workload.initial must be an array");
  }
  if (!Array.isArray(workload.updates)) {
    throw new TypeError("workload.updates must be an array");
  }
  if (!Array.isArray(workload.retiredScopes)) {
    throw new TypeError("workload.retiredScopes must be an array");
  }
  if (!Array.isArray(workload.queries)) {
    throw new TypeError("workload.queries must be an array");
  }

  const seenInitial = new Set<string>();
  for (const item of workload.initial) {
    if (
      typeof item?.scope !== "string" ||
      item.scope.trim().length === 0 ||
      seenInitial.has(item.scope)
    ) {
      throw new TypeError(`invalid or duplicate initial scope: ${item?.scope}`);
    }
    seenInitial.add(item.scope);
  }

  const replacements: ScopeReplacement[] = [];
  const seenRefresh = new Set<string>();
  for (const item of workload.updates) {
    if (
      typeof item?.scope !== "string" ||
      item.scope.trim().length === 0 ||
      seenRefresh.has(item.scope)
    ) {
      throw new TypeError(`invalid or duplicate refresh scope: ${item?.scope}`);
    }
    seenRefresh.add(item.scope);
    replacements.push({ scope: item.scope, entries: item.entries });
  }
  for (const scope of workload.retiredScopes) {
    if (
      typeof scope !== "string" ||
      scope.trim().length === 0 ||
      seenRefresh.has(scope)
    ) {
      throw new TypeError(`invalid or duplicate retired scope: ${scope}`);
    }
    seenRefresh.add(scope);
    replacements.push({ scope, entries: [] });
  }

  return replacements;
}

export async function verifyReopenedParity(
  individualPath: string,
  bulkPath: string,
  queries: readonly string[],
): Promise<ParitySummary> {
  const individual = await openLocalIndex(nodeIndexFile(individualPath));
  const bulk = await openLocalIndex(nodeIndexFile(bulkPath));

  const individualAll = individual.all();
  const bulkAll = bulk.all();
  if (JSON.stringify(individualAll) !== JSON.stringify(bulkAll)) {
    throw new Error(
      `Parity mismatch in all() entries: individual=${individualAll.length}, bulk=${bulkAll.length}`,
    );
  }

  const individualShareable = individual.shareable();
  const bulkShareable = bulk.shareable();
  if (JSON.stringify(individualShareable) !== JSON.stringify(bulkShareable)) {
    throw new Error(
      `Parity mismatch in shareable() entries: individual=${individualShareable.length}, bulk=${bulkShareable.length}`,
    );
  }

  const privateIds = new Set(
    individualAll.filter((entry) => entry.private).map((entry) => entry.id),
  );
  for (const entry of individualShareable) {
    if (entry.private || privateIds.has(entry.id)) {
      throw new Error(`Private entry leaked into shareable(): ${entry.id}`);
    }
  }

  for (const query of queries) {
    const individualSearchAll = searchIndex(individualAll, {
      text: query,
      limit: 20,
    });
    const bulkSearchAll = searchIndex(bulkAll, {
      text: query,
      limit: 20,
    });
    if (JSON.stringify(individualSearchAll) !== JSON.stringify(bulkSearchAll)) {
      throw new Error(`Search parity mismatch (all) for query "${query}"`);
    }

    const individualSearchShareable = searchIndex(individualShareable, {
      text: query,
      limit: 20,
    });
    const bulkSearchShareable = searchIndex(bulkShareable, {
      text: query,
      limit: 20,
    });
    if (
      JSON.stringify(individualSearchShareable) !==
      JSON.stringify(bulkSearchShareable)
    ) {
      throw new Error(
        `Search parity mismatch (shareable) for query "${query}"`,
      );
    }

    for (const hit of individualSearchShareable.hits) {
      if (privateIds.has(hit.id)) {
        throw new Error(
          `Private entry leaked into shareable search hits for "${query}": ${hit.id}`,
        );
      }
    }
    for (const hidden of individualSearchShareable.hidden.best) {
      if (privateIds.has(hidden.id)) {
        throw new Error(
          `Private entry leaked into shareable hidden hits for "${query}": ${hidden.id}`,
        );
      }
    }
  }

  return {
    matched: true,
    allCount: individualAll.length,
    shareableCount: individualShareable.length,
    privateCount: privateIds.size,
    queriesChecked: queries.length,
  };
}

async function measureMode(
  mode: "individual" | "bulk",
  filePath: string,
  initial: readonly ScopeReplacement[],
  replacements: readonly ScopeReplacement[],
): Promise<ModeMeasurement> {
  // Seed both runs identically before resetting counters and timing.
  const seedIndex = await openLocalIndex(nodeIndexFile(filePath));
  if (initial.length > 0) {
    await seedIndex.replaceScopes(initial);
  }

  const counted = wrapIndexFile(nodeIndexFile(filePath));
  const index = await openLocalIndex(counted.file);
  counted.reset();

  const startedAt = performance.now();
  if (mode === "individual") {
    for (const replacement of replacements) {
      await index.replaceScope(replacement.scope, replacement.entries);
    }
  } else {
    await index.replaceScopes(replacements);
  }
  const elapsedMs = performance.now() - startedAt;

  const counters = counted.snapshot();
  const finalDiskBytes = (await stat(filePath)).size;

  return {
    mode,
    reads: counters.reads,
    replacements: counters.replacements,
    bytesWritten: counters.bytesWritten,
    elapsedMs,
    finalDiskBytes,
    scopePublications: replacements.length,
  };
}

export async function runBulkRefreshProfile(
  workload: RefreshWorkload,
  options?: { tempRoot?: string },
): Promise<ProfileResult> {
  const replacements = validateWorkload(workload);
  const initialEntries = workload.initial.reduce(
    (sum, item) => sum + item.entries.length,
    0,
  );

  const rawTempRoot = options?.tempRoot ?? os.tmpdir();
  const tempRoot = await realpath(rawTempRoot);
  const dir = await realpath(
    await mkdtemp(path.join(tempRoot, "ct-index-bulk-refresh-")),
  );

  try {
    const individualPath = path.join(dir, "individual.json");
    const bulkPath = path.join(dir, "bulk.json");

    const individual = await measureMode(
      "individual",
      individualPath,
      workload.initial,
      replacements,
    );
    const bulk = await measureMode(
      "bulk",
      bulkPath,
      workload.initial,
      replacements,
    );

    // Reopen both indexes and verify parity and privacy exclusions before returning timings.
    const parity = await verifyReopenedParity(
      individualPath,
      bulkPath,
      workload.queries,
    );

    return {
      workload: {
        name: workload.name,
        initialScopes: workload.initial.length,
        initialEntries,
        updatedScopes: workload.updates.length,
        retiredScopes: workload.retiredScopes.length,
        finalEntries: parity.allCount,
        finalShareable: parity.shareableCount,
        finalPrivate: parity.privateCount,
      },
      individual,
      bulk,
      parity,
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export function formatProfileMarkdown(result: ProfileResult): string {
  const lines = [
    `# Local index bulk refresh profile: ${result.workload.name}`,
    "",
    `- Initial: ${result.workload.initialEntries} entries across ${result.workload.initialScopes} scopes`,
    `- Refresh: ${result.workload.updatedScopes} updated scopes, ${result.workload.retiredScopes} retired scopes`,
    `- Final: ${result.workload.finalEntries} entries (${result.workload.finalShareable} shareable, ${result.workload.finalPrivate} private)`,
    `- Reopened parity verified: yes (${result.parity.queriesChecked} queries checked)`,
    "",
    "| Mode | Scope publications | Reads | Replacements | Bytes written | Final disk bytes | Elapsed (ms) |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: |",
    `| individual | ${result.individual.scopePublications} | ${result.individual.reads} | ${result.individual.replacements} | ${result.individual.bytesWritten} | ${result.individual.finalDiskBytes} | ${result.individual.elapsedMs.toFixed(2)} |`,
    `| bulk (replaceScopes) | ${result.bulk.scopePublications} | ${result.bulk.reads} | ${result.bulk.replacements} | ${result.bulk.bytesWritten} | ${result.bulk.finalDiskBytes} | ${result.bulk.elapsedMs.toFixed(2)} |`,
    "",
    "Note: Timings reflect this single local run only and make no claims about other machines.",
  ];
  return `${lines.join("\n")}\n`;
}

async function main(): Promise<void> {
  const result = await runBulkRefreshProfile(createMixedWorkload(10_000));
  process.stdout.write(formatProfileMarkdown(result));
}

const currentFile = path.resolve(fileURLToPath(import.meta.url));
const entryFile = process.argv[1] ? path.resolve(process.argv[1]) : "";
if (entryFile === currentFile) {
  await main();
}
