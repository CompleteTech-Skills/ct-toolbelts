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
import {
  searchIndex,
  type IndexQuery,
  type IndexSearchResult,
} from "../packages/core/src/index-search.ts";
import {
  nodeIndexFile,
  openLocalIndex,
  type ScopeReplacement,
} from "../packages/core/src/local-index.ts";

export const DEFAULT_ENTRY_COUNT = 10_000;
export const MAX_DESCRIPTION_LENGTH = 2000;

export type CorpusVariant = "short" | "long";

export type SyntheticCorpus = {
  variant: CorpusVariant;
  entryCount: number;
  scopes: ScopeReplacement[];
};

export type MatchedCorpora = {
  entryCount: number;
  short: SyntheticCorpus;
  long: SyntheticCorpus;
  queries: IndexQuery[];
};

export type DescriptionStats = {
  minChars: number;
  maxChars: number;
  totalChars: number;
  totalUtf8Bytes: number;
};

export type QueryMeasurement = {
  queryIndex: number;
  text: string;
  filters?: IndexQuery["filters"];
  total: number;
  hiddenTotal: number;
  hitCount: number;
  durationMs: number;
};

export type CorpusMeasurement = {
  variant: CorpusVariant;
  persistedBytes: number;
  entryCount: number;
  shareableCount: number;
  privateCount: number;
  descriptionStats: DescriptionStats;
  totalSearchMs: number;
  meanSearchMs: number;
  queries: QueryMeasurement[];
};

export type EquivalenceSummary = {
  verified: true;
  queriesChecked: number;
};

export type LongDescriptionProfileResult = {
  entryCount: number;
  iterations: number;
  short: CorpusMeasurement;
  long: CorpusMeasurement;
  equivalence: EquivalenceSummary;
};

export type ProfileOptions = {
  tempRoot?: string;
  clock?: () => number;
  iterations?: number;
  queries?: readonly IndexQuery[];
};

type EntryKind = "skill" | "belt" | "tool";

const ENTRY_KINDS: readonly EntryKind[] = ["skill", "belt", "tool"];

const DEFAULT_SCOPE_TEMPLATE: readonly {
  kind: EntryKind;
  name: string;
  weight: number;
}[] = [
  { kind: "skill", name: "skill-core", weight: 20 },
  { kind: "skill", name: "skill-docs", weight: 15 },
  { kind: "skill", name: "skill-search", weight: 15 },
  { kind: "belt", name: "belt-release", weight: 15 },
  { kind: "belt", name: "belt-quality", weight: 10 },
  { kind: "tool", name: "tool-files", weight: 15 },
  { kind: "tool", name: "tool-notes", weight: 10 },
];

export const DEFAULT_QUERIES: readonly IndexQuery[] = [
  { text: "audit", limit: 10 },
  { text: "bundle verify", limit: 10 },
  { text: "café", limit: 10 },
  { text: "文書", limit: 10 },
  { text: "audit", filters: { kind: "skill" }, limit: 10 },
  { text: "nonexistentzzqx", limit: 10 },
];

const TOPIC_TOKENS: readonly string[] = [
  "audit",
  "bundle",
  "verify",
  "café",
  "文書",
  "ledger",
  "snapshot",
  "catalog",
  "schema",
  "report",
];

// Filler tokens are intentionally disjoint from DEFAULT_QUERIES and TOPIC_TOKENS
// (including CJK code points) so padding never changes matches or ranking.
const FILLER_SENTENCE =
  "Quartz marble basalt granite cobalt amber ochre sienna umber pewter — résumé 項目 記録. ";

function buildLongDescription(base: string): string {
  let result = base;
  while (result.length + FILLER_SENTENCE.length <= MAX_DESCRIPTION_LENGTH) {
    result += FILLER_SENTENCE;
  }
  const remaining = MAX_DESCRIPTION_LENGTH - result.length;
  if (remaining > 0) {
    // Keep strictly within MAX_DESCRIPTION_LENGTH UTF-16 code units without
    // leaving a trailing unpaired surrogate or trailing whitespace.
    let end = remaining;
    if (
      end < FILLER_SENTENCE.length &&
      FILLER_SENTENCE.charCodeAt(end - 1) >= 0xd800 &&
      FILLER_SENTENCE.charCodeAt(end - 1) <= 0xdbff &&
      FILLER_SENTENCE.charCodeAt(end) >= 0xdc00 &&
      FILLER_SENTENCE.charCodeAt(end) <= 0xdfff
    ) {
      end -= 1;
    }
    const tail = FILLER_SENTENCE.slice(0, end).trimEnd();
    if (tail.length > 0) {
      result += tail;
    }
  }
  return result.trimEnd();
}

