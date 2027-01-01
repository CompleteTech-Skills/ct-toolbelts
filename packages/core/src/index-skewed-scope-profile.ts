import { mkdtemp, realpath, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { checkIndexEntry, type IndexEntry } from "./index-entry.ts";
import { searchIndex } from "./index-search.ts";
import { nodeIndexFile, openLocalIndex } from "./local-index.ts";

export type IndexSkewedScopeProfileOptions = {
  entryCount?: number;
  scopeCount?: number;
  now?: () => number;
};

export type IndexSkewedScopeLayoutResult = {
  layout: "balanced" | "concentrated";
  initialScopeSizes: number[];
  finalScopeSizes: number[];
  affectedScopeSizeBefore: number;
  affectedScopeSizeAfter: number;
  replacedEntries: number;
  elapsedMs: {
    seed: number;
    initialReopen: number;
    initialSearches: number;
    replace: number;
    finalReopen: number;
    finalSearches: number;
  };
  serializedBytes: { initial: number; final: number };
  hitCounts: { initial: number[]; final: number[] };
  currentVersionsVerified: boolean;
  retiredVersionsAbsent: boolean;
  queryResultsEquivalent: boolean;
};

export type IndexSkewedScopeProfile = {
  entryCount: number;
  scopeCount: number;
  replacementCount: number;
  layouts: IndexSkewedScopeLayoutResult[];
};

const mark = <T>(value: T) => ({ value, origin: "stated" as const });

function validateCount(value: number, field: string, minimum: number): void {
  if (!Number.isSafeInteger(value) || value < minimum) {
    throw new RangeError(`${field} must be an integer at least ${minimum}`);
  }
}

function makeEntry(number: number, version: string): IndexEntry {
  return checkIndexEntry({
    id: `skill:skew-profile:${String(number).padStart(6, "0")}`,
    name: `Synthetic inventory entry ${number}`,
    description: `Offline scope profile item ${number}`,
    version,
    kind: mark(number % 2 === 0 ? "skill" : "tool"),
    tasks: mark([
      {
        verb: number % 5 === 0 ? "rotate" : "inspect",
        object: number % 5 === 0 ? "archive keys" : `record ${number}`,
      },
    ]),
    category: mark(number % 5 === 0 ? "security" : "data-and-analysis"),
    useCases: mark([
      number % 5 === 0
        ? "vault credential rotation"
        : `sample review ${number}`,
    ]),
    sources: mark(["offline-profile"]),
    sourceTags: [number % 5 === 0 ? "vault" : "sample"],
    private: false,
    mayBeSaved: true,
  });
}

function querySignatures(entries: readonly IndexEntry[]): {
  totals: number[];
  signatures: string[];
} {
  const results = [
    searchIndex(entries, { filters: { task: "inspect" }, limit: 50 }),
    searchIndex(entries, {
      filters: {
        kind: "tool",
        category: "security",
        task: "rotate",
        useCase: "vault",
      },
      limit: 50,
    }),
  ];
  return {
    totals: results.map(({ total }) => total),
    signatures: results.map(({ total, hits }) =>
      JSON.stringify({
        total,
        hits: hits.map(({ id, line }) => ({ id, line })),
      }),
    ),
  };
}

async function profileLayout(
  layout: "balanced" | "concentrated",
  entryCount: number,
  scopeCount: number,
  replacementCount: number,
  now: () => number,
): Promise<IndexSkewedScopeLayoutResult> {
  const root = await mkdtemp(
    path.join(await realpath(os.tmpdir()), "ct-index-skew-profile-"),
  );
  const filename = path.join(root, "index.json");
  const file = nodeIndexFile(filename);
  const scopes = Array.from(
    { length: scopeCount },
    (_, index) => `profile:${index}`,
  );
  const assignments = new Map<number, string>();
  const groups = scopes.map(() => [] as IndexEntry[]);
  const concentratedCount = Math.ceil(entryCount * 0.7);
  for (let number = 0; number < entryCount; number++) {
    const scopeIndex =
      layout === "balanced"
        ? number % scopeCount
        : number < concentratedCount
          ? 0
          : 1 + ((number - concentratedCount) % (scopeCount - 1));
    assignments.set(number, scopes[scopeIndex]!);
    groups[scopeIndex]!.push(makeEntry(number, "1.0.0"));
  }
  const initialScopeSizes = groups.map((group) => group.length);
  const largestScopeIndex = initialScopeSizes.indexOf(
    Math.max(...initialScopeSizes),
  );
  const targetScope = scopes[largestScopeIndex]!;
  const targetNumbers = [...assignments]
    .filter(([, scope]) => scope === targetScope)
    .map(([number]) => number)
    .slice(0, replacementCount);
  const replacementEntries = targetNumbers.map((number) =>
    makeEntry(number, "2.0.0"),
  );
  const targetNumberSet = new Set(targetNumbers);
  const refreshedScopeEntries = groups[largestScopeIndex]!.map((entry) =>
    targetNumberSet.has(Number(entry.id.split(":").at(-1)))
      ? makeEntry(Number(entry.id.split(":").at(-1)), "2.0.0")
      : entry,
  );
  const elapsedMs: IndexSkewedScopeLayoutResult["elapsedMs"] = {
    seed: 0,
    initialReopen: 0,
    initialSearches: 0,
    replace: 0,
    finalReopen: 0,
    finalSearches: 0,
  };
  const timed = async <T>(
    operation: () => Promise<T>,
    key: keyof typeof elapsedMs,
  ) => {
    const start = now();
    const value = await operation();
    elapsedMs[key] = now() - start;
    return value;
  };

  try {
    const writer = await openLocalIndex(file);
    await timed(
      () =>
        writer.replaceScopes(
          scopes.map((scope, index) => ({ scope, entries: groups[index]! })),
        ),
      "seed",
    );
    const initialBytes = (await stat(filename)).size;
    const initialIndex = await timed(
      () => openLocalIndex(file),
      "initialReopen",
    );
    const initialSearch = await timed(
      async () => querySignatures(initialIndex.all()),
      "initialSearches",
    );
    const oldEntries = replacementEntries.map((entry) => ({
      ...entry,
      version: "1.0.0",
    }));
    await timed(
      () => initialIndex.refresh(targetScope, refreshedScopeEntries),
      "replace",
    );
    const finalIndex = await timed(() => openLocalIndex(file), "finalReopen");
    const finalBytes = (await stat(filename)).size;
    const finalSearch = await timed(
      async () => querySignatures(finalIndex.all()),
      "finalSearches",
    );
    const finalEntries = finalIndex.all();
    const byId = new Map(finalEntries.map((entry) => [entry.id, entry]));
    const currentVersionsVerified = replacementEntries.every(
      (entry) => byId.get(entry.id)?.version === "2.0.0",
    );
    const retiredVersionsAbsent = oldEntries.every((entry) => {
      const current = byId.get(entry.id);
      return current === undefined || current.version !== "1.0.0";
    });
    const finalScopeSizes = scopes.map(
      (scope) =>
        finalEntries.filter((entry) => {
          const number = Number(entry.id.split(":").at(-1));
          return assignments.get(number) === scope;
        }).length,
    );
    const affectedScopeSizeBefore = initialScopeSizes[largestScopeIndex]!;
    const affectedScopeSizeAfter = finalScopeSizes[largestScopeIndex]!;
    const queryResultsEquivalent =
      initialSearch.signatures.every(
        (signature, index) => signature === finalSearch.signatures[index],
      ) &&
      finalEntries.length === entryCount &&
      currentVersionsVerified &&
      retiredVersionsAbsent;
    if (!queryResultsEquivalent) {
      throw new Error(
        `${layout} profile failed verification: count=${finalEntries.length}, current=${currentVersionsVerified}, retired=${retiredVersionsAbsent}, queries=${initialSearch.signatures.map((signature, index) => signature === finalSearch.signatures[index])}`,
      );
    }
    return {
      layout,
      initialScopeSizes,
      finalScopeSizes,
      affectedScopeSizeBefore,
      affectedScopeSizeAfter,
      replacedEntries: replacementEntries.length,
      elapsedMs,
      serializedBytes: { initial: initialBytes, final: finalBytes },
      hitCounts: { initial: initialSearch.totals, final: finalSearch.totals },
      currentVersionsVerified,
      retiredVersionsAbsent,
      queryResultsEquivalent,
    };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

export async function runIndexSkewedScopeProfile(
  options: IndexSkewedScopeProfileOptions = {},
): Promise<IndexSkewedScopeProfile> {
  const entryCount = options.entryCount ?? 10_000;
  const scopeCount = options.scopeCount ?? 10;
  const now = options.now ?? (() => performance.now());
  validateCount(entryCount, "entryCount", 1);
  validateCount(scopeCount, "scopeCount", 2);
  if (entryCount < scopeCount) {
    throw new RangeError("entryCount must be at least scopeCount");
  }
  if (typeof now !== "function") throw new TypeError("now must be a function");
  const largestConcentratedScope = Math.ceil(entryCount * 0.7);
  const largestBalancedScope = Math.ceil(entryCount / scopeCount);
  const replacementCount = Math.max(
    1,
    Math.min(largestBalancedScope, Math.floor(largestConcentratedScope * 0.1)),
  );
  const layouts = [];
  for (const layout of ["balanced", "concentrated"] as const) {
    layouts.push(
      await profileLayout(
        layout,
        entryCount,
        scopeCount,
        replacementCount,
        now,
      ),
    );
  }
  return { entryCount, scopeCount, replacementCount, layouts };
}
