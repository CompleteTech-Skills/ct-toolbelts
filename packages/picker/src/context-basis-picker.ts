import type {
  AvailableContext,
  ContextState,
} from "../../core/src/available-context.ts";
import {
  breakdownContextCapacity,
  type ContextCapacityBreakdown,
  type ContextCapacityKindTotals,
} from "../../core/src/context-capacity-ledger.ts";
import {
  explainContextMeasurement,
  type ResidentItemExplanation,
} from "./context-measurement-explanation.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";

export type ContextBasisUsageTotals = {
  readonly residentTokens: number;
  readonly byKind: Readonly<ContextCapacityKindTotals>;
};

export type ContextBasisChangesSinceMeasurement = {
  readonly additions: Readonly<ContextCapacityKindTotals>;
  readonly expansions: Readonly<ContextCapacityKindTotals>;
  readonly released: Readonly<ContextCapacityKindTotals>;
};

export type ContextBasisFallback = {
  readonly kind: "mid-session-total-window" | "user-setting";
  readonly label: string;
  readonly tokens: number;
};

export type ContextBasisDetails = {
  readonly basis: AvailableContext["basis"];
  readonly ledgerBasis: ContextCapacityBreakdown["basis"];
  readonly basisLabel: string;
  readonly estimate: boolean;
  readonly availableTokens: number | null;
  readonly initialWindowTokens: number | null;
  readonly reportedFreeSpace: number | null;
  readonly measured: ContextBasisUsageTotals | null;
  readonly current: ContextBasisUsageTotals;
  readonly sinceMeasurement: ContextBasisChangesSinceMeasurement | null;
  readonly fallback: ContextBasisFallback | null;
  readonly currentTokensUsed: number;
  readonly itemCount: number;
  readonly scoreDisplay: string;
  readonly residentItems: readonly ResidentItemExplanation[];
  readonly hasExpansionAfterMeasurement: boolean;
  readonly freeSpaceDifferenceReason: string | null;
  readonly summary: string;
  readonly notes: readonly string[];
};

function formatTokens(value: number): string {
  return value.toLocaleString("en-US");
}

function formatByKind(totals: Readonly<ContextCapacityKindTotals>): string {
  return `${formatTokens(totals.skill)} skill, ${formatTokens(totals.tool)} tool`;
}

function totalOfKinds(totals: Readonly<ContextCapacityKindTotals>): number {
  return totals.skill + totals.tool;
}

function statusDescription(item: ResidentItemExplanation): string {
  if (item.status === "removed") {
    return "Removed from current cost; still counted at measured size";
  }
  if (item.status === "expanded") {
    return `Expanded after measurement (+${formatTokens(item.expansionDelta)} tokens in current cost)`;
  }
  return "Unchanged since measurement";
}

function buildFreeSpaceDifferenceReason(
  reportedFreeSpace: number | null,
  measured: ContextBasisUsageTotals | null,
  availableTokens: number | null,
): string | null {
  if (reportedFreeSpace === null || measured === null) return null;
  if (measured.residentTokens === 0) {
    return `Free space and the denominator are both ${formatTokens(reportedFreeSpace)} tokens because no resident items were counted at measurement.`;
  }
  const denominatorText =
    availableTokens === null ? "unknown" : formatTokens(availableTokens);
  return `The denominator (${denominatorText} tokens) exceeds reported free space (${formatTokens(reportedFreeSpace)} tokens) by ${formatTokens(measured.residentTokens)} tokens because resident items counted at measurement are added back.`;
}

function buildFallback(
  state: ContextState,
  availableTokens: number | null,
): ContextBasisFallback | null {
  if (availableTokens === null) return null;
  if (state.available.basis === "user-setting") {
    return {
      kind: "user-setting",
      label: "User-supplied setting (estimate)",
      tokens: availableTokens,
    };
  }
  if (state.available.basis === "total-window" && state.available.estimate) {
    return {
      kind: "mid-session-total-window",
      label: "Mid-session total window fallback (estimate)",
      tokens: availableTokens,
    };
  }
  return null;
}

/**
 * Combine the existing context measurement explanation and capacity ledger
 * into a read-only picker detail model without adding new scoring rules.
 */
