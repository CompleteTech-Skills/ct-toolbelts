import { deepStrictEqual } from "node:assert";
import { mkdtemp, realpath, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import {
  checkIndexEntry,
  type IndexEntry,
} from "../packages/core/src/index-entry.ts";
import {
  searchIndex,
  type IndexQuery,
} from "../packages/core/src/index-search.ts";
import {
  nodeIndexFile,
  openLocalIndex,
  type ScopeReplacement,
} from "../packages/core/src/local-index.ts";

export const DEFAULT_ENTRY_COUNT = 10_000;
export const DEFAULT_DESCRIPTION_CODE_POINTS = 120;
export const DEFAULT_UNSAVED_EVERY = 10;
export const MAX_DESCRIPTION_CODE_POINTS = 2000;

export const CORPUS_VARIANTS = [
  "plain",
  "quoted",
  "backslash",
  "multibyte",
] as const;

export type CorpusVariant = (typeof CORPUS_VARIANTS)[number];

export type EntryByteAccounting = {
  descriptionCodePoints: number;
  descriptionUtf8Bytes: number;
  descriptionJsonEscapedBytes: number;
  totalValueUtf8Bytes: number;
  totalValueJsonEscapedBytes: number;
};

export type SplitByteCount = {
  all: number;
  persisted: number;
  unsaved: number;
};

export type QueryTiming = {
  label: string;
  query: IndexQuery;
  total: number;
  hitCount: number;
  elapsedMs: number;
};

export type CorpusMeasurement = {
  variant: CorpusVariant;
  inputCount: number;
  acceptedCount: number;
  expectedPersistedCount: number;
  expectedUnsavedCount: number;
  reopenedCount: number;
  unsavedOmittedOnReopen: number;
  persistedMatchedExact: boolean;
  descriptionCodePoints: number;
  descriptionUtf8Bytes: SplitByteCount;
  descriptionEscapingOverheadBytes: SplitByteCount;
  inputValueUtf8Bytes: SplitByteCount;
  inputValueEscapingOverheadBytes: SplitByteCount;
  persistedBytes: number;
  deltaVsPlainBytes: number;
  queries: QueryTiming[];
};

export type TextEscapingReport = {
  entryCount: number;
  descriptionCodePoints: number;
  unsavedEvery: number;
  scopeCount: number;
  corpora: CorpusMeasurement[];
};

export type BuildCorpusOptions = {
  entryCount?: number;
  descriptionCodePoints?: number;
  unsavedEvery?: number;
};

export type ExperimentOptions = BuildCorpusOptions & {
  tempRoot?: string;
  clock?: () => number;
  queries?: readonly { label: string; query: IndexQuery }[];
};

export type CliOptions = {
  entryCount: number;
  descriptionCodePoints: number;
  unsavedEvery: number;
  json: boolean;
};

const SCOPE_BY_KIND = {
  skill: "scope:skills",
  belt: "scope:belts",
  tool: "scope:tools",
} as const;

const DEFAULT_QUERIES: readonly { label: string; query: IndexQuery }[] = [
  { label: "task-filter", query: { filters: { task: "measure" }, limit: 20 } },
  {
    label: "text-storage",
    query: { text: "storage", filters: { kind: "skill" }, limit: 20 },
  },
];

const VARIANT_PATTERN: Record<CorpusVariant, string> = {
  plain: "abcdefghijklmnop",
  quoted: '"',
  backslash: "\\",
  multibyte: "文書記録",
};

/** Count Unicode scalar values (code points) in a string. */
export function codePointLength(value: string): number {
  let count = 0;
  for (const _ of value) count += 1;
  return count;
}

/** Return the exact UTF-8 byte length of a string. */
export function utf8ByteLength(value: string): number {
  return Buffer.byteLength(value, "utf8");
}

/** Return the UTF-8 byte length of a string after JSON string serialization. */
export function jsonEncodedStringBytes(value: string): number {
  return Buffer.byteLength(JSON.stringify(value), "utf8");
}

/** Return extra UTF-8 bytes added by JSON escaping, excluding the two quote delimiters. */
export function jsonEscapingOverheadBytes(value: string): number {
  return jsonEncodedStringBytes(value) - utf8ByteLength(value) - 2;
}

function makeFixedCodePointText(
  variant: CorpusVariant,
  targetCodePoints: number,
): string {
  const unit = VARIANT_PATTERN[variant];
  const unitPoints = codePointLength(unit);
  const repeats = Math.ceil(targetCodePoints / unitPoints);
  const combined = unit.repeat(repeats);
  const points: string[] = [];
  for (const point of combined) {
    points.push(point);
    if (points.length === targetCodePoints) break;
  }
  return points.join("");
}

function collectStringValues(value: unknown, out: string[]): void {
  if (typeof value === "string") {
    out.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectStringValues(item, out);
    return;
  }
  if (value !== null && typeof value === "object") {
    for (const key of Object.keys(value)) {
      collectStringValues((value as Record<string, unknown>)[key], out);
    }
  }
}

/** Compute UTF-8 and JSON-escaping byte totals for all string values in an index entry. */
export function computeEntryInputBytes(entry: IndexEntry): EntryByteAccounting {
  const description = entry.description ?? "";
  const values: string[] = [];
  collectStringValues(entry, values);
  let totalValueUtf8Bytes = 0;
  let totalValueJsonEscapedBytes = 0;
  for (const value of values) {
    totalValueUtf8Bytes += utf8ByteLength(value);
    totalValueJsonEscapedBytes += jsonEscapingOverheadBytes(value);
  }
  return {
    descriptionCodePoints: codePointLength(description),
    descriptionUtf8Bytes: utf8ByteLength(description),
    descriptionJsonEscapedBytes: jsonEscapingOverheadBytes(description),
    totalValueUtf8Bytes,
    totalValueJsonEscapedBytes,
  };
}

function validateOptions(options: BuildCorpusOptions): {
  entryCount: number;
  descriptionCodePoints: number;
  unsavedEvery: number;
} {
  const entryCount = options.entryCount ?? DEFAULT_ENTRY_COUNT;
  const descriptionCodePoints =
    options.descriptionCodePoints ?? DEFAULT_DESCRIPTION_CODE_POINTS;
  const unsavedEvery = options.unsavedEvery ?? DEFAULT_UNSAVED_EVERY;

  if (!Number.isSafeInteger(entryCount) || entryCount < 1) {
    throw new RangeError("entryCount must be a positive integer");
  }
  if (
    !Number.isSafeInteger(descriptionCodePoints) ||
    descriptionCodePoints < 1 ||
    descriptionCodePoints > MAX_DESCRIPTION_CODE_POINTS
  ) {
    throw new RangeError(
      `descriptionCodePoints must be an integer from 1 to ${MAX_DESCRIPTION_CODE_POINTS}`,
    );
  }
  if (
    !Number.isSafeInteger(unsavedEvery) ||
    unsavedEvery < 0 ||
    unsavedEvery === 1
  ) {
    throw new RangeError("unsavedEvery must be 0 or an integer >= 2");
  }
  return { entryCount, descriptionCodePoints, unsavedEvery };
}

/** Build a deterministic corpus with fixed scope layout and exact description code-point length. */
export function buildCorpus(
  variant: CorpusVariant,
  options: BuildCorpusOptions = {},
): {
  variant: CorpusVariant;
  scopes: ScopeReplacement[];
  entries: IndexEntry[];
} {
  const { entryCount, descriptionCodePoints, unsavedEvery } =
    validateOptions(options);
  const description = makeFixedCodePointText(variant, descriptionCodePoints);
  const byScope = new Map<string, IndexEntry[]>([
    [SCOPE_BY_KIND.skill, []],
    [SCOPE_BY_KIND.belt, []],
    [SCOPE_BY_KIND.tool, []],
  ]);
  const entries: IndexEntry[] = [];

  for (let index = 0; index < entryCount; index += 1) {
    const kind = index % 3 === 0 ? "skill" : index % 3 === 1 ? "belt" : "tool";
    const mayBeSaved = unsavedEvery === 0 ? true : index % unsavedEvery !== 0;
    const padded = String(index).padStart(5, "0");
    const entry = checkIndexEntry({
      id: `${kind}:escape-${padded}`,
      name: `Storage sample item ${padded}`,
      description,
      version: "1.0.0",
      kind: { value: kind, origin: "stated" },
      category: {
        value: index % 2 === 0 ? "data-and-analysis" : "software-development",
        origin: "stated",
      },
      tasks: {
        value: [{ verb: "measure", object: "storage" }],
        origin: "stated",
      },
      useCases: { value: ["disk footprint comparison"], origin: "stated" },
      sources: { value: ["synthetic-offline"], origin: "stated" },
      sourceTags: ["storage", kind],
      private: false,
      mayBeSaved,
    });
    byScope.get(SCOPE_BY_KIND[kind])!.push(entry);
    entries.push(entry);
  }

  const scopes: ScopeReplacement[] = [
    { scope: SCOPE_BY_KIND.skill, entries: byScope.get(SCOPE_BY_KIND.skill)! },
    { scope: SCOPE_BY_KIND.belt, entries: byScope.get(SCOPE_BY_KIND.belt)! },
    { scope: SCOPE_BY_KIND.tool, entries: byScope.get(SCOPE_BY_KIND.tool)! },
  ].filter((scope) => scope.entries.length > 0);

  return { variant, scopes, entries };
}

function summarizeInputBytes(entries: readonly IndexEntry[]): {
  descriptionUtf8Bytes: SplitByteCount;
  descriptionEscapingOverheadBytes: SplitByteCount;
  inputValueUtf8Bytes: SplitByteCount;
  inputValueEscapingOverheadBytes: SplitByteCount;
} {
  const descriptionUtf8Bytes: SplitByteCount = {
    all: 0,
    persisted: 0,
    unsaved: 0,
  };
  const descriptionEscapingOverheadBytes: SplitByteCount = {
    all: 0,
    persisted: 0,
    unsaved: 0,
  };
  const inputValueUtf8Bytes: SplitByteCount = {
    all: 0,
    persisted: 0,
    unsaved: 0,
  };
  const inputValueEscapingOverheadBytes: SplitByteCount = {
    all: 0,
    persisted: 0,
    unsaved: 0,
  };

  for (const entry of entries) {
    const accounting = computeEntryInputBytes(entry);
    const bucket = entry.mayBeSaved ? "persisted" : "unsaved";

    descriptionUtf8Bytes.all += accounting.descriptionUtf8Bytes;
    descriptionUtf8Bytes[bucket] += accounting.descriptionUtf8Bytes;

    descriptionEscapingOverheadBytes.all +=
      accounting.descriptionJsonEscapedBytes;
    descriptionEscapingOverheadBytes[bucket] +=
      accounting.descriptionJsonEscapedBytes;

    inputValueUtf8Bytes.all += accounting.totalValueUtf8Bytes;
    inputValueUtf8Bytes[bucket] += accounting.totalValueUtf8Bytes;

    inputValueEscapingOverheadBytes.all +=
      accounting.totalValueJsonEscapedBytes;
    inputValueEscapingOverheadBytes[bucket] +=
      accounting.totalValueJsonEscapedBytes;
  }

  return {
    descriptionUtf8Bytes,
    descriptionEscapingOverheadBytes,
    inputValueUtf8Bytes,
    inputValueEscapingOverheadBytes,
  };
}

/** Run the offline text-escaping storage experiment using the real local index writer. */
export async function runTextEscapingExperiment(
  options: ExperimentOptions = {},
): Promise<TextEscapingReport> {
  const { entryCount, descriptionCodePoints, unsavedEvery } =
    validateOptions(options);
  const clock = options.clock ?? (() => performance.now());
  const queries = options.queries ?? DEFAULT_QUERIES;

  const baseTemp = options.tempRoot
    ? await realpath(options.tempRoot)
    : await realpath(os.tmpdir());
  const workDir = await realpath(
    await mkdtemp(path.join(baseTemp, "ct-index-text-escaping-")),
  );

  try {
    const corpora: CorpusMeasurement[] = [];
    let plainPersistedBytes = 0;
    let scopeCount = 0;

    for (const variant of CORPUS_VARIANTS) {
      const corpus = buildCorpus(variant, {
        entryCount,
        descriptionCodePoints,
        unsavedEvery,
      });
      scopeCount = corpus.scopes.length;
      const byteTotals = summarizeInputBytes(corpus.entries);
      const expectedPersisted = corpus.entries.filter(
        (entry) => entry.mayBeSaved,
      );
      const expectedUnsaved = corpus.entries.filter(
        (entry) => !entry.mayBeSaved,
      );

      const filename = path.join(workDir, `index-${variant}.json`);
      const index = await openLocalIndex(nodeIndexFile(filename));
      await index.replaceScopes(corpus.scopes);

      const acceptedEntries = index.all();
      const persistedBytes = (await stat(filename)).size;
      if (variant === "plain") plainPersistedBytes = persistedBytes;

      const reopened = await openLocalIndex(nodeIndexFile(filename));
      const reopenedEntries = reopened.all();
      const reopenedById = new Map(
        reopenedEntries.map((entry) => [entry.id, entry]),
      );

      let unsavedOmittedOnReopen = 0;
      for (const unsaved of expectedUnsaved) {
        if (!reopenedById.has(unsaved.id)) unsavedOmittedOnReopen += 1;
      }

      let persistedMatchedExact =
        reopenedEntries.length === expectedPersisted.length;
      if (persistedMatchedExact) {
        for (const expected of expectedPersisted) {
          const actual = reopenedById.get(expected.id);
          if (!actual) {
            persistedMatchedExact = false;
            break;
          }
          try {
            deepStrictEqual(actual, expected);
          } catch {
            persistedMatchedExact = false;
            break;
          }
        }
      }

      const queryTimings: QueryTiming[] = queries.map(({ label, query }) => {
        const started = clock();
        const result = searchIndex(reopenedEntries, query);
        const elapsedMs = clock() - started;
        return {
          label,
          query,
          total: result.total,
          hitCount: result.hits.length,
          elapsedMs,
        };
      });

      corpora.push({
        variant,
        inputCount: corpus.entries.length,
        acceptedCount: acceptedEntries.length,
        expectedPersistedCount: expectedPersisted.length,
        expectedUnsavedCount: expectedUnsaved.length,
        reopenedCount: reopenedEntries.length,
        unsavedOmittedOnReopen,
        persistedMatchedExact,
        descriptionCodePoints,
        ...byteTotals,
        persistedBytes,
        deltaVsPlainBytes: persistedBytes - plainPersistedBytes,
        queries: queryTimings,
      });
    }

    return {
      entryCount,
      descriptionCodePoints,
      unsavedEvery,
      scopeCount,
      corpora,
    };
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

function parsePositiveInt(raw: string | undefined, flag: string): number {
  if (raw === undefined || !/^\d+$/.test(raw)) {
    throw new RangeError(`${flag} requires a non-negative integer`);
  }
  return Number.parseInt(raw, 10);
}

/** Parse CLI arguments for the offline experiment script. */
export function parseCliArgs(args: readonly string[]): CliOptions {
  let entryCount = DEFAULT_ENTRY_COUNT;
  let descriptionCodePoints = DEFAULT_DESCRIPTION_CODE_POINTS;
  let unsavedEvery = DEFAULT_UNSAVED_EVERY;
  let json = false;

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--json") {
      json = true;
    } else if (arg === "--entries") {
      entryCount = parsePositiveInt(args[index + 1], arg);
      index += 1;
    } else if (arg === "--description-code-points") {
      descriptionCodePoints = parsePositiveInt(args[index + 1], arg);
      index += 1;
    } else if (arg === "--unsaved-every") {
      unsavedEvery = parsePositiveInt(args[index + 1], arg);
      index += 1;
    } else {
      throw new RangeError(`unknown argument: ${arg}`);
    }
  }

  validateOptions({ entryCount, descriptionCodePoints, unsavedEvery });
  return { entryCount, descriptionCodePoints, unsavedEvery, json };
}

/** Format a human-readable Markdown summary of the experiment report. */
export function formatReportMarkdown(report: TextEscapingReport): string {
  const lines: string[] = [
    `# Index storage text escaping experiment`,
    ``,
    `- Entries per corpus: ${report.entryCount}`,
    `- Description length: ${report.descriptionCodePoints} code points`,
    `- Unsaved cadence: ${report.unsavedEvery === 0 ? "none" : `every ${report.unsavedEvery}th entry`}`,
    `- Scopes: ${report.scopeCount}`,
    ``,
    `| Corpus | Accepted | Reopened | Unsaved omitted | Exact parity | Input value UTF-8 bytes (persisted / all) | Description escaping bytes (persisted) | File bytes | Delta vs plain | Query ms |`,
    `| --- | ---: | ---: | ---: | --- | ---: | ---: | ---: | ---: | --- |`,
  ];

  for (const item of report.corpora) {
    const querySummary = item.queries
      .map((q) => `${q.label}=${q.elapsedMs.toFixed(2)}ms (${q.total})`)
      .join(", ");
    lines.push(
      `| ${item.variant} | ${item.acceptedCount} | ${item.reopenedCount} | ${item.unsavedOmittedOnReopen} | ${item.persistedMatchedExact ? "yes" : "no"} | ${item.inputValueUtf8Bytes.persisted} / ${item.inputValueUtf8Bytes.all} | ${item.descriptionEscapingOverheadBytes.persisted} | ${item.persistedBytes} | ${item.deltaVsPlainBytes >= 0 ? "+" : ""}${item.deltaVsPlainBytes} | ${querySummary} |`,
    );
  }

  return `${lines.join("\n")}\n`;
}

const isMain =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const cli = parseCliArgs(process.argv.slice(2));
  const report = await runTextEscapingExperiment({
    entryCount: cli.entryCount,
    descriptionCodePoints: cli.descriptionCodePoints,
    unsavedEvery: cli.unsavedEvery,
  });
  process.stdout.write(
    cli.json
      ? `${JSON.stringify(report, null, 2)}\n`
      : formatReportMarkdown(report),
  );
}
