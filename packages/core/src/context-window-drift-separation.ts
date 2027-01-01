import {
  explainContextRemeasurementDrift,
  type ContextRemeasurementDrift,
  type ContextRemeasurementDriftInput,
} from "./context-remeasurement-drift.ts";

export type ContextWindowDriftSeparation = {
  /** The existing report, retained without changing its meaning. */
  unadjusted: ContextRemeasurementDrift;
  /** Change in the full context window, when both sizes are known. */
  totalCapacityChange: number | null;
  /** Expected free-space change from Tool Belts occupancy alone. */
  toolBeltsFreeSpaceContribution: number | null;
  /** Observed change after accounting for capacity and Tool Belts occupancy. */
  residualFreeSpaceChange: number | null;
  estimated: boolean;
  estimatedInputs: readonly string[];
};

/** Separate reported window resizing from Tool Belts occupancy and residual drift. */
export function separateContextWindowDrift(
  input: ContextRemeasurementDriftInput,
): ContextWindowDriftSeparation {
  const unadjusted = explainContextRemeasurementDrift(input);
  const previousWindow = input.previous?.totalWindow;
  const nextWindow = input.next.totalWindow;
  const bothWindowsKnown =
    previousWindow !== null &&
    previousWindow !== undefined &&
    nextWindow !== null;
  const totalCapacityChange = bothWindowsKnown
    ? nextWindow - previousWindow
    : null;
  const canAdjust = bothWindowsKnown && unadjusted.status === "measured";
  const toolBeltsFreeSpaceContribution = canAdjust
    ? unadjusted.expectedFreeSpaceChange! - totalCapacityChange!
    : null;

  return {
    unadjusted,
    totalCapacityChange,
    toolBeltsFreeSpaceContribution,
    residualFreeSpaceChange: canAdjust
      ? unadjusted.observedFreeSpaceChange! -
        totalCapacityChange! -
        toolBeltsFreeSpaceContribution!
      : null,
    estimated: unadjusted.estimated,
    estimatedInputs: unadjusted.estimatedInputs,
  };
}
