import type {
  ConnectorResult,
  FailureKind,
  SourceListing,
} from "../../connectors/src/connector-contract.ts";

export const COMPARABLE_LISTING_FIELDS = [
  "name",
  "description",
  "provider",
  "repo",
  "path",
  "refAndPath",
  "sourceVersion",
  "contentHash",
  "scores",
  "official",
  "tags",
  "categories",
] as const;

export type ComparableListingField = (typeof COMPARABLE_LISTING_FIELDS)[number];

export type ReplayResultSummary = {
  outcome: "ok" | "failure";
  failureKind?: FailureKind;
  rowCount: number | null;
  dropped: number | null;
};

export type FieldDifference = {
  field: ComparableListingField;
  expected: unknown;
  actual: unknown;
  expectedPresent: boolean;
  actualPresent: boolean;
};

export type IndexedListing = {
  index: number;
  row: SourceListing;
};

export type ExactListingMatch = {
  expectedIndex: number;
  actualIndex: number;
  row: SourceListing;
};

export type MatchedFieldMismatch = {
  expectedIndex: number;
  actualIndex: number;
  expected: SourceListing;
  actual: SourceListing;
  differences: FieldDifference[];
  differingFields: ComparableListingField[];
};

export type ListingGroupStatus =
  "matched" | "mismatch" | "ambiguous" | "missing-only" | "extra-only";

export type ListingFieldAssociationGroup = {
  source: string;
  listingUrl: string;
  status: ListingGroupStatus;
  expectedCount: number;
  actualCount: number;
  exactMatches: ExactListingMatch[];
  mismatch: MatchedFieldMismatch | null;
  ambiguous: boolean;
  unmatchedExpected: IndexedListing[];
  unmatchedActual: IndexedListing[];
  differingFields: ComparableListingField[];
};

export type FieldAssociationComparisonStatus =
  | "match"
  | "order-changed"
  | "mismatch"
  | "ambiguous"
  | "outcome-mismatch"
  | "failure-match"
  | "failure-mismatch";

