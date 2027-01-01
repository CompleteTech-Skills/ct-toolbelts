import type {
  ConnectorResult,
  FailureKind,
  SourceListing,
} from "../../connectors/src/connector-contract.ts";

export type ReplayResultSummary = {
  outcome: "ok" | "failure";
  failureKind?: FailureKind;
  rowCount: number | null;
  dropped: number | null;
};

export type DroppedCountDifference = {
  expected: number;
  actual: number;
  delta: number;
};

export type ListingOccurrenceDifference = {
  source: string;
  listingUrl: string;
  count: number;
  expectedCount: number;
  actualCount: number;
  row: SourceListing;
};

export type ListingVariantComparison = {
  expectedCount: number;
  actualCount: number;
  missingCount: number;
  extraCount: number;
  row: SourceListing;
};

export type ListingUrlGroupComparison = {
  source: string;
  listingUrl: string;
  expectedCount: number;
  actualCount: number;
  missingCount: number;
  extraCount: number;
  variants: ListingVariantComparison[];
};

export type OrderChangeEntry = {
  index: number;
  position: number;
  expected: { source: string; listingUrl: string; name: string };
  actual: { source: string; listingUrl: string; name: string };
};

export type ListingMultiplicityComparison = {
  comparable: boolean;
  /**
   * True when both results are ok and their multisets and dropped counts match
   * (order differences are reported separately), or when both failed with the
   * same failure kind.
   */
  matches: boolean;
  /** True when both results are ok and have identical row multisets per source and URL. */
  multisetMatches: boolean;
  /** True when both results are ok and have the exact same row sequence. */
  orderMatches: boolean;
  /** True when both results are ok with identical multisets but a different row order. */
  orderChanged: boolean;
  /** True when both results are ok and have equal connector dropped counts. */
  droppedMatches: boolean;
  expected: ReplayResultSummary;
  actual: ReplayResultSummary;
  droppedDifference: DroppedCountDifference | null;
  missing: ListingOccurrenceDifference[];
  extra: ListingOccurrenceDifference[];
  groups: ListingUrlGroupComparison[];
  totals: {
    expectedRows: number | null;
    actualRows: number | null;
    missingCount: number;
    extraCount: number;
  };
  orderChanges: OrderChangeEntry[];
};

const compareStrings = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertConnectorResult(
  value: unknown,
  label: "expected" | "actual",
): asserts value is ConnectorResult {
  if (!isRecord(value) || typeof value.ok !== "boolean") {
    throw new TypeError(`${label} must be a ConnectorResult.`);
  }
  if (!value.ok) {
    if (typeof value.kind !== "string") {
      throw new TypeError(`${label} failure must include a failure kind.`);
    }
    return;
  }
  if (!Array.isArray(value.results)) {
    throw new TypeError(`${label} success must include a results array.`);
  }
  if (
    typeof value.dropped !== "number" ||
    !Number.isSafeInteger(value.dropped) ||
    value.dropped < 0
  ) {
    throw new TypeError(
      `${label} success must include a non-negative integer dropped count.`,
    );
  }
  for (let i = 0; i < value.results.length; i += 1) {
    const row = value.results[i];
    if (
      !isRecord(row) ||
      typeof row.source !== "string" ||
      typeof row.listingUrl !== "string" ||
      typeof row.name !== "string" ||
      !Array.isArray(row.scores)
    ) {
      throw new TypeError(
        `${label}.results[${i}] must include source, name, listingUrl, and scores.`,
      );
    }
  }
}

function canonicalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeValue(item));
  }
  if (isRecord(value)) {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort(compareStrings)) {
      if (value[key] !== undefined) {
        sorted[key] = canonicalizeValue(value[key]);
      }
    }
    return sorted;
  }
  if (Object.is(value, -0)) {
    return 0;
  }
  return value;
}

function canonicalRowKey(row: SourceListing): string {
  return JSON.stringify(canonicalizeValue(row));
}

function sourceUrlKey(source: string, listingUrl: string): string {
  return JSON.stringify([source, listingUrl]);
}

function summarizeResult(result: ConnectorResult): ReplayResultSummary {
  if (!result.ok) {
    return {
      outcome: "failure",
      failureKind: result.kind,
      rowCount: null,
      dropped: null,
    };
  }
  return {
    outcome: "ok",
    rowCount: result.results.length,
    dropped: result.dropped,
  };
}

/**
 * Compare expected and actual ConnectorResult rows as multisets per
 * `(source, listingUrl)`, preserving exact duplicates separately from rows
 * that differ in folder, version, score, or other listing metadata.
 */
