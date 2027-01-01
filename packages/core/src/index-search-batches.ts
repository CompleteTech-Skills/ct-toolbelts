import type { SourceListing } from "../../connectors/src/connector-contract.ts";
import type { CombinedSearchResults } from "./combined-search-results.ts";
import {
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

type GroupedResultAccumulator = {
  merged: MergedListing<SourceListing>;
  foundOn: Set<string>;
};

function groupedResults(
  combined: CombinedSearchResults,
): MergedListing<SourceListing>[] {
  const grouped = new Map<string, GroupedResultAccumulator>();
  for (const merged of combined.results) {
    const identity = listingIdentity(merged);
    const existing = grouped.get(identity);
    if (existing === undefined) {
      const listings: SourceListing[] = [];
      for (const item of merged.listings) listings.push(item);
      const foundOn = new Set<string>();
      for (const site of merged.foundOn) foundOn.add(site);
      grouped.set(identity, {
        merged: { ...merged, listings, foundOn: [] },
        foundOn,
      });
    } else {
      for (const item of merged.listings) existing.merged.listings.push(item);
      for (const site of merged.foundOn) existing.foundOn.add(site);
    }
  }
  const results: MergedListing<SourceListing>[] = [];
  for (const accumulator of grouped.values()) {
    accumulator.merged.foundOn = [...accumulator.foundOn];
    results.push(accumulator.merged);
  }
  return results;
}

function listingIdentity(merged: MergedListing<SourceListing>): string {
  const repo = nonEmpty(merged.origin?.repo);
  const path = nonEmpty(merged.origin?.path);
  return repo !== undefined && path !== undefined
    ? JSON.stringify(["repo", repo, path])
    : JSON.stringify([
        "url",
        merged.listings
          .map((item) => nonEmpty(item.listingUrl))
          .find((url) => url !== undefined),
      ]);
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

  const listingUrl = merged.listings
    .map((item) => nonEmpty(item.listingUrl))
    .find((url): url is string => url !== undefined);
  if (listingUrl === undefined) {
    throw new TypeError("merged skill must have a non-empty listingUrl");
  }

  const name =
    nonEmpty(merged.name) ??
    merged.listings
      .map((item) => nonEmpty(item.name))
      .find((item): item is string => item !== undefined);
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
  for (const merged of groupedResults(combined)) {
    try {
      entries.push(
        entryFromListing(mergedSkillToListing(merged), {
          mayBeSaved: checked.mayBeSaved,
          private: checked.private,
        }),
      );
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
  const moreSources = Array.isArray(combined.moreSources)
    ? [...combined.moreSources]
    : [];
  const skipped = Array.isArray(combined.skipped)
    ? combined.skipped.map((item) => ({ ...item }))
    : [];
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
    moreSources,
    skipped,
  };
}