export function buildContextBasisDetails(
  state: ContextState,
): ContextBasisDetails {
  const explanation = explainContextMeasurement(state);
  const ledger = breakdownContextCapacity(state);

  const initialWindowTokens =
    state.available.basis === "total-window" && !state.available.estimate
      ? ledger.availableTokens
      : null;

  const fallback = buildFallback(state, ledger.availableTokens);

  const measured: ContextBasisUsageTotals | null =
    ledger.measured === null
      ? null
      : {
          residentTokens: ledger.measured.residentTokens,
          byKind: { ...ledger.measured.byKind },
        };

  const current: ContextBasisUsageTotals = {
    residentTokens: ledger.current.residentTokens,
    byKind: { ...ledger.current.byKind },
  };

  const sinceMeasurement: ContextBasisChangesSinceMeasurement | null =
    ledger.sinceMeasurement === null
      ? null
      : {
          additions: { ...ledger.sinceMeasurement.additions },
          expansions: { ...ledger.sinceMeasurement.expansions },
          released: { ...ledger.sinceMeasurement.released },
        };

  const freeSpaceDifferenceReason = buildFreeSpaceDifferenceReason(
    ledger.freeSpaceTokens,
    measured,
    ledger.availableTokens,
  );

  const notes = [...explanation.notes];
  if (freeSpaceDifferenceReason !== null) {
    notes.unshift(freeSpaceDifferenceReason);
  }
  if (sinceMeasurement !== null) {
    if (
      totalOfKinds(sinceMeasurement.additions) === 0 &&
      totalOfKinds(sinceMeasurement.expansions) === 0 &&
      totalOfKinds(sinceMeasurement.released) === 0
    ) {
      notes.push(
        "No resident item changes since the last measurement; conversation growth alone does not change the measured resident contribution.",
      );
    }
  }

  return {
    basis: explanation.basis,
    ledgerBasis: ledger.basis,
    basisLabel: explanation.basisLabel,
    estimate: explanation.estimate,
    availableTokens: ledger.availableTokens,
    initialWindowTokens,
    reportedFreeSpace: ledger.freeSpaceTokens,
    measured,
    current,
    sinceMeasurement,
    fallback,
    currentTokensUsed: explanation.currentTokensUsed,
    itemCount: explanation.itemCount,
    scoreDisplay: explanation.scoreDisplay,
    residentItems: explanation.residentItems,
    hasExpansionAfterMeasurement: explanation.hasExpansionAfterMeasurement,
    freeSpaceDifferenceReason,
    summary: explanation.summary,
    notes,
  };
}

/**
 * Render a read-only picker detail view comparing the last measurement with
 * current resident usage and explaining why free space and the denominator differ.
 */
