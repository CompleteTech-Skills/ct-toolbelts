import type {
  Connector,
  ConnectorResult,
  FetchLike,
  SearchInput,
} from "./connector-contract.ts";
import { createReplayFetch } from "./replay-fetch.ts";

export type ReplayPageSizeFactory = (
  fetch: FetchLike,
) => Pick<Connector, "search">;

export type ReplayPageSizeCase = {
  input: SearchInput;
  expected: ConnectorResult;
};

export type ReplayPageSizeMismatch = {
  page: number;
  limit: number;
  field: string;
};

export type ReplayPageSizeReport = {
  ok: boolean;
  checked: number;
  mismatches: ReplayPageSizeMismatch[];
};

function firstDifference(
  expected: unknown,
  actual: unknown,
  field = "result",
): string | undefined {
  if (Object.is(expected, actual)) return undefined;
  if (
    typeof expected !== "object" ||
    expected === null ||
    typeof actual !== "object" ||
    actual === null
  )
    return field;
  if (Array.isArray(expected) || Array.isArray(actual)) {
    if (!Array.isArray(expected) || !Array.isArray(actual)) return field;
    if (expected.length !== actual.length) return field;
    for (let index = 0; index < expected.length; index += 1) {
      const difference = firstDifference(
        expected[index],
        actual[index],
        `${field}[${index}]`,
      );
      if (difference !== undefined) return difference;
    }
    return undefined;
  }
  const expectedRecord = expected as Record<string, unknown>;
  const actualRecord = actual as Record<string, unknown>;
  const keys = [
    ...new Set([...Object.keys(expectedRecord), ...Object.keys(actualRecord)]),
  ].sort();
  for (const key of keys) {
    if (
      !Object.hasOwn(expectedRecord, key) ||
      !Object.hasOwn(actualRecord, key)
    ) {
      return `${field}.${key}`;
    }
    const difference = firstDifference(
      expectedRecord[key],
      actualRecord[key],
      `${field}.${key}`,
    );
    if (difference !== undefined) return difference;
  }
  return undefined;
}

export async function exerciseReplayPageSizes(
  factory: ReplayPageSizeFactory,
  saved: unknown,
  cases: readonly ReplayPageSizeCase[],
): Promise<ReplayPageSizeReport> {
  if (!Array.isArray(cases) || cases.length === 0) {
    throw new RangeError("At least one replay page-size case is required.");
  }
  for (const entry of cases) {
    if (
      !Number.isInteger(entry.input?.page ?? 1) ||
      !Number.isInteger(entry.input?.limit ?? 10)
    ) {
      throw new RangeError(
        "Replay page-size cases need integer page and limit values.",
      );
    }
  }

  const mismatches: ReplayPageSizeMismatch[] = [];
  for (const order of [cases, [...cases].reverse()]) {
    const replay = createReplayFetch(saved, {
      mode: "sequential",
      trackCompletion: true,
    });
    const connector = factory(replay);
    for (const entry of order) {
      const page = entry.input.page ?? 1;
      const limit = entry.input.limit ?? 10;
      let actual: ConnectorResult;
      try {
        actual = await connector.search(entry.input);
      } catch {
        mismatches.push({ page, limit, field: "request" });
        continue;
      }
      const field = firstDifference(entry.expected, actual);
      if (field !== undefined) mismatches.push({ page, limit, field });
    }
    try {
      replay.assertComplete?.();
    } catch {
      for (const entry of order) {
        mismatches.push({
          page: entry.input.page ?? 1,
          limit: entry.input.limit ?? 10,
          field: "saved-response-consumption",
        });
      }
    }
  }

  return {
    ok: mismatches.length === 0,
    checked: cases.length * 2,
    mismatches,
  };
}
