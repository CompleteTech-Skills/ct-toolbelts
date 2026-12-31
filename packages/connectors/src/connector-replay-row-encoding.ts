import type {
  Connector,
  ConnectorResult,
  FailureKind,
  FetchLike,
  SearchInput,
  SourceListing,
} from "./connector-contract.ts";
import { createReplayFetch } from "./replay-fetch.ts";

export type ConnectorReplayRowEncodingFactory = (
  fetch: FetchLike,
) => Pick<Connector, "search">;

export type RowEncodingOutcome =
  | "matched"
  | "lost-optional-field"
  | "dropped-row"
  | "lost-response"
  | "mismatch";

export type RowEncodingDisagreementKind =
  | "lost-response"
  | "dropped-row"
  | "extra-row"
  | "lost-optional-field"
  | "unexpected-field"
  | "value-mismatch"
  | "order-mismatch"
  | "metadata-mismatch";

export type RowEncodingDisagreement = {
  /** 1-based row position for row/field issues, or null for page/response issues. */
  row: number | null;
  /** Field or metadata path where actual disagreed with expected. */
  field: string;
  /** Machine-readable disagreement classification. */
  kind: RowEncodingDisagreementKind;
  /** Concise summary that never echoes raw response bodies or field text. */
  detail: string;
};

export type ExpectedRowEncodingPage = {
  results: readonly SourceListing[];
  dropped: number;
  more: boolean;
  total?: { count: number; exact: boolean };
};

export type ConnectorReplayRowEncodingOptions = {
  /** Synthetic search endpoint expected by the connector under test. */
  endpoint: string;
  /** Query parameter carrying the search term (defaults to "query"). */
  queryParameter?: string;
  /** Optional synthetic owner filter sent in the request. */
  owner?: string;
  /** Synthetic search term (defaults to "toolbelt"). */
  searchText?: string;
  /** Page number to request (defaults to 1). */
  page?: number;
  /** Raw JSON text fixture to serve verbatim via replay fetch. */
  rawText?: string;
  /** Caller-specified expected retained rows, order, dropped count, and pagination metadata. */
  expected: ExpectedRowEncodingPage;
};

export type ConnectorReplayRowEncodingReport = {
  ok: boolean;
  outcome: RowEncodingOutcome;
  checkedRows: number;
  expectedDropped: number;
  actualDropped: number | null;
  failureKind: FailureKind | null;
  disagreements: RowEncodingDisagreement[];
};

const OPTIONAL_LISTING_FIELDS = new Set<string>([
  "description",
  "provider",
  "repo",
  "path",
  "refAndPath",
  "sourceVersion",
  "contentHash",
  "official",
  "tags",
  "categories",
]);

/**
 * Raw JSON text fixture with ordinary multilingual listing data and one row
 * carrying an escaped unpaired high surrogate (\uD800) beside valid
 * supplementary characters (\uD83D\uDE80 and \uD842\uDFB7).
 */
export const DEFAULT_ROW_ENCODING_FIXTURE = [
  "{",
  '  "items": [',
  "    {",
  '      "source": "synthetic-catalog",',
  '      "name": "Café 日本語 工具 🚀",',
  '      "listingUrl": "https://items.example.test/multilingual-1",',
  '      "description": "Outil multilingue — أداة بحث — 𠮷野家",',
  '      "provider": "Example Labs",',
  '      "repo": "github.com/example-org/sample-skills",',
  '      "path": "skills/multilingual",',
  '      "scores": [{ "label": "stars", "value": 42, "max": 100 }],',
  '      "tags": ["i18n", "日本語"]',
  "    },",
  "    {",
  '      "source": "synthetic-catalog",',
  '      "name": "Surrogate Check 𝄞",',
  '      "listingUrl": "https://items.example.test/surrogate-2",',
  '      "description": "Valid \\uD83D\\uDE80 beside unpaired \\uD800 and \\uD842\\uDFB7",',
  '      "provider": "Example Labs",',
  '      "scores": [{ "label": "rank", "value": 1 }],',
  '      "tags": ["encoding"]',
  "    }",
  "  ],",
  '  "more": true,',
  '  "total": { "count": 5, "exact": true }',
  "}",
].join("\n");

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function buildRequestUrl(
  endpoint: string,
  queryParameter: string,
  searchText: string,
  owner: string | undefined,
  page: number,
): string {
  const url = new URL(endpoint);
  url.searchParams.set(queryParameter, searchText);
  if (owner !== undefined) url.searchParams.set("owner", owner);
  url.searchParams.set("page", String(page));
  return url.href;
}

