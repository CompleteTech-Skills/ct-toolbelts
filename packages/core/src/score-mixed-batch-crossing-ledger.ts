import {
  exactLoadScoreRaw,
  type ExactLoadScoreRaw,
  type LoadItem,
  type LoadScore,
  type LoadScoreInput,
} from "./load-score.ts";
import {
  calculateLoadScoreMixedSequence,
  type KeyedLoadItem,
  type LoadScoreBatch,
} from "./score-mixed-sequence.ts";

export type BatchOperationKind = "addition" | "change" | "removal" | "clear";

export type BatchCrossingLevel = "warning" | "slow-down" | "strong-warning";

export type BatchCrossingDirection = "upward" | "downward";

export type BatchCrossing = {
  level: BatchCrossingLevel;
  direction: BatchCrossingDirection;
};

export type BatchOperationOmission = {
  kind: BatchOperationKind;
  key: string;
  withoutScore: LoadScore;
  withoutExactRaw: ExactLoadScoreRaw | null;
  /** Exact raw score difference: complete batch minus this single-omission batch. */
  rawDelta: ExactLoadScoreRaw | null;
  /** Crossings that would not have occurred if this single operation were omitted. */
  preventedCrossings: readonly BatchCrossing[];
  /** Other operation keys in this batch with the exact same rawDelta. */
  tiedContributionKeys: readonly string[];
};

export type ThresholdCrossingLedgerEntry = {
  level: BatchCrossingLevel;
  direction: BatchCrossingDirection;
  preventingOperationKeys: readonly string[];
  noSingleOmissionSuffices: boolean;
};

export type ScoreMixedBatchCrossingLedgerInput = {
  /** Single context measurement shared by the prior, complete, and omission states. */
  initial: Omit<LoadScoreInput, "items">;
  items: readonly KeyedLoadItem[];
  batch: LoadScoreBatch;
};

export type ScoreMixedBatchCrossingLedger = {
  /** Simultaneous batch comparison; no intermediate operation order is observed. */
  intermediateOrderObserved: false;
  prior: LoadScore;
  priorExactRaw: ExactLoadScoreRaw | null;
  complete: LoadScore;
  completeExactRaw: ExactLoadScoreRaw | null;
  crossings: {
    upward: readonly BatchCrossingLevel[];
    downward: readonly BatchCrossingLevel[];
  };
  /** One entry per crossed threshold in the complete batch transition. */
  thresholdLedgers: readonly ThresholdCrossingLedgerEntry[];
  /** Single legal omissions from the complete batch, sorted deterministically by key. */
  omissions: readonly BatchOperationOmission[];
};

const LEVELS: readonly BatchCrossingLevel[] = [
  "warning",
  "slow-down",
  "strong-warning",
];

const LEVEL_RANK: Readonly<Record<NonNullable<LoadScore["level"]>, number>> = {
  good: 0,
  warning: 1,
  "slow-down": 2,
  "strong-warning": 3,
};

type OperationDescriptor =
  | { kind: "addition"; key: string; entry: KeyedLoadItem }
  | { kind: "change"; key: string; entry: KeyedLoadItem }
  | { kind: "removal"; key: string }
  | { kind: "clear"; key: string };

function isPresent(item: LoadItem): boolean {
  return (
    item.inContext !== false &&
    (item.loaded || item.resident || item.inContext === true) &&
    !(item.kind === "tool" && item.definitionInContext === false)
  );
}

function absBigInt(value: bigint): bigint {
  return value < 0n ? -value : value;
}

function gcdBigInt(a: bigint, b: bigint): bigint {
  let x = absBigInt(a);
  let y = absBigInt(b);
  while (y !== 0n) {
    const remainder = x % y;
    x = y;
    y = remainder;
  }
  return x;
}

