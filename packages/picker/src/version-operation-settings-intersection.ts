/** Read-only intersection of saved version history and operation settings search. */

import type { TrustState } from "../../core/src/trust-settings.ts";
import {
  buildTrustOperationSearch,
  type TrustOperationFilter,
  type TrustSearchEntry,
} from "./trust-settings-operation-search.ts";
import {
  lookupTrustByVersion,
  type TrustVersionMatch,
} from "./trust-settings-version-lookup.ts";

export type VersionOperationMatch = {
  readonly rowKey: string;
  readonly match: TrustVersionMatch;
  readonly entry: TrustSearchEntry;
  readonly coverage: "exact-approved" | "observed-coverage";
};

export type VersionOperationIntersection = {
  readonly version: string;
  readonly query: string;
  readonly operation: TrustOperationFilter;
  readonly allMatches: readonly VersionOperationMatch[];
  readonly matches: readonly VersionOperationMatch[];
  readonly selectedRowKey: string | null;
  readonly selectedMatch: VersionOperationMatch | null;
};

/** Rebuild the intersection from the supplied snapshot; selection is always by canonical row key. */
export function buildVersionOperationSettingsIntersection(
  state: TrustState,
  version: string,
  options: {
    readonly query?: string;
    readonly operation?: TrustOperationFilter;
    readonly selectedRowKey?: string | null;
  } = {},
): VersionOperationIntersection {
  const lookup = lookupTrustByVersion(state, version);
  const search = buildTrustOperationSearch(state, {
    query: options.query,
    operation: options.operation,
  });
  const entriesByKey = new Map(
    search.allEntries.map((entry) => [entry.row.key, entry]),
  );
  const allMatches = lookup.matches.flatMap((match) => {
    const entry = entriesByKey.get(match.rowKey);
    if (entry === undefined) return [];
    return [
      {
        rowKey: match.rowKey,
        match,
        entry,
        coverage:
          match.matchKind === "approved"
            ? ("exact-approved" as const)
            : ("observed-coverage" as const),
      },
    ];
  });
  const operationKeys = new Set(
    search.matchingEntries.map((entry) => entry.row.key),
  );
  const matches = allMatches.filter((item) => operationKeys.has(item.rowKey));
  const requestedKey = options.selectedRowKey ?? null;
  const selectedMatch =
    requestedKey === null
      ? null
      : (matches.find((item) => item.rowKey === requestedKey) ?? null);

  return Object.freeze({
    version,
    query: search.filters.query,
    operation: search.filters.operation,
    allMatches: Object.freeze(allMatches),
    matches: Object.freeze(matches),
    selectedRowKey: selectedMatch?.rowKey ?? null,
    selectedMatch,
  });
}

/** Resolve a removal handoff against the current snapshot, never by list position. */
export function resolveVersionOperationRemovalRow(
  state: TrustState,
  rowKey: string,
): TrustSearchEntry | null {
  return (
    buildTrustOperationSearch(state).allEntries.find(
      (entry) => entry.row.key === rowKey,
    ) ?? null
  );
}
