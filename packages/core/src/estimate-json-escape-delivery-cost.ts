import { estimateItemSize } from "./item-size.ts";

export type JsonEscapeEncoding = "literal" | "escaped";

export type JsonEscapeDeliveryEntry = {
  source: string;
  id: string;
  revision: string;
  encoding: JsonEscapeEncoding;
  json: string;
};

export type JsonEscapePairStatus =
  "paired" | "missing-escaped" | "missing-literal";

export type JsonEscapeDeliveryPair = {
  source: string;
  id: string;
  revision: string;
  status: JsonEscapePairStatus;
  literalCodePoints: number | null;
  escapedCodePoints: number | null;
  /** Escaped code points minus literal code points, or null when unpaired. */
  codePointDifference: number | null;
  literalEstimatedTokens: number | null;
  escapedEstimatedTokens: number | null;
  /** Escaped estimate minus literal estimate, or null when unpaired. */
  estimatedTokenDifference: number | null;
  estimateBasis: "estimate-only";
};

export type JsonEscapeDeliverySummary = {
  pairs: JsonEscapeDeliveryPair[];
  totals: {
    pairedCount: number;
    missingCounterpartCount: number;
    literalCodePoints: number;
    escapedCodePoints: number;
    codePointDifference: number;
    literalEstimatedTokens: number;
    escapedEstimatedTokens: number;
    estimatedTokenDifference: number;
  };
  estimateBasis: "estimate-only";
};

type JsonSegment =
  { kind: "raw"; text: string } | { kind: "string"; decoded: string };

