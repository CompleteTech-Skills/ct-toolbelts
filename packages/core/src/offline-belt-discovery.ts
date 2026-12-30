import {
  searchBelts,
  type BeltCandidate,
  type BeltSearchResult,
} from "./belt-search.ts";
import { searchIndex } from "./index-search.ts";
import {
  readLibrarySearchSnapshot,
  type BeltLibraryReader,
  type UnreadableLibraryBelt,
} from "./library-search-snapshot.ts";
import type { PublicIndexResult } from "./public-belt-index.ts";

export type PublicBeltIndexReader = {
  get(options?: { refresh?: boolean }): Promise<PublicIndexResult>;
};

export type PublicDataFreshness =
  | {
      status: "download" | "saved" | "stale";
      fetchedAt: string;
      skipped: number;
      entryCount: number;
    }
  | {
      status: "unavailable";
      reason: string;
    };

export type DiscoverBeltsOptions = {
  needs: readonly string[];
  library: BeltLibraryReader;
  publicIndex?: PublicBeltIndexReader;
  refreshPublic?: boolean;
  localPageSize?: number;
};

export type BeltDiscoveryResult = BeltSearchResult & {
  publicData: PublicDataFreshness;
  unreadable: UnreadableLibraryBelt[];
  localPages: number;
};

const DEFAULT_LOCAL_PAGE_SIZE = 50;
const MAX_LOCAL_PAGE_SIZE = 50;
const WORD_CHAR_RE = /[\p{L}\p{M}\p{N}]/u;

function validatePageSize(value: number | undefined): number {
  const size = value === undefined ? DEFAULT_LOCAL_PAGE_SIZE : value;
  if (
    typeof size !== "number" ||
    !Number.isInteger(size) ||
    size < 1 ||
    size > MAX_LOCAL_PAGE_SIZE
  ) {
    throw new RangeError(
      `localPageSize must be an integer from 1 to ${MAX_LOCAL_PAGE_SIZE}`,
    );
  }
  return size;
}

function collectLocalCandidates(
  candidates: readonly BeltCandidate[],
  needs: readonly string[],
  pageSize: number,
): { candidates: BeltCandidate[]; localPages: number } {
  const queryText = needs.join(" ").trim();
  if (queryText.length === 0 || !WORD_CHAR_RE.test(queryText)) {
    return { candidates: [], localPages: 0 };
  }
  if (candidates.length === 0) {
    return { candidates: [], localPages: 0 };
  }

  const byId = new Map<string, BeltCandidate>();
  for (const candidate of candidates) {
    const existing = byId.get(candidate.entry.id);
    if (
      existing === undefined ||
      (existing.source === "imported" && candidate.source === "saved")
    ) {
      byId.set(candidate.entry.id, candidate);
    }
  }

  const entries = [...byId.values()].map((candidate) => candidate.entry);
  const matched: BeltCandidate[] = [];
  const seenIds = new Set<string>();
  let offset = 0;
  let localPages = 0;

  while (true) {
    const page = searchIndex(entries, {
      text: queryText,
      filters: { kind: "belt" },
      limit: pageSize,
      offset,
    });
    localPages += 1;

    for (const hit of page.hits) {
      if (seenIds.has(hit.id)) continue;
      seenIds.add(hit.id);
      const candidate = byId.get(hit.id);
      if (candidate !== undefined) {
        matched.push(candidate);
      }
    }

    if (page.nextOffset === undefined) break;
    offset = page.nextOffset;
  }

  return { candidates: matched, localPages };
}

/**
 * Discover belts for a job by combining a personal library snapshot (searched
 * locally via searchIndex across all pages while preserving each belt's origin)
 * with an injected public belt index via searchBelts.
 *
 * Public data freshness is reported separately from whether a local belt fits.
 * Missing or failing public data never drops local matches. Ranking weights and
 * public index download/caching behavior are left unchanged.
 */
export async function discoverBelts(
  options: DiscoverBeltsOptions,
): Promise<BeltDiscoveryResult> {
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
  const pageSize = validatePageSize(options.localPageSize);

  let unreadable: UnreadableLibraryBelt[] = [];
  let localPages = 0;
  let publicData: PublicDataFreshness = {
    status: "unavailable",
    reason: "No public belt index was provided.",
  };

  const result = await searchBelts({
    needs: options.needs,
    local: async () => {
      const snapshot = await readLibrarySearchSnapshot(options.library);
      unreadable = snapshot.unreadable;
      const discovered = collectLocalCandidates(
        snapshot.candidates,
        options.needs,
        pageSize,
      );
      localPages = discovered.localPages;
      return discovered.candidates;
    },
    publicBelts: async () => {
      if (options.publicIndex === undefined) {
        publicData = {
          status: "unavailable",
          reason: "No public belt index was provided.",
        };
        throw new Error(publicData.reason);
      }
      try {
        const fetched = await options.publicIndex.get(
          options.refreshPublic === true ? { refresh: true } : undefined,
        );
        publicData = {
          status: fetched.from,
          fetchedAt: fetched.fetchedAt,
          skipped: fetched.skipped,
          entryCount: fetched.entries.length,
        };
        return fetched.entries;
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        publicData = { status: "unavailable", reason };
        throw error;
      }
    },
  });

  return {
    ...result,
    publicData,
    unreadable,
    localPages,
  };
}
