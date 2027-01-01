import type { ContextState } from "../../core/src/available-context.ts";
import {
  breakdownContextCapacity,
  type ContextCapacityKindTotals,
} from "../../core/src/context-capacity-ledger.ts";
import type { ContextRemeasurementDrift } from "../../core/src/context-remeasurement-drift.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";

export type ContextMeasurementKindExplanation = {
  readonly capacityTokens: number | null;
  readonly measured: ContextCapacityKindTotals | null;
  readonly current: {
    readonly residentTokens: number;
    readonly byKind: ContextCapacityKindTotals;
  };
  readonly changes: {
    readonly additions: ContextCapacityKindTotals;
    readonly expansions: ContextCapacityKindTotals;
    readonly released: ContextCapacityKindTotals;
  };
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
  const changes = since ?? {
    additions: { skill: 0, tool: 0 },
    expansions: { skill: 0, tool: 0 },
    released: { skill: 0, tool: 0 },
  };
  const netOccupancyChange =
    since === null
      ? null
      : total(changes.additions) +
        total(changes.expansions) -
        total(changes.released);
  const estimated = drift.estimated;
  const lines = [
    `Current capacity denominator: ${ledger.availableTokens === null ? "unknown" : `${ledger.availableTokens.toLocaleString("en-US")} tokens`}.`,
    changesText("additions", "skill", changes.additions.skill, estimated),
    changesText("additions", "tool", changes.additions.tool, estimated),
    changesText("expansions", "skill", changes.expansions.skill, estimated),
    changesText("expansions", "tool", changes.expansions.tool, estimated),
    changesText("releases", "skill", -changes.released.skill, estimated),
    changesText("releases", "tool", -changes.released.tool, estimated),
  ];

  if (drift.status !== "measured") {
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
    measured: ledger.measured === null ? null : { ...ledger.measured.byKind },
    current: {
      residentTokens: ledger.current.residentTokens,
      byKind: { ...ledger.current.byKind },
    },
    changes: {
      additions: { ...changes.additions },
      expansions: { ...changes.expansions },
      released: { ...changes.released },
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
  const body: ViewNode[] = [
    el("p", {}, explanation.text),
    el(
      "dl",
      {},
      el("dt", {}, "Capacity denominator"),
      el(
        "dd",
        {},
        explanation.capacityTokens === null
          ? "Unknown"
          : `${explanation.capacityTokens.toLocaleString("en-US")} tokens`,
      ),
      el("dt", {}, "Skill additions / expansions / releases"),
      el(
        "dd",
        {},
        `${explanation.changes.additions.skill.toLocaleString("en-US")} / ${explanation.changes.expansions.skill.toLocaleString("en-US")} / ${explanation.changes.released.skill.toLocaleString("en-US")} tokens`,
      ),
      el("dt", {}, "Tool additions / expansions / releases"),
      el(
        "dd",
        {},
        `${explanation.changes.additions.tool.toLocaleString("en-US")} / ${explanation.changes.expansions.tool.toLocaleString("en-US")} / ${explanation.changes.released.tool.toLocaleString("en-US")} tokens`,
      ),
    ),
  ];
  return { title: "Context measurement breakdown", body, announcement: null };
}