function validateOptions(options: ConnectorReplayRowEncodingOptions): {
  endpoint: string;
  queryParameter: string;
  searchText: string;
  owner: string | undefined;
  page: number;
  rawText: string;
  expected: ExpectedRowEncodingPage;
} {
  if (!isRecord(options) || typeof options.endpoint !== "string") {
    throw new TypeError("A synthetic endpoint and expected page are required.");
  }
  let endpoint: string;
  try {
    endpoint = new URL(options.endpoint).href;
  } catch {
    throw new RangeError("The synthetic endpoint must be a valid URL.");
  }
  const queryParameter = options.queryParameter ?? "query";
  if (typeof queryParameter !== "string" || queryParameter.length === 0) {
    throw new TypeError("queryParameter must be a non-empty string.");
  }
  const searchText = options.searchText ?? "toolbelt";
  if (typeof searchText !== "string" || searchText.trim().length === 0) {
    throw new TypeError("searchText must be a non-empty string.");
  }
  const owner = options.owner;
  if (owner !== undefined && typeof owner !== "string") {
    throw new TypeError("owner must be a string when provided.");
  }
  const page = options.page ?? 1;
  if (!Number.isInteger(page) || page < 1) {
    throw new RangeError("page must be a positive integer.");
  }
  const rawText = options.rawText ?? DEFAULT_ROW_ENCODING_FIXTURE;
  if (typeof rawText !== "string") {
    throw new TypeError("rawText must be a string.");
  }
  const expected = options.expected;
  if (
    !isRecord(expected) ||
    !Array.isArray(expected.results) ||
    !Number.isInteger(expected.dropped) ||
    expected.dropped < 0 ||
    typeof expected.more !== "boolean"
  ) {
    throw new TypeError(
      "expected must include results array, non-negative integer dropped, and boolean more.",
    );
  }
  if (expected.total !== undefined) {
    if (
      !isRecord(expected.total) ||
      !Number.isInteger(expected.total.count) ||
      expected.total.count < 0 ||
      typeof expected.total.exact !== "boolean"
    ) {
      throw new TypeError(
        "expected.total must include non-negative integer count and boolean exact.",
      );
    }
  }
  return {
    endpoint,
    queryParameter,
    searchText,
    owner,
    page,
    rawText,
    expected,
  };
}

function rowIdentity(listing: unknown): string | undefined {
  if (!isRecord(listing)) return undefined;
  const source = typeof listing.source === "string" ? listing.source : "";
  const url = typeof listing.listingUrl === "string" ? listing.listingUrl : "";
  const name = typeof listing.name === "string" ? listing.name : "";
  if (!source && !url && !name) return undefined;
  return `${source}\0${url}\0${name}`;
}

