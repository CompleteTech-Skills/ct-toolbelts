import {
  UnexpectedRequestError,
  checkSearchInput,
  type Connector,
  type FailureKind,
  type SearchInput,
  type SourceScore,
} from "./connector-contract.ts";

export type ReplayScoreListingExpectation = {
  source: string;
  name: string;
  listingUrl: string;
  scores: readonly SourceScore[];
};

export type ReplayScorePageCase = {
  id: string;
  input: SearchInput;
  expected:
    | { ok: true; listings: readonly ReplayScoreListingExpectation[] }
    | { ok: false; failureKind?: FailureKind };
};

export type ReplayScoreDifference = {
  caseId: string;
  page: number;
  source?: string;
  listing?: string;
  field: string;
  expected: unknown;
  actual: unknown;
};

export type ReplayScoreReport = {
  ok: boolean;
  source: string;
  checked: number;
  passed: number;
  failed: number;
  differences: ReplayScoreDifference[];
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function listingKey(source: string, listingUrl: string): string {
  return JSON.stringify([source, listingUrl]);
}

function validateCases(cases: readonly ReplayScorePageCase[]): void {
  if (!Array.isArray(cases) || cases.length === 0) {
    throw new RangeError("At least one replay score case is required.");
  }
  const ids = new Set<string>();
  for (let index = 0; index < cases.length; index += 1) {
    const entry = cases[index];
    if (!isRecord(entry) || typeof entry.id !== "string" || !entry.id.trim()) {
      throw new RangeError(`Replay score case at index ${index} needs an id.`);
    }
    if (ids.has(entry.id)) {
      throw new RangeError(`Duplicate replay score case id: "${entry.id}".`);
    }
    ids.add(entry.id);
    checkSearchInput(entry.input as SearchInput);
    if (!isRecord(entry.expected)) {
      throw new RangeError(
        `Replay score case "${entry.id}" has no expectation.`,
      );
    }
    if (entry.expected.ok === false) continue;
    if (entry.expected.ok !== true || !Array.isArray(entry.expected.listings)) {
      throw new RangeError(
        `Replay score case "${entry.id}" has invalid listings.`,
      );
    }
    const keys = new Set<string>();
    for (const listing of entry.expected.listings) {
      if (
        !isRecord(listing) ||
        typeof listing.source !== "string" ||
        !listing.source ||
        typeof listing.name !== "string" ||
        typeof listing.listingUrl !== "string" ||
        !Array.isArray(listing.scores)
      ) {
        throw new RangeError(
          `Replay score case "${entry.id}" has an invalid listing.`,
        );
      }
      const key = listingKey(listing.source, listing.listingUrl);
      if (keys.has(key)) {
        throw new RangeError(
          `Replay score case "${entry.id}" has duplicate listing identity.`,
        );
      }
      keys.add(key);
      for (const score of listing.scores) {
        if (
          !isRecord(score) ||
          typeof score.label !== "string" ||
          (typeof score.value !== "string" &&
            (typeof score.value !== "number" ||
              !Number.isFinite(score.value))) ||
          (score.max !== undefined &&
            (typeof score.max !== "number" || !Number.isFinite(score.max)))
        ) {
          throw new RangeError(
            `Replay score case "${entry.id}" has an invalid score.`,
          );
        }
      }
    }
  }
}

function scoreDifferences(
  entry: ReplayScorePageCase,
  expected: ReplayScoreListingExpectation,
  actual: unknown,
): ReplayScoreDifference[] {
  const page = entry.input.page ?? 1;
  const identity = { source: expected.source, listing: expected.listingUrl };
  const diff = (
    field: string,
    want: unknown,
    got: unknown,
  ): ReplayScoreDifference => ({
    caseId: entry.id,
    page,
    ...identity,
    field,
    expected: want,
    actual: got,
  });
  if (!Array.isArray(actual)) return [diff("scores", expected.scores, actual)];
  const differences: ReplayScoreDifference[] = [];
  const count = Math.max(expected.scores.length, actual.length);
  for (let index = 0; index < count; index += 1) {
    const want = expected.scores[index];
    const got: unknown = actual[index];
    if (want === undefined) {
      differences.push(diff(`scores[${index}]`, undefined, got));
      continue;
    }
    if (!isRecord(got)) {
      differences.push(diff(`scores[${index}]`, want, got));
      continue;
    }
    for (const field of ["label", "value", "max"] as const) {
      const expectedValue = want[field];
      const actualValue = got[field];
      if (!Object.is(expectedValue, actualValue)) {
        differences.push(
          diff(`scores[${index}].${field}`, expectedValue, actualValue),
        );
      }
    }
  }
  return differences;
}

export async function checkReplayScoreContract(
  connector: Connector,
  cases: readonly ReplayScorePageCase[],
): Promise<ReplayScoreReport> {
  if (
    !isRecord(connector) ||
    typeof connector.source !== "string" ||
    typeof connector.search !== "function"
  ) {
    throw new TypeError("A connector with source and search is required.");
  }
  validateCases(cases);
  const differences: ReplayScoreDifference[] = [];
  let passed = 0;
  for (const entry of cases) {
    const page = entry.input.page ?? 1;
    try {
      const result: unknown = await connector.search(entry.input);
      if (!isRecord(result) || typeof result.ok !== "boolean") {
        differences.push({
          caseId: entry.id,
          page,
          field: "result",
          expected: entry.expected,
          actual: "invalid-result",
        });
      } else if (entry.expected.ok === false) {
        if (
          result.ok ||
          (entry.expected.failureKind !== undefined &&
            result.kind !== entry.expected.failureKind)
        ) {
          differences.push({
            caseId: entry.id,
            page,
            field: "failureKind",
            expected: entry.expected.failureKind ?? "failure",
            actual: result.ok ? "success" : result.kind,
          });
        }
      } else if (!result.ok) {
        differences.push({
          caseId: entry.id,
          page,
          field: "result",
          expected: "success",
          actual: result.kind,
        });
      } else if (!Array.isArray(result.results)) {
        differences.push({
          caseId: entry.id,
          page,
          field: "results",
          expected: "listings",
          actual: typeof result.results,
        });
      } else {
        const actualByKey = new Map<string, Record<string, unknown>[]>();
        for (const [index, item] of result.results.entries()) {
          if (
            !isRecord(item) ||
            typeof item.source !== "string" ||
            typeof item.listingUrl !== "string"
          ) {
            differences.push({
              caseId: entry.id,
              page,
              field: `results[${index}]`,
              expected: "listing with string source and listingUrl",
              actual: "invalid-listing",
            });
            continue;
          }
          const key = listingKey(item.source, item.listingUrl);
          actualByKey.set(key, [...(actualByKey.get(key) ?? []), item]);
        }
        const expectedKeys = new Set<string>();
        for (const listing of entry.expected.listings) {
          const key = listingKey(listing.source, listing.listingUrl);
          expectedKeys.add(key);
          const matches = actualByKey.get(key) ?? [];
          if (matches.length === 0) {
            differences.push({
              caseId: entry.id,
              page,
              source: listing.source,
              listing: listing.listingUrl,
              field: "listing",
              expected: "present",
              actual: "missing",
            });
          } else {
            differences.push(
              ...scoreDifferences(entry, listing, matches[0]?.scores),
            );
            if (matches.length > 1)
              differences.push({
                caseId: entry.id,
                page,
                source: listing.source,
                listing: listing.listingUrl,
                field: "listing",
                expected: 1,
                actual: matches.length,
              });
          }
        }
        for (const [key, matches] of actualByKey) {
          if (expectedKeys.has(key)) continue;
          const item = matches[0];
          differences.push({
            caseId: entry.id,
            page,
            source: String(item?.source),
            listing: String(item?.listingUrl),
            field: "listing",
            expected: "absent",
            actual: "present",
          });
        }
      }
    } catch (error) {
      if (error instanceof UnexpectedRequestError) throw error;
      differences.push({
        caseId: entry.id,
        page,
        field: "result",
        expected: entry.expected,
        actual: "error",
      });
    }
    if (!differences.some((difference) => difference.caseId === entry.id))
      passed += 1;
  }
  return {
    ok: differences.length === 0,
    source: connector.source,
    checked: cases.length,
    passed,
    failed: cases.length - passed,
    differences,
  };
}

export async function assertReplayScoreContract(
  connector: Connector,
  cases: readonly ReplayScorePageCase[],
): Promise<ReplayScoreReport> {
  const report = await checkReplayScoreContract(connector, cases);
  if (!report.ok) throw new Error(formatReplayScoreReport(report));
  return report;
}

export function formatReplayScoreReport(report: ReplayScoreReport): string {
  if (report.ok)
    return `Replay score contract passed for connector "${report.source}" (${report.passed}/${report.checked} passed).`;
  const lines = [
    `Replay score contract failed for connector "${report.source}" (${report.passed}/${report.checked} passed):`,
  ];
  for (const difference of report.differences) {
    const identity =
      difference.source === undefined
        ? ""
        : ` source "${difference.source}" listing "${difference.listing}"`;
    lines.push(
      `- page ${difference.page} case "${difference.caseId}"${identity} field "${difference.field}": expected ${JSON.stringify(difference.expected)}, actual ${JSON.stringify(difference.actual)}`,
    );
  }
  return lines.join("\n");
}
