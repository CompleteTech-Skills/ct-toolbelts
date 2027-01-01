import type { ContextState } from "../../core/src/available-context.ts";
import {
  breakdownContextCapacity,
  type ContextCapacityKindTotals,
} from "../../core/src/context-capacity-ledger.ts";
import type { ContextRemeasurementDrift } from "../../core/src/context-remeasurement-drift.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";

export type ContextMeasurementKindExplanation = {
  readonly capacityTokens: number | null;
  readonly capacityEstimate: boolean;
  readonly capacityBasis: ContextState["available"]["basis"];
  readonly measured: ContextCapacityKindTotals | null;
  readonly current: {
    readonly residentTokens: number;
    readonly byKind: ContextCapacityKindTotals;
  };
  readonly changes: {
    readonly additions: ContextCapacityKindTotals;
    readonly expansions: ContextCapacityKindTotals;
    readonly released: ContextCapacityKindTotals;
  } | null;
  readonly netOccupancyChange: number | null;
  readonly drift: ContextRemeasurementDrift;
  readonly text: string;
};

function formatTokens(value: number): string {
  const absolute = Math.abs(value).toLocaleString("en-US");
  return value > 0 ? `+${absolute}` : value < 0 ? `−${absolute}` : "0";
}

function total(totals: ContextCapacityKindTotals): number {
  return totals.skill + totals.tool;
}

function changesText(
  label: string,
  kind: "skill" | "tool",
  amount: number,
  estimated: boolean,
): string {
  const estimate = estimated ? " (Estimate)" : "";
  return `${kind === "skill" ? "Skill" : "Tool"} ${label}: ${formatTokens(amount)} tokens${estimate}`;
}

/** Combine the resident capacity ledger with an already computed remeasurement drift. */
export function explainContextMeasurementKinds(
  state: ContextState,
  drift: ContextRemeasurementDrift,
): ContextMeasurementKindExplanation {
  const ledger = breakdownContextCapacity(state);
  const since = ledger.sinceMeasurement;
  const netOccupancyChange =
    since === null
      ? null
      : total(since.additions) +
        total(since.expansions) -
        total(since.released);
  const estimated = drift.estimated;
  const capacityEstimate = state.available.estimate;
  const capacityBasis = state.available.basis;
  const capacityLabel = capacityEstimate
    ? `Estimate; ${capacityBasis}`
    : capacityBasis;
  const lines = [
    `Current capacity denominator: ${ledger.availableTokens === null ? "unknown" : `${ledger.availableTokens.toLocaleString("en-US")} tokens (${capacityLabel})`}.`,
  ];

  if (since === null) {
    lines.push("Changes since the last free-space reading are unknown.");
  } else {
    lines.push(
      changesText("additions", "skill", since.additions.skill, estimated),
      changesText("additions", "tool", since.additions.tool, estimated),
      changesText("expansions", "skill", since.expansions.skill, estimated),
      changesText("expansions", "tool", since.expansions.tool, estimated),
      changesText("releases", "skill", -since.released.skill, estimated),
      changesText("releases", "tool", -since.released.tool, estimated),
    );
  }

  if (drift.status === "missing-prior-measurement") {
    lines.push(
      "No earlier free-space reading is available; no drift breakdown is inferred. Conversation growth alone does not change the measured resident contribution.",
    );
  } else if (drift.status === "missing-next-measurement") {
    lines.push(
      "Next free-space reading unavailable; no drift breakdown is inferred. Conversation growth alone does not change the measured resident contribution.",
    );
  } else {
    lines.push(
      `Observed free-space change: ${formatTokens(drift.observedFreeSpaceChange ?? 0)} tokens${estimated ? " (Estimate inputs)" : ""}.`,
      `Expected free-space change: ${formatTokens(drift.expectedFreeSpaceChange ?? 0)} tokens${estimated ? " (Estimate inputs)" : ""}.`,
      `Unattributed change: ${formatTokens(drift.unexplainedFreeSpaceChange ?? 0)} tokens${estimated ? " (Estimate inputs)" : ""}.`,
    );
    if (drift.estimatedInputs.length > 0) {
      lines.push(`Estimated inputs: ${drift.estimatedInputs.join(", ")}.`);
    }
  }

  return {
    capacityTokens: ledger.availableTokens,
    capacityEstimate,
    capacityBasis,
    measured: ledger.measured === null ? null : { ...ledger.measured.byKind },
    current: {
      residentTokens: ledger.current.residentTokens,
      byKind: { ...ledger.current.byKind },
    },
    changes:
      since === null
        ? null
        : {
            additions: { ...since.additions },
            expansions: { ...since.expansions },
            released: { ...since.released },
          },
    netOccupancyChange,
    drift,
    text: lines.join(" "),
  };
}

/** Render the read-only breakdown; rendering does not update context state or score. */
export function contextMeasurementKindExplanationView(
  state: ContextState,
  drift: ContextRemeasurementDrift,
): PickerView {
  const explanation = explainContextMeasurementKinds(state, drift);
  const details: ViewNode[] = [
    el("dt", {}, "Capacity denominator"),
    el(
      "dd",
      {},
      explanation.capacityTokens === null
        ? "Unknown"
        : `${explanation.capacityTokens.toLocaleString("en-US")} tokens${explanation.capacityEstimate ? ` (Estimate; ${explanation.capacityBasis})` : ` (${explanation.capacityBasis})`}`,
    ),
  ];
  if (explanation.changes !== null) {
    const changeEstimate = explanation.drift.estimated
      ? " (Estimate inputs)"
      : "";
    details.push(
      el("dt", {}, "Skill additions / expansions / releases"),
      el(
        "dd",
        {},
        `${explanation.changes.additions.skill.toLocaleString("en-US")} / ${explanation.changes.expansions.skill.toLocaleString("en-US")} / ${explanation.changes.released.skill.toLocaleString("en-US")} tokens${changeEstimate}`,
      ),
      el("dt", {}, "Tool additions / expansions / releases"),
      el(
        "dd",
        {},
        `${explanation.changes.additions.tool.toLocaleString("en-US")} / ${explanation.changes.expansions.tool.toLocaleString("en-US")} / ${explanation.changes.released.tool.toLocaleString("en-US")} tokens${changeEstimate}`,
      ),
    );
  }
  const body: ViewNode[] = [
    el("p", {}, explanation.text),
    el("dl", {}, ...details),
  ];
  return { title: "Context measurement breakdown", body, announcement: null };
}
