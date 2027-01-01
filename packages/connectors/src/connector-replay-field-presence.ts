export type FieldPresenceKind =
  | "absent"
  | "undefined"
  | "null"
  | "empty-list"
  | "list"
  | "zero"
  | "number"
  | "empty-string"
  | "string"
  | "boolean"
  | "object";

export type FieldDifferenceKind = "lost" | "invented" | "changed";

export type ReplayFieldDifference = {
  page: number;
  listing: number;
  field: string;
  kind: FieldDifferenceKind;
  original: FieldPresenceKind;
  replayed: FieldPresenceKind;
};

export type ReplayPage = {
  page: number;
  results: readonly unknown[];
};

export type ReplayFieldPresenceReport = {
  equal: boolean;
  pagesChecked: number;
  listingsChecked: number;
  differences: ReplayFieldDifference[];
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function classifyFieldValue(
  present: boolean,
  value: unknown,
): FieldPresenceKind {
  if (!present) return "absent";
  if (value === undefined) return "undefined";
  if (value === null) return "null";
  if (Array.isArray(value)) return value.length === 0 ? "empty-list" : "list";
  if (typeof value === "number") return value === 0 ? "zero" : "number";
  if (typeof value === "string")
    return value === "" ? "empty-string" : "string";
  if (typeof value === "boolean") return "boolean";
  return "object";
}

export function roundTripViaJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

const ORDINARY_KEY = /^[A-Za-z_][A-Za-z0-9_-]*$/;

function appendKey(field: string, key: string): string {
  if (ORDINARY_KEY.test(key)) {
    return field ? `${field}.${key}` : key;
  }
  return `${field}[${JSON.stringify(key)}]`;
}

function appendIndex(field: string, index: number): string {
  return `${field}[${index}]`;
}

function pushDifference(
  differences: ReplayFieldDifference[],
  page: number,
  listing: number,
  field: string,
  kind: FieldDifferenceKind,
  original: FieldPresenceKind,
  replayed: FieldPresenceKind,
): void {
  differences.push({ page, listing, field, kind, original, replayed });
}

function compareValues(
  left: unknown,
  right: unknown,
  field: string,
  page: number,
  listing: number,
  differences: ReplayFieldDifference[],
): void {
  if (Object.is(left, right)) return;

  if (Array.isArray(left) && Array.isArray(right)) {
    const length = Math.max(left.length, right.length);
    for (let index = 0; index < length; index += 1) {
      const itemField = appendIndex(field, index);
      if (index >= left.length) {
        pushDifference(
          differences,
          page,
          listing,
          itemField,
          "invented",
          "absent",
          classifyFieldValue(true, right[index]),
        );
      } else if (index >= right.length) {
        pushDifference(
          differences,
          page,
          listing,
          itemField,
          "lost",
          classifyFieldValue(true, left[index]),
          "absent",
        );
      } else {
        compareValues(
          left[index],
          right[index],
          itemField,
          page,
          listing,
          differences,
        );
      }
    }
    return;
  }

  if (isRecord(left) && isRecord(right)) {
    const keys = [
      ...new Set([...Object.keys(left), ...Object.keys(right)]),
    ].sort();
    for (const key of keys) {
      const childField = appendKey(field, key);
      const inLeft = Object.hasOwn(left, key);
      const inRight = Object.hasOwn(right, key);
      if (inLeft && !inRight) {
        pushDifference(
          differences,
          page,
          listing,
          childField,
          "lost",
          classifyFieldValue(true, left[key]),
          "absent",
        );
      } else if (!inLeft && inRight) {
        pushDifference(
          differences,
          page,
          listing,
          childField,
          "invented",
          "absent",
          classifyFieldValue(true, right[key]),
        );
      } else {
        compareValues(
          left[key],
          right[key],
          childField,
          page,
          listing,
          differences,
        );
      }
    }
    return;
  }

  pushDifference(
    differences,
    page,
    listing,
    field,
    "changed",
    classifyFieldValue(true, left),
    classifyFieldValue(true, right),
  );
}

export function compareListingFieldPresence(
  original: unknown,
  replayed: unknown,
  page = 1,
  listing = 1,
): ReplayFieldDifference[] {
  const differences: ReplayFieldDifference[] = [];
  compareValues(original, replayed, "", page, listing, differences);
  return differences;
}

function indexPages(pages: readonly ReplayPage[]): Map<number, ReplayPage> {
  const indexed = new Map<number, ReplayPage>();
  for (const entry of pages) {
    if (!Number.isInteger(entry.page) || entry.page < 1) {
      throw new RangeError("Page numbers must be positive integers.");
    }
    if (indexed.has(entry.page)) {
      throw new RangeError(`Duplicate page number: ${entry.page}.`);
    }
    indexed.set(entry.page, entry);
  }
  return indexed;
}

export function compareReplayPagesFieldPresence(
  originalPages: readonly ReplayPage[],
  replayedPages: readonly ReplayPage[],
): ReplayFieldPresenceReport {
  const leftByPage = indexPages(originalPages);
  const rightByPage = indexPages(replayedPages);
  const pageNumbers = [
    ...new Set([...leftByPage.keys(), ...rightByPage.keys()]),
  ].sort((a, b) => a - b);

  const differences: ReplayFieldDifference[] = [];
  let listingsChecked = 0;

  for (const pageNumber of pageNumbers) {
    const leftPage = leftByPage.get(pageNumber);
    const rightPage = rightByPage.get(pageNumber);
    if (leftPage !== undefined && rightPage === undefined) {
      pushDifference(
        differences,
        pageNumber,
        0,
        "$page",
        "lost",
        "object",
        "absent",
      );
      continue;
    }
    if (leftPage === undefined && rightPage !== undefined) {
      pushDifference(
        differences,
        pageNumber,
        0,
        "$page",
        "invented",
        "absent",
        "object",
      );
      continue;
    }
    if (leftPage === undefined || rightPage === undefined) continue;

    const count = Math.max(leftPage.results.length, rightPage.results.length);
    for (let index = 0; index < count; index += 1) {
      const listingNumber = index + 1;
      if (index >= leftPage.results.length) {
        pushDifference(
          differences,
          pageNumber,
          listingNumber,
          "$listing",
          "invented",
          "absent",
          classifyFieldValue(true, rightPage.results[index]),
        );
      } else if (index >= rightPage.results.length) {
        pushDifference(
          differences,
          pageNumber,
          listingNumber,
          "$listing",
          "lost",
          classifyFieldValue(true, leftPage.results[index]),
          "absent",
        );
      } else {
        listingsChecked += 1;
        differences.push(
          ...compareListingFieldPresence(
            leftPage.results[index],
            rightPage.results[index],
            pageNumber,
            listingNumber,
          ),
        );
      }
    }
  }

  return {
    equal: differences.length === 0,
    pagesChecked: pageNumbers.length,
    listingsChecked,
    differences,
  };
}
