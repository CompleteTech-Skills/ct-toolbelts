import type {
  ConnectorResult,
  FailureKind,
  SourceListing,
  SourceScore,
} from "./connector-contract.ts";

export type MetadataField = "scores" | "categories" | "tags";

export type ExpectedReplayResult =
  | { ok: true; results: readonly SourceListing[] }
  | { ok: false; kind?: FailureKind };

export type DuplicateFieldIssueKind =
  | "missing"
  | "extra"
  | "reordered"
  | "absent-vs-empty"
  | "duplicate-listing-missing"
  | "duplicate-listing-extra"
  | "listing-identity-mismatch"
  | "failure-mismatch"
  | "unexpected-failure"
  | "unexpected-success";

export type DuplicateFieldDifference = {
  kind: DuplicateFieldIssueKind;
  listingIndex?: number;
  listingName?: string;
  listingUrl?: string;
  field: MetadataField | "results" | "ok" | "kind";
  position?: number;
  expectedPosition?: number;
  actualPosition?: number;
  expected?: unknown;
  actual?: unknown;
  message: string;
};

export type DuplicateFieldOrderReport =
  | { ok: true; listingsChecked: number }
  | {
      ok: false;
      listingsChecked: number;
      difference: DuplicateFieldDifference;
    };

const METADATA_FIELDS: readonly MetadataField[] = [
  "scores",
  "categories",
  "tags",
];

function valueKey(value: unknown): string {
  if (typeof value === "number" && Object.is(value, -0)) return "number:-0";
  return `${typeof value}:${JSON.stringify(value)}`;
}

function scoreKey(score: SourceScore): string {
  const maxPart = Object.hasOwn(score, "max")
    ? score.max === undefined
      ? "undefined"
      : valueKey(score.max)
    : "absent";
  return JSON.stringify([
    valueKey(score.label),
    valueKey(score.value),
    maxPart,
  ]);
}

function itemKey(field: MetadataField, item: unknown): string {
  if (field === "scores") return scoreKey(item as SourceScore);
  return valueKey(item);
}

function countKeys(keys: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1);
  return counts;
}

function compareOrderedItems(
  field: MetadataField,
  listingIndex: number,
  expectedListing: SourceListing,
  expectedItems: readonly unknown[],
  actualItems: readonly unknown[],
): DuplicateFieldDifference | undefined {
  const expectedKeys = expectedItems.map((item) => itemKey(field, item));
  const actualKeys = actualItems.map((item) => itemKey(field, item));
  const expectedCounts = countKeys(expectedKeys);
  const actualCounts = countKeys(actualKeys);
  const limit = Math.max(expectedItems.length, actualItems.length);
  const identity = {
    listingIndex,
    listingName: expectedListing.name,
    listingUrl: expectedListing.listingUrl,
  };

  for (let index = 0; index < limit; index += 1) {
    if (index >= expectedItems.length) {
      return {
        kind: "extra",
        ...identity,
        field,
        position: index,
        expected: undefined,
        actual: actualItems[index],
        message: `Listing ${indexLabel(listingIndex, expectedListing.name)} has an extra ${field} entry at position ${index}.`,
      };
    }
    if (index >= actualItems.length) {
      return {
        kind: "missing",
        ...identity,
        field,
        position: index,
        expected: expectedItems[index],
        actual: undefined,
        message: `Listing ${indexLabel(listingIndex, expectedListing.name)} is missing a ${field} entry at position ${index}.`,
      };
    }

    const wantKey = expectedKeys[index];
    const gotKey = actualKeys[index];
    if (wantKey === gotKey) continue;

    const wantExpectedCount = expectedCounts.get(wantKey) ?? 0;
    const wantActualCount = actualCounts.get(wantKey) ?? 0;
    if (wantExpectedCount > wantActualCount) {
      return {
        kind: "missing",
        ...identity,
        field,
        position: index,
        expected: expectedItems[index],
        actual: actualItems[index],
        message: `Listing ${indexLabel(listingIndex, expectedListing.name)} is missing ${field} entry at position ${index}.`,
      };
    }

    const gotExpectedCount = expectedCounts.get(gotKey) ?? 0;
    const gotActualCount = actualCounts.get(gotKey) ?? 0;
    if (gotActualCount > gotExpectedCount) {
      return {
        kind: "extra",
        ...identity,
        field,
        position: index,
        expected: expectedItems[index],
        actual: actualItems[index],
        message: `Listing ${indexLabel(listingIndex, expectedListing.name)} has an extra ${field} entry at position ${index}.`,
      };
    }

    const actualPosition = actualKeys.indexOf(wantKey, index + 1);
    return {
      kind: "reordered",
      ...identity,
      field,
      position: index,
      expectedPosition: index,
      actualPosition: actualPosition === -1 ? undefined : actualPosition,
      expected: expectedItems[index],
      actual: actualItems[index],
      message: `Listing ${indexLabel(listingIndex, expectedListing.name)} has a reordered ${field} entry at position ${index}.`,
    };
  }

  return undefined;
}