function reduceFraction(fraction: ExactLoadScoreRaw): ExactLoadScoreRaw {
  if (fraction.numerator === 0n) {
    return { numerator: 0n, denominator: 1n };
  }
  const divisor = gcdBigInt(fraction.numerator, fraction.denominator);
  const sign = fraction.denominator < 0n ? -1n : 1n;
  return {
    numerator: (fraction.numerator / divisor) * sign,
    denominator: (fraction.denominator / divisor) * sign,
  };
}

function subtractExactRaw(
  complete: ExactLoadScoreRaw | null,
  without: ExactLoadScoreRaw | null,
): ExactLoadScoreRaw | null {
  if (complete === null || without === null) return null;
  return reduceFraction({
    numerator:
      complete.numerator * without.denominator -
      without.numerator * complete.denominator,
    denominator: complete.denominator * without.denominator,
  });
}

function equalExactRaw(
  a: ExactLoadScoreRaw | null,
  b: ExactLoadScoreRaw | null,
): boolean {
  if (a === null || b === null) return a === b;
  return a.numerator * b.denominator === b.numerator * a.denominator;
}

function normalizeInitialItems(
  entries: readonly KeyedLoadItem[],
): Map<string, LoadItem> {
  const items = new Map<string, LoadItem>();
  for (const entry of entries) {
    const item: LoadItem = { ...entry.item };
    items.set(entry.key, {
      ...item,
      ...(item.resident && item.residentTokens === undefined
        ? { residentTokens: isPresent(item) ? item.tokens : 0 }
        : {}),
    });
  }
  return items;
}

function applyBatch(
  initialItems: Map<string, LoadItem>,
  batch: LoadScoreBatch,
): Map<string, LoadItem> {
  const next = new Map(initialItems);
  for (const entry of batch.additions ?? []) {
    next.set(entry.key, {
      ...entry.item,
      resident: false,
      residentTokens: undefined,
    });
  }
  for (const entry of batch.changes ?? []) {
    const current = initialItems.get(entry.key)!;
    next.set(entry.key, {
      ...entry.item,
      inContext: entry.item.inContext ?? current.inContext,
      definitionInContext:
        entry.item.definitionInContext ?? current.definitionInContext,
      resident: current.resident,
      residentTokens: current.residentTokens,
    });
  }
  for (const key of batch.removals ?? []) {
    const current = next.get(key)!;
    next.set(key, {
      ...current,
      loaded: false,
      ...(isPresent(current) ? { inContext: true } : {}),
    });
  }
  for (const key of batch.clears ?? []) {
    const current = next.get(key)!;
    next.set(key, { ...current, loaded: false, inContext: false });
  }
  return next;
}

function exactRawForState(
  initial: Omit<LoadScoreInput, "items">,
  items: Map<string, LoadItem>,
): ExactLoadScoreRaw | null {
  const raw = exactLoadScoreRaw({ ...initial, items: [...items.values()] });
  return raw === null ? null : reduceFraction(raw);
}

function listOperations(batch: LoadScoreBatch): OperationDescriptor[] {
  const operations: OperationDescriptor[] = [];
  for (const entry of batch.additions ?? []) {
    operations.push({ kind: "addition", key: entry.key, entry });
  }
  for (const entry of batch.changes ?? []) {
    operations.push({ kind: "change", key: entry.key, entry });
  }
  for (const key of batch.removals ?? []) {
    operations.push({ kind: "removal", key });
  }
  for (const key of batch.clears ?? []) {
    operations.push({ kind: "clear", key });
  }
  operations.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return operations;
}

function omitOperation(
  batch: LoadScoreBatch,
  omitted: OperationDescriptor,
): LoadScoreBatch {
  return {
    additions:
      omitted.kind === "addition"
        ? (batch.additions ?? []).filter((entry) => entry.key !== omitted.key)
        : batch.additions,
    changes:
      omitted.kind === "change"
        ? (batch.changes ?? []).filter((entry) => entry.key !== omitted.key)
        : batch.changes,
    removals:
      omitted.kind === "removal"
        ? (batch.removals ?? []).filter((key) => key !== omitted.key)
        : batch.removals,
    clears:
      omitted.kind === "clear"
        ? (batch.clears ?? []).filter((key) => key !== omitted.key)
        : batch.clears,
  };
}

