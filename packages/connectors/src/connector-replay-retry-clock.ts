import type {
  Connector,
  ConnectorResult,
  SearchInput,
} from "./connector-contract.ts";

export type RetryClockConnectorFactory = (
  source: string,
  now: () => number,
) => Pick<Connector, "search">;

export type RetryClockExpectation = {
  source: string;
  input: SearchInput;
  expected: ConnectorResult;
};

export type RetryClockDifference = {
  source: string;
  position: number;
  field: "ok" | "kind" | "retryAt";
};

export type RetryClockReport = {
  ok: boolean;
  checked: number;
  passed: number;
  failed: number;
  differences: RetryClockDifference[];
};

function resultDifferences(
  source: string,
  position: number,
  expected: ConnectorResult,
  actual: ConnectorResult,
): RetryClockDifference[] {
  const differences: RetryClockDifference[] = [];
  if (expected.ok !== actual.ok) {
    differences.push({ source, position, field: "ok" });
    return differences;
  }
  if (!expected.ok && !actual.ok) {
    if (expected.kind !== actual.kind) {
      differences.push({ source, position, field: "kind" });
    }
    if (expected.retryAt !== actual.retryAt) {
      differences.push({ source, position, field: "retryAt" });
    }
  }
  return differences;
}

export async function checkConnectorReplayRetryClock(
  factory: RetryClockConnectorFactory,
  fixedNow: number,
  expectations: readonly RetryClockExpectation[],
): Promise<RetryClockReport> {
  if (!Number.isFinite(fixedNow)) {
    throw new RangeError("The fixed clock must be a finite timestamp.");
  }
  if (!Array.isArray(expectations) || expectations.length === 0) {
    throw new RangeError("At least one retry clock expectation is required.");
  }

  const now = (): number => fixedNow;
  const connectors = new Map<string, Pick<Connector, "search">>();
  const bySource = new Map<string, RetryClockExpectation[]>();
  for (const expectation of expectations) {
    if (
      typeof expectation.source !== "string" ||
      expectation.source.trim().length === 0
    ) {
      throw new RangeError("Every retry clock expectation needs a source.");
    }
    if (!bySource.has(expectation.source)) {
      bySource.set(expectation.source, []);
      connectors.set(expectation.source, factory(expectation.source, now));
    }
    bySource.get(expectation.source)?.push(expectation);
  }

  const differences: RetryClockDifference[] = [];
  await Promise.all(
    [...bySource.entries()].map(async ([source, sourceExpectations]) => {
      const connector = connectors.get(source);
      if (connector === undefined) {
        throw new Error("Retry clock connector was not initialized.");
      }
      for (let index = 0; index < sourceExpectations.length; index += 1) {
        const expectation = sourceExpectations[index];
        if (expectation === undefined) continue;
        const actual = await connector.search(expectation.input);
        differences.push(
          ...resultDifferences(source, index + 1, expectation.expected, actual),
        );
      }
    }),
  );

  differences.sort(
    (left, right) =>
      left.position - right.position ||
      left.source.localeCompare(right.source) ||
      left.field.localeCompare(right.field),
  );
  const failed = new Set(
    differences.map(
      (difference) => `${difference.source}\0${difference.position}`,
    ),
  ).size;
  return {
    ok: differences.length === 0,
    checked: expectations.length,
    passed: expectations.length - failed,
    failed,
    differences,
  };
}
