import {
  createUsageAccumulator,
  type SeenEvent,
  type UsageItem,
} from "./estimated-usage.ts";

export type UsageEstimateMeasurement = {
  /** One-based event count at which this snapshot was taken. */
  afterEvent: number;
  /** Missing or null means unknown; an empty array is a measured empty snapshot. */
  reported?: readonly UsageItem[] | null;
};

export type UsageIdentity =
  | { kind: "skill"; name: string }
  | { kind: "tool"; serverId: string; name: string };

export type UsageTokenMismatch = {
  identity: UsageIdentity;
  estimatedTokens: number;
  reportedTokens: number;
};

export type UsageResidentTokenMismatch = {
  identity: UsageIdentity;
  estimatedTokens: number;
  reportedTokens: number;
};

export type UsageResidentTokenEvidenceGap = {
  identity: UsageIdentity;
  estimatedReported: boolean;
  reportedReported: boolean;
};

export type UsagePresenceField =
  "loaded" | "resident" | "inContext" | "definitionInContext";

export type UsagePresenceMismatch = {
  identity: UsageIdentity;
  field: UsagePresenceField;
  estimated: boolean;
  reported: boolean;
};

export type UsageEstimateSnapshot = {
  afterEvent: number;
  status: "unknown" | "match" | "diverged";
  estimatedItems: number;
  reportedItems: number | null;
  estimatedOnly: UsageIdentity[];
  reportedOnly: UsageIdentity[];
  tokenMismatches: UsageTokenMismatch[];
  residentTokenStatus: "unknown" | "match" | "diverged";
  residentTokenMismatches: UsageResidentTokenMismatch[];
  residentTokenEvidenceGaps: UsageResidentTokenEvidenceGap[];
  presenceStatus: "unknown" | "match" | "diverged";
  presenceMismatches: UsagePresenceMismatch[];
};

export type UsageEstimateReplay = {
  snapshots: UsageEstimateSnapshot[];
  firstDivergence: UsageEstimateSnapshot | null;
};

function identityOf(item: UsageItem): UsageIdentity {
  return item.kind === "tool"
    ? { kind: "tool", serverId: item.serverId, name: item.name }
    : { kind: "skill", name: item.name };
}

function identityKey(identity: UsageIdentity): string {
  return identity.kind === "tool"
    ? JSON.stringify([identity.kind, identity.serverId, identity.name])
    : JSON.stringify([identity.kind, identity.name]);
}

function validateReported(reported: readonly UsageItem[]): void {
  const seen = new Set<string>();
  for (const item of reported) {
    if (item === null || typeof item !== "object") {
      throw new TypeError("Reported usage items must be objects");
    }
    if (item.kind !== "skill" && item.kind !== "tool") {
      throw new TypeError("Unknown reported usage item kind");
    }
    if (typeof item.name !== "string" || item.name.length === 0) {
      throw new TypeError("Reported usage item name must be non-empty");
    }
    if (
      item.kind === "tool" &&
      (typeof item.serverId !== "string" || item.serverId.length === 0)
    ) {
      throw new TypeError("Reported tools must include a non-empty serverId");
    }
    if (
      typeof item.tokens !== "number" ||
      !Number.isFinite(item.tokens) ||
      item.tokens < 0
    ) {
      throw new RangeError("Reported tokens must be finite and non-negative");
    }
    const key = identityKey(identityOf(item));
    if (seen.has(key)) {
      throw new RangeError(
        "Reported usage snapshot contains a duplicate identity",
      );
    }
    seen.add(key);
  }
}

