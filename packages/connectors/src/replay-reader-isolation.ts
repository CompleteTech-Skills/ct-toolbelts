import {
  UnexpectedRequestError,
  checkSearchInput,
  type Connector,
  type SearchInput,
} from "./connector-contract.ts";

export type ReaderIsolationRequest = {
  id: string;
  input: SearchInput;
};

export type ReaderIsolationOptions = {
  connector: Connector;
  first: ReaderIsolationRequest;
  second: ReaderIsolationRequest;
  mutated?: "first" | "second";
  freshConnector?: Connector;
};

export type ReaderIsolationDifferenceKind =
  "changed" | "added" | "removed" | "type-changed" | "length-changed";

export type ReaderIsolationDifference = {
  target: "peer" | "fresh";
  requestId: string;
  phase: "after-settle" | "after-mutation" | "fresh-replay";
  field: string;
  kind: ReaderIsolationDifferenceKind;
  message: string;
};

export type ReaderIsolationReport = {
  ok: boolean;
  source: string;
  completionOrder: ("first" | "second")[];
  mutatedRequest: "first" | "second";
  mutatedFields: number;
  frozenFields: number;
  differences: ReaderIsolationDifference[];
  message: string;
};

type SettledOutcome =
  | { status: "fulfilled"; value: unknown; snapshot: unknown }
  | { status: "rejected"; errorName: string };

