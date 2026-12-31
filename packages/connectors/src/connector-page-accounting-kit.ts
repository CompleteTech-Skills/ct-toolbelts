import {
  UnexpectedRequestError,
  checkSearchInput,
  type Connector,
  type ConnectorResult,
  type FailureKind,
  type SearchInput,
} from "./connector-contract.ts";

export type PageOutcomeKind = "listings" | "all-dropped" | "empty" | "failure";

export type ExpectedTotal = {
  count: number;
  exact: boolean;
};

export type SuccessPageExpectation = {
  ok?: true;
  outcome?: "listings" | "all-dropped" | "empty";
  names: readonly string[];
  dropped: number;
  more: boolean;
  total?: ExpectedTotal | null;
};

export type FailurePageExpectation = {
  ok: false;
  outcome?: "failure";
  failureKind?: FailureKind;
};

export type PageAccountingExpectation =
  SuccessPageExpectation | FailurePageExpectation;

export type PageAccountingCase = {
  id: string;
  input: SearchInput;
  expected: PageAccountingExpectation;
};

export type PageAccountingField =
  | "outcome"
  | "ok"
  | "failureKind"
  | "names"
  | "dropped"
  | "more"
  | "total"
  | "total.count"
  | "total.exact";

export type PageAccountingFieldDifference = {
  caseId: string;
  caseIndex: number;
  field: PageAccountingField;
  expected: unknown;
  actual: unknown;
  message: string;
};

export type PageAccountingCaseResult = {
  caseId: string;
  caseIndex: number;
  outcome: PageOutcomeKind | "invalid-result" | "error";
  ok: boolean;
  differences: PageAccountingFieldDifference[];
};

export type PageAccountingReport = {
  ok: boolean;
  source: string;
  checked: number;
  passed: number;
  failed: number;
  cases: PageAccountingCaseResult[];
  differences: PageAccountingFieldDifference[];
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isNonNegativeInt = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

function safeCountValue(value: unknown): number | string {
  return isNonNegativeInt(value) ? value : typeof value;
}

function safeBooleanValue(value: unknown): boolean | string {
  return typeof value === "boolean" ? value : typeof value;
}

function formatValue(value: unknown): string {
  if (value === undefined) return "undefined";
  try {
    return JSON.stringify(value);
  } catch {
    return "[unserializable]";
  }
}

export function classifyPageOutcome(result: ConnectorResult): PageOutcomeKind {
  if (!result.ok) return "failure";
  if (result.results.length > 0) return "listings";
  if (result.dropped > 0) return "all-dropped";
  return "empty";
}

function inferExpectedOutcome(
  expected: PageAccountingExpectation,
): PageOutcomeKind {
  if (expected.ok === false) return "failure";
  if (expected.names.length > 0) return "listings";
  if (expected.dropped > 0) return "all-dropped";
  return "empty";
}

function validateCases(cases: readonly PageAccountingCase[]): void {
  if (!Array.isArray(cases) || cases.length === 0) {
    throw new RangeError("At least one page accounting case is required.");
  }
  const seenIds = new Set<string>();
  for (let i = 0; i < cases.length; i += 1) {
    const entry = cases[i];
    if (!isRecord(entry)) {
      throw new RangeError(`Page accounting case at index ${i} is invalid.`);
    }
    if (typeof entry.id !== "string" || entry.id.trim().length === 0) {
      throw new RangeError(
        `Page accounting case at index ${i} must have a non-empty id.`,
      );
    }
    if (seenIds.has(entry.id)) {
      throw new RangeError(`Duplicate page accounting case id: "${entry.id}".`);
    }
    seenIds.add(entry.id);
    checkSearchInput(entry.input as SearchInput);

    const expected = entry.expected;
    if (!isRecord(expected)) {
      throw new RangeError(
        `Page accounting case "${entry.id}" has an invalid expectation.`,
      );
    }
    if (expected.ok === false) {
      if (expected.outcome !== undefined && expected.outcome !== "failure") {
        throw new RangeError(
          `Page accounting case "${entry.id}" has inconsistent outcome expectation.`,
        );
      }
      if (
        expected.failureKind !== undefined &&
        typeof expected.failureKind !== "string"
      ) {
        throw new RangeError(
          `Page accounting case "${entry.id}" has an invalid failureKind.`,
        );
      }
      continue;
    }
    if (expected.ok !== undefined && expected.ok !== true) {
      throw new RangeError(
        `Page accounting case "${entry.id}" has an invalid ok expectation.`,
      );
    }
    if (
      !Array.isArray(expected.names) ||
      !expected.names.every((name) => typeof name === "string")
    ) {
      throw new RangeError(
        `Page accounting case "${entry.id}" must specify expected names as strings.`,
      );
    }
    if (!isNonNegativeInt(expected.dropped)) {
      throw new RangeError(
        `Page accounting case "${entry.id}" must specify dropped as a non-negative integer.`,
      );
    }
    if (typeof expected.more !== "boolean") {
      throw new RangeError(
        `Page accounting case "${entry.id}" must specify more as a boolean.`,
      );
    }
    if (expected.total !== undefined && expected.total !== null) {
      if (
        !isRecord(expected.total) ||
        !isNonNegativeInt(expected.total.count) ||
        typeof expected.total.exact !== "boolean"
      ) {
        throw new RangeError(
          `Page accounting case "${entry.id}" has an invalid total expectation.`,
        );
      }
    }
    const inferred = inferExpectedOutcome(expected as SuccessPageExpectation);
    if (expected.outcome !== undefined && expected.outcome !== inferred) {
      throw new RangeError(
        `Page accounting case "${entry.id}" has inconsistent outcome expectation.`,
      );
    }
  }
}

function makeDiff(
  caseId: string,
  caseIndex: number,
  field: PageAccountingField,
  expected: unknown,
  actual: unknown,
): PageAccountingFieldDifference {
  return {
    caseId,
    caseIndex,
    field,
    expected,
    actual,
    message: `expected ${formatValue(expected)}, actual ${formatValue(actual)}`,
  };
}

function sameStringArray(
  left: readonly string[],
  right: readonly string[],
): boolean {
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    if (left[i] !== right[i]) return false;
  }
  return true;
}