export function compareConnectorReplayListingMultiplicity(
  expected: ConnectorResult,
  actual: ConnectorResult,
): ListingMultiplicityComparison {
  assertConnectorResult(expected, "expected");
  assertConnectorResult(actual, "actual");

  const expectedSummary = summarizeResult(expected);
  const actualSummary = summarizeResult(actual);

  if (!expected.ok || !actual.ok) {
    return {
      comparable: false,
      matches: !expected.ok && !actual.ok && expected.kind === actual.kind,
      multisetMatches: false,
      orderMatches: false,
      orderChanged: false,
      droppedMatches: false,
      expected: expectedSummary,
      actual: actualSummary,
      droppedDifference: null,
      missing: [],
      extra: [],
      groups: [],
      totals: {
        expectedRows: expectedSummary.rowCount,
        actualRows: actualSummary.rowCount,
        missingCount: 0,
        extraCount: 0,
      },
      orderChanges: [],
    };
  }

  type VariantAccumulator = {
    canonicalKey: string;
    expectedCount: number;
    actualCount: number;
    row: SourceListing;
  };
  type GroupAccumulator = {
    source: string;
    listingUrl: string;
    variants: Map<string, VariantAccumulator>;
  };

  const groupMap = new Map<string, GroupAccumulator>();
  const ensureVariant = (row: SourceListing, rowKey: string) => {
    const groupKey = sourceUrlKey(row.source, row.listingUrl);
    let group = groupMap.get(groupKey);
    if (!group) {
      group = {
        source: row.source,
        listingUrl: row.listingUrl,
        variants: new Map<string, VariantAccumulator>(),
      };
      groupMap.set(groupKey, group);
    }
    let variant = group.variants.get(rowKey);
    if (!variant) {
      variant = {
        canonicalKey: rowKey,
        expectedCount: 0,
        actualCount: 0,
        row: structuredClone(row),
      };
      group.variants.set(rowKey, variant);
    }
    return variant;
  };

  const expectedKeys = expected.results.map((row) => {
    const key = canonicalRowKey(row);
    ensureVariant(row, key).expectedCount += 1;
    return key;
  });

  const actualKeys = actual.results.map((row) => {
    const key = canonicalRowKey(row);
    ensureVariant(row, key).actualCount += 1;
    return key;
  });

  const missing: ListingOccurrenceDifference[] = [];
  const extra: ListingOccurrenceDifference[] = [];
  const groups: ListingUrlGroupComparison[] = [];
  let missingCount = 0;
  let extraCount = 0;

  const sortedGroups = [...groupMap.values()].sort(
    (left, right) =>
      compareStrings(left.source, right.source) ||
      compareStrings(left.listingUrl, right.listingUrl),
  );

  for (const group of sortedGroups) {
    const sortedVariants = [...group.variants.values()].sort((left, right) =>
      compareStrings(left.canonicalKey, right.canonicalKey),
    );
    let groupExpected = 0;
    let groupActual = 0;
    let groupMissing = 0;
    let groupExtra = 0;
    const variantReports: ListingVariantComparison[] = [];

    for (const variant of sortedVariants) {
      const variantMissing = Math.max(
        0,
        variant.expectedCount - variant.actualCount,
      );
      const variantExtra = Math.max(
        0,
        variant.actualCount - variant.expectedCount,
      );
      groupExpected += variant.expectedCount;
      groupActual += variant.actualCount;
      groupMissing += variantMissing;
      groupExtra += variantExtra;
      missingCount += variantMissing;
      extraCount += variantExtra;

      variantReports.push({
        expectedCount: variant.expectedCount,
        actualCount: variant.actualCount,
        missingCount: variantMissing,
        extraCount: variantExtra,
        row: structuredClone(variant.row),
      });

      if (variantMissing > 0) {
        missing.push({
          source: group.source,
          listingUrl: group.listingUrl,
          count: variantMissing,
          expectedCount: variant.expectedCount,
          actualCount: variant.actualCount,
          row: structuredClone(variant.row),
        });
      }
      if (variantExtra > 0) {
        extra.push({
          source: group.source,
          listingUrl: group.listingUrl,
          count: variantExtra,
          expectedCount: variant.expectedCount,
          actualCount: variant.actualCount,
          row: structuredClone(variant.row),
        });
      }
    }

    groups.push({
      source: group.source,
      listingUrl: group.listingUrl,
      expectedCount: groupExpected,
      actualCount: groupActual,
      missingCount: groupMissing,
      extraCount: groupExtra,
      variants: variantReports,
    });
  }

  const orderChanges: OrderChangeEntry[] = [];
  const sharedLength = Math.min(expectedKeys.length, actualKeys.length);
  for (let i = 0; i < sharedLength; i += 1) {
    if (expectedKeys[i] !== actualKeys[i]) {
      const exp = expected.results[i];
      const act = actual.results[i];
      orderChanges.push({
        index: i,
        position: i + 1,
        expected: {
          source: exp.source,
          listingUrl: exp.listingUrl,
          name: exp.name,
        },
        actual: {
          source: act.source,
          listingUrl: act.listingUrl,
          name: act.name,
        },
      });
    }
  }

  const multisetMatches = missingCount === 0 && extraCount === 0;
  const orderMatches =
    expectedKeys.length === actualKeys.length && orderChanges.length === 0;
  const orderChanged = multisetMatches && !orderMatches;
  const droppedMatches = expected.dropped === actual.dropped;
  const droppedDifference: DroppedCountDifference | null = droppedMatches
    ? null
    : {
        expected: expected.dropped,
        actual: actual.dropped,
        delta: actual.dropped - expected.dropped,
      };

  return {
    comparable: true,
    matches: multisetMatches && droppedMatches,
    multisetMatches,
    orderMatches,
    orderChanged,
    droppedMatches,
    expected: expectedSummary,
    actual: actualSummary,
    droppedDifference,
    missing,
    extra,
    groups,
    totals: {
      expectedRows: expected.results.length,
      actualRows: actual.results.length,
      missingCount,
      extraCount,
    },
    orderChanges,
  };
}
