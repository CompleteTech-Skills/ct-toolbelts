import {
  calculateLoadScore,
  exactLoadScoreRaw,
  type LoadItem,
  type LoadScoreInput,
  type LoadScore,
} from "./load-score.ts";

export type MarginalItemScoreRow = {
  /** Input array position, or null for the aggregate of omitted resident items. */
  position: number | null;
  /** Tokens contributing to the score at this measurement. */
  tokens: number;
  /** The half point contributed by each counted item. */
  itemCountContribution: number;
  /** This row's share of the context term, or null when capacity is unknown. */
  contextContribution: number | null;
  /** Sum of this row's terms, or null when capacity is unknown. */
  totalContribution: number | null;
  /** The unchanged capacity used for every row. */
  contextCapacity: number | null;
};

export type MarginalItemScoreBreakdown = {
  /** Authoritative total, display, and level from calculateLoadScore. */
  score: LoadScore;
  rows: MarginalItemScoreRow[];
};

const MIN_NORMAL_NUMBER = 2 ** -1022;

function fractionToNumber(numerator: bigint, denominator: bigint): number {
  if (numerator === 0n) return 0;

  let exponent = numerator.toString(2).length - denominator.toString(2).length;
  const isBelowPower =
    exponent >= 0
      ? numerator < denominator << BigInt(exponent)
      : numerator << BigInt(-exponent) < denominator;
  if (isBelowPower) exponent -= 1;
  if (exponent > 1023) return Infinity;
  if (exponent < -1075) return 0;

  const shift = exponent >= -1022 ? exponent - 52 : -1074;
  const dividend = shift >= 0 ? numerator : numerator << BigInt(-shift);
  const divisor = shift >= 0 ? denominator << BigInt(shift) : denominator;
  let mantissa = dividend / divisor;
  const remainder = (dividend % divisor) << 1n;
  if (
    remainder > divisor ||
    (remainder === divisor && (mantissa & 1n) === 1n)
  ) {
    mantissa += 1n;
  }

  if (exponent >= -1022 && mantissa === 1n << 53n) {
    mantissa >>= 1n;
    exponent += 1;
    if (exponent > 1023) return Infinity;
    return Number(mantissa) * 2 ** (exponent - 52);
  }
  return mantissa === 0n ? 0 : Number(mantissa) * 2 ** shift;
}

function buildCapacityItems(input: LoadScoreInput): LoadItem[] {
  if (input.freeContext === undefined) return [];
  const items: LoadItem[] = [];
  if ((input.residentTokens ?? 0) > 0) {
    items.push({
      kind: "tool",
      tokens: 0,
      loaded: false,
      resident: true,
      inContext: false,
      residentTokens: input.residentTokens,
    });
  }
  for (const item of input.items) {
    const present =
      item.inContext !== false &&
      (item.loaded || item.resident || item.inContext) &&
      !(item.kind === "tool" && item.definitionInContext === false);
    if (item.resident && (present || item.residentTokens !== undefined)) {
      items.push({
        kind: "tool",
        tokens: 0,
        loaded: false,
        resident: true,
        inContext: false,
        residentTokens: item.residentTokens ?? item.tokens,
      });
    }
  }
  return items;
}

function contextShare(
  tokens: number,
  capacity: number,
  multiplier: number,
  input: LoadScoreInput,
  getCapacityItems: () => LoadItem[],
): number {
  if (tokens === 0 || multiplier === 0) return 0;

  const scaledTokens = multiplier * 50 * tokens;
  const direct = scaledTokens / capacity;
  if (
    Number.isFinite(scaledTokens) &&
    scaledTokens >= MIN_NORMAL_NUMBER &&
    Number.isFinite(direct) &&
    direct >= MIN_NORMAL_NUMBER
  ) {
    return direct;
  }

  const singleRowInput: LoadScoreInput =
    input.freeContext !== undefined
      ? {
          items: [
            { kind: "tool", tokens, loaded: true, inContext: true },
            ...getCapacityItems(),
          ],
          freeContext: input.freeContext,
          multiplier,
        }
      : {
          items: [{ kind: "tool", tokens, loaded: true }],
          totalContext: input.totalContext,
          multiplier,
        };
  const exactRaw = exactLoadScoreRaw(singleRowInput);
  if (exactRaw === null) return 0;
  return fractionToNumber(
    2n * exactRaw.numerator - exactRaw.denominator,
    2n * exactRaw.denominator,
  );
}

/** Explain the measured score as per-item contributions without simulating loads. */
export function breakdownLoadScore(
  input: LoadScoreInput,
): MarginalItemScoreBreakdown {
  const score = calculateLoadScore(input);
  const rows: MarginalItemScoreRow[] = [];
  const multiplier = input.multiplier ?? 5;
  let cachedCapacityItems: LoadItem[] | undefined;
  const getCapacityItems = () => {
    cachedCapacityItems ??= buildCapacityItems(input);
    return cachedCapacityItems;
  };

  for (const [position, item] of input.items.entries()) {
    const present =
      item.inContext !== false &&
      (item.loaded || item.resident || item.inContext) &&
      !(item.kind === "tool" && item.definitionInContext === false);
    if (!present) continue;

    const contextContribution =
      score.contextCapacity === null || score.contextCapacity === 0
        ? null
        : contextShare(
            item.tokens,
            score.contextCapacity,
            multiplier,
            input,
            getCapacityItems,
          );
    rows.push({
      position,
      tokens: item.tokens,
      itemCountContribution: 0.5,
      contextContribution,
      totalContribution:
        contextContribution === null ? null : 0.5 + contextContribution,
      contextCapacity: score.contextCapacity,
    });
  }

  const residentCount = input.residentCount ?? 0;
  if (residentCount > 0) {
    const tokens = input.residentTokens ?? 0;
    const contextContribution =
      score.contextCapacity === null || score.contextCapacity === 0
        ? null
        : contextShare(
            tokens,
            score.contextCapacity,
            multiplier,
            input,
            getCapacityItems,
          );
    rows.push({
      position: null,
      tokens,
      itemCountContribution: residentCount / 2,
      contextContribution,
      totalContribution:
        contextContribution === null
          ? null
          : residentCount / 2 + contextContribution,
      contextCapacity: score.contextCapacity,
    });
  }

  return { score, rows };
}
