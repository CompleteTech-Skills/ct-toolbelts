import {
  checkSearchInput,
  type Connector,
  type ConnectorResult,
  type FailureKind,
  type SearchInput,
  type SourceListing,
} from "../../connectors/src/connector-contract.ts";
import { createReplayFetch } from "../../connectors/src/replay-fetch.ts";
import type { ConnectorReplayFactory } from "../../connectors/src/connector-replay-metadata-parity.ts";
import {
  compareConnectorReplayCombinedTrace,
  type ConnectorReplayCombinedTraceComparison,
} from "./connector-replay-combined-trace.ts";
import type {
  PairedReplayRecording,
  ReplayPageLocation,
} from "./replay-page-size-equivalence.ts";

export type ReplayFailureCutTerminal =
  | { kind: "completed" }
  | {
      kind: "failure";
      page: number;
      failureKind: FailureKind;
      message: string;
      retryAt?: number;
    }
  | { kind: "interrupted"; page: number; message: string };

export type ReplayDeliveredOccurrence = {
  index: number;
  location: ReplayPageLocation;
  listing: SourceListing;
};

export type ReplayPrefixEntry = {
  index: number;
  source: string;
  name: string;
  listingUrl: string;
  first: ReplayPageLocation;
  second: ReplayPageLocation;
};

export type ReplayFailureCutDifference = {
  index: number;
  field: string;
  first: ReplayPageLocation;
  second: ReplayPageLocation;
};

export type ReplaySideSummary = {
  limit: number;
  pagesCompleted: number;
  deliveredCount: number;
  terminal: ReplayFailureCutTerminal;
  remainingExchangePositions: number[];
  trace: ConnectorResult[];
};

export type ReplayPageSizeFailureCutStatus =
  "complete-equal" | "prefix-match" | "completed-length-mismatch" | "diverged";

export type ReplayPageSizeFailureCutComparison = {
  status: ReplayPageSizeFailureCutStatus;
  bothCompleted: boolean;
  hasFailure: boolean;
  prefixMatches: boolean;
  orderOrAssociationMismatch: boolean;
  commonPrefixCount: number;
  commonPrefix: ReplayPrefixEntry[];
  difference: ReplayFailureCutDifference | null;
  firstExtra: ReplayDeliveredOccurrence[];
  secondExtra: ReplayDeliveredOccurrence[];
  first: ReplaySideSummary;
  second: ReplaySideSummary;
  combinedTrace: ConnectorReplayCombinedTraceComparison;
};

export type ReplayPageSizeFailureCutOptions = {
  factory: ConnectorReplayFactory;
  firstRecording: PairedReplayRecording;
  secondRecording: PairedReplayRecording;
  input: SearchInput;
  firstLimit: number;
  secondLimit: number;
};

type SideRun = ReplaySideSummary & {
  listings: ReplayDeliveredOccurrence[];
};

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

function cloneListing(listing: SourceListing): SourceListing {
  return structuredClone(listing);
}

function cloneResult(result: ConnectorResult): ConnectorResult {
  return structuredClone(result);
}

async function runRecording(
  factory: ConnectorReplayFactory,
  replayNumber: 1 | 2,
  recording: PairedReplayRecording,
  input: SearchInput,
  limit: number,
): Promise<SideRun> {
  const fetch = createReplayFetch(recording, {
    mode: "sequential",
    trackCompletion: true,
  });
  const connector: Pick<Connector, "search"> = factory(fetch, replayNumber);
  const listings: ReplayDeliveredOccurrence[] = [];
  const trace: ConnectorResult[] = [];
  let pagesCompleted = 0;
  let page = 1;
  let terminal: ReplayFailureCutTerminal;

  while (true) {
    let result: ConnectorResult;
    try {
      result = await connector.search({ ...input, limit, page });
    } catch (error) {
      terminal = {
        kind: "interrupted",
        page,
        message: error instanceof Error ? error.message : "Replay failed.",
      };
      break;
    }

    if (!isRecord(result) || typeof result.ok !== "boolean") {
      terminal = {
        kind: "interrupted",
        page,
        message: "Connector returned an invalid result.",
      };
      break;
    }

    if (!result.ok) {
      if (
        typeof result.kind !== "string" ||
        typeof result.message !== "string"
      ) {
        terminal = {
          kind: "interrupted",
          page,
          message: "Connector returned an invalid failure.",
        };
        break;
      }
      trace.push(cloneResult(result));
      terminal = {
        kind: "failure",
        page,
        failureKind: result.kind,
        message: result.message,
        ...(result.retryAt === undefined ? {} : { retryAt: result.retryAt }),
      };
      break;
    }

    if (!Array.isArray(result.results) || typeof result.more !== "boolean") {
      terminal = {
        kind: "interrupted",
        page,
        message: "Connector returned an invalid page.",
      };
      break;
    }

    trace.push(cloneResult(result));
    pagesCompleted += 1;
    result.results.forEach((listing, rowIndex) => {
      listings.push({
        index: listings.length + 1,
        location: { page, row: rowIndex + 1 },
        listing: cloneListing(listing),
      });
    });

    if (!result.more) {
      try {
        fetch.assertComplete?.();
        terminal = { kind: "completed" };
      } catch (error) {
        terminal = {
          kind: "interrupted",
          page,
          message:
            error instanceof Error ? error.message : "Replay was incomplete.",
        };
      }
      break;
    }
    page += 1;
  }

  return {
    limit,
    pagesCompleted,
    deliveredCount: listings.length,
    terminal,
    remainingExchangePositions: [...(fetch.remainingPositions ?? [])],
    trace,
    listings,
  };
}

