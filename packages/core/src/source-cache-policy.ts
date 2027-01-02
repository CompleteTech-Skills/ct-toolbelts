import type {
  Connector,
  SearchInput,
  SourceListing,
} from "../../connectors/src/connector-contract.ts";
import type {
  SourceEntry,
  SourceState,
} from "../../connectors/src/source-list.ts";
import { createCachedSourceSearch } from "./cached-source-search.ts";
import type { SearchSource } from "./parallel-search.ts";
import type { SearchCache, SourcePolicy } from "./search-cache.ts";

export type SourceCachePolicyOptions = {
  /** Active source state; only enabled entries in `state.list.sources` are used. */
  state: SourceState;
  /** Already-supplied connectors to wrap with per-site cache policies. */
  connectors: readonly Connector[];
  /** Shared cache instance supplied by the caller. */
  cache: SearchCache;
  /** Caller-provided cache lifetime in milliseconds. */
  keepMs: number;
};

function checkKeepMs(keepMs: number): void {
  if (!Number.isFinite(keepMs) || keepMs < 0) {
    throw new RangeError("keepMs must be a finite non-negative number");
  }
}

/**
 * Map an active source entry's storage and quota settings to a `SourcePolicy`
 * using the caller-provided cache lifetime without inventing a daily limit.
 */
export function toSourcePolicy(
  entry: SourceEntry,
  keepMs: number,
): SourcePolicy {
  checkKeepMs(keepMs);
  if (entry === null || typeof entry !== "object") {
    throw new TypeError("entry must be an object");
  }
  if (typeof entry.saveResults !== "boolean") {
    throw new TypeError("entry.saveResults must be a boolean");
  }
  if (
    entry.dailyLimit !== undefined &&
    (!Number.isSafeInteger(entry.dailyLimit) || entry.dailyLimit <= 0)
  ) {
    throw new RangeError("entry.dailyLimit must be a positive safe integer");
  }
  return {
    saveToDisk: entry.saveResults,
    keepMs,
    ...(entry.dailyLimit === undefined ? {} : { dailyLimit: entry.dailyLimit }),
  };
}

/**
 * Connect the active source list's per-site settings to
 * `createCachedSourceSearch` using caller-supplied connectors, cache instance,
 * and cache lifetime.
 *
 * Disabled entries, unaccepted additions in `state.waiting`, and connectors
 * without a matching active enabled entry are excluded.
 */
export function createCachedSourceSearches(
  options: SourceCachePolicyOptions,
): SearchSource<SearchInput, SourceListing>[] {
  if (options === null || typeof options !== "object") {
    throw new TypeError("options must be an object");
  }
  checkKeepMs(options.keepMs);
  if (
    options.state === null ||
    typeof options.state !== "object" ||
    options.state.list === null ||
    typeof options.state.list !== "object" ||
    !Array.isArray(options.state.list.sources)
  ) {
    throw new TypeError("state must contain a valid active source list");
  }
  if (!Array.isArray(options.connectors)) {
    throw new TypeError("connectors must be an array");
  }

  const activeById = new Map<string, SourceEntry>();
  for (const entry of options.state.list.sources) {
    if (activeById.has(entry.id)) {
      throw new RangeError(`Duplicate active source id: ${entry.id}`);
    }
    activeById.set(entry.id, entry);
  }

  const seenConnectors = new Set<string>();
  const sources: SearchSource<SearchInput, SourceListing>[] = [];
  for (const connector of options.connectors) {
    if (seenConnectors.has(connector.source)) {
      throw new RangeError(`Duplicate connector source: ${connector.source}`);
    }
    seenConnectors.add(connector.source);

    const entry = activeById.get(connector.source);
    if (!entry || !entry.enabled) continue;

    sources.push(
      createCachedSourceSearch(
        connector,
        options.cache,
        toSourcePolicy(entry, options.keepMs),
      ),
    );
  }
  return sources;
}
