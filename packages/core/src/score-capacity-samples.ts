import {
  calculateLoadScore,
  type LoadItem,
  type LoadScore,
  type LoadScoreInput,
} from "./load-score.ts";

export type PreparedLoadScoreCapacity = {
  /** Authoritative score for the original input. */
  current: LoadScore;
  /** Whether the helper searches freeContext instead of totalContext. */
  freeSpaceMode: boolean;
  /** Whether a totalContext or freeContext value was provided. */
  hasCapacity: boolean;
  /** Evaluate the score at a trial capacity using the compacted load when exact. */
  scoreAt(capacity: number): LoadScore;
};

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

function isNonNegativeSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function buildCompactBase(input: LoadScoreInput): LoadScoreInput | null {
  const hasUnlistedTokens = input.residentTokens !== undefined;
  const hasUnlistedCount = input.residentCount !== undefined;
  if (hasUnlistedTokens !== hasUnlistedCount) return null;

  const unlistedTokens = hasUnlistedTokens ? input.residentTokens : 0;
  const unlistedCount = hasUnlistedCount ? input.residentCount : 0;
  if (
    !isNonNegativeSafeInteger(unlistedTokens) ||
    !isNonNegativeSafeInteger(unlistedCount) ||
    (unlistedCount === 0 && unlistedTokens > 0)
  ) {
    return null;
  }

  let count = BigInt(unlistedCount);
  let tokens = BigInt(unlistedTokens);
  let residentTokens = tokens;

  const items = input.items;
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    const itemTokens = item.tokens;
    if (!isNonNegativeSafeInteger(itemTokens)) return null;

    const kind = item.kind;
    const loaded = item.loaded;
    const resident = item.resident;
    const inContext = item.inContext;
    const definitionInContext = item.definitionInContext;
    const itemResidentTokens = item.residentTokens;

    if (inContext !== undefined || itemResidentTokens !== undefined) {
      const present =
        inContext !== false &&
        Boolean(loaded || resident || inContext) &&
        !(kind === "tool" && definitionInContext === false);
      if (present) {
        count += 1n;
        tokens += BigInt(itemTokens);
        if (count > MAX_SAFE || tokens > MAX_SAFE) return null;
      }
      if (resident && (present || itemResidentTokens !== undefined)) {
        const measured = itemResidentTokens ?? itemTokens;
        if (!isNonNegativeSafeInteger(measured)) return null;
        residentTokens += BigInt(measured);
        if (residentTokens > MAX_SAFE) return null;
      }
      continue;
    }

    if (
      (!loaded && !resident) ||
      (kind === "tool" && definitionInContext === false)
    ) {
      continue;
    }
    count += 1n;
    tokens += BigInt(itemTokens);
    if (count > MAX_SAFE || tokens > MAX_SAFE) return null;
    if (resident) {
      residentTokens += BigInt(itemTokens);
      if (residentTokens > MAX_SAFE) return null;
    }
  }

  const itemCount = Number(count);
  const totalTokens = Number(tokens);
  const totalResidentTokens = Number(residentTokens);

  let compactItems: LoadItem[];
  let residentCount: number;
  let compactResidentTokens: number;

  if (itemCount === 0) {
    compactItems =
      totalResidentTokens > 0
        ? [
            {
              kind: "tool",
              tokens: 0,
              loaded: false,
              resident: true,
              definitionInContext: false,
              residentTokens: totalResidentTokens,
            },
          ]
        : [];
    residentCount = 0;
    compactResidentTokens = 0;
  } else if (totalTokens === totalResidentTokens) {
    compactItems = [];
    residentCount = itemCount;
    compactResidentTokens = totalResidentTokens;
  } else {
    compactItems = [
      {
        kind: "tool",
        tokens: totalTokens,
        loaded: true,
        resident: true,
        residentTokens: totalResidentTokens,
      },
    ];
    residentCount = itemCount - 1;
    compactResidentTokens = 0;
  }

  return {
    items: compactItems,
    residentCount,
    residentTokens: compactResidentTokens,
    multiplier: input.multiplier,
  };
}

/**
 * Prepare a fixed load once for repeated trial-capacity evaluations while
 * keeping calculateLoadScore authoritative.
 */
export function prepareLoadScoreCapacity(
  input: LoadScoreInput,
): PreparedLoadScoreCapacity {
  const freeSpaceMode = input.freeContext !== undefined;
  const hasCapacity = freeSpaceMode || input.totalContext !== undefined;
  const compactBase = buildCompactBase(input);
  const base = compactBase ?? input;

  const scoreAt = (capacity: number): LoadScore =>
    calculateLoadScore({
      ...base,
      totalContext: freeSpaceMode ? undefined : capacity,
      freeContext: freeSpaceMode ? capacity : undefined,
    });

  const current =
    compactBase !== null
      ? calculateLoadScore({
          ...compactBase,
          totalContext: input.totalContext,
          freeContext: input.freeContext,
        })
      : calculateLoadScore(input);

  return { current, freeSpaceMode, hasCapacity, scoreAt };
}