function indexLabel(listingIndex: number, name: string): string {
  return `#${listingIndex} (${JSON.stringify(name)})`;
}

function compareListingMetadata(
  listingIndex: number,
  expectedListing: SourceListing,
  actualListing: SourceListing,
): DuplicateFieldDifference | undefined {
  const identity = {
    listingIndex,
    listingName: expectedListing.name,
    listingUrl: expectedListing.listingUrl,
  };

  for (const field of METADATA_FIELDS) {
    const expectedPresent =
      Object.hasOwn(expectedListing, field) &&
      expectedListing[field] !== undefined;
    const actualPresent =
      Object.hasOwn(actualListing, field) && actualListing[field] !== undefined;

    if (expectedPresent !== actualPresent) {
      const expectedValue = expectedListing[field];
      const actualValue = actualListing[field];
      const presentValue = expectedPresent ? expectedValue : actualValue;
      const isEmptyArray =
        Array.isArray(presentValue) && presentValue.length === 0;
      const kind: DuplicateFieldIssueKind = isEmptyArray
        ? "absent-vs-empty"
        : expectedPresent
          ? "missing"
          : "extra";
      return {
        kind,
        ...identity,
        field,
        position: 0,
        expected: expectedValue,
        actual: actualValue,
        message: isEmptyArray
          ? `Listing ${indexLabel(listingIndex, expectedListing.name)} differs on ${field}: absent vs empty array.`
          : `Listing ${indexLabel(listingIndex, expectedListing.name)} is ${expectedPresent ? "missing" : "unexpectedly carrying"} ${field}.`,
      };
    }

    if (!expectedPresent) continue;

    const expectedItems = expectedListing[field];
    const actualItems = actualListing[field];
    if (!Array.isArray(expectedItems) || !Array.isArray(actualItems)) {
      return {
        kind: expectedItems === undefined ? "extra" : "missing",
        ...identity,
        field,
        position: 0,
        expected: expectedItems,
        actual: actualItems,
        message: `Listing ${indexLabel(listingIndex, expectedListing.name)} has non-array ${field}.`,
      };
    }

    const difference = compareOrderedItems(
      field,
      listingIndex,
      expectedListing,
      expectedItems,
      actualItems,
    );
    if (difference !== undefined) return difference;
  }

  return undefined;
}

function hasEarlierListingWithSameName(
  listings: readonly SourceListing[],
  index: number,
  name: string,
): boolean {
  for (let i = 0; i < index; i += 1) {
    if (listings[i]?.name === name) return true;
  }
  return false;
}