function isPermutationOfIdentities(
  expected: readonly unknown[],
  actual: readonly unknown[],
): boolean {
  if (expected.length !== actual.length || expected.length < 2) return false;
  const counts = new Map<string, number>();
  for (const row of expected) {
    const id = rowIdentity(row);
    if (id === undefined) return false;
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  for (const row of actual) {
    const id = rowIdentity(row);
    if (id === undefined) return false;
    const next = (counts.get(id) ?? 0) - 1;
    if (next < 0) return false;
    if (next === 0) counts.delete(id);
    else counts.set(id, next);
  }
  return counts.size === 0;
}

function compareFieldValues(
  expected: unknown,
  actual: unknown,
  row: number,
  field: string,
  topLevel: boolean,
  disagreements: RowEncodingDisagreement[],
): void {
  if (Object.is(expected, actual)) return;

  if (topLevel && expected !== undefined && actual === undefined) {
    const isOptional = OPTIONAL_LISTING_FIELDS.has(field);
    disagreements.push({
      row,
      field,
      kind: isOptional ? "lost-optional-field" : "value-mismatch",
      detail: isOptional
        ? `Row ${row} optional field ${field} was lost.`
        : `Row ${row} field ${field} was missing.`,
    });
    return;
  }

  if (topLevel && expected === undefined && actual !== undefined) {
    disagreements.push({
      row,
      field,
      kind: "unexpected-field",
      detail: `Row ${row} field ${field} was unexpectedly present.`,
    });
    return;
  }

  if (Array.isArray(expected) && Array.isArray(actual)) {
    const length = Math.max(expected.length, actual.length);
    for (let index = 0; index < length; index += 1) {
      const childField = `${field}[${index}]`;
      if (index >= actual.length) {
        disagreements.push({
          row,
          field: childField,
          kind: "value-mismatch",
          detail: `Row ${row} field ${childField} was missing.`,
        });
      } else if (index >= expected.length) {
        disagreements.push({
          row,
          field: childField,
          kind: "unexpected-field",
          detail: `Row ${row} field ${childField} was unexpectedly present.`,
        });
      } else {
        compareFieldValues(
          expected[index],
          actual[index],
          row,
          childField,
          false,
          disagreements,
        );
      }
    }
    return;
  }

  if (isRecord(expected) && isRecord(actual)) {
    const keys = [
      ...new Set([...Object.keys(expected), ...Object.keys(actual)]),
    ].sort();
    for (const key of keys) {
      const childField = `${field}.${key}`;
      compareFieldValues(
        expected[key],
        actual[key],
        row,
        childField,
        false,
        disagreements,
      );
    }
    return;
  }

  disagreements.push({
    row,
    field,
    kind: "value-mismatch",
    detail: `Row ${row} field ${field} did not match expected value.`,
  });
}

function compareListingRow(
  expected: SourceListing,
  actual: unknown,
  row: number,
  disagreements: RowEncodingDisagreement[],
): void {
  if (!isRecord(actual)) {
    disagreements.push({
      row,
      field: "$row",
      kind: "value-mismatch",
      detail: `Row ${row} was not a listing object.`,
    });
    return;
  }
  const expectedRecord = expected as unknown as Record<string, unknown>;
  const keys = [
    ...new Set([...Object.keys(expectedRecord), ...Object.keys(actual)]),
  ].sort();
  for (const key of keys) {
    compareFieldValues(
      expectedRecord[key],
      actual[key],
      row,
      key,
      true,
      disagreements,
    );
  }
}

function classifyOutcome(
  result: ConnectorResult,
  expected: ExpectedRowEncodingPage,
  disagreements: readonly RowEncodingDisagreement[],
): RowEncodingOutcome {
  if (disagreements.length === 0) return "matched";
  if (!result.ok) return "lost-response";
  if (
    disagreements.some((item) => item.kind === "dropped-row") ||
    result.results.length < expected.results.length
  ) {
    return "dropped-row";
  }
  if (disagreements.every((item) => item.kind === "lost-optional-field")) {
    return "lost-optional-field";
  }
  return "mismatch";
}

/**
 * Compares a connector result directly against an expected page without
 * dumping response bodies or raw field values in any disagreement message.
 */
export function compareRowEncodingPageResult(
  result: ConnectorResult,
  expected: ExpectedRowEncodingPage,
): ConnectorReplayRowEncodingReport {
  const disagreements: RowEncodingDisagreement[] = [];

  if (!result.ok) {
    disagreements.push({
      row: null,
      field: "$response",
      kind: "lost-response",
      detail: `Response was lost with failure kind ${result.kind}.`,
    });
    return {
      ok: false,
      outcome: "lost-response",
      checkedRows: 0,
      expectedDropped: expected.dropped,
      actualDropped: null,
      failureKind: result.kind,
      disagreements,
    };
  }

  if (result.more !== expected.more) {
    disagreements.push({
      row: null,
      field: "more",
      kind: "metadata-mismatch",
      detail: `Pagination field more expected ${String(expected.more)}, received ${String(result.more)}.`,
    });
  }

  if (expected.total === undefined && result.total !== undefined) {
    disagreements.push({
      row: null,
      field: "total",
      kind: "metadata-mismatch",
      detail: "Pagination field total was unexpectedly present.",
    });
  } else if (expected.total !== undefined && result.total === undefined) {
    disagreements.push({
      row: null,
      field: "total",
      kind: "metadata-mismatch",
      detail: "Pagination field total was missing.",
    });
  } else if (expected.total !== undefined && result.total !== undefined) {
    if (result.total.count !== expected.total.count) {
      disagreements.push({
        row: null,
        field: "total.count",
        kind: "metadata-mismatch",
        detail: `Pagination field total.count expected ${expected.total.count}, received ${result.total.count}.`,
      });
    }
    if (result.total.exact !== expected.total.exact) {
      disagreements.push({
        row: null,
        field: "total.exact",
        kind: "metadata-mismatch",
        detail: `Pagination field total.exact expected ${String(expected.total.exact)}, received ${String(result.total.exact)}.`,
      });
    }
  }

  if (result.dropped !== expected.dropped) {
    disagreements.push({
      row: null,
      field: "dropped",
      kind: "metadata-mismatch",
      detail: `Dropped count expected ${expected.dropped}, received ${result.dropped}.`,
    });
  }

  const reordered = isPermutationOfIdentities(expected.results, result.results);
  const rowCount = Math.max(expected.results.length, result.results.length);
  for (let index = 0; index < rowCount; index += 1) {
    const rowNumber = index + 1;
    if (index >= result.results.length) {
      disagreements.push({
        row: rowNumber,
        field: "$row",
        kind: "dropped-row",
        detail: `Row ${rowNumber} was dropped.`,
      });
      continue;
    }
    if (index >= expected.results.length) {
      disagreements.push({
        row: rowNumber,
        field: "$row",
        kind: "extra-row",
        detail: `Row ${rowNumber} was unexpectedly retained.`,
      });
      continue;
    }
    if (
      reordered &&
      rowIdentity(expected.results[index]) !==
        rowIdentity(result.results[index])
    ) {
      disagreements.push({
        row: rowNumber,
        field: "$row",
        kind: "order-mismatch",
        detail: `Row ${rowNumber} was returned out of expected order.`,
      });
      continue;
    }
    compareListingRow(
      expected.results[index],
      result.results[index],
      rowNumber,
      disagreements,
    );
  }

  const outcome = classifyOutcome(result, expected, disagreements);
  return {
    ok: disagreements.length === 0,
    outcome,
    checkedRows: Math.min(expected.results.length, result.results.length),
    expectedDropped: expected.dropped,
    actualDropped: result.dropped,
    failureKind: null,
    disagreements,
  };
}

/**
 * Replays a raw JSON text fixture with multilingual data and a malformed
 * Unicode field through a caller-supplied connector and reports any
 * disagreement by row and field without dumping response bodies.
 */
export async function checkConnectorReplayRowEncoding(
  factory: ConnectorReplayRowEncodingFactory,
  options: ConnectorReplayRowEncodingOptions,
): Promise<ConnectorReplayRowEncodingReport> {
  if (typeof factory !== "function") {
    throw new TypeError("A connector factory is required.");
  }
  const validated = validateOptions(options);
  const url = buildRequestUrl(
    validated.endpoint,
    validated.queryParameter,
    validated.searchText,
    validated.owner,
    validated.page,
  );
  const replay = createReplayFetch(
    {
      exchanges: [
        {
          request: { method: "GET", url, auth: "none" },
          response: {
            status: 200,
            headers: { "content-type": "application/json; charset=utf-8" },
            rawText: validated.rawText,
          },
        },
      ],
    },
    { mode: "sequential", trackCompletion: true },
  );
  const connector = factory(replay);
  if (typeof connector?.search !== "function") {
    throw new TypeError("The connector factory must return a search function.");
  }
  const input: SearchInput = {
    text: validated.searchText,
    ...(validated.owner === undefined ? {} : { owner: validated.owner }),
    page: validated.page,
  };
  const result = await connector.search(input);
  replay.assertComplete?.();
  return compareRowEncodingPageResult(result, validated.expected);
}

/**
 * Same as checkConnectorReplayRowEncoding, throwing a concise body-free error
 * when the returned page disagrees with the caller's expectation.
 */
export async function assertConnectorReplayRowEncoding(
  factory: ConnectorReplayRowEncodingFactory,
  options: ConnectorReplayRowEncodingOptions,
): Promise<ConnectorReplayRowEncodingReport> {
  const report = await checkConnectorReplayRowEncoding(factory, options);
  if (!report.ok) {
    const locations = report.disagreements
      .map((item) =>
        item.row === null
          ? `${item.field} (${item.kind})`
          : `row ${item.row} ${item.field} (${item.kind})`,
      )
      .join("; ");
    throw new Error(
      `Connector row encoding replay failed (${report.outcome}): ${locations}.`,
    );
  }
  return report;
}
