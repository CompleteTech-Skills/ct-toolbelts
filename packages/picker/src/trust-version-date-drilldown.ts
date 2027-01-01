/** Read-only composition of exact version lookup and saved-date review. */

import {
  listTrust,
  type TrustRow,
  type TrustState,
} from "../../core/src/trust-settings.ts";
import {
  lookupTrustByVersion,
  type TrustVersionMatch,
} from "./trust-settings-version-lookup.ts";
import { parseSavedAt } from "./trust-settings-saved-date-review.ts";

export type TrustVersionDateFilters = {
  /** Exact version to look up, or null to show every saved row. */
  readonly version: string | null;
  /** Inclusive UTC calendar date, or null for no lower bound. */
  readonly from: string | null;
  /** Inclusive UTC calendar date, or null for no upper bound. */
  readonly through: string | null;
};

export type TrustVersionDateRow = {
  readonly row: TrustRow;
  /** All approved and observed matches on this settings row. */
  readonly versionMatches: readonly TrustVersionMatch[];
};

export type TrustVersionDateUnknown = {
  readonly row: TrustRow;
  readonly status: "missing" | "unusable";
  readonly savedAt: string | null;
  readonly versionMatches: readonly TrustVersionMatch[];
};

export type TrustVersionDateDrilldown = {
  readonly filters: TrustVersionDateFilters;
  /** Dated rows that satisfy both active filters, in listTrust order. */
  readonly rows: readonly TrustVersionDateRow[];
  /** Matching rows whose date is absent or cannot be parsed. */
  readonly unknownDates: readonly TrustVersionDateUnknown[];
};

function dateStart(value: string | null, name: string): number | null {
  if (value === null) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new TypeError(`${name} must be a YYYY-MM-DD date or null.`);
  }
  const parsed = parseSavedAt(`${value}T00:00:00Z`);
  if (parsed.status !== "dated") {
    throw new TypeError(`${name} must be a valid calendar date.`);
  }
  return parsed.epochMs;
}

/**
 * Review settings by version and inclusive saved-date bounds. A null filter clears
 * only that filter. Missing and unusable dates stay visible in their own section.
 */
export function drillDownTrustByVersionAndDate(
  state: TrustState,
  filters: TrustVersionDateFilters,
): TrustVersionDateDrilldown {
  if (filters === null || typeof filters !== "object") {
    throw new TypeError("Version and saved-date filters are required.");
  }
  if (filters.version !== null && typeof filters.version !== "string") {
    throw new TypeError("Version filter must be a string or null.");
  }
  if (filters.version !== null && filters.version.trim().length === 0) {
    throw new TypeError("Version filter must be non-blank or null.");
  }
  const fromMs = dateStart(filters.from, "from");
  const throughMs = dateStart(filters.through, "through");
  if (fromMs !== null && throughMs !== null && fromMs > throughMs) {
    throw new TypeError("from must be on or before through.");
  }

  const rows = listTrust(state);
  const versionsByKey = new Map<string, TrustVersionMatch[]>();
  if (filters.version !== null) {
    for (const match of lookupTrustByVersion(state, filters.version).matches) {
      const matches = versionsByKey.get(match.rowKey) ?? [];
      matches.push(match);
      versionsByKey.set(match.rowKey, matches);
    }
  }

  const dated: TrustVersionDateRow[] = [];
  const unknownDates: TrustVersionDateUnknown[] = [];
  for (const row of rows) {
    const versionMatches = Object.freeze([
      ...(versionsByKey.get(row.key) ?? []),
    ]);
    if (filters.version !== null && versionMatches.length === 0) continue;

    const parsed = parseSavedAt(row.savedAt);
    if (parsed.status !== "dated") {
      unknownDates.push(
        Object.freeze({
          row,
          status: parsed.raw === null ? "missing" : "unusable",
          savedAt: parsed.raw,
          versionMatches,
        }),
      );
      continue;
    }
    if (fromMs !== null && parsed.epochMs < fromMs) continue;
    if (throughMs !== null && parsed.epochMs >= throughMs + 86_400_000)
      continue;
    dated.push(Object.freeze({ row, versionMatches }));
  }

  return Object.freeze({
    filters: Object.freeze({ ...filters }),
    rows: Object.freeze(dated),
    unknownDates: Object.freeze(unknownDates),
  });
}
