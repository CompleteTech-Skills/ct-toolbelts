import type { SourceListing } from "../../connectors/src/connector-contract.ts";
import type { CombinedSearchResults } from "./combined-search-results.ts";
import {
  checkIndexEntry,
  entryFromListing,
  type IndexEntry,
  type ListingForIndex,
} from "./index-entry.ts";
import type { LocalIndex } from "./local-index.ts";
import type { MergedListing } from "./merge-listings.ts";
import type { SkippedSource } from "./parallel-search.ts";

/** Caller-supplied storage and privacy permissions required for every batch. */
export type SearchBatchPermissions = {
  mayBeSaved: boolean;
  private: boolean;
};

/** Summary returned after incrementally adding a combined search page. */
export type IngestSearchBatchResult = {
  entries: IndexEntry[];
  rejected: { skill: string; reason: string }[];
  moreSources: string[];
  skipped: SkippedSource[];
};

type SearchEntriesResult = Pick<
  IngestSearchBatchResult,
  "entries" | "rejected"
>;

const MAX_LIST = 20;
const MAX_LABEL_LENGTH = 120;

const compare = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

function checkPermissions(
  permissions: SearchBatchPermissions,
): SearchBatchPermissions {
  if (
    permissions === null ||
    typeof permissions !== "object" ||
    Array.isArray(permissions)
  ) {
    throw new TypeError("permissions must be an object");
  }
  if (typeof permissions.mayBeSaved !== "boolean") {
    throw new TypeError("permissions.mayBeSaved must be a boolean");
  }
  if (typeof permissions.private !== "boolean") {
    throw new TypeError("permissions.private must be a boolean");
  }
  return {
    mayBeSaved: permissions.mayBeSaved,
    private: permissions.private,
  };
}

function nonEmpty(value: string | undefined): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function collectUnique(values: readonly (string | undefined)[]): string[] {
  const unique = new Set<string>();
  for (const value of values) {
    const clean = nonEmpty(value);
    if (clean === undefined) continue;
    if (clean.length > MAX_LABEL_LENGTH) {
      throw new TypeError(
        `labels may contain at most ${MAX_LABEL_LENGTH} characters`,
      );
    }
    unique.add(clean);
  }
  if (unique.size > MAX_LIST) {
    throw new TypeError(`lists may contain at most ${MAX_LIST} labels`);
  }
  return [...unique].sort(compare);
}

function groupedResults(
  combined: CombinedSearchResults,
): Map<string, MergedListing<SourceListing>> {
  const grouped = new Map<string, MergedListing<SourceListing>>();
  for (const merged of combined.results) {
    const identity = listingIdentity(merged);
    const first = grouped.get(identity);
    if (first === undefined) {
      grouped.set(identity, { ...merged, listings: [...merged.listings] });
    } else {
      first.listings.push(...merged.listings);
      first.foundOn = [...new Set([...first.foundOn, ...merged.foundOn])];
    }
  }
  return grouped;
}

function firstLinkedListing(merged: MergedListing<SourceListing>) {
  return merged.listings.find(
    (item) => nonEmpty(item.listingUrl) !== undefined,
  );
}

function listingName(merged: MergedListing<SourceListing>): string | undefined {
  return (
    nonEmpty(merged.name) ??
    merged.listings
      .map((item) => nonEmpty(item.name))
      .find((name) => name !== undefined)
  );
}

function listingIdentity(merged: MergedListing<SourceListing>): string {
  const repo = nonEmpty(merged.origin?.repo);
  const path = nonEmpty(merged.origin?.path);
  if (repo !== undefined && path !== undefined) {
    return JSON.stringify(["repo", repo, path]);
  }

  const linked = firstLinkedListing(merged);
  const url = nonEmpty(linked?.listingUrl);
  // skills.sh supplies only its home page for bare domains. Include the name
  // even on a single-result page so the key is independent of other results.
  if (linked?.source === "skills.sh" && url === "https://skills.sh/") {
    return JSON.stringify(["home", url, listingName(merged)]);
  }
  return JSON.stringify(["url", url]);
}

/**
 * Convert a merged search result into the ListingForIndex input expected by
 * entryFromListing.
 *
 * `sourceVersion` is mapped conservatively: if all listings that report a
 * non-empty `sourceVersion` agree on one value, that value becomes `version`.
 * If duplicate sites disagree on `sourceVersion`, `version` is omitted so an
 * arbitrary site's version does not overwrite or conflict with other scopes.
 */