function validateRecording(
  recording: unknown,
): asserts recording is PairedReplayRecording {
  if (
    !isRecord(recording) ||
    typeof recording.fixtureSet !== "string" ||
    recording.fixtureSet.trim() === "" ||
    !Array.isArray(recording.exchanges)
  ) {
    throw new RangeError(
      "Each recording must name its fixture set and exchanges.",
    );
  }
}

/**
 * Compares two offline connector replays using different page sizes when one
 * or both recordings fail partway through the same listing sequence.
 */
export async function compareReplayPageSizeFailureCut(
  options: ReplayPageSizeFailureCutOptions,
): Promise<ReplayPageSizeFailureCutComparison> {
  validateRecording(options.firstRecording);
  validateRecording(options.secondRecording);
  if (
    options.firstRecording.fixtureSet !== options.secondRecording.fixtureSet
  ) {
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
    options.firstRecording,
    input,
    options.firstLimit,
  );
  const second = await runRecording(
    options.factory,
    2,
    options.secondRecording,
    input,
    options.secondLimit,
  );

  const sharedCount = Math.min(first.listings.length, second.listings.length);
  const commonPrefix: ReplayPrefixEntry[] = [];
  let difference: ReplayFailureCutDifference | null = null;

  for (let index = 0; index < sharedCount; index += 1) {
    const left = first.listings[index];
    const right = second.listings[index];
    const field = firstDifference(left.listing, right.listing);
    if (field !== undefined) {
      difference = {
        index: index + 1,
        field,
        first: left.location,
        second: right.location,
      };
      break;
    }
    commonPrefix.push({
      index: index + 1,
      source: left.listing.source,
      name: left.listing.name,
      listingUrl: left.listing.listingUrl,
      first: left.location,
      second: right.location,
    });
  }

  const firstExtra =
    difference === null ? first.listings.slice(sharedCount) : [];
  const secondExtra =
    difference === null ? second.listings.slice(sharedCount) : [];

  const bothCompleted =
    first.terminal.kind === "completed" && second.terminal.kind === "completed";
  const hasFailure =
    first.terminal.kind !== "completed" || second.terminal.kind !== "completed";
  const orderOrAssociationMismatch = difference !== null;
  const prefixMatches = difference === null;

  let status: ReplayPageSizeFailureCutStatus;
  if (orderOrAssociationMismatch) {
    status = "diverged";
  } else if (bothCompleted) {
    status =
      first.listings.length === second.listings.length
        ? "complete-equal"
        : "completed-length-mismatch";
  } else {
    status = "prefix-match";
  }

  const combinedTrace = compareConnectorReplayCombinedTrace(
    first.trace,
    second.trace,
  );

  return {
    status,
    bothCompleted,
    hasFailure,
    prefixMatches,
    orderOrAssociationMismatch,
    commonPrefixCount: commonPrefix.length,
    commonPrefix,
    difference,
    firstExtra,
    secondExtra,
    first: {
      limit: first.limit,
      pagesCompleted: first.pagesCompleted,
      deliveredCount: first.deliveredCount,
      terminal: first.terminal,
      remainingExchangePositions: first.remainingExchangePositions,
      trace: first.trace,
    },
    second: {
      limit: second.limit,
      pagesCompleted: second.pagesCompleted,
      deliveredCount: second.deliveredCount,
      terminal: second.terminal,
      remainingExchangePositions: second.remainingExchangePositions,
      trace: second.trace,
    },
    combinedTrace,
  };
}
