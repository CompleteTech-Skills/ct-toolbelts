import {
  calculateLoadScore,
  type LoadItem,
  type LoadScoreInput,
} from "./load-score.ts";
import {
  DISPLAYED_SCORE_THRESHOLDS,
  type ScoreGroup,
} from "./score-group-order-bounds.ts";

export type ScoreMixedItemFitStatus = "fit" | "at-boundary" | "unknown";

export type ScoreMixedItemFit = {
  threshold: number;
  status: ScoreMixedItemFitStatus;
  maxItems: number | null;
  selectedGroupIds: string[];
  display: string;
};

type Fraction = { num: bigint; den: bigint };

type CandidateGroup = {
  id: string;
  count: number;
  tokens: Fraction;
  items: readonly LoadItem[];
};

type WeightedCandidate = CandidateGroup & {
  weight: bigint;
};

type DpEntry = {
  weight: bigint;
  node: number;
};

type WitnessNode = {
  prev: number;
  id: string;
};

function nonNegativeFinite(name: string, value: number): number {
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError(`${name} must be a finite non-negative number`);
  }
  return value;
}

function decimalFraction(value: number): Fraction {
  const [mantissa, exponentText] = value.toString().toLowerCase().split("e");
  const [whole, decimal = ""] = mantissa.split(".");
  const exponent = Number(exponentText ?? 0) - decimal.length;
  const digits = BigInt(whole + decimal);
  return exponent >= 0
    ? { num: digits * 10n ** BigInt(exponent), den: 1n }
    : { num: digits, den: 10n ** BigInt(-exponent) };
}

function add(a: Fraction, b: Fraction): Fraction {
  const den = a.den > b.den ? a.den : b.den;
  return { num: a.num * (den / a.den) + b.num * (den / b.den), den };
}

function displayTenths(display: string): bigint {
  const [whole, fractional = "0"] = display.split(".");
  return BigInt(whole) * 10n + BigInt(fractional);
}

function toThresholdTenths(threshold: number): bigint {
  if (!Number.isFinite(threshold) || threshold <= 0) {
    throw new RangeError("threshold must be a finite positive number");
  }
  const fraction = decimalFraction(threshold);
  return (10n * fraction.num + fraction.den - 1n) / fraction.den;
}

function baselineTerms(input: LoadScoreInput): {
  count: bigint;
  tokens: Fraction;
  capacity: Fraction;
  multiplier: Fraction;
} {
  let count = BigInt(input.residentCount ?? 0);
  let tokens: Fraction = decimalFraction(input.residentTokens ?? 0);
  let residentTokens: Fraction = decimalFraction(input.residentTokens ?? 0);

  for (const item of input.items) {
    const itemTokens = nonNegativeFinite("item tokens", item.tokens);
    if (item.inContext !== undefined || item.residentTokens !== undefined) {
      const present =
        item.inContext !== false &&
        (item.loaded || item.resident || item.inContext) &&
        !(item.kind === "tool" && item.definitionInContext === false);
      if (present) {
        count += 1n;
        tokens = add(tokens, decimalFraction(itemTokens));
      }
      if (item.resident && (present || item.residentTokens !== undefined)) {
        residentTokens = add(
          residentTokens,
          decimalFraction(
            nonNegativeFinite(
              "resident tokens",
              item.residentTokens ?? itemTokens,
            ),
          ),
        );
      }
      continue;
    }

    const present =
      (item.loaded || item.resident) &&
      !(item.kind === "tool" && item.definitionInContext === false);
    if (present) {
      count += 1n;
      tokens = add(tokens, decimalFraction(itemTokens));
    }
    if (item.resident && present) {
      residentTokens = add(residentTokens, decimalFraction(itemTokens));
    }
  }

  const capacity =
    input.freeContext !== undefined
      ? add(decimalFraction(input.freeContext), residentTokens)
      : decimalFraction(input.totalContext!);
  const multiplier = decimalFraction(input.multiplier ?? 5);

  return { count, tokens, capacity, multiplier };
}

function groupTerms(group: ScoreGroup): { count: number; tokens: Fraction } {
  let count = 0;
  let tokens: Fraction = { num: 0n, den: 1n };
  for (const item of group.items) {
    const itemTokens = nonNegativeFinite("item tokens", item.tokens);
    if (item.residentTokens !== undefined) {
      nonNegativeFinite("resident tokens", item.residentTokens);
    }
    const present =
      item.inContext !== false &&
      (item.loaded || item.inContext) &&
      !(item.kind === "tool" && item.definitionInContext === false);
    if (present) {
      count += 1;
      tokens = add(tokens, decimalFraction(itemTokens));
    }
  }
  return { count, tokens };
}

function scaleNumerator(fraction: Fraction, scale: bigint): bigint {
  return fraction.num * (scale / fraction.den);
}

