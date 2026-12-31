import type { ContextItem, ContextState } from "./available-context.ts";
import {
  addDecimalNumbers,
  calculateResidentTokenTotal,
} from "./load-score.ts";

export type ContextCapacityKindTotals = Record<ContextItem["kind"], number>;

export type ContextCapacityBreakdown = {
  basis: "measurement" | "total-window" | "estimate" | "unknown";
  availableTokens: number | null;
  freeSpaceTokens: number | null;
  measured: {
    residentTokens: number;
    byKind: ContextCapacityKindTotals;
  } | null;
  current: {
    residentTokens: number;
    byKind: ContextCapacityKindTotals;
  };
  sinceMeasurement: {
    additions: ContextCapacityKindTotals;
    expansions: ContextCapacityKindTotals;
    released: ContextCapacityKindTotals;
  } | null;
};

function emptyTotals(): ContextCapacityKindTotals {
  return { skill: 0, tool: 0 };
}

function isResident(item: ContextItem): boolean {
  return item.kind !== "tool" || item.definitionInContext !== false;
}

function sumByKind(
  items: readonly Pick<ContextItem, "kind" | "tokens">[],
): ContextCapacityKindTotals {
  const totals = emptyTotals();
  for (const item of items) totals[item.kind] += item.tokens;
  return totals;
}

function residentTotal(items: readonly ContextItem[]): number {
  return calculateResidentTokenTotal({
    items: items.map(({ kind, tokens }) => ({
      kind,
      tokens,
      loaded: false,
      resident: true,
    })),
  });
}

/** Explain measured capacity and current resident usage without changing either. */
export function breakdownContextCapacity(
  state: ContextState,
): ContextCapacityBreakdown {
  const currentItems = state.items.filter(isResident);
  const currentByKind = sumByKind(currentItems);
  const current = {
    residentTokens: residentTotal(currentItems),
    byKind: currentByKind,
  };

  if (!state.measurement) {
    return {
      basis:
        state.available.tokens === null
          ? "unknown"
          : state.available.basis === "total-window"
            ? "total-window"
            : "estimate",
      availableTokens: state.available.tokens,
      freeSpaceTokens: null,
      measured: null,
      sinceMeasurement: null,
      current,
    };
  }

  const measuredByKind = sumByKind(state.measurement.residentItems);
  const measuredById = new Map(
    state.measurement.residentItems.map((item) => [item.id, item]),
  );
  const currentById = new Map(currentItems.map((item) => [item.id, item]));
  const additions = emptyTotals();
  const expansions = emptyTotals();
  const released = emptyTotals();

  for (const item of state.measurement.residentItems) {
    const currentItem = currentById.get(item.id);
    if (!currentItem) {
      released[item.kind] += item.tokens;
    } else if (currentItem.kind !== item.kind) {
      released[item.kind] += item.tokens;
      additions[currentItem.kind] += currentItem.tokens;
    } else if (currentItem.tokens > item.tokens) {
      expansions[item.kind] += currentItem.tokens - item.tokens;
    } else if (currentItem.tokens < item.tokens) {
      released[item.kind] += item.tokens - currentItem.tokens;
    }
  }
  for (const item of currentItems) {
    if (!measuredById.has(item.id)) additions[item.kind] += item.tokens;
  }

  const measured = {
    residentTokens: residentTotal(state.measurement.residentItems),
    byKind: measuredByKind,
  };
  return {
    basis: "measurement",
    availableTokens: addDecimalNumbers(
      state.measurement.freeSpace,
      measured.residentTokens,
    ),
    freeSpaceTokens: state.measurement.freeSpace,
    measured,
    current,
    sinceMeasurement: { additions, expansions, released },
  };
}
