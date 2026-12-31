import {
  compareItemEstimates,
  type ItemSizeObservation,
} from "./item-estimate-comparison.ts";

/** Identity shared by the full definition and one lookup delivery observation. */
export type LookupDeliveryKey = {
  source: string;
  server: string;
  tool: string;
  revision: string;
  observationId: string;
};

/** One full-definition or partial-lookup context observation. */
export type LookupDeliveryObservation = LookupDeliveryKey & {
  side: "full-definition" | "lookup";
  context: string;
  measuredTokens?: number | null;
};

export type LookupDeliveryPair = LookupDeliveryKey & {
  status: "paired" | "incomplete" | "ambiguous";
  evidence: "fixture" | "supplied";
  fullEstimatedTokens: number | null;
  lookupEstimatedTokens: number | null;
  /** Lookup estimate minus full-definition estimate. */
  estimatedDifference: number | null;
  fullMeasuredTokens: number | null;
  lookupMeasuredTokens: number | null;
  /** Lookup measured count minus full-definition measured count. */
  measuredDifference: number | null;
  /** Whether the estimated and measured differences have opposite signs. */
  signsDisagree: boolean | null;
};

export type LookupDeliveryPairSummary = {
  pairs: LookupDeliveryPair[];
  pairCount: number;
  incompleteCount: number;
  ambiguousCount: number;
  signComparedCount: number;
  signDisagreementCount: number;
  signDisagreementRate: number | null;
};

type SideValues = {
  items: LookupDeliveryObservation[];
  ambiguous: boolean;
};
type PairGroup = {
  key: LookupDeliveryKey;
  full?: SideValues;
  lookup?: SideValues;
};

function requireText(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new TypeError(`${label} must be a non-empty string`);
  }
  return value;
}

function keyId(key: LookupDeliveryKey): string {
  return JSON.stringify([
    key.source,
    key.server,
    key.tool,
    key.revision,
    key.observationId,
  ]);
}

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

/**
 * Compare full-definition and looked-up text for exact caller observations.
 * Duplicate endpoints remain visible as ambiguous pairs and are excluded from
 * paired totals. Context text is used for estimates but is never returned.
 */
export function compareLookupDeliveryPairs(
  observations: readonly LookupDeliveryObservation[],
): LookupDeliveryPairSummary {
  if (!Array.isArray(observations)) {
    throw new TypeError("Observations must be an array");
  }

  const groups = new Map<string, PairGroup>();
  const validated: LookupDeliveryObservation[] = [];
  for (const raw of observations) {
    if (typeof raw !== "object" || raw === null) {
      throw new TypeError("Each observation must be an object");
    }
    const key: LookupDeliveryKey = {
      source: requireText(raw.source, "Observation source"),
      server: requireText(raw.server, "Observation server"),
      tool: requireText(raw.tool, "Observation tool"),
      revision: requireText(raw.revision, "Observation revision"),
      observationId: requireText(
        raw.observationId,
        "Observation observationId",
      ),
    };
    if (raw.side !== "full-definition" && raw.side !== "lookup") {
      throw new TypeError(
        'Observation side must be "full-definition" or "lookup"',
      );
    }
    if (typeof raw.context !== "string") {
      throw new TypeError("Observation context must be a string");
    }
    if (
      raw.measuredTokens !== null &&
      raw.measuredTokens !== undefined &&
      (typeof raw.measuredTokens !== "number" ||
        !Number.isSafeInteger(raw.measuredTokens) ||
        raw.measuredTokens < 0)
    ) {
      throw new RangeError(
        "Observation measuredTokens must be a non-negative safe integer or null/undefined",
      );
    }
    const observation: LookupDeliveryObservation = {
      ...key,
      side: raw.side,
      context: raw.context,
      measuredTokens: raw.measuredTokens,
    };
    validated.push(observation);
    const serialized = keyId(key);
    const group = groups.get(serialized) ?? { key };
    const prop = raw.side === "full-definition" ? "full" : "lookup";
    const side = group[prop] ?? { items: [], ambiguous: false };
    side.items.push(observation);
    side.ambiguous = side.items.length > 1;
    group[prop] = side;
    groups.set(serialized, group);
  }

  const fullObs: ItemSizeObservation[] = [];
  const lookupObs: ItemSizeObservation[] = [];
  const fullIndexes = new Map<string, number>();
  const lookupIndexes = new Map<string, number>();
  for (const observation of validated) {
    const target = observation.side === "full-definition" ? fullObs : lookupObs;
    const indexes =
      observation.side === "full-definition" ? fullIndexes : lookupIndexes;
    const serialized = keyId(observation);
    if (!indexes.has(serialized)) {
      indexes.set(serialized, target.length);
      target.push({
        id: observation.tool,
        source: observation.source,
        context: observation.context,
        measuredTokens: observation.measuredTokens,
      });
    }
  }
  const fullCompared = compareItemEstimates(fullObs).items;
  const lookupCompared = compareItemEstimates(lookupObs).items;

  const pairs: LookupDeliveryPair[] = [];
  let pairCount = 0;
  let incompleteCount = 0;
  let ambiguousCount = 0;
  let signComparedCount = 0;
  let signDisagreementCount = 0;
  for (const [serialized, group] of groups) {
    const full = group.full;
    const lookup = group.lookup;
    const ambiguous = full?.ambiguous === true || lookup?.ambiguous === true;
    const paired = full !== undefined && lookup !== undefined && !ambiguous;
    const fullItem = full
      ? fullCompared[fullIndexes.get(serialized)!]
      : undefined;
    const lookupItem = lookup
      ? lookupCompared[lookupIndexes.get(serialized)!]
      : undefined;
    const fullEstimatedTokens = fullItem?.estimatedTokens ?? null;
    const lookupEstimatedTokens = lookupItem?.estimatedTokens ?? null;
    const fullMeasuredTokens =
      fullItem?.status === "measured" ? fullItem.measuredTokens : null;
    const lookupMeasuredTokens =
      lookupItem?.status === "measured" ? lookupItem.measuredTokens : null;
    const estimatedDifference = paired
      ? normalizeZero(lookupEstimatedTokens! - fullEstimatedTokens!)
      : null;
    const hasBothMeasurements =
      paired && fullMeasuredTokens !== null && lookupMeasuredTokens !== null;
    const measuredDifference = hasBothMeasurements
      ? normalizeZero(lookupMeasuredTokens - fullMeasuredTokens)
      : null;
    const signsDisagree = hasBothMeasurements
      ? Math.sign(estimatedDifference!) !== Math.sign(measuredDifference!)
      : null;
    if (ambiguous) ambiguousCount += 1;
    else if (paired) pairCount += 1;
    else incompleteCount += 1;
    if (signsDisagree !== null) {
      signComparedCount += 1;
      if (signsDisagree) signDisagreementCount += 1;
    }
    pairs.push({
      ...group.key,
      status: ambiguous ? "ambiguous" : paired ? "paired" : "incomplete",
      evidence: group.key.source.startsWith("synthetic:")
        ? "fixture"
        : "supplied",
      fullEstimatedTokens,
      lookupEstimatedTokens,
      estimatedDifference,
      fullMeasuredTokens,
      lookupMeasuredTokens,
      measuredDifference,
      signsDisagree,
    });
  }
  return {
    pairs,
    pairCount,
    incompleteCount,
    ambiguousCount,
    signComparedCount,
    signDisagreementCount,
    signDisagreementRate:
      signComparedCount === 0
        ? null
        : signDisagreementCount / signComparedCount,
  };
}
