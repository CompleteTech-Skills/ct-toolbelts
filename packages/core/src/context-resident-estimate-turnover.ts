import { calculateLoadScore } from "./load-score.ts";
import {
  explainContextRemeasurementDrift,
  type ContextRemeasurementDrift,
  type ContextRemeasurementDriftInput,
} from "./context-remeasurement-drift.ts";

export type ContextResidentEstimateEndpoint = {
  readonly status: "known" | "unknown";
  readonly availableContextTokens: number | null;
  /** Resident IDs whose size is estimated at this endpoint. */
  readonly estimatedInputs: readonly string[];
};

export type ContextResidentEstimateTurnoverInput =
  ContextRemeasurementDriftInput;

export type ContextResidentEstimateTurnover = {
  /** Evidence used to form the prior available-context denominator. */
  readonly previous: ContextResidentEstimateEndpoint;
  /** Evidence available for the next denominator after remeasurement. */
  readonly next: ContextResidentEstimateEndpoint;
  /** Drift's estimate inputs span both endpoints; endpoint fields disambiguate them. */
  readonly drift: ContextRemeasurementDrift;
  /** True when equal token totals have different estimated-resident evidence. */
  readonly sameTotalWithEvidenceChange: boolean;
};

function sameEvidence(
  left: readonly string[],
  right: readonly string[],
): boolean {
  return (
    left.length === right.length &&
    left.every((id, index) => id === right[index])
  );
}

function endpoint(
  freeSpace: number | null,
  items: ContextRemeasurementDriftInput["currentVisibleItems"],
): ContextResidentEstimateEndpoint {
  if (freeSpace === null) {
    return {
      status: "unknown",
      availableContextTokens: null,
      estimatedInputs: [],
    };
  }

  const contextCapacity = calculateLoadScore({
    freeContext: freeSpace,
    items: items.map(({ tokens }) => ({
      kind: "skill",
      tokens,
      loaded: false,
      resident: true,
    })),
  }).contextCapacity;
  if (contextCapacity === null) {
    throw new Error("known free space must produce a context capacity");
  }
  const availableContextTokens = contextCapacity;
  if (!Number.isFinite(availableContextTokens)) {
    throw new RangeError("available context must be finite");
  }
  return {
    status: "known",
    availableContextTokens,
    estimatedInputs: items
      .filter((item) => item.estimated)
      .map(({ id }) => id)
      .sort(),
  };
}

/** Explain estimate evidence at each side of a resident remeasurement. */
export function explainContextResidentEstimateTurnover(
  input: ContextResidentEstimateTurnoverInput,
): ContextResidentEstimateTurnover {
  const previous =
    input.previous === null
      ? endpoint(null, [])
      : endpoint(input.previous.freeSpace, input.previous.residentItems);
  const next = endpoint(input.next.freeSpace, input.currentVisibleItems);
  const drift = explainContextRemeasurementDrift(input);
  return {
    previous,
    next,
    drift,
    sameTotalWithEvidenceChange:
      previous.status === "known" &&
      next.status === "known" &&
      previous.availableContextTokens === next.availableContextTokens &&
      !sameEvidence(previous.estimatedInputs, next.estimatedInputs),
  };
}
