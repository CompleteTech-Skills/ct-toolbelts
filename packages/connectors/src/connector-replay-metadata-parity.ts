import type {
  Connector,
  ConnectorResult,
  FetchLike,
  SearchInput,
} from "./connector-contract.ts";
import { createReplayFetch } from "./replay-fetch.ts";

export type ConnectorReplayFactory = (
  fetch: FetchLike,
  replay: 1 | 2,
) => Pick<Connector, "search">;

export type ConnectorReplayDifference = {
  position: number;
  field: string;
};

export type ConnectorReplayParity =
  { equal: true } | { equal: false; difference: ConnectorReplayDifference };

type ReplayResults = {
  result: ConnectorResult;
  assertComplete: () => void;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function firstDifference(
  left: unknown,
  right: unknown,
  field: string,
): string | undefined {
  if (Object.is(left, right)) return undefined;
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right)) return field;
    if (left.length !== right.length) return field;
    for (let index = 0; index < left.length; index += 1) {
      const difference = firstDifference(
        left[index],
        right[index],
        `${field}[${index}]`,
      );
      if (difference !== undefined) return difference;
    }
    return undefined;
  }
  if (isRecord(left) || isRecord(right)) {
    if (!isRecord(left) || !isRecord(right)) return field;
    const keys = [
      ...new Set([...Object.keys(left), ...Object.keys(right)]),
    ].sort();
    for (const key of keys) {
      if (!Object.hasOwn(left, key) || !Object.hasOwn(right, key)) {
        return field ? `${field}.${key}` : key;
      }
      const difference = firstDifference(
        left[key],
        right[key],
        field ? `${field}.${key}` : key,
      );
      if (difference !== undefined) return difference;
    }
    return undefined;
  }
  return field;
}

function resultDifference(
  left: ConnectorResult,
  right: ConnectorResult,
): ConnectorReplayDifference | undefined {
  if (left.ok !== right.ok) return { position: 1, field: "ok" };
  if (!left.ok && !right.ok) {
    return left.kind === right.kind
      ? undefined
      : { position: 1, field: "kind" };
  }
  if (!left.ok || !right.ok) return { position: 1, field: "ok" };

  const count = Math.min(left.results.length, right.results.length);
  for (let index = 0; index < count; index += 1) {
    const field = firstDifference(
      left.results[index],
      right.results[index],
      `results[${index}]`,
    );
    if (field !== undefined) return { position: index + 1, field };
  }
  if (left.results.length !== right.results.length) {
    return {
      position: count + 1,
      field: `results[${count}]`,
    };
  }
  const field = firstDifference(
    { more: left.more, total: left.total, dropped: left.dropped },
    { more: right.more, total: right.total, dropped: right.dropped },
    "",
  );
  return field === undefined ? undefined : { position: 1, field };
}

async function runReplay(
  factory: ConnectorReplayFactory,
  replayNumber: 1 | 2,
  saved: unknown,
  input: SearchInput,
): Promise<ReplayResults> {
  const fetch = createReplayFetch(saved, {
    mode: "sequential",
    trackCompletion: true,
  });
  const connector = factory(fetch, replayNumber);
  const result = await connector.search(input);
  const assertComplete = fetch.assertComplete;
  if (assertComplete === undefined) {
    throw new Error("Sequential replay completion tracking is unavailable.");
  }
  return { result, assertComplete };
}

export async function compareConnectorReplayMetadata(
  factory: ConnectorReplayFactory,
  firstSaved: unknown,
  secondSaved: unknown,
  input: SearchInput,
): Promise<ConnectorReplayParity> {
  const first = await runReplay(factory, 1, firstSaved, input);
  first.assertComplete();
  const second = await runReplay(factory, 2, secondSaved, input);
  second.assertComplete();
  const difference = resultDifference(first.result, second.result);
  return difference === undefined
    ? { equal: true }
    : { equal: false, difference };
}