function allocateCounts(entryCount: number): number[] {
  const totalWeight = DEFAULT_SCOPE_TEMPLATE.reduce(
    (sum, item) => sum + item.weight,
    0,
  );
  const counts = DEFAULT_SCOPE_TEMPLATE.map((item) =>
    Math.floor((entryCount * item.weight) / totalWeight),
  );
  let assigned = counts.reduce((sum, count) => sum + count, 0);
  let index = 0;
  while (assigned < entryCount) {
    counts[index % counts.length]! += 1;
    assigned += 1;
    index += 1;
  }
  return counts;
}

function makeEntry(
  id: string,
  index: number,
  kind: EntryKind,
  description: string,
): IndexEntry {
  const topicA = TOPIC_TOKENS[index % TOPIC_TOKENS.length]!;
  const topicB = TOPIC_TOKENS[(index * 3 + 1) % TOPIC_TOKENS.length]!;
  const category: Category = CATEGORIES[index % CATEGORIES.length]!;
  const padded = String(index).padStart(5, "0");
  const isPrivate = index % 10 === 0;
  const entry: IndexEntry = {
    id,
    name: `Synthetic ${kind} ${padded}`,
    description,
    version: "1.0.0",
    kind: { value: kind, origin: "stated" },
    tasks: {
      value: [{ verb: "check", object: `${topicA} item ${padded}` }],
      origin: "stated",
    },
    category: { value: category, origin: "stated" },
    useCases: { value: [`review ${topicA} entry`], origin: "worked-out" },
    provider: { value: "synthetic-fixture", origin: "stated" },
    sources: {
      value: [`https://example.test/synthetic/${kind}/${padded}`],
      origin: "stated",
    },
    sourceTags: ["synthetic", kind, topicB],
    sourceCategories: [category],
    private: isPrivate,
    mayBeSaved: true,
  };
  return checkIndexEntry(entry);
}

export function createMatchedCorpora(
  entryCount: number = DEFAULT_ENTRY_COUNT,
  queries: readonly IndexQuery[] = DEFAULT_QUERIES,
): MatchedCorpora {
  if (
    typeof entryCount !== "number" ||
    !Number.isInteger(entryCount) ||
    entryCount < 1
  ) {
    throw new TypeError("entryCount must be a positive integer");
  }
  if (!Array.isArray(queries) || queries.length === 0) {
    throw new TypeError("queries must be a non-empty array");
  }

  const counts = allocateCounts(entryCount);
  const shortScopes: ScopeReplacement[] = [];
  const longScopes: ScopeReplacement[] = [];
  let globalIndex = 0;

  for (let s = 0; s < DEFAULT_SCOPE_TEMPLATE.length; s += 1) {
    const spec = DEFAULT_SCOPE_TEMPLATE[s]!;
    const count = counts[s]!;
    if (count === 0) continue;
    const scope = `${spec.kind}:${spec.name}`;
    const shortEntries: IndexEntry[] = [];
    const longEntries: IndexEntry[] = [];

    for (let i = 0; i < count; i += 1) {
      const idx = globalIndex;
      globalIndex += 1;
      const padded = String(idx).padStart(5, "0");
      const id = `${spec.kind}:${spec.name}:${padded}`;
      const topicA = TOPIC_TOKENS[idx % TOPIC_TOKENS.length]!;
      const topicB = TOPIC_TOKENS[(idx * 3 + 1) % TOPIC_TOKENS.length]!;
      const shortDescription = `Item ${padded} for ${topicA} and ${topicB} (café 文書).`;
      const longDescription = buildLongDescription(`${shortDescription} `);
      shortEntries.push(makeEntry(id, idx, spec.kind, shortDescription));
      longEntries.push(makeEntry(id, idx, spec.kind, longDescription));
    }

    shortScopes.push({ scope, entries: shortEntries });
    longScopes.push({ scope, entries: longEntries });
  }

  return {
    entryCount,
    short: { variant: "short", entryCount, scopes: shortScopes },
    long: { variant: "long", entryCount, scopes: longScopes },
    queries: queries.map((query) => structuredClone(query)),
  };
}