type MutationStats = {
  mutatedFields: number;
  frozenFields: number;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function snapshotValue(
  value: unknown,
  seen = new WeakMap<object, unknown>(),
): unknown {
  if (typeof value !== "object" || value === null) return value;
  const existing = seen.get(value);
  if (existing !== undefined) return existing;
  if (Array.isArray(value)) {
    const copy: unknown[] = new Array<unknown>(value.length);
    seen.set(value, copy);
    for (let index = 0; index < value.length; index += 1) {
      copy[index] = snapshotValue(value[index], seen);
    }
    return copy;
  }
  const copy: Record<string, unknown> = {};
  seen.set(value, copy);
  for (const key of Object.keys(value)) {
    copy[key] = snapshotValue((value as Record<string, unknown>)[key], seen);
  }
  return copy;
}

function trySetProperty(
  target: Record<string, unknown>,
  key: string,
  nextValue: unknown,
  stats: MutationStats,
): void {
  const descriptor = Object.getOwnPropertyDescriptor(target, key);
  if (descriptor && descriptor.writable === false && !descriptor.set) {
    stats.frozenFields += 1;
    return;
  }
  if (!descriptor && !Object.isExtensible(target)) {
    stats.frozenFields += 1;
    return;
  }
  try {
    target[key] = nextValue;
    if (Object.is(target[key], nextValue)) {
      stats.mutatedFields += 1;
    } else {
      stats.frozenFields += 1;
    }
  } catch {
    stats.frozenFields += 1;
  }
}

function tryMutateArray(
  target: unknown[],
  mutateItem: (item: unknown) => void,
  sentinel: unknown,
  stats: MutationStats,
): void {
  for (let index = 0; index < target.length; index += 1) {
    const item = target[index];
    if (typeof item === "string") {
      trySetProperty(
        target as unknown as Record<string, unknown>,
        String(index),
        `${item}-mutated`,
        stats,
      );
    } else {
      mutateItem(item);
    }
  }
  if (!Object.isExtensible(target) || Object.isFrozen(target)) {
    stats.frozenFields += 1;
    return;
  }
  const before = target.length;
  try {
    target.push(sentinel);
    if (target.length > before) {
      stats.mutatedFields += 1;
    } else {
      stats.frozenFields += 1;
    }
  } catch {
    stats.frozenFields += 1;
  }
}

function mutatePrimitiveField(
  target: Record<string, unknown>,
  key: string,
  stats: MutationStats,
): void {
  if (!Object.hasOwn(target, key)) return;
  const value = target[key];
  if (typeof value === "string") {
    trySetProperty(target, key, `${value}-mutated`, stats);
  } else if (typeof value === "number") {
    trySetProperty(target, key, Number.isFinite(value) ? value + 1 : 0, stats);
  } else if (typeof value === "boolean") {
    trySetProperty(target, key, !value, stats);
  }
}

const listingStringFields = [
  "source",
  "name",
  "listingUrl",
  "description",
  "provider",
  "repo",
  "path",
  "refAndPath",
  "sourceVersion",
  "contentHash",
] as const;

function mutateListing(value: unknown, stats: MutationStats): void {
  if (!isRecord(value)) return;
  for (const field of listingStringFields) {
    mutatePrimitiveField(value, field, stats);
  }
  if (Array.isArray(value.scores)) {
    tryMutateArray(
      value.scores,
      (score) => {
        if (!isRecord(score)) return;
        mutatePrimitiveField(score, "label", stats);
        mutatePrimitiveField(score, "value", stats);
        mutatePrimitiveField(score, "max", stats);
      },
      { label: "isolated-sentinel", value: 1 },
      stats,
    );
  }
  if (isRecord(value.official)) {
    mutatePrimitiveField(value.official, "basis", stats);
  }
  if (Array.isArray(value.tags)) {
    tryMutateArray(value.tags, () => {}, "isolated-tag-sentinel", stats);
  }
  if (Array.isArray(value.categories)) {
    tryMutateArray(
      value.categories,
      () => {},
      "isolated-category-sentinel",
      stats,
    );
  }
}

function mutateResult(value: unknown): MutationStats {
  const stats: MutationStats = { mutatedFields: 0, frozenFields: 0 };
  if (!isRecord(value)) return stats;
  if (value.ok === true) {
    mutatePrimitiveField(value, "more", stats);
    mutatePrimitiveField(value, "dropped", stats);
    if (isRecord(value.total)) {
      mutatePrimitiveField(value.total, "count", stats);
      mutatePrimitiveField(value.total, "exact", stats);
    }
    if (Array.isArray(value.results)) {
      tryMutateArray(
        value.results,
        (item) => mutateListing(item, stats),
        {
          source: "synthetic.sentinel",
          name: "isolated-sentinel",
          listingUrl: "https://example.test/isolated-sentinel",
          scores: [],
        },
        stats,
      );
    }
    return stats;
  }
  if (value.ok === false) {
    mutatePrimitiveField(value, "kind", stats);
    mutatePrimitiveField(value, "message", stats);
    mutatePrimitiveField(value, "retryAt", stats);
  }
  return stats;
}

function formatDiffMessage(
  target: "peer" | "fresh",
  requestId: string,
  phase: ReaderIsolationDifference["phase"],
  field: string,
  kind: ReaderIsolationDifferenceKind,
): string {
  const location = `${target} request "${requestId}" field "${field}"`;
  if (phase === "after-settle") {
    return `${location} diverged after overlapping settlement (${kind}).`;
  }
  if (phase === "after-mutation") {
    return `${location} diverged after peer mutation (${kind}).`;
  }
  return `${location} diverged on fresh replay (${kind}).`;
}

function diffValues(
  expected: unknown,
  actual: unknown,
  path: string,
  out: Array<{ field: string; kind: ReaderIsolationDifferenceKind }>,
  seen = new WeakSet<object>(),
): void {
  if (Object.is(expected, actual)) return;
  if (
    typeof expected !== "object" ||
    expected === null ||
    typeof actual !== "object" ||
    actual === null
  ) {
    const kind: ReaderIsolationDifferenceKind =
      typeof expected !== typeof actual ||
      (expected === null) !== (actual === null)
        ? "type-changed"
        : "changed";
    out.push({ field: path || "<root>", kind });
    return;
  }
  if (seen.has(expected)) return;
  seen.add(expected);
  const expectedArray = Array.isArray(expected);
  const actualArray = Array.isArray(actual);
  if (expectedArray !== actualArray) {
    out.push({ field: path || "<root>", kind: "type-changed" });
    return;
  }
  if (expectedArray && actualArray) {
    if (expected.length !== actual.length) {
      out.push({
        field: path ? `${path}.length` : "length",
        kind: "length-changed",
      });
    }
    const commonLength = Math.min(expected.length, actual.length);
    for (let index = 0; index < commonLength; index += 1) {
      const nextPath = path ? `${path}[${index}]` : `[${index}]`;
      diffValues(expected[index], actual[index], nextPath, out, seen);
    }
    return;
  }
  const expectedRecord = expected as Record<string, unknown>;
  const actualRecord = actual as Record<string, unknown>;
  const keys = new Set([
    ...Object.keys(expectedRecord),
    ...Object.keys(actualRecord),
  ]);
  for (const key of keys) {
    const nextPath = path ? `${path}.${key}` : key;
    const hasExpected = Object.hasOwn(expectedRecord, key);
    const hasActual = Object.hasOwn(actualRecord, key);
    if (hasExpected && !hasActual) {
      out.push({ field: nextPath, kind: "removed" });
      continue;
    }
    if (!hasExpected && hasActual) {
      out.push({ field: nextPath, kind: "added" });
      continue;
    }
    diffValues(expectedRecord[key], actualRecord[key], nextPath, out, seen);
  }
}

function recordDifferences(
  target: "peer" | "fresh",
  requestId: string,
  phase: ReaderIsolationDifference["phase"],
  expected: unknown,
  actual: unknown,
  differences: ReaderIsolationDifference[],
): void {
  const entries: Array<{ field: string; kind: ReaderIsolationDifferenceKind }> =
    [];
  diffValues(expected, actual, "", entries);
  for (const entry of entries) {
    differences.push({
      target,
      requestId,
      phase,
      field: entry.field,
      kind: entry.kind,
      message: formatDiffMessage(
        target,
        requestId,
        phase,
        entry.field,
        entry.kind,
      ),
    });
  }
}

function validateRequest(
  label: "first" | "second",
  request: ReaderIsolationRequest,
): { id: string; input: SearchInput } {
  if (!isRecord(request) || typeof request.id !== "string") {
    throw new RangeError(`The ${label} request must have an id and input.`);
  }
  const id = request.id.trim();
  if (!id) {
    throw new RangeError(`The ${label} request id must not be empty.`);
  }
  const input = checkSearchInput(request.input);
  if (input.owner === undefined) {
    throw new RangeError(`The ${label} request must specify an owner.`);
  }
  return { id, input };
}

export async function checkReplayReaderIsolation(
  options: ReaderIsolationOptions,
): Promise<ReaderIsolationReport> {
  if (!isRecord(options)) {
    throw new RangeError("Reader isolation options are required.");
  }
  const { connector, freshConnector } = options;
  if (
    !connector ||
    typeof connector.source !== "string" ||
    !connector.source.trim() ||
    typeof connector.search !== "function"
  ) {
    throw new RangeError("A valid connector is required.");
  }
  if (
    freshConnector !== undefined &&
    (typeof freshConnector.source !== "string" ||
      !freshConnector.source.trim() ||
      typeof freshConnector.search !== "function")
  ) {
    throw new RangeError("A valid freshConnector is required.");
  }
  const mutatedChoice = options.mutated ?? "first";
  if (mutatedChoice !== "first" && mutatedChoice !== "second") {
    throw new RangeError('The mutated option must be "first" or "second".');
  }
  const first = validateRequest("first", options.first);
  const second = validateRequest("second", options.second);
  if (first.id === second.id) {
    throw new RangeError("The first and second requests must have unique ids.");
  }
  if (first.input.owner === second.input.owner) {
    throw new RangeError(
      "The first and second requests must use distinct owners.",
    );
  }
  if ((first.input.page ?? 1) === (second.input.page ?? 1)) {
    throw new RangeError(
      "The first and second requests must use distinct pages.",
    );
  }

  const completionOrder: ("first" | "second")[] = [];
  const outcomes: Record<"first" | "second", SettledOutcome | undefined> = {
    first: undefined,
    second: undefined,
  };
  let unexpectedError: UnexpectedRequestError | undefined;

  const track = (label: "first" | "second", input: SearchInput) =>
    Promise.resolve()
      .then(() => connector.search(input))
      .then(
        (value) => {
          completionOrder.push(label);
          outcomes[label] = {
            status: "fulfilled",
            value,
            snapshot: snapshotValue(value),
          };
        },
        (error: unknown) => {
          if (error instanceof UnexpectedRequestError) {
            unexpectedError = unexpectedError ?? error;
            throw error;
          }
          completionOrder.push(label);
          outcomes[label] = {
            status: "rejected",
            errorName: error instanceof Error ? error.name : typeof error,
          };
        },
      );

  const firstPromise = track("first", first.input);
  const secondPromise = track("second", second.input);
  await Promise.allSettled([firstPromise, secondPromise]);
  if (unexpectedError) throw unexpectedError;

  const firstOutcome = outcomes.first!;
  const secondOutcome = outcomes.second!;
  const differences: ReaderIsolationDifference[] = [];

  // Check if either result already drifted from its settlement snapshot before
  // any caller mutation (e.g., an overlapping peer overwrote a shared object).
  if (firstOutcome.status === "fulfilled") {
    recordDifferences(
      "peer",
      first.id,
      "after-settle",
      firstOutcome.snapshot,
      firstOutcome.value,
      differences,
    );
  }
  if (secondOutcome.status === "fulfilled") {
    recordDifferences(
      "peer",
      second.id,
      "after-settle",
      secondOutcome.snapshot,
      secondOutcome.value,
      differences,
    );
  }

  const requests = { first, second };
  const mutatedOutcome = outcomes[mutatedChoice]!;
  const peerChoice: "first" | "second" =
    mutatedChoice === "first" ? "second" : "first";
  const peerOutcome = outcomes[peerChoice]!;

  const stats =
    mutatedOutcome.status === "fulfilled"
      ? mutateResult(mutatedOutcome.value)
      : { mutatedFields: 0, frozenFields: 0 };

  if (peerOutcome.status === "fulfilled") {
    recordDifferences(
      "peer",
      requests[peerChoice].id,
      "after-mutation",
      peerOutcome.snapshot,
      peerOutcome.value,
      differences,
    );
  }

  const replayTarget = freshConnector ?? connector;
  for (const label of [mutatedChoice, peerChoice] as const) {
    const original = outcomes[label]!;
    const request = requests[label];
    let replayed: unknown;
    let replayedErrorName: string | undefined;
    try {
      replayed = await replayTarget.search(request.input);
    } catch (error) {
      if (error instanceof UnexpectedRequestError) throw error;
      replayedErrorName = error instanceof Error ? error.name : typeof error;
    }
    if (original.status === "fulfilled") {
      if (replayedErrorName !== undefined) {
        differences.push({
          target: "fresh",
          requestId: request.id,
          phase: "fresh-replay",
          field: "<status>",
          kind: "type-changed",
          message: formatDiffMessage(
            "fresh",
            request.id,
            "fresh-replay",
            "<status>",
            "type-changed",
          ),
        });
      } else {
        recordDifferences(
          "fresh",
          request.id,
          "fresh-replay",
          original.snapshot,
          replayed,
          differences,
        );
      }
    } else if (replayedErrorName === undefined) {
      differences.push({
        target: "fresh",
        requestId: request.id,
        phase: "fresh-replay",
        field: "<status>",
        kind: "type-changed",
        message: formatDiffMessage(
          "fresh",
          request.id,
          "fresh-replay",
          "<status>",
          "type-changed",
        ),
      });
    } else if (replayedErrorName !== original.errorName) {
      differences.push({
        target: "fresh",
        requestId: request.id,
        phase: "fresh-replay",
        field: "<error>",
        kind: "changed",
        message: formatDiffMessage(
          "fresh",
          request.id,
          "fresh-replay",
          "<error>",
          "changed",
        ),
      });
    }
  }

  const ok = differences.length === 0;
  const header = ok
    ? `Replay reader isolation passed for connector "${connector.source}" (completion order: ${completionOrder.join(" -> ")}).`
    : `Replay reader isolation failed for connector "${connector.source}" (${differences.length} difference(s), completion order: ${completionOrder.join(" -> ")}).`;
  const lines = [header, ...differences.map((diff) => `- ${diff.message}`)];
  return {
    ok,
    source: connector.source,
    completionOrder,
    mutatedRequest: mutatedChoice,
    mutatedFields: stats.mutatedFields,
    frozenFields: stats.frozenFields,
    differences,
    message: lines.join("\n"),
  };
}