/**
 * Find the maximum number of individual counted items across whole candidate
 * groups that keeps the displayed load score strictly below the threshold.
 *
 * Uses exact BigInt count-indexed dynamic programming over whole groups
 * without enumerating subsets.
 */
export function calculateScoreMixedItemFit(
  initial: LoadScoreInput,
  groups: readonly ScoreGroup[],
  threshold: number = DISPLAYED_SCORE_THRESHOLDS[0],
): ScoreMixedItemFit {
  const thresholdTenths = toThresholdTenths(threshold);
  const initialScore = calculateLoadScore(initial);

  const ids = new Set<string>();
  const rawCandidates: CandidateGroup[] = [];
  for (const group of groups) {
    if (!group.id || ids.has(group.id)) {
      throw new RangeError("group ids must be non-empty and unique");
    }
    ids.add(group.id);
    const { count, tokens } = groupTerms(group);
    if (count > 0) {
      rawCandidates.push({
        id: group.id,
        count,
        tokens,
        items: group.items,
      });
    }
  }

  if (
    initialScore.contextCapacity === null ||
    initialScore.contextCapacity === 0
  ) {
    return {
      threshold,
      status: "unknown",
      maxItems: null,
      selectedGroupIds: [],
      display: "unknown",
    };
  }

  if (displayTenths(initialScore.display) >= thresholdTenths) {
    return {
      threshold,
      status: "at-boundary",
      maxItems: 0,
      selectedGroupIds: [],
      display: initialScore.display,
    };
  }

  const base = baselineTerms(initial);

  // Common power-of-ten denominator for all token fractions.
  let tokenScale = base.tokens.den;
  for (const candidate of rawCandidates) {
    if (candidate.tokens.den > tokenScale) {
      tokenScale = candidate.tokens.den;
    }
  }

  const countUnit = base.multiplier.den * tokenScale * base.capacity.num;
  const tokenUnit = 100n * base.multiplier.num * base.capacity.den;
  const denominator = 2n * countUnit;

  // Half-up rounding rule: tenths = (20 * num + den) / (2 * den) < thresholdTenths
  // iff 20 * num < (2 * thresholdTenths - 1) * den.
  const maxAllowedNum = ((2n * thresholdTenths - 1n) * denominator - 1n) / 20n;
  const baseNum =
    base.count * countUnit +
    tokenUnit * scaleNumerator(base.tokens, tokenScale);
  const budget = maxAllowedNum - baseNum;

  const candidates: WeightedCandidate[] = rawCandidates
    .map((candidate) => ({
      ...candidate,
      weight:
        BigInt(candidate.count) * countUnit +
        tokenUnit * scaleNumerator(candidate.tokens, tokenScale),
    }))
    .filter((candidate) => candidate.weight <= budget)
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const dp: (DpEntry | undefined)[] = [{ weight: 0n, node: -1 }];
  const nodes: WitnessNode[] = [];
  let maxReachable = 0;

  for (const candidate of candidates) {
    const upper = maxReachable;
    for (let currentCount = upper; currentCount >= 0; currentCount -= 1) {
      const entry = dp[currentCount];
      if (entry === undefined) continue;
      const nextWeight = entry.weight + candidate.weight;
      if (nextWeight > budget) continue;
      const nextCount = currentCount + candidate.count;
      const existing = dp[nextCount];
      if (existing === undefined || nextWeight < existing.weight) {
        const nodeIndex = nodes.length;
        nodes.push({ prev: entry.node, id: candidate.id });
        dp[nextCount] = { weight: nextWeight, node: nodeIndex };
        if (nextCount > maxReachable) {
          maxReachable = nextCount;
        }
      }
    }
  }

  let bestCount = 0;
  for (let count = maxReachable; count >= 0; count -= 1) {
    if (dp[count] !== undefined) {
      bestCount = count;
      break;
    }
  }

  const selectedGroupIds: string[] = [];
  let cursor = dp[bestCount]!.node;
  while (cursor !== -1) {
    selectedGroupIds.push(nodes[cursor].id);
    cursor = nodes[cursor].prev;
  }
  selectedGroupIds.reverse();

  const selectedSet = new Set(selectedGroupIds);
  const selectedItems: LoadItem[] = [];
  for (const candidate of candidates) {
    if (!selectedSet.has(candidate.id)) continue;
    for (const item of candidate.items) {
      selectedItems.push({ ...item, resident: false });
    }
  }

  const witnessScore = calculateLoadScore({
    ...initial,
    items: [...initial.items, ...selectedItems],
  });
  if (
    witnessScore.display === "unknown" ||
    displayTenths(witnessScore.display) >= thresholdTenths
  ) {
    throw new Error("selected witness did not satisfy the warning boundary");
  }

  return {
    threshold,
    status: "fit",
    maxItems: bestCount,
    selectedGroupIds,
    display: witnessScore.display,
  };
}