function compareCaseResult(
  entry: PageAccountingCase,
  caseIndex: number,
  rawResult: unknown,
): PageAccountingCaseResult {
  const caseId = entry.id;
  const expected = entry.expected;
  const expectedOutcome = inferExpectedOutcome(expected);
  const differences: PageAccountingFieldDifference[] = [];

  if (!isRecord(rawResult) || typeof rawResult.ok !== "boolean") {
    differences.push(makeDiff(caseId, caseIndex, "ok", expectedOutcome, null));
    return {
      caseId,
      caseIndex,
      outcome: "invalid-result",
      ok: false,
      differences,
    };
  }

  if (rawResult.ok === false) {
    const actualOutcome: PageOutcomeKind = "failure";
    const actualKind =
      typeof rawResult.kind === "string" ? rawResult.kind : undefined;
    if (expected.ok !== false) {
      differences.push(
        makeDiff(caseId, caseIndex, "outcome", expectedOutcome, actualOutcome),
      );
      differences.push(makeDiff(caseId, caseIndex, "ok", true, false));
      return {
        caseId,
        caseIndex,
        outcome: actualOutcome,
        ok: false,
        differences,
      };
    }
    if (
      expected.failureKind !== undefined &&
      actualKind !== expected.failureKind
    ) {
      differences.push(
        makeDiff(
          caseId,
          caseIndex,
          "failureKind",
          expected.failureKind,
          actualKind,
        ),
      );
    }
    return {
      caseId,
      caseIndex,
      outcome: actualOutcome,
      ok: differences.length === 0,
      differences,
    };
  }

  const actualNames: (string | null)[] | null = Array.isArray(rawResult.results)
    ? rawResult.results.map((item) =>
        isRecord(item) && typeof item.name === "string" ? item.name : null,
      )
    : null;
  const actualDropped = rawResult.dropped;
  const actualMore = rawResult.more;
  const actualTotal = rawResult.total;
  const hasValidDropped = isNonNegativeInt(actualDropped);
  const actualOutcome: PageOutcomeKind | "invalid-result" =
    actualNames !== null && hasValidDropped
      ? actualNames.length > 0
        ? "listings"
        : actualDropped > 0
          ? "all-dropped"
          : "empty"
      : "invalid-result";

  if (expected.ok === false) {
    differences.push(
      makeDiff(caseId, caseIndex, "outcome", "failure", actualOutcome),
    );
    differences.push(makeDiff(caseId, caseIndex, "ok", false, true));
    return {
      caseId,
      caseIndex,
      outcome: actualOutcome,
      ok: false,
      differences,
    };
  }

  if (actualOutcome !== expectedOutcome) {
    differences.push(
      makeDiff(caseId, caseIndex, "outcome", expectedOutcome, actualOutcome),
    );
  }

  const namesMatch =
    actualNames !== null &&
    actualNames.every((name): name is string => name !== null) &&
    sameStringArray(expected.names, actualNames);
  if (!namesMatch) {
    differences.push(
      makeDiff(caseId, caseIndex, "names", [...expected.names], actualNames),
    );
  }

  if (actualDropped !== expected.dropped) {
    differences.push(
      makeDiff(
        caseId,
        caseIndex,
        "dropped",
        expected.dropped,
        safeCountValue(actualDropped),
      ),
    );
  }

  if (actualMore !== expected.more) {
    differences.push(
      makeDiff(
        caseId,
        caseIndex,
        "more",
        expected.more,
        safeBooleanValue(actualMore),
      ),
    );
  }

  if (expected.total === null) {
    if (actualTotal !== undefined) {
      const sanitizedActual = isRecord(actualTotal)
        ? {
            count: safeCountValue(actualTotal.count),
            exact: safeBooleanValue(actualTotal.exact),
          }
        : typeof actualTotal;
      differences.push(
        makeDiff(caseId, caseIndex, "total", undefined, sanitizedActual),
      );
    }
  } else if (expected.total !== undefined) {
    if (!isRecord(actualTotal)) {
      differences.push(
        makeDiff(
          caseId,
          caseIndex,
          "total",
          { count: expected.total.count, exact: expected.total.exact },
          actualTotal === undefined ? undefined : typeof actualTotal,
        ),
      );
    } else {
      if (actualTotal.count !== expected.total.count) {
        differences.push(
          makeDiff(
            caseId,
            caseIndex,
            "total.count",
            expected.total.count,
            safeCountValue(actualTotal.count),
          ),
        );
      }
      if (actualTotal.exact !== expected.total.exact) {
        differences.push(
          makeDiff(
            caseId,
            caseIndex,
            "total.exact",
            expected.total.exact,
            safeBooleanValue(actualTotal.exact),
          ),
        );
      }
    }
  }

  return {
    caseId,
    caseIndex,
    outcome: actualOutcome,
    ok: differences.length === 0,
    differences,
  };
}