export function mergedSkillToListing(
  merged: MergedListing<SourceListing>,
): ListingForIndex {
  if (merged === null || typeof merged !== "object" || Array.isArray(merged)) {
    throw new TypeError("merged skill must be an object");
  }
  if (!Array.isArray(merged.listings) || merged.listings.length === 0) {
    throw new TypeError("merged skill must contain at least one listing");
  }

  const listingUrl = nonEmpty(firstLinkedListing(merged)?.listingUrl);
  if (listingUrl === undefined) {
    throw new TypeError("merged skill must have a non-empty listingUrl");
  }

  const name = listingName(merged);
  if (name === undefined) {
    throw new TypeError("merged skill must have a non-empty name");
  }

  const sources = collectUnique([
    ...(Array.isArray(merged.foundOn) ? merged.foundOn : []),
    ...merged.listings.map((item) => item.source),
  ]);
  if (sources.length === 0) {
    throw new TypeError("merged skill must have at least one source");
  }

  const versions = new Set<string>();
  for (const item of merged.listings) {
    const version = nonEmpty(item.sourceVersion);
    if (version !== undefined) versions.add(version);
  }
  const version = versions.size === 1 ? [...versions][0] : undefined;

  const description = merged.listings
    .map((item) => nonEmpty(item.description))
    .find((item): item is string => item !== undefined);
  const provider = merged.listings
    .map((item) => nonEmpty(item.provider))
    .find((item): item is string => item !== undefined);

  const tags = collectUnique(
    merged.listings.flatMap((item) =>
      Array.isArray(item.tags) ? item.tags : [],
    ),
  );
  const categories = collectUnique(
    merged.listings.flatMap((item) =>
      Array.isArray(item.categories) ? item.categories : [],
    ),
  );

  const result: ListingForIndex = {
    name,
    listingUrl,
    sources,
  };
  if (merged.origin !== null && merged.origin !== undefined) {
    const repo = nonEmpty(merged.origin.repo);
    if (repo !== undefined) {
      result.repo = repo;
      const originPath = nonEmpty(merged.origin.path);
      if (originPath !== undefined) result.path = originPath;
    }
  }
  if (description !== undefined) result.description = description;
  if (provider !== undefined) result.provider = provider;
  if (version !== undefined) result.version = version;
  if (tags.length > 0) result.tags = tags;
  if (categories.length > 0) result.categories = categories;
  return result;
}

/**
 * Convert a combined search result page into validated index entries using
 * caller-supplied privacy and storage permissions.
 */
export function entriesFromSearchResults(
  combined: CombinedSearchResults,
  permissions: SearchBatchPermissions,
): IndexEntry[] {
  return searchEntriesFromResults(combined, permissions).entries;
}

function searchEntriesFromResults(
  combined: CombinedSearchResults,
  permissions: SearchBatchPermissions,
): SearchEntriesResult {
  const checked = checkPermissions(permissions);
  if (
    combined === null ||
    typeof combined !== "object" ||
    Array.isArray(combined) ||
    !Array.isArray(combined.results)
  ) {
    throw new TypeError("combined search results must have a results array");
  }
  const entries: IndexEntry[] = [];
  const rejected: SearchEntriesResult["rejected"] = [];
  for (const [identity, merged] of groupedResults(combined)) {
    try {
      const entry = entryFromListing(mergedSkillToListing(merged), checked);
      // Keep the original destination and validate the longer shared-home ID.
      const id = `skill:${identity}`;
      entries.push(entry.id === id ? entry : checkIndexEntry({ ...entry, id }));
    } catch (error) {
      if (!(error instanceof TypeError)) throw error;
      rejected.push({
        skill: nonEmpty(merged.name) ?? "(unnamed skill)",
        reason: error.message,
      });
    }
  }
  return { entries, rejected };
}

/**
 * Incrementally add a combined search result page to a LocalIndex.
 *
 * Uses `index.add` rather than `index.refresh` so partial answers (for example,
 * when one or more sources timed out or another page follows) never delete
 * older entries.
 */
export async function ingestSearchBatch(
  index: LocalIndex,
  scope: string,
  combined: CombinedSearchResults,
  permissions: SearchBatchPermissions,
): Promise<IngestSearchBatchResult> {
  const { entries, rejected } = searchEntriesFromResults(combined, permissions);
  const checked = checkPermissions(permissions);
  for (const entry of entries) {
    if (!checked.mayBeSaved) continue;
    const existing = index.getOutsideScope(scope, entry.id);
    if (!existing?.mayBeSaved) continue;
    if (existing.version === undefined) delete entry.version;
    else entry.version = existing.version;
  }
  await index.add(scope, entries);
  return {
    entries,
    rejected,
    moreSources: Array.isArray(combined.moreSources)
      ? [...combined.moreSources]
      : [],
    skipped: Array.isArray(combined.skipped)
      ? combined.skipped.map((item) => ({ ...item }))
      : [],
  };
}