export function computeDescriptionStats(
  entries: readonly IndexEntry[],
): DescriptionStats {
  if (entries.length === 0) {
    return { minChars: 0, maxChars: 0, totalChars: 0, totalUtf8Bytes: 0 };
  }
  let minChars = Number.POSITIVE_INFINITY;
  let maxChars = 0;
  let totalChars = 0;
  let totalUtf8Bytes = 0;
  for (const entry of entries) {
    const text = entry.description ?? "";
    const chars = text.length;
    if (chars < minChars) minChars = chars;
    if (chars > maxChars) maxChars = chars;
    totalChars += chars;
    totalUtf8Bytes += Buffer.byteLength(text, "utf8");
  }
  return { minChars, maxChars, totalChars, totalUtf8Bytes };
}

function sameMatched(
  a: readonly { field: string; word: string }[],
  b: readonly { field: string; word: string }[],
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i]!.field !== b[i]!.field || a[i]!.word !== b[i]!.word) return false;
  }
  return true;
}

export function assertSearchEquivalence(
  shortResults: readonly IndexSearchResult[],
  longResults: readonly IndexSearchResult[],
  queries: readonly IndexQuery[],
): EquivalenceSummary {
  if (
    shortResults.length !== longResults.length ||
    shortResults.length !== queries.length
  ) {
    throw new Error(
      `Result count mismatch: short=${shortResults.length}, long=${longResults.length}, queries=${queries.length}`,
    );
  }

  for (let i = 0; i < queries.length; i += 1) {
    const a = shortResults[i]!;
    const b = longResults[i]!;
    const label = queries[i]!.text ?? JSON.stringify(queries[i]!.filters ?? {});

    if (a.total !== b.total) {
      throw new Error(
        `Search equivalence failed for query ${i} (${label}): total ${a.total} !== ${b.total}`,
      );
    }
    if (a.nextOffset !== b.nextOffset) {
      throw new Error(
        `Search equivalence failed for query ${i} (${label}): nextOffset ${a.nextOffset} !== ${b.nextOffset}`,
      );
    }
    if (a.hits.length !== b.hits.length) {
      throw new Error(
        `Search equivalence failed for query ${i} (${label}): hits.length ${a.hits.length} !== ${b.hits.length}`,
      );
    }
    for (let h = 0; h < a.hits.length; h += 1) {
      const hitA = a.hits[h]!;
      const hitB = b.hits[h]!;
      if (hitA.id !== hitB.id) {
        throw new Error(
          `Search equivalence failed for query ${i} (${label}): hit[${h}].id ${hitA.id} !== ${hitB.id}`,
        );
      }
      if (!sameMatched(hitA.matched, hitB.matched)) {
        throw new Error(
          `Search equivalence failed for query ${i} (${label}): hit[${h}].matched differs for ${hitA.id}`,
        );
      }
    }
    if (a.hidden.total !== b.hidden.total) {
      throw new Error(
        `Search equivalence failed for query ${i} (${label}): hidden.total ${a.hidden.total} !== ${b.hidden.total}`,
      );
    }
    if (a.hidden.best.length !== b.hidden.best.length) {
      throw new Error(
        `Search equivalence failed for query ${i} (${label}): hidden.best.length ${a.hidden.best.length} !== ${b.hidden.best.length}`,
      );
    }
    for (let h = 0; h < a.hidden.best.length; h += 1) {
      if (a.hidden.best[h]!.id !== b.hidden.best[h]!.id) {
        throw new Error(
          `Search equivalence failed for query ${i} (${label}): hidden.best[${h}].id ${a.hidden.best[h]!.id} !== ${b.hidden.best[h]!.id}`,
        );
      }
    }
  }

  return { verified: true, queriesChecked: queries.length };
}