export function contextBasisPickerView(state: ContextState): PickerView {
  const details = buildContextBasisDetails(state);
  const capacityText =
    details.availableTokens === null
      ? "Unknown"
      : `${formatTokens(details.availableTokens)} tokens`;

  const overviewItems: ViewNode[] = [
    el("dt", {}, "Source"),
    el(
      "dd",
      {},
      details.basisLabel,
      ...(details.estimate ? [" — Estimate"] : []),
    ),
    el("dt", {}, "Available context (denominator)"),
    el("dd", {}, capacityText),
    el("dt", {}, "Current resident usage"),
    el(
      "dd",
      {},
      `${formatTokens(details.current.residentTokens)} tokens (${formatByKind(details.current.byKind)})`,
    ),
    el("dt", {}, "Current score"),
    el("dd", {}, details.scoreDisplay),
  ];

  if (details.initialWindowTokens !== null) {
    overviewItems.push(
      el("dt", {}, "Initial window"),
      el("dd", {}, `${formatTokens(details.initialWindowTokens)} tokens`),
    );
  }

  if (details.fallback !== null) {
    overviewItems.push(
      el("dt", {}, "Estimated fallback"),
      el(
        "dd",
        {},
        `${details.fallback.label}: ${formatTokens(details.fallback.tokens)} tokens`,
      ),
    );
  }

  if (
    details.reportedFreeSpace !== null &&
    details.measured !== null &&
    details.availableTokens !== null
  ) {
    overviewItems.push(
      el("dt", {}, "Reported free space"),
      el("dd", {}, `${formatTokens(details.reportedFreeSpace)} tokens`),
      el("dt", {}, "Measured resident contribution"),
      el(
        "dd",
        {},
        `${formatTokens(details.measured.residentTokens)} tokens (${formatByKind(details.measured.byKind)})`,
      ),
      el("dt", {}, "Calculation"),
      el(
        "dd",
        {},
        `${formatTokens(details.reportedFreeSpace)} + ${formatTokens(details.measured.residentTokens)} = ${formatTokens(details.availableTokens)} tokens`,
      ),
    );
  }

  const body: ViewNode[] = [
    el("p", {}, details.summary),
    el("dl", {}, ...overviewItems),
  ];

  if (details.freeSpaceDifferenceReason !== null) {
    body.push(
      el("h2", {}, "Why free space and the denominator differ"),
      el("p", {}, details.freeSpaceDifferenceReason),
    );
  }

  if (details.measured !== null && details.sinceMeasurement !== null) {
    body.push(
      el("h2", {}, "Last measurement compared with current usage"),
      el(
        "table",
        { "aria-label": "Last measurement compared with current usage" },
        el(
          "thead",
          {},
          el(
            "tr",
            {},
            el("th", {}, "Measure"),
            el("th", {}, "Total tokens"),
            el("th", {}, "Skills"),
            el("th", {}, "Tools"),
          ),
        ),
        el(
          "tbody",
          {},
          el(
            "tr",
            {},
            el("td", {}, "At last measurement"),
            el(
              "td",
              {},
              `${formatTokens(details.measured.residentTokens)} tokens`,
            ),
            el(
              "td",
              {},
              `${formatTokens(details.measured.byKind.skill)} tokens`,
            ),
            el(
              "td",
              {},
              `${formatTokens(details.measured.byKind.tool)} tokens`,
            ),
          ),
          el(
            "tr",
            {},
            el("td", {}, "Current usage"),
            el(
              "td",
              {},
              `${formatTokens(details.current.residentTokens)} tokens`,
            ),
            el(
              "td",
              {},
              `${formatTokens(details.current.byKind.skill)} tokens`,
            ),
            el("td", {}, `${formatTokens(details.current.byKind.tool)} tokens`),
          ),
          el(
            "tr",
            {},
            el("td", {}, "Additions since measurement"),
            el(
              "td",
              {},
              `${formatTokens(totalOfKinds(details.sinceMeasurement.additions))} tokens`,
            ),
            el(
              "td",
              {},
              `${formatTokens(details.sinceMeasurement.additions.skill)} tokens`,
            ),
            el(
              "td",
              {},
              `${formatTokens(details.sinceMeasurement.additions.tool)} tokens`,
            ),
          ),
          el(
            "tr",
            {},
            el("td", {}, "Expansions since measurement"),
            el(
              "td",
              {},
              `${formatTokens(totalOfKinds(details.sinceMeasurement.expansions))} tokens`,
            ),
            el(
              "td",
              {},
              `${formatTokens(details.sinceMeasurement.expansions.skill)} tokens`,
            ),
            el(
              "td",
              {},
              `${formatTokens(details.sinceMeasurement.expansions.tool)} tokens`,
            ),
          ),
          el(
            "tr",
            {},
            el("td", {}, "Released since measurement"),
            el(
              "td",
              {},
              `${formatTokens(totalOfKinds(details.sinceMeasurement.released))} tokens`,
            ),
            el(
              "td",
              {},
              `${formatTokens(details.sinceMeasurement.released.skill)} tokens`,
            ),
            el(
              "td",
              {},
              `${formatTokens(details.sinceMeasurement.released.tool)} tokens`,
            ),
          ),
        ),
      ),
    );
  }

  if (details.residentItems.length > 0) {
    body.push(
      el("h2", {}, "Resident items at measurement"),
      el(
        "table",
        { "aria-label": "Resident items at measurement" },
        el(
          "thead",
          {},
          el(
            "tr",
            {},
            el("th", {}, "Item"),
            el("th", {}, "Kind"),
            el("th", {}, "At measurement"),
            el("th", {}, "Current cost"),
            el("th", {}, "Status"),
          ),
        ),
        el(
          "tbody",
          {},
          ...details.residentItems.map((item) =>
            el(
              "tr",
              {},
              el("td", {}, el("code", {}, item.id)),
              el("td", {}, item.kind),
              el("td", {}, `${formatTokens(item.tokensAtMeasurement)} tokens`),
              el(
                "td",
                {},
                item.currentTokens === null
                  ? "0 tokens"
                  : `${formatTokens(item.currentTokens)} tokens`,
              ),
              el("td", {}, statusDescription(item)),
            ),
          ),
        ),
      ),
    );
  }

  if (details.notes.length > 0) {
    body.push(
      el("h2", {}, "Notes"),
      el("ul", {}, ...details.notes.map((note) => el("li", {}, note))),
    );
  }

  return {
    title: "Available context basis",
    body,
    announcement: null,
  };
}