function codePointCount(text: string): number {
  let count = 0;
  for (const _point of text) count += 1;
  return count;
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function identity(entry: JsonEscapeDeliveryEntry): string {
  return JSON.stringify([entry.source, entry.id, entry.revision]);
}

function canonical(value: unknown): string {
  if (typeof value === "number" && !Number.isFinite(value)) {
    throw new TypeError("JSON definition contains a non-finite number");
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonical).join(",")}]`;
  }
  if (typeof value === "object" && value !== null) {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort(compareText);
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/**
 * Split already-validated JSON text into raw non-string slices (preserving
 * whitespace, indentation, punctuation, numbers, and literals verbatim) and
 * decoded string tokens.
 */
function scanJsonSegments(json: string): JsonSegment[] {
  const segments: JsonSegment[] = [];
  let index = 0;
  let rawStart = 0;

  while (index < json.length) {
    if (json[index] === '"') {
      if (index > rawStart) {
        segments.push({ kind: "raw", text: json.slice(rawStart, index) });
      }
      const stringStart = index;
      index += 1;
      while (index < json.length) {
        const ch = json[index];
        if (ch === "\\") {
          index += 2;
          continue;
        }
        if (ch === '"') {
          index += 1;
          break;
        }
        index += 1;
      }
      const rawToken = json.slice(stringStart, index);
      segments.push({
        kind: "string",
        decoded: JSON.parse(rawToken) as string,
      });
      rawStart = index;
    } else {
      index += 1;
    }
  }

  if (rawStart < json.length) {
    segments.push({ kind: "raw", text: json.slice(rawStart) });
  }
  return segments;
}

function assertIsolatedEscaping(
  literalJson: string,
  literalParsed: unknown,
  escapedJson: string,
  escapedParsed: unknown,
): void {
  if (canonical(literalParsed) !== canonical(escapedParsed)) {
    throw new RangeError(
      "Paired definitions must decode to the same JSON value",
    );
  }
  const literalSegments = scanJsonSegments(literalJson);
  const escapedSegments = scanJsonSegments(escapedJson);
  if (literalSegments.length !== escapedSegments.length) {
    throw new RangeError(
      "Paired representations must preserve key order and structure",
    );
  }
  for (let i = 0; i < literalSegments.length; i += 1) {
    const left = literalSegments[i];
    const right = escapedSegments[i];
    if (left.kind !== right.kind) {
      throw new RangeError(
        "Paired representations must preserve key order and structure",
      );
    }
    if (left.kind === "string" && right.kind === "string") {
      if (left.decoded !== right.decoded) {
        throw new RangeError(
          "Paired representations must preserve key order and structure",
        );
      }
    } else if (left.kind === "raw" && right.kind === "raw") {
      if (left.text !== right.text) {
        throw new RangeError(
          "Paired representations must use the same layout outside strings; compare indentation separately",
        );
      }
    }
  }
}

/**
 * Measure the effect of JSON string escaping on the existing character-based
 * estimate (`estimateItemSize`) for tool definitions. Entries are paired by
 * source, item id, and revision. Both representations must decode to the same
 * JSON definition with identical layout (whitespace/indentation/punctuation
 * outside strings) and key order so that only string escaping varies.
 *
 * Source JSON text is used only for validation and estimation and is never
 * returned. Unpaired entries are reported with null counterpart fields and
 * excluded from paired totals. No token readings are invented.
 */
export function estimateJsonEscapeDeliveryCost(
  entries: readonly JsonEscapeDeliveryEntry[],
): JsonEscapeDeliverySummary {
  if (!Array.isArray(entries)) {
    throw new TypeError("Entries must be an array");
  }

  const groups = new Map<
    string,
    {
      source: string;
      id: string;
      revision: string;
      literal?: JsonEscapeDeliveryEntry;
      escaped?: JsonEscapeDeliveryEntry;
    }
  >();
  const parsed = new Map<JsonEscapeDeliveryEntry, unknown>();

  for (const entry of entries) {
    if (typeof entry !== "object" || entry === null) {
      throw new TypeError("Each entry must be an object");
    }
    for (const field of ["source", "id", "revision"] as const) {
      if (
        typeof entry[field] !== "string" ||
        entry[field].trim().length === 0
      ) {
        throw new TypeError(`Entry ${field} must be a non-empty string`);
      }
    }
    if (entry.encoding !== "literal" && entry.encoding !== "escaped") {
      throw new TypeError("Entry encoding must be literal or escaped");
    }
    if (typeof entry.json !== "string") {
      throw new TypeError("Entry json must be a string");
    }
    let definition: unknown;
    try {
      definition = JSON.parse(entry.json);
    } catch {
      throw new TypeError("Entry json must contain valid JSON");
    }
    parsed.set(entry, definition);

    const key = identity(entry);
    let group = groups.get(key);
    if (!group) {
      group = {
        source: entry.source,
        id: entry.id,
        revision: entry.revision,
      };
      groups.set(key, group);
    }
    if (entry.encoding === "literal") {
      if (group.literal) {
        throw new TypeError(
          "Duplicate literal entry for source, item, and revision",
        );
      }
      group.literal = entry;
    } else {
      if (group.escaped) {
        throw new TypeError(
          "Duplicate escaped entry for source, item, and revision",
        );
      }
      group.escaped = entry;
    }
  }

  const ordered = [...groups.values()].sort(
    (a, b) =>
      compareText(a.source, b.source) ||
      compareText(a.id, b.id) ||
      compareText(a.revision, b.revision),
  );

  const pairs: JsonEscapeDeliveryPair[] = [];
  let pairedCount = 0;
  let missingCounterpartCount = 0;
  let totalLiteralCodePoints = 0;
  let totalEscapedCodePoints = 0;
  let totalLiteralEstimatedTokens = 0;
  let totalEscapedEstimatedTokens = 0;

  for (const group of ordered) {
    const { literal, escaped } = group;
    if (!literal || !escaped) {
      missingCounterpartCount += 1;
      const literalCodePoints = literal ? codePointCount(literal.json) : null;
      const escapedCodePoints = escaped ? codePointCount(escaped.json) : null;
      const literalEstimatedTokens = literal
        ? estimateItemSize(literal.json)
        : null;
      const escapedEstimatedTokens = escaped
        ? estimateItemSize(escaped.json)
        : null;
      pairs.push({
        source: group.source,
        id: group.id,
        revision: group.revision,
        status: literal ? "missing-escaped" : "missing-literal",
        literalCodePoints,
        escapedCodePoints,
        codePointDifference: null,
        literalEstimatedTokens,
        escapedEstimatedTokens,
        estimatedTokenDifference: null,
        estimateBasis: "estimate-only",
      });
      continue;
    }

    assertIsolatedEscaping(
      literal.json,
      parsed.get(literal),
      escaped.json,
      parsed.get(escaped),
    );

    const literalCodePoints = codePointCount(literal.json);
    const escapedCodePoints = codePointCount(escaped.json);
    const literalEstimatedTokens = estimateItemSize(literal.json);
    const escapedEstimatedTokens = estimateItemSize(escaped.json);

    pairedCount += 1;
    totalLiteralCodePoints += literalCodePoints;
    totalEscapedCodePoints += escapedCodePoints;
    totalLiteralEstimatedTokens += literalEstimatedTokens;
    totalEscapedEstimatedTokens += escapedEstimatedTokens;

    pairs.push({
      source: group.source,
      id: group.id,
      revision: group.revision,
      status: "paired",
      literalCodePoints,
      escapedCodePoints,
      codePointDifference: escapedCodePoints - literalCodePoints,
      literalEstimatedTokens,
      escapedEstimatedTokens,
      estimatedTokenDifference: escapedEstimatedTokens - literalEstimatedTokens,
      estimateBasis: "estimate-only",
    });
  }

  return {
    pairs,
    totals: {
      pairedCount,
      missingCounterpartCount,
      literalCodePoints: totalLiteralCodePoints,
      escapedCodePoints: totalEscapedCodePoints,
      codePointDifference: totalEscapedCodePoints - totalLiteralCodePoints,
      literalEstimatedTokens: totalLiteralEstimatedTokens,
      escapedEstimatedTokens: totalEscapedEstimatedTokens,
      estimatedTokenDifference:
        totalEscapedEstimatedTokens - totalLiteralEstimatedTokens,
    },
    estimateBasis: "estimate-only",
  };
}
