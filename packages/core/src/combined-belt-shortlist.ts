import type { IndexEntry } from "./index-entry.ts";
import type { FieldMatch, IndexFilters, IndexQuery } from "./index-search.ts";
import type {
  BeltLibraryReader,
  UnreadableLibraryBelt,
} from "./library-search-snapshot.ts";
import type { LocalIndex } from "./local-index.ts";
import { startLocalQuery } from "./local-query-pages.ts";
import {
  discoverBelts,
  type BeltDiscoveryResult,
  type PublicBeltIndexReader,
  type PublicDataFreshness,
} from "./offline-belt-discovery.ts";
import type { BeltSource } from "./belt-search.ts";

export type CombinedBeltShortlistOptions = {
  /** Short task needs passed to discoverBelts. */
  needs: readonly string[];
  /** Personal belt library reader passed to discoverBelts. */
  library: BeltLibraryReader;
  /** Optional public belt index reader passed to discoverBelts. */
  publicIndex?: PublicBeltIndexReader;
  /** Whether to request a fresh public index download via discoverBelts. */
  refreshPublic?: boolean;
  /** Page size passed to discoverBelts for its local library snapshot search. */
  localPageSize?: number;
  /** Local index queried via startLocalQuery for single skills and tools. */
  localIndex: Pick<LocalIndex, "all">;
  /** Optional query settings for single-item local search (text defaults to joined needs). */
  query?: IndexQuery;
  /** Optional maximum number of single skill/tool candidates to collect across pages. */
  singleLimit?: number;
};

export type BeltShortlistCandidate = {
  source: BeltSource;
  id: string;
  name: string;
  version?: string;
  covers: boolean;
  matched: string[];
  missing: string[];
  entry: IndexEntry;
};

export type SingleItemCandidate = {
  id: string;
  kind: "skill" | "tool";
  matched: FieldMatch[];
  entry: IndexEntry;
};

export type CombinedBeltShortlistResult = {
  next: BeltDiscoveryResult["next"];
  belts: BeltShortlistCandidate[];
  singles: SingleItemCandidate[];
  publicUnavailable: boolean;
  publicData: PublicDataFreshness;
  unreadable: UnreadableLibraryBelt[];
  localPages: number;
  singlePages: number;
};

const DEFAULT_SINGLE_PAGE_SIZE = 50;
const WORD_CHAR_RE = /[\p{L}\p{M}\p{N}]/u;

function validateSingleLimit(value: number | undefined): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new RangeError("singleLimit must be a positive integer");
  }
  return value;
}

function isSingleKind(
  kind: IndexEntry["kind"]["value"],
): kind is "skill" | "tool" {
  return kind === "skill" || kind === "tool";
}

function toBeltCandidates(
  discovery: BeltDiscoveryResult,
): BeltShortlistCandidate[] {
  return discovery.matches.map((match) => {
    const candidate: BeltShortlistCandidate = {
      source: match.candidate.source,
      id: match.candidate.entry.id,
      name: match.candidate.entry.name,
      covers: match.covers,
      matched: [...match.matched],
      missing: [...match.missing],
      entry: structuredClone(match.candidate.entry),
    };
    if (match.candidate.entry.version !== undefined) {
      candidate.version = match.candidate.entry.version;
    }
    return candidate;
  });
}

function collectSingles(
  localIndex: Pick<LocalIndex, "all">,
  needs: readonly string[],
  query: IndexQuery | undefined,
  singleLimit: number | undefined,
): { singles: SingleItemCandidate[]; singlePages: number } {
  const defaultText = needs.join(" ").trim();
  const hasExplicitText = query !== undefined && query.text !== undefined;
  const filters = query?.filters;
  const hasFilters =
    filters !== undefined &&
    (filters.kind !== undefined ||
      filters.category !== undefined ||
      (filters.task !== undefined && WORD_CHAR_RE.test(filters.task)) ||
      (filters.useCase !== undefined && WORD_CHAR_RE.test(filters.useCase)));

  const text = hasExplicitText ? query.text : defaultText;
  if (!hasFilters && (text === undefined || !WORD_CHAR_RE.test(text))) {
    return { singles: [], singlePages: 0 };
  }

  const resolvedQuery: IndexQuery = {
    text,
    limit: query?.limit ?? DEFAULT_SINGLE_PAGE_SIZE,
    offset: query?.offset ?? 0,
  };
  if (query?.filters !== undefined) {
    resolvedQuery.filters = { ...query.filters } satisfies IndexFilters;
  }

  const session = startLocalQuery(localIndex, resolvedQuery);
  const singles: SingleItemCandidate[] = [];
  const seenIds = new Set<string>();
  let singlePages = 0;
  let current = session.result;

  while (true) {
    singlePages += 1;

    for (const hit of current.hits) {
      if (seenIds.has(hit.id)) continue;
      const details = session.details(hit.id);
      if (details === undefined || !isSingleKind(details.kind.value)) continue;
      seenIds.add(hit.id);
      singles.push({
        id: hit.id,
        kind: details.kind.value,
        matched: hit.matched.map((field) => ({ ...field })),
        entry: details,
      });
      if (singleLimit !== undefined && singles.length >= singleLimit) {
        return { singles, singlePages };
      }
    }

    const nextPage = session.nextPage(current);
    if (nextPage === undefined) break;
    current = nextPage;
  }

  return { singles, singlePages };
}

/**
 * Compose discoverBelts with a paged local query for single skills and tools.
 *
 * Preserves coverage and source ordering from discoverBelts, keeps missing
 * needs on partial matches, and preserves public freshness and unreadable
 * library details alongside useful results. Single items are collected in
 * local index order across pages so belt rows neither crowd them out nor
 * appear twice. Returns structured candidates only, without selection
 * resolution, formatting, network calls, or special treatment for starters.
 */
export async function buildCombinedBeltShortlist(
  options: CombinedBeltShortlistOptions,
): Promise<CombinedBeltShortlistResult> {
  if (options === null || typeof options !== "object") {
    throw new TypeError("options must be an object");
  }
  if (!Array.isArray(options.needs)) {
    throw new TypeError("needs must be an array");
  }
  if (
    options.library === null ||
    typeof options.library !== "object" ||
    typeof options.library.list !== "function"
  ) {
    throw new TypeError("library must provide a list() method");
  }
  if (
    options.localIndex === null ||
    typeof options.localIndex !== "object" ||
    typeof options.localIndex.all !== "function"
  ) {
    throw new TypeError("localIndex must provide an all() method");
  }
  const singleLimit = validateSingleLimit(options.singleLimit);

  const discovery = await discoverBelts({
    needs: options.needs,
    library: options.library,
    publicIndex: options.publicIndex,
    refreshPublic: options.refreshPublic,
    localPageSize: options.localPageSize,
  });

  const { singles, singlePages } = collectSingles(
    options.localIndex,
    options.needs,
    options.query,
    singleLimit,
  );

  return {
    next: discovery.next,
    belts: toBeltCandidates(discovery),
    singles,
    publicUnavailable: discovery.publicUnavailable,
    publicData: structuredClone(discovery.publicData),
    unreadable: structuredClone(discovery.unreadable),
    localPages: discovery.localPages,
    singlePages,
  };
}