function validateCorpora(corpora: MatchedCorpora): void {
  if (corpora === null || typeof corpora !== "object") {
    throw new TypeError("corpora must be an object");
  }
  if (!Array.isArray(corpora.queries) || corpora.queries.length === 0) {
    throw new TypeError("corpora.queries must be a non-empty array");
  }
  if (corpora.short.variant !== "short" || corpora.long.variant !== "long") {
    throw new TypeError("corpora must contain short and long variants");
  }
}

async function persistAndMeasure(
  corpus: SyntheticCorpus,
  filePath: string,
  queries: readonly IndexQuery[],
  clock: () => number,
  iterations: number,
): Promise<{ measurement: CorpusMeasurement; results: IndexSearchResult[] }> {
  const index = await openLocalIndex(nodeIndexFile(filePath));
  await index.replaceScopes(corpus.scopes);

  const persistedBytes = (await stat(filePath)).size;
  const reopened = await openLocalIndex(nodeIndexFile(filePath));
  const entries = reopened.all();
  const shareableCount = reopened.shareable().length;
  const privateCount = entries.length - shareableCount;
  const descriptionStats = computeDescriptionStats(entries);

  const queryMeasurements: QueryMeasurement[] = [];
  const results: IndexSearchResult[] = [];
  let totalSearchMs = 0;

  for (let i = 0; i < queries.length; i += 1) {
    const query = queries[i]!;
    let lastResult: IndexSearchResult | undefined;
    let queryDurationMs = 0;

    for (let iter = 0; iter < iterations; iter += 1) {
      const start = clock();
      lastResult = searchIndex(entries, query);
      const end = clock();
      queryDurationMs += end - start;
    }

    totalSearchMs += queryDurationMs;
    results.push(lastResult!);
    queryMeasurements.push({
      queryIndex: i,
      text: query.text ?? "",
      ...(query.filters !== undefined ? { filters: query.filters } : {}),
      total: lastResult!.total,
      hiddenTotal: lastResult!.hidden.total,
      hitCount: lastResult!.hits.length,
      durationMs: queryDurationMs,
    });
  }

  return {
    measurement: {
      variant: corpus.variant,
      persistedBytes,
      entryCount: entries.length,
      shareableCount,
      privateCount,
      descriptionStats,
      totalSearchMs,
      meanSearchMs:
        queries.length > 0 ? totalSearchMs / (queries.length * iterations) : 0,
      queries: queryMeasurements,
    },
    results,
  };
}

