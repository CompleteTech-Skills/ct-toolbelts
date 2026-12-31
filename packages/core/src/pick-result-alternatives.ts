import type { PickResult } from "./pick-item.ts";

export type PickDisplayRow = { id: string; line: string };

export type PickRecommendation = {
  pick: (PickDisplayRow & { kind: "item" }) | { kind: "neither" } | null;
  confidence: number | null;
  basis: "model" | "index";
  reason: string;
  alternatives: PickDisplayRow[];
};

export type PickAlternativePage = {
  rows: PickDisplayRow[];
  nextOffset?: number;
};

/**
 * Present a pick alongside the other results in the original index order.
 * Use the ID itself when display text is missing or ambiguous.
 */
export function presentPickResult(
  result: PickResult,
  displayRows: readonly PickDisplayRow[],
): PickRecommendation {
  const byId = new Map<string, PickDisplayRow[]>();
  for (const row of displayRows) {
    const matches = byId.get(row.id) ?? [];
    matches.push(row);
    byId.set(row.id, matches);
  }

  function displayRow(id: string): PickDisplayRow {
    const matches = byId.get(id);
    return matches?.length === 1 ? { ...matches[0]! } : { id, line: id };
  }

  function indexFallback(reason: string): PickRecommendation {
    return {
      pick: null,
      confidence: null,
      basis: "index",
      reason,
      alternatives: result.order.map(displayRow),
    };
  }

  if (result.pick?.kind === "item") {
    const selectedId = result.pick.id;
    const orderMatches = result.order.filter((id) => id === selectedId);
    const rowMatches = byId.get(selectedId) ?? [];
    if (orderMatches.length !== 1) {
      return indexFallback(
        orderMatches.length === 0
          ? "The selected ID is missing from the ranking. Showing results in index order."
          : "The selected ID appears more than once in the ranking. Showing results in index order.",
      );
    }
    if (rowMatches.length !== 1) {
      return indexFallback(
        rowMatches.length === 0
          ? "The selected ID has no display row. Showing results in index order."
          : "The selected ID has multiple display rows. Showing results in index order.",
      );
    }
    return {
      pick: { kind: "item", ...rowMatches[0]! },
      confidence: result.basis === "model" ? result.confidence : null,
      basis: result.basis,
      reason: result.reason,
      alternatives: result.order
        .filter((id) => id !== selectedId)
        .map(displayRow),
    };
  }

  if (result.pick?.kind === "neither") {
    return {
      pick: { kind: "neither" },
      confidence: result.basis === "model" ? result.confidence : null,
      basis: result.basis,
      reason: result.reason,
      alternatives: result.order.map(displayRow),
    };
  }

  return indexFallback(result.reason);
}

/** Read a bounded page of alternatives, using offsets from the original list. */
export function readPickAlternatives(
  recommendation: PickRecommendation,
  offset: number,
  limit: number,
): PickAlternativePage {
  if (!Number.isSafeInteger(offset) || offset < 0) {
    throw new RangeError("offset must be a non-negative safe integer.");
  }
  if (!Number.isSafeInteger(limit) || limit < 1) {
    throw new RangeError("limit must be a positive safe integer.");
  }
  const rows = recommendation.alternatives.slice(offset, offset + limit);
  const page: PickAlternativePage = { rows };
  if (offset + rows.length < recommendation.alternatives.length) {
    page.nextOffset = offset + rows.length;
  }
  return page;
}