export function formatPageAccountingReport(
  report: PageAccountingReport,
): string {
  if (report.ok) {
    return `Page accounting passed for connector "${report.source}" (${report.passed}/${report.checked} passed).`;
  }
  const lines = [
    `Page accounting failed for connector "${report.source}" (${report.passed}/${report.checked} passed, ${report.failed} failed):`,
  ];
  for (const diff of report.differences) {
    lines.push(
      `- [${diff.caseIndex}] ${diff.caseId} field "${diff.field}": ${diff.message}`,
    );
  }
  return lines.join("\n");
}

export class PageAccountingError extends Error {
  readonly report: PageAccountingReport;

  constructor(report: PageAccountingReport) {
    super(formatPageAccountingReport(report));
    this.name = "PageAccountingError";
    this.report = report;
  }
}

export async function checkPageAccounting(
  connector: Connector,
  cases: readonly PageAccountingCase[],
): Promise<PageAccountingReport> {
  if (
    !isRecord(connector) ||
    typeof connector.source !== "string" ||
    typeof connector.search !== "function"
  ) {
    throw new TypeError("A connector with source and search is required.");
  }
  validateCases(cases);

  const caseResults: PageAccountingCaseResult[] = [];
  const allDifferences: PageAccountingFieldDifference[] = [];

  for (let i = 0; i < cases.length; i += 1) {
    const entry = cases[i];
    let rawResult: unknown;
    try {
      rawResult = await connector.search(entry.input);
    } catch (error) {
      if (error instanceof UnexpectedRequestError) throw error;
      const expectedOutcome = inferExpectedOutcome(entry.expected);
      const diff = makeDiff(entry.id, i, "outcome", expectedOutcome, "error");
      caseResults.push({
        caseId: entry.id,
        caseIndex: i,
        outcome: "error",
        ok: false,
        differences: [diff],
      });
      allDifferences.push(diff);
      continue;
    }
    const result = compareCaseResult(entry, i, rawResult);
    caseResults.push(result);
    allDifferences.push(...result.differences);
  }

  const passed = caseResults.filter((item) => item.ok).length;
  const failed = caseResults.length - passed;
  return {
    ok: failed === 0,
    source: connector.source,
    checked: caseResults.length,
    passed,
    failed,
    cases: caseResults,
    differences: allDifferences,
  };
}

export async function assertPageAccounting(
  connector: Connector,
  cases: readonly PageAccountingCase[],
): Promise<PageAccountingReport> {
  const report = await checkPageAccounting(connector, cases);
  if (!report.ok) {
    throw new PageAccountingError(report);
  }
  return report;
}
