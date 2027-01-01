import {
  checkSearchInput,
  type Connector,
  type ConnectorResult,
  type SearchInput,
} from "../../connectors/src/connector-contract.ts";
import { createReplayFetch } from "../../connectors/src/replay-fetch.ts";
import type { ConnectorReplayFactory } from "../../connectors/src/connector-replay-metadata-parity.ts";

export type PairedReplayRecording = {
  fixtureSet: string;
  exchanges: unknown[];
};

export type ReplayPageLocation = { page: number; row: number };

export type ReplayPageSizeEquivalence =
  | { status: "completed"; equal: true }
  | {
      status: "completed";
      equal: false;
      difference: {
        index: number;
        field: string;
        first: ReplayPageLocation | null;
        second: ReplayPageLocation | null;
      };
    }
  | { status: "interrupted"; side: "first" | "second"; message: string };

type LocatedListing = {
  value: unknown;
  location: ReplayPageLocation;
};

type CompletedReplay = { listings: LocatedListing[] };
type InterruptedReplay = { message: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function firstDifference(
  left: unknown,
  right: unknown,
  path = "",
): string | undefined {
  if (Object.is(left, right)) return undefined;
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right)) return path || "results";
    if (left.length !== right.length) return path || "results";
    for (let index = 0; index < left.length; index += 1) {
      const difference = firstDifference(
        left[index],
        right[index],
        `${path}[${index}]`,
      );
      if (difference !== undefined) return difference;
    }
    return undefined;
  }
  if (isRecord(left) || isRecord(right)) {
    if (!isRecord(left) || !isRecord(right)) return path || "results";
    const keys = [
      ...new Set([...Object.keys(left), ...Object.keys(right)]),
    ].sort();
    for (const key of keys) {
      const field = path ? `${path}.${key}` : key;
      if (!Object.hasOwn(left, key) || !Object.hasOwn(right, key)) return field;
      const difference = firstDifference(left[key], right[key], field);
      if (difference !== undefined) return difference;
    }
    return undefined;
  }
  return path || "results";
}

async function runRecording(
  factory: ConnectorReplayFactory,
  replayNumber: 1 | 2,
  recording: PairedReplayRecording,
  input: SearchInput,
  limit: number,
): Promise<CompletedReplay | InterruptedReplay> {
  const fetch = createReplayFetch(recording, {
    mode: "sequential",
    trackCompletion: true,
  });
  const connector: Pick<Connector, "search"> = factory(fetch, replayNumber);
  const listings: LocatedListing[] = [];
  let page = 1;
  while (true) {
    let result: ConnectorResult;
    try {
      result = await connector.search({ ...input, limit, page });
    } catch (error) {
      return {
        message: error instanceof Error ? error.message : "Replay failed.",
      };
    }
    if (!result.ok) return { message: `Connector returned ${result.kind}.` };
    if (!Array.isArray(result.results) || typeof result.more !== "boolean") {
      return { message: "Connector returned an invalid page." };
    }
    result.results.forEach((value, index) => {
      listings.push({ value, location: { page, row: index + 1 } });
    });
    if (!result.more) {
      try {
        fetch.assertComplete?.();
      } catch (error) {
        return {
          message:
            error instanceof Error ? error.message : "Replay was incomplete.",
        };
      }
      return { listings };
    }
    page += 1;
  }
}

export async function compareReplayPageSizeEquivalence(options: {
  factory: ConnectorReplayFactory;
  firstRecording: PairedReplayRecording;
  secondRecording: PairedReplayRecording;
  input: SearchInput;
  firstLimit: number;
  secondLimit: number;
}): Promise<ReplayPageSizeEquivalence> {
  const { firstRecording, secondRecording } = options;
  if (
    !isRecord(firstRecording) ||
    typeof firstRecording.fixtureSet !== "string" ||
    firstRecording.fixtureSet.trim() === "" ||
    !Array.isArray(firstRecording.exchanges) ||
    !isRecord(secondRecording) ||
    typeof secondRecording.fixtureSet !== "string" ||
    secondRecording.fixtureSet.trim() === "" ||
    !Array.isArray(secondRecording.exchanges)
  ) {
    throw new RangeError(
      "Each recording must name its fixture set and exchanges.",
    );
  }
  if (firstRecording.fixtureSet !== secondRecording.fixtureSet) {
    throw new RangeError("Paired recordings must name the same fixture set.");
  }
  const input = checkSearchInput(options.input);
  for (const limit of [options.firstLimit, options.secondLimit]) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
      throw new RangeError("Page sizes must be integers from 1 through 50.");
    }
  }

  const first = await runRecording(
    options.factory,
    1,
    firstRecording,
    input,
    options.firstLimit,
  );
  if ("message" in first)
    return { status: "interrupted", side: "first", message: first.message };
  const second = await runRecording(
    options.factory,
    2,
    secondRecording,
    input,
    options.secondLimit,
  );
  if ("message" in second)
    return { status: "interrupted", side: "second", message: second.message };

  const commonCount = Math.min(first.listings.length, second.listings.length);
  for (let index = 0; index < commonCount; index += 1) {
    const left = first.listings[index];
    const right = second.listings[index];
    const field = firstDifference(left.value, right.value);
    if (field !== undefined) {
      return {
        status: "completed",
        equal: false,
        difference: {
          index: index + 1,
          field,
          first: left.location,
          second: right.location,
        },
      };
    }
  }
  if (first.listings.length !== second.listings.length) {
    const index = commonCount;
    return {
      status: "completed",
      equal: false,
      difference: {
        index: index + 1,
        field: "results",
        first: first.listings[index]?.location ?? null,
        second: second.listings[index]?.location ?? null,
      },
    };
  }
  return { status: "completed", equal: true };
}
