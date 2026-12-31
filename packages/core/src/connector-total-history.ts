import type { ConnectorResult } from "../../connectors/src/connector-contract.ts";

export type ConnectorTotalHistoryEntry = {
  query: string;
  page: number;
  result: ConnectorResult;
};

export type ConnectorTotalSnapshot = {
  count: number;
  exact: boolean;
};

export type ConnectorTotalChange = {
  page: number;
  kind: "became-exact" | "revised";
  previous: ConnectorTotalSnapshot;
  current: ConnectorTotalSnapshot;
};

export type ConnectorTotalPage = {
  page: number;
  total: ConnectorTotalSnapshot | null;
  returned: number | null;
  dropped: number | null;
  more: boolean | null;
};

export type ConnectorQueryTotalHistory = {
  query: string;
  pages: ConnectorTotalPage[];
  changes: ConnectorTotalChange[];
};

function isNonNegativeSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function copyTotal(
  total: { count: number; exact: boolean } | undefined,
): ConnectorTotalSnapshot | null {
  if (total === undefined) return null;
  if (
    !isNonNegativeSafeInteger(total.count) ||
    typeof total.exact !== "boolean"
  ) {
    throw new RangeError("Connector page total is invalid.");
  }
  return { count: total.count, exact: total.exact };
}

/** Summarizes stated totals and page accounting independently for each replay query. */
export function summarizeConnectorTotalHistory(
  entries: readonly ConnectorTotalHistoryEntry[],
): ConnectorQueryTotalHistory[] {
  if (!Array.isArray(entries)) {
    throw new TypeError("Connector total history entries must be an array.");
  }

  const histories = new Map<string, ConnectorQueryTotalHistory>();
  const lastPageByQuery = new Map<string, number>();
  const latestTotalByQuery = new Map<string, ConnectorTotalSnapshot>();

  for (const entry of entries) {
    if (
      typeof entry !== "object" ||
      entry === null ||
      typeof entry.query !== "string" ||
      entry.query.trim().length === 0 ||
      !Number.isSafeInteger(entry.page) ||
      entry.page < 1 ||
      typeof entry.result !== "object" ||
      entry.result === null ||
      typeof entry.result.ok !== "boolean"
    ) {
      throw new RangeError("Invalid connector total history entry.");
    }

    const previousPage = lastPageByQuery.get(entry.query);
    if (previousPage !== undefined && entry.page <= previousPage) {
      throw new RangeError(`Pages for query "${entry.query}" must increase.`);
    }
    lastPageByQuery.set(entry.query, entry.page);

    let history = histories.get(entry.query);
    if (history === undefined) {
      history = { query: entry.query, pages: [], changes: [] };
      histories.set(entry.query, history);
    }

    if (!entry.result.ok) {
      history.pages.push({
        page: entry.page,
        total: null,
        returned: null,
        dropped: null,
        more: null,
      });
      continue;
    }

    const total = copyTotal(entry.result.total);
    history.pages.push({
      page: entry.page,
      total,
      returned: entry.result.results.length,
      dropped: entry.result.dropped,
      more: entry.result.more,
    });

    if (total === null) continue;
    const previousTotal = latestTotalByQuery.get(entry.query);
    if (previousTotal !== undefined) {
      const previous = { ...previousTotal };
      const current = { ...total };
      if (previous.count !== current.count) {
        history.changes.push({
          page: entry.page,
          kind: "revised",
          previous,
          current,
        });
      }
      if (!previous.exact && current.exact) {
        history.changes.push({
          page: entry.page,
          kind: "became-exact",
          previous,
          current,
        });
      }
    }
    latestTotalByQuery.set(entry.query, { ...total });
  }

  return [...histories.values()];
}
