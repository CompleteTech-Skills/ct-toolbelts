import type { FailureKind } from "./connector-contract.ts";

export type EmptyResultExpectation =
  "empty" | "populated" | { failure: FailureKind };

export type EmptyResultFixture = {
  name: string;
  expected: EmptyResultExpectation;
  run: () => Promise<unknown>;
};

export type EmptyResultContractFailure = {
  fixture: string;
  expected: string;
  actual: string;
};

export type EmptyResultContractReport = {
  ok: boolean;
  failures: EmptyResultContractFailure[];
};

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function expectedLabel(expectation: EmptyResultExpectation): string {
  return typeof expectation === "string"
    ? expectation
    : `failure:${expectation.failure}`;
}

function actualLabel(value: unknown): string {
  const result = record(value);
  if (!result) return "missing-or-invalid-result";
  if (result.ok === false && typeof result.kind === "string")
    return `failure:${result.kind}`;
  if (result.ok === true && Array.isArray(result.results))
    return result.results.length === 0 ? "empty" : "populated";
  return "invalid-result-shape";
}

function matches(expectation: EmptyResultExpectation, value: unknown): boolean {
  const result = record(value);
  if (!result) return false;
  if (expectation === "empty")
    return (
      result.ok === true &&
      Array.isArray(result.results) &&
      result.results.length === 0
    );
  if (expectation === "populated")
    return (
      result.ok === true &&
      Array.isArray(result.results) &&
      result.results.length > 0
    );
  return result.ok === false && result.kind === expectation.failure;
}

/** Runs named synthetic cases and reports contract mismatches without source wording. */
export async function checkEmptyResultContract(
  fixtures: readonly EmptyResultFixture[],
): Promise<EmptyResultContractReport> {
  const failures: EmptyResultContractFailure[] = [];
  for (const fixture of fixtures) {
    let actual: unknown;
    try {
      actual = await fixture.run();
    } catch {
      failures.push({
        fixture: fixture.name,
        expected: expectedLabel(fixture.expected),
        actual: "threw",
      });
      continue;
    }
    if (!matches(fixture.expected, actual)) {
      failures.push({
        fixture: fixture.name,
        expected: expectedLabel(fixture.expected),
        actual: actualLabel(actual),
      });
    }
  }
  return { ok: failures.length === 0, failures };
}