/** Replay event prefixes and compare estimates with optional boundary snapshots. */
export function replayUsageEstimate(input: {
  events: readonly SeenEvent[];
  measurements: readonly UsageEstimateMeasurement[];
}): UsageEstimateReplay {
  if (input === null || typeof input !== "object") {
    throw new TypeError("Replay input must be an object");
  }
  if (!Array.isArray(input.events)) {
    throw new TypeError("Events must be an array");
  }
  if (!Array.isArray(input.measurements)) {
    throw new TypeError("Measurements must be an array");
  }

  const orderedMeasurements = input.measurements
    .map((measurement) => {
      if (measurement === null || typeof measurement !== "object") {
        throw new TypeError("Each measurement must be an object");
      }
      if (
        !Number.isSafeInteger(measurement.afterEvent) ||
        measurement.afterEvent < 1 ||
        measurement.afterEvent > input.events.length
      ) {
        throw new RangeError("afterEvent must identify an event boundary");
      }
      return measurement;
    })
    .sort((left, right) => left.afterEvent - right.afterEvent);

  const accumulator = createUsageAccumulator();
  let processedEvents = 0;

  const snapshots: UsageEstimateSnapshot[] = [];
  let firstDivergence: UsageEstimateSnapshot | null = null;

  for (const measurement of orderedMeasurements) {
    const { afterEvent, reported } = measurement;

    while (processedEvents < afterEvent) {
      accumulator.add(input.events[processedEvents]);
      processedEvents += 1;
    }

    const estimatedItemsList = accumulator.items();
    const estimatedById = new Map(
      estimatedItemsList.map((item) => [identityKey(identityOf(item)), item]),
    );
    const estimatedOnly: UsageIdentity[] = [];
    const reportedOnly: UsageIdentity[] = [];
    const tokenMismatches: UsageTokenMismatch[] = [];
    const residentTokenMismatches: UsageResidentTokenMismatch[] = [];
    const residentTokenEvidenceGaps: UsageResidentTokenEvidenceGap[] = [];
    const presenceMismatches: UsagePresenceMismatch[] = [];
    let status: UsageEstimateSnapshot["status"] = "unknown";
    let reportedItems: number | null = null;
    let presenceStatus: UsageEstimateSnapshot["presenceStatus"] = "unknown";
    let residentTokenStatus: UsageEstimateSnapshot["residentTokenStatus"] =
      "unknown";

    if (reported !== undefined && reported !== null) {
      if (!Array.isArray(reported)) {
        throw new TypeError("Reported usage snapshot must be an array or null");
      }
      validateReported(reported);
      const reportedById = new Map(
        reported.map((item) => [identityKey(identityOf(item)), item]),
      );
      for (const [key, estimate] of estimatedById) {
        const observed = reportedById.get(key);
        if (observed === undefined) {
          estimatedOnly.push(identityOf(estimate));
          residentTokenEvidenceGaps.push({
            identity: identityOf(estimate),
            estimatedReported: estimate.residentTokens !== undefined,
            reportedReported: false,
          });
        } else {
          if (estimate.tokens !== observed.tokens) {
            tokenMismatches.push({
              identity: identityOf(estimate),
              estimatedTokens: estimate.tokens,
              reportedTokens: observed.tokens,
            });
          }
          if (
            estimate.residentTokens === undefined ||
            observed.residentTokens === undefined
          ) {
            residentTokenEvidenceGaps.push({
              identity: identityOf(estimate),
              estimatedReported: estimate.residentTokens !== undefined,
              reportedReported: observed.residentTokens !== undefined,
            });
          } else if (estimate.residentTokens !== observed.residentTokens) {
            residentTokenMismatches.push({
              identity: identityOf(estimate),
              estimatedTokens: estimate.residentTokens,
              reportedTokens: observed.residentTokens,
            });
          }
          const fields: UsagePresenceField[] = ["loaded", "resident"];
          if (observed.inContext !== undefined) fields.push("inContext");
          if (observed.definitionInContext !== undefined) {
            fields.push("definitionInContext");
          }
          for (const field of fields) {
            const reportedValue = observed[field];
            const estimatedValue = estimate[field];
            if (
              typeof reportedValue === "boolean" &&
              typeof estimatedValue === "boolean" &&
              reportedValue !== estimatedValue
            ) {
              presenceMismatches.push({
                identity: identityOf(estimate),
                field,
                estimated: estimatedValue,
                reported: reportedValue,
              });
            }
          }
        }
      }
      for (const [key, observed] of reportedById) {
        if (!estimatedById.has(key)) {
          reportedOnly.push(identityOf(observed));
          residentTokenEvidenceGaps.push({
            identity: identityOf(observed),
            estimatedReported: false,
            reportedReported: observed.residentTokens !== undefined,
          });
        }
      }
      reportedItems = reported.length;
      presenceStatus = presenceMismatches.length === 0 ? "match" : "diverged";
      residentTokenStatus =
        residentTokenMismatches.length > 0
          ? "diverged"
          : residentTokenEvidenceGaps.length > 0
            ? "unknown"
            : "match";
      status =
        estimatedOnly.length === 0 &&
        reportedOnly.length === 0 &&
        tokenMismatches.length === 0
          ? "match"
          : "diverged";
    }

    const snapshot: UsageEstimateSnapshot = {
      afterEvent,
      status,
      estimatedItems: estimatedItemsList.length,
      reportedItems,
      estimatedOnly,
      reportedOnly,
      tokenMismatches,
      residentTokenStatus,
      residentTokenMismatches,
      residentTokenEvidenceGaps,
      presenceStatus,
      presenceMismatches,
    };
    snapshots.push(snapshot);
    if (firstDivergence === null && status === "diverged") {
      firstDivergence = snapshot;
    }
  }

  return { snapshots, firstDivergence };
}