export type FieldAssociationComparison = {
  comparable: boolean;
  status: FieldAssociationComparisonStatus;
  matches: boolean;
  associationsMatch: boolean;
  orderMatches: boolean;
  orderChanged: boolean;
  hasFieldMismatches: boolean;
  hasAmbiguousGroups: boolean;
  hasCountMismatches: boolean;
  expected: ReplayResultSummary;
  actual: ReplayResultSummary;
  groups: ListingFieldAssociationGroup[];
  mismatchedGroups: ListingFieldAssociationGroup[];
  ambiguousGroups: ListingFieldAssociationGroup[];
  totals: {
    expectedRows: number | null;
    actualRows: number | null;
    groupCount: number;
    matchedGroupCount: number;
    mismatchedGroupCount: number;
    ambiguousGroupCount: number;
    missingOnlyGroupCount: number;
    extraOnlyGroupCount: number;
    exactMatchCount: number;
    pairedMismatchCount: number;
    unmatchedExpectedCount: number;
    unmatchedActualCount: number;
  };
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

function canonicalFieldKey(value: unknown): string {
  return value === undefined
    ? "undefined"
    : JSON.stringify(canonicalizeValue(value));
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

function cloneOptionalValue(value: unknown): unknown {
  return value === undefined ? undefined : structuredClone(value);
}

function diffListingFields(
  expected: SourceListing,
  actual: SourceListing,
): FieldDifference[] {
  const differences: FieldDifference[] = [];
  for (const field of COMPARABLE_LISTING_FIELDS) {
    const expectedValue = expected[field];
    const actualValue = actual[field];
    if (canonicalFieldKey(expectedValue) !== canonicalFieldKey(actualValue)) {
      differences.push({
        field,
        expected: cloneOptionalValue(expectedValue),
        actual: cloneOptionalValue(actualValue),
        expectedPresent: expectedValue !== undefined,
        actualPresent: actualValue !== undefined,
      });
    }
  }
  return differences;
}

function collectAmbiguousDifferingFields(
  expectedRows: readonly IndexedListing[],
  actualRows: readonly IndexedListing[],
): ComparableListingField[] {
  const allRows = [...expectedRows, ...actualRows];
  const differing: ComparableListingField[] = [];
  for (const field of COMPARABLE_LISTING_FIELDS) {
    const distinct = new Set<string>();
    for (const entry of allRows) {
      distinct.add(canonicalFieldKey(entry.row[field]));
      if (distinct.size > 1) {
        differing.push(field);
        break;
      }
    }
  }
  return differing;
}

/**
 * Compare expected and actual ConnectorResult payloads by `(source, listingUrl)`
 * to detect metadata attached to the wrong listing even when totals, field
 * counts, and value sets agree.
 *
 * Preserves multiplicity for repeated listing addresses. Exact duplicates pair
 * first; a single remaining expected/actual pair is diffed field by field; any
 * larger remainder is reported as ambiguous without guessing pairings.
 * Typed failures are handled separately from empty successful pages.
 */
export function compareConnectorReplayFieldAssociations(
  expected: ConnectorResult,
  actual: ConnectorResult,
): FieldAssociationComparison {
  assertConnectorResult(expected, "expected");
  assertConnectorResult(actual, "actual");

  const expectedSummary = summarizeResult(expected);
  const actualSummary = summarizeResult(actual);

  if (!expected.ok || !actual.ok) {
    const bothFailed = !expected.ok && !actual.ok;
    const sameFailure = bothFailed && expected.kind === actual.kind;
    const status: FieldAssociationComparisonStatus = sameFailure
      ? "failure-match"
      : bothFailed
        ? "failure-mismatch"
        : "outcome-mismatch";

    return {
      comparable: false,
      status,
      matches: sameFailure,
      associationsMatch: false,
      orderMatches: false,
      orderChanged: false,
      hasFieldMismatches: false,
      hasAmbiguousGroups: false,
      hasCountMismatches: false,
      expected: expectedSummary,
      actual: actualSummary,
      groups: [],
      mismatchedGroups: [],
      ambiguousGroups: [],
      totals: {
        expectedRows: expectedSummary.rowCount,
        actualRows: actualSummary.rowCount,
        groupCount: 0,
        matchedGroupCount: 0,
        mismatchedGroupCount: 0,
        ambiguousGroupCount: 0,
        missingOnlyGroupCount: 0,
        extraOnlyGroupCount: 0,
        exactMatchCount: 0,
        pairedMismatchCount: 0,
        unmatchedExpectedCount: 0,
        unmatchedActualCount: 0,
      },
    };
  }

  type GroupBucket = {
    source: string;
    listingUrl: string;
    expected: { index: number; key: string; row: SourceListing }[];
    actual: { index: number; key: string; row: SourceListing }[];
  };

  const bucketMap = new Map<string, GroupBucket>();
  const ensureBucket = (source: string, listingUrl: string): GroupBucket => {
    const key = sourceUrlKey(source, listingUrl);
    let bucket = bucketMap.get(key);
    if (!bucket) {
      bucket = { source, listingUrl, expected: [], actual: [] };
      bucketMap.set(key, bucket);
    }
    return bucket;
  };

  const expectedOrderKeys = expected.results.map((row, index) => {
    const key = canonicalRowKey(row);
    ensureBucket(row.source, row.listingUrl).expected.push({
      index,
      key,
      row,
    });
    return key;
  });

  const actualOrderKeys = actual.results.map((row, index) => {
    const key = canonicalRowKey(row);
    ensureBucket(row.source, row.listingUrl).actual.push({
      index,
      key,
      row,
    });
    return key;
  });

  const sortedBuckets = [...bucketMap.values()].sort(
    (left, right) =>
      compareStrings(left.source, right.source) ||
      compareStrings(left.listingUrl, right.listingUrl),
  );

  const groups: ListingFieldAssociationGroup[] = [];
  const mismatchedGroups: ListingFieldAssociationGroup[] = [];
  const ambiguousGroups: ListingFieldAssociationGroup[] = [];

  let matchedGroupCount = 0;
  let mismatchedGroupCount = 0;
  let ambiguousGroupCount = 0;
  let missingOnlyGroupCount = 0;
  let extraOnlyGroupCount = 0;
  let exactMatchCount = 0;
  let pairedMismatchCount = 0;
  let unmatchedExpectedCount = 0;
  let unmatchedActualCount = 0;

  for (const bucket of sortedBuckets) {
    const actualByKey = new Map<
      string,
      {
        entries: { index: number; key: string; row: SourceListing }[];
        nextIndex: number;
      }
    >();
    for (const entry of bucket.actual) {
      let queue = actualByKey.get(entry.key);
      if (!queue) {
        queue = { entries: [], nextIndex: 0 };
        actualByKey.set(entry.key, queue);
      }
      queue.entries.push(entry);
    }

    const exactMatches: ExactListingMatch[] = [];
    const remainingExpected: IndexedListing[] = [];
    const matchedActualIndices = new Set<number>();

    for (const entry of bucket.expected) {
      const queue = actualByKey.get(entry.key);
      const match =
        queue && queue.nextIndex < queue.entries.length
          ? queue.entries[queue.nextIndex++]
          : undefined;
      if (match) {
        matchedActualIndices.add(match.index);
        exactMatches.push({
          expectedIndex: entry.index,
          actualIndex: match.index,
          row: structuredClone(entry.row),
        });
      } else {
        remainingExpected.push({
          index: entry.index,
          row: structuredClone(entry.row),
        });
      }
    }

    const remainingActual: IndexedListing[] = bucket.actual
      .filter((entry) => !matchedActualIndices.has(entry.index))
      .map((entry) => ({
        index: entry.index,
        row: structuredClone(entry.row),
      }));

    exactMatchCount += exactMatches.length;

    let status: ListingGroupStatus;
    let mismatch: MatchedFieldMismatch | null = null;
    let ambiguous = false;
    let differingFields: ComparableListingField[] = [];
    let unmatchedExpected: IndexedListing[] = [];
    let unmatchedActual: IndexedListing[] = [];

    if (remainingExpected.length === 0 && remainingActual.length === 0) {
      status = "matched";
      matchedGroupCount += 1;
    } else if (remainingExpected.length === 1 && remainingActual.length === 1) {
      const exp = remainingExpected[0];
      const act = remainingActual[0];
      const differences = diffListingFields(exp.row, act.row);
      differingFields = differences.map((diff) => diff.field);
      mismatch = {
        expectedIndex: exp.index,
        actualIndex: act.index,
        expected: exp.row,
        actual: act.row,
        differences,
        differingFields,
      };
      status = "mismatch";
      mismatchedGroupCount += 1;
      pairedMismatchCount += 1;
    } else if (remainingExpected.length > 0 && remainingActual.length === 0) {
      status = "missing-only";
      missingOnlyGroupCount += 1;
      unmatchedExpected = remainingExpected;
      unmatchedExpectedCount += remainingExpected.length;
    } else if (remainingExpected.length === 0 && remainingActual.length > 0) {
      status = "extra-only";
      extraOnlyGroupCount += 1;
      unmatchedActual = remainingActual;
      unmatchedActualCount += remainingActual.length;
    } else {
      status = "ambiguous";
      ambiguous = true;
      ambiguousGroupCount += 1;
      unmatchedExpected = remainingExpected;
      unmatchedActual = remainingActual;
      unmatchedExpectedCount += remainingExpected.length;
      unmatchedActualCount += remainingActual.length;
      differingFields = collectAmbiguousDifferingFields(
        remainingExpected,
        remainingActual,
      );
    }

    const group: ListingFieldAssociationGroup = {
      source: bucket.source,
      listingUrl: bucket.listingUrl,
      status,
      expectedCount: bucket.expected.length,
      actualCount: bucket.actual.length,
      exactMatches,
      mismatch,
      ambiguous,
      unmatchedExpected,
      unmatchedActual,
      differingFields,
    };

    groups.push(group);
    if (status === "mismatch") {
      mismatchedGroups.push(group);
    } else if (status === "ambiguous") {
      ambiguousGroups.push(group);
    }
  }

  const hasFieldMismatches = mismatchedGroupCount > 0;
  const hasAmbiguousGroups = ambiguousGroupCount > 0;
  const hasCountMismatches =
    missingOnlyGroupCount > 0 || extraOnlyGroupCount > 0;
  const associationsMatch =
    !hasFieldMismatches && !hasAmbiguousGroups && !hasCountMismatches;

  const orderMatches =
    expectedOrderKeys.length === actualOrderKeys.length &&
    expectedOrderKeys.every((key, index) => key === actualOrderKeys[index]);
  const orderChanged = associationsMatch && !orderMatches;

  const status: FieldAssociationComparisonStatus = hasAmbiguousGroups
    ? "ambiguous"
    : hasFieldMismatches || hasCountMismatches
      ? "mismatch"
      : orderChanged
        ? "order-changed"
        : "match";

  return {
    comparable: true,
    status,
    matches: associationsMatch,
    associationsMatch,
    orderMatches,
    orderChanged,
    hasFieldMismatches,
    hasAmbiguousGroups,
    hasCountMismatches,
    expected: expectedSummary,
    actual: actualSummary,
    groups,
    mismatchedGroups,
    ambiguousGroups,
    totals: {
      expectedRows: expected.results.length,
      actualRows: actual.results.length,
      groupCount: groups.length,
      matchedGroupCount,
      mismatchedGroupCount,
      ambiguousGroupCount,
      missingOnlyGroupCount,
      extraOnlyGroupCount,
      exactMatchCount,
      pairedMismatchCount,
      unmatchedExpectedCount,
      unmatchedActualCount,
    },
  };
}