export async function runLongDescriptionProfile(
  corpora: MatchedCorpora,
  options: ProfileOptions = {},
): Promise<LongDescriptionProfileResult> {
  validateCorpora(corpora);
  const queries = options.queries ?? corpora.queries;
  if (!Array.isArray(queries) || queries.length === 0) {
    throw new TypeError("queries must be a non-empty array");
  }
  const clock = options.clock ?? (() => performance.now());
  if (typeof clock !== "function") {
    throw new TypeError("clock must be a function");
  }
  const iterations = options.iterations ?? 1;
  if (
    typeof iterations !== "number" ||
    !Number.isInteger(iterations) ||
    iterations < 1
  ) {
    throw new TypeError("iterations must be a positive integer");
  }

  const rawTempRoot = options.tempRoot ?? os.tmpdir();
  const tempRoot = await realpath(rawTempRoot);
  const dir = await realpath(
    await mkdtemp(path.join(tempRoot, "ct-index-long-desc-")),
  );

  try {
    const shortPath = path.join(dir, "short.json");
    const longPath = path.join(dir, "long.json");

    const shortRun = await persistAndMeasure(
      corpora.short,
      shortPath,
      queries,
      clock,
      iterations,
    );
    const longRun = await persistAndMeasure(
      corpora.long,
      longPath,
      queries,
      clock,
      iterations,
    );

    const equivalence = assertSearchEquivalence(
      shortRun.results,
      longRun.results,
      queries,
    );

    return {
      entryCount: corpora.entryCount,
      iterations,
      short: shortRun.measurement,
      long: longRun.measurement,
      equivalence,
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export function formatLongDescriptionProfileMarkdown(
  result: LongDescriptionProfileResult,
): string {
  const lines = [
    "# Local index long-description profile",
    "",
    "HOLD pending #183, #72, #75. Offline synthetic corpora with matched IDs, scopes, tasks, and search terms.",
    "",
    `- Requested entries: ${result.entryCount}`,
    `- Query iterations: ${result.iterations}`,
    `- Result equivalence verified: yes (${result.equivalence.queriesChecked} queries checked)`,
    "",
    "| Corpus | Entries | Shareable | Private | Persisted bytes | Min desc chars | Max desc chars | Total desc UTF-8 bytes | Total search (ms) | Mean query (ms) |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    `| short | ${result.short.entryCount} | ${result.short.shareableCount} | ${result.short.privateCount} | ${result.short.persistedBytes} | ${result.short.descriptionStats.minChars} | ${result.short.descriptionStats.maxChars} | ${result.short.descriptionStats.totalUtf8Bytes} | ${result.short.totalSearchMs.toFixed(3)} | ${result.short.meanSearchMs.toFixed(3)} |`,
    `| long | ${result.long.entryCount} | ${result.long.shareableCount} | ${result.long.privateCount} | ${result.long.persistedBytes} | ${result.long.descriptionStats.minChars} | ${result.long.descriptionStats.maxChars} | ${result.long.descriptionStats.totalUtf8Bytes} | ${result.long.totalSearchMs.toFixed(3)} | ${result.long.meanSearchMs.toFixed(3)} |`,
    "",
    "## Per-query breakdown",
    "",
    "| # | Query | Filters | Matches | Hidden | Short (ms) | Long (ms) |",
    "| ---: | --- | --- | ---: | ---: | ---: | ---: |",
  ];

  for (let i = 0; i < result.short.queries.length; i += 1) {
    const s = result.short.queries[i]!;
    const l = result.long.queries[i]!;
    const filterText = s.filters ? JSON.stringify(s.filters) : "none";
    lines.push(
      `| ${i} | ${s.text} | ${filterText} | ${s.total} | ${s.hiddenTotal} | ${s.durationMs.toFixed(3)} | ${l.durationMs.toFixed(3)} |`,
    );
  }

  lines.push(
    "",
    "Note: Timings reflect this single local run only, with no timing thresholds or claims about other machines.",
  );
  return `${lines.join("\n")}\n`;
}

export function parseCliArgs(args: readonly string[]): {
  entryCount?: number;
  json: boolean;
  help: boolean;
} {
  let entryCount: number | undefined;
  let json = false;
  let help = false;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg === "--run-10000") {
      entryCount = DEFAULT_ENTRY_COUNT;
    } else if (arg === "--json") {
      json = true;
    } else if (arg === "--help" || arg === "-h") {
      help = true;
    } else if (arg === "--entries") {
      const next = args[i + 1];
      if (next === undefined || !/^\d+$/.test(next)) {
        throw new TypeError("--entries requires a positive integer");
      }
      entryCount = Number(next);
      if (!Number.isInteger(entryCount) || entryCount < 1) {
        throw new TypeError("--entries requires a positive integer");
      }
      i += 1;
    } else {
      throw new TypeError(`Unknown argument: ${arg}`);
    }
  }

  return { entryCount, json, help };
}

function usageText(): string {
  return [
    "Usage: node --experimental-strip-types experiments/index-long-description-profile.ts (--run-10000 | --entries <N>) [--json]",
    "The large 10,000-entry run is explicit; pass --run-10000 to run it.",
    "",
  ].join("\n");
}

async function main(): Promise<void> {
  const parsed = parseCliArgs(process.argv.slice(2));
  if (parsed.help) {
    process.stdout.write(usageText());
    return;
  }
  if (parsed.entryCount === undefined) {
    process.stderr.write(usageText());
    process.exitCode = 1;
    return;
  }
  const corpora = createMatchedCorpora(parsed.entryCount);
  const result = await runLongDescriptionProfile(corpora);
  if (parsed.json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    process.stdout.write(formatLongDescriptionProfileMarkdown(result));
  }
}

const currentFile = path.resolve(fileURLToPath(import.meta.url));
const entryFile = process.argv[1] ? path.resolve(process.argv[1]) : "";
if (entryFile === currentFile) {
  await main();
}

export { ENTRY_KINDS };
