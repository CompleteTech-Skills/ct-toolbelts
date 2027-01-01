import { compareItemEstimates } from "./item-estimate-comparison.ts";

export type FormattingObservation = {
  source: string;
  id: string;
  revision: string;
  format: "compact" | "indented";
  json: string;
  measuredTokens?: number | null;
};

type PairStatus =
  | "measured"
  | "missing-measurement"
  | "unmatched-compact"
  | "unmatched-indented";

export type FormattingOverheadPair = {
  source: string;
  id: string;
  revision: string;
  status: PairStatus;
  compactEstimatedTokens: number | null;
  indentedEstimatedTokens: number | null;
  /** Indented estimate minus compact estimate. */
  estimatedDifference: number | null;
  compactMeasuredTokens: number | null;
  indentedMeasuredTokens: number | null;
  /** Indented supplied count minus compact supplied count. */
  measuredDifference: number | null;
  /** Estimated difference minus measured difference. */
  differenceError: number | null;
};

export type FormattingOverheadSummary = {
  pairs: FormattingOverheadPair[];
  measuredPairCount: number;
  unmatchedPairCount: number;
  totalEstimatedDifference: number;
  /** Null when no pair has both measured readings. */
  totalMeasuredDifference: number | null;
  /** Null when no pair has both measured readings. */
  totalDifferenceError: number | null;
};

function canonical(value: unknown): string {
  if (typeof value === "number" && !Number.isFinite(value)) {
    throw new TypeError("JSON definition contains a non-finite number");
  }
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    const entries = Object.entries(value).sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    );
    return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${canonical(entry)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function identity(row: FormattingObservation): string {
  return JSON.stringify([row.source, row.id, row.revision]);
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** Compare compact and indented JSON text for identical supplied definitions. */
export function estimateFormattingOverhead(
  observations: readonly FormattingObservation[],
): FormattingOverheadSummary {
  if (!Array.isArray(observations))
    throw new TypeError("Observations must be an array");
  const groups = new Map<
    string,
    {
      source: string;
      id: string;
      revision: string;
      compact?: FormattingObservation;
      indented?: FormattingObservation;
    }
  >();
  const parsed = new Map<FormattingObservation, unknown>();

  for (const row of observations) {
    if (typeof row !== "object" || row === null)
      throw new TypeError("Each observation must be an object");
    for (const field of ["source", "id", "revision"] as const) {
      if (typeof row[field] !== "string" || row[field].trim().length === 0) {
        throw new TypeError(`Observation ${field} must be a non-empty string`);
      }
    }
    if (row.format !== "compact" && row.format !== "indented") {
      throw new TypeError("Observation format must be compact or indented");
    }
    if (typeof row.json !== "string")
      throw new TypeError("Observation json must be a string");
    let definition: unknown;
    try {
      definition = JSON.parse(row.json);
    } catch {
      throw new TypeError("Observation json must contain valid JSON");
    }
    parsed.set(row, definition);
    const key = identity(row);
    let group = groups.get(key);
    if (!group) {
      group = { source: row.source, id: row.id, revision: row.revision };
      groups.set(key, group);
    }
    if (row.format === "compact") {
      if (group.compact)
        throw new TypeError(
          "Duplicate compact observation for source, item, and revision",
        );
      group.compact = row;
    } else {
      if (group.indented)
        throw new TypeError(
          "Duplicate indented observation for source, item, and revision",
        );
      group.indented = row;
    }
  }

  const ordered = [...groups.values()].sort(
    (a, b) =>
      compareText(a.source, b.source) ||
      compareText(a.id, b.id) ||
      compareText(a.revision, b.revision),
  );
  const pairs: FormattingOverheadPair[] = [];
  let measuredPairCount = 0;
  let unmatchedPairCount = 0;
  let totalEstimatedDifference = 0;
  let totalMeasuredDifference = 0;
  let totalDifferenceError = 0;
  for (const group of ordered) {
    const { compact, indented } = group;
    if (!compact || !indented) {
      unmatchedPairCount += 1;
      pairs.push({
        source: group.source,
        id: group.id,
        revision: group.revision,
        status: compact ? "unmatched-compact" : "unmatched-indented",
        compactEstimatedTokens: null,
        indentedEstimatedTokens: null,
        estimatedDifference: null,
        compactMeasuredTokens: null,
        indentedMeasuredTokens: null,
        measuredDifference: null,
        differenceError: null,
      });
      continue;
    }
    if (canonical(parsed.get(compact)) !== canonical(parsed.get(indented))) {
      throw new TypeError(
        "Compact and indented observations must describe the same JSON definition",
      );
    }
    const compared = compareItemEstimates([
      {
        id: group.id,
        source: group.source,
        context: compact.json,
        measuredTokens: compact.measuredTokens,
      },
      {
        id: group.id,
        source: group.source,
        context: indented.json,
        measuredTokens: indented.measuredTokens,
      },
    ]).items;
    const compactEstimate = compared[0].estimatedTokens;
    const indentedEstimate = compared[1].estimatedTokens;
    const estimatedDifference = indentedEstimate - compactEstimate;
    totalEstimatedDifference += estimatedDifference;
    const bothMeasured =
      compared[0].status === "measured" && compared[1].status === "measured";
    const measuredDifference = bothMeasured
      ? compared[1].measuredTokens! - compared[0].measuredTokens!
      : null;
    const differenceError =
      measuredDifference === null
        ? null
        : estimatedDifference - measuredDifference;
    if (bothMeasured && measuredDifference !== null) {
      measuredPairCount += 1;
      totalMeasuredDifference += measuredDifference;
      totalDifferenceError += estimatedDifference - measuredDifference;
    }
    pairs.push({
      source: group.source,
      id: group.id,
      revision: group.revision,
      status: bothMeasured ? "measured" : "missing-measurement",
      compactEstimatedTokens: compactEstimate,
      indentedEstimatedTokens: indentedEstimate,
      estimatedDifference,
      compactMeasuredTokens: compared[0].measuredTokens,
      indentedMeasuredTokens: compared[1].measuredTokens,
      measuredDifference,
      differenceError,
    });
  }
  return {
    pairs,
    measuredPairCount,
    unmatchedPairCount,
    totalEstimatedDifference,
    totalMeasuredDifference:
      measuredPairCount === 0 ? null : totalMeasuredDifference,
    totalDifferenceError: measuredPairCount === 0 ? null : totalDifferenceError,
  };
}