export function compareReplayDuplicateFieldOrder(
  expected: ExpectedReplayResult,
  actual: ConnectorResult,
): DuplicateFieldOrderReport {
  if (!expected.ok) {
    if (actual.ok) {
      return {
        ok: false,
        listingsChecked: 0,
        difference: {
          kind: "unexpected-success",
          field: "ok",
          expected: false,
          actual: true,
          message: "Expected a failure result, but replay returned ok: true.",
        },
      };
    }
    if (expected.kind !== undefined && expected.kind !== actual.kind) {
      return {
        ok: false,
        listingsChecked: 0,
        difference: {
          kind: "failure-mismatch",
          field: "kind",
          expected: expected.kind,
          actual: actual.kind,
          message: `Expected failure kind "${expected.kind}", got "${actual.kind}".`,
        },
      };
    }
    return { ok: true, listingsChecked: 0 };
  }

  if (!actual.ok) {
    return {
      ok: false,
      listingsChecked: 0,
      difference: {
        kind: "unexpected-failure",
        field: "ok",
        expected: true,
        actual: actual.kind,
        message: `Expected ok: true, but replay failed with kind "${actual.kind}".`,
      },
    };
  }

  const sharedCount = Math.min(expected.results.length, actual.results.length);
  for (let index = 0; index < sharedCount; index += 1) {
    const expectedListing = expected.results[index];
    const actualListing = actual.results[index];
    if (
      expectedListing.listingUrl !== actualListing.listingUrl ||
      expectedListing.name !== actualListing.name
    ) {
      const expectedUrlLater = actual.results
        .slice(index + 1)
        .some((listing) => listing.listingUrl === expectedListing.listingUrl);
      const missingExpected = !expectedUrlLater;
      const missingListing = missingExpected ? expectedListing : actualListing;
      const kind =
        expectedListing.listingUrl === actualListing.listingUrl
          ? "listing-identity-mismatch"
          : missingExpected
            ? hasEarlierListingWithSameName(
                expected.results,
                index,
                expectedListing.name,
              )
              ? "duplicate-listing-missing"
              : "missing"
            : hasEarlierListingWithSameName(
                  actual.results,
                  index,
                  actualListing.name,
                )
              ? "duplicate-listing-extra"
              : "extra";
      return {
        ok: false,
        listingsChecked: index,
        difference: {
          kind,
          listingIndex: index,
          listingName: missingListing.name,
          listingUrl: missingListing.listingUrl,
          field: "results",
          position: index,
          expected: missingExpected ? expectedListing : undefined,
          actual: missingExpected ? undefined : actualListing,
          message:
            kind === "listing-identity-mismatch"
              ? `Listing ${indexLabel(index, expectedListing.name)} has a different name for the same listing URL.`
              : missingExpected
                ? `Listing ${indexLabel(index, expectedListing.name)} is missing from replay results.`
                : `Unexpected listing ${indexLabel(index, actualListing.name)} in replay results.`,
        },
      };
    }

    const difference = compareListingMetadata(
      index,
      expectedListing,
      actualListing,
    );
    if (difference !== undefined) {
      return { ok: false, listingsChecked: index + 1, difference };
    }
  }

  if (expected.results.length > actual.results.length) {
    const missingIndex = actual.results.length;
    const missingListing = expected.results[missingIndex];
    const isDuplicateListing = hasEarlierListingWithSameName(
      expected.results,
      missingIndex,
      missingListing.name,
    );
    return {
      ok: false,
      listingsChecked: sharedCount,
      difference: {
        kind: isDuplicateListing ? "duplicate-listing-missing" : "missing",
        listingIndex: missingIndex,
        listingName: missingListing.name,
        listingUrl: missingListing.listingUrl,
        field: "results",
        position: missingIndex,
        expected: missingListing.name,
        actual: undefined,
        message: isDuplicateListing
          ? `Duplicate listing ${indexLabel(missingIndex, missingListing.name)} is missing from replay results.`
          : `Listing ${indexLabel(missingIndex, missingListing.name)} is missing from replay results.`,
      },
    };
  }

  if (actual.results.length > expected.results.length) {
    const extraIndex = expected.results.length;
    const extraListing = actual.results[extraIndex];
    const isDuplicateListing = hasEarlierListingWithSameName(
      actual.results,
      extraIndex,
      extraListing.name,
    );
    return {
      ok: false,
      listingsChecked: sharedCount,
      difference: {
        kind: isDuplicateListing ? "duplicate-listing-extra" : "extra",
        listingIndex: extraIndex,
        listingName: extraListing.name,
        listingUrl: extraListing.listingUrl,
        field: "results",
        position: extraIndex,
        expected: undefined,
        actual: extraListing.name,
        message: isDuplicateListing
          ? `Unexpected duplicate listing ${indexLabel(extraIndex, extraListing.name)} in replay results.`
          : `Unexpected extra listing ${indexLabel(extraIndex, extraListing.name)} in replay results.`,
      },
    };
  }

  return { ok: true, listingsChecked: sharedCount };
}

export function formatReplayDuplicateFieldOrderReport(
  report: DuplicateFieldOrderReport,
): string {
  if (report.ok) {
    return `Replay duplicate field order matched (${report.listingsChecked} listing(s) checked).`;
  }
  return `Replay duplicate field order failed: ${report.difference.message}`;
}

export function assertReplayDuplicateFieldOrder(
  expected: ExpectedReplayResult,
  actual: ConnectorResult,
): DuplicateFieldOrderReport {
  const report = compareReplayDuplicateFieldOrder(expected, actual);
  if (!report.ok)
    throw new Error(formatReplayDuplicateFieldOrderReport(report));
  return report;
}