function listCrossings(
  upward: readonly BatchCrossingLevel[],
  downward: readonly BatchCrossingLevel[],
): BatchCrossing[] {
  return [
    ...upward.map((level) => ({ level, direction: "upward" as const })),
    ...downward.map((level) => ({ level, direction: "downward" as const })),
  ];
}

function preventsCrossing(
  crossing: BatchCrossing,
  withoutLevel: LoadScore["level"],
): boolean {
  if (withoutLevel === null) return false;
  const rank = LEVEL_RANK[crossing.level];
  const withoutRank = LEVEL_RANK[withoutLevel];
  return crossing.direction === "upward"
    ? withoutRank < rank
    : withoutRank >= rank;
}

/**
 * Compares the prior state, the complete simultaneous batch, and each legal
 * single omission from that batch against one fixed context measurement.
 */
export function explainScoreMixedBatchCrossings(
  input: ScoreMixedBatchCrossingLedgerInput,
): ScoreMixedBatchCrossingLedger {
  // Validate the full initial state and batch through score-mixed-sequence first.
  const full = calculateLoadScoreMixedSequence({
    initial: input.initial,
    items: input.items,
    batches: [input.batch],
  });

  const prior = full.initial;
  const complete = full.steps[0].score;
  const crossings = {
    upward: full.steps[0].crossings.upward,
    downward: full.steps[0].crossings.downward,
  };
  const crossed = listCrossings(crossings.upward, crossings.downward);

  const normalizedInitial = normalizeInitialItems(input.items);
  const completeItems = applyBatch(normalizedInitial, input.batch);
  const priorExactRaw = exactRawForState(input.initial, normalizedInitial);
  const completeExactRaw = exactRawForState(input.initial, completeItems);

  const operations = listOperations(input.batch);
  const provisional = operations.map((operation) => {
    const reducedBatch = omitOperation(input.batch, operation);
    const replay = calculateLoadScoreMixedSequence({
      initial: input.initial,
      items: input.items,
      batches: [reducedBatch],
    });
    const withoutScore = replay.steps[0].score;
    const withoutItems = applyBatch(normalizedInitial, reducedBatch);
    const withoutExactRaw = exactRawForState(input.initial, withoutItems);
    const rawDelta = subtractExactRaw(completeExactRaw, withoutExactRaw);
    const preventedCrossings = crossed.filter((crossing) =>
      preventsCrossing(crossing, withoutScore.level),
    );
    return {
      kind: operation.kind,
      key: operation.key,
      withoutScore,
      withoutExactRaw,
      rawDelta,
      preventedCrossings,
    };
  });

  const omissions: BatchOperationOmission[] = provisional.map((entry) => ({
    ...entry,
    tiedContributionKeys:
      entry.rawDelta === null
        ? []
        : provisional
            .filter(
              (other) =>
                other.key !== entry.key &&
                equalExactRaw(entry.rawDelta, other.rawDelta),
            )
            .map((other) => other.key),
  }));

  const thresholdLedgers: ThresholdCrossingLedgerEntry[] = LEVELS.flatMap(
    (level) => {
      const crossing = crossed.find((entry) => entry.level === level);
      if (!crossing) return [];
      const preventingOperationKeys = omissions
        .filter((omission) =>
          omission.preventedCrossings.some(
            (entry) =>
              entry.level === crossing.level &&
              entry.direction === crossing.direction,
          ),
        )
        .map((omission) => omission.key);
      return [
        {
          level: crossing.level,
          direction: crossing.direction,
          preventingOperationKeys,
          noSingleOmissionSuffices: preventingOperationKeys.length === 0,
        },
      ];
    },
  );

  return {
    intermediateOrderObserved: false,
    prior,
    priorExactRaw,
    complete,
    completeExactRaw,
    crossings,
    thresholdLedgers,
    omissions,
  };
}
