import {
  calculateLoadScore,
  type LoadItem,
  type LoadScoreInput,
} from "./load-score.ts";

export const DISPLAYED_SCORE_THRESHOLDS = [25, 50, 75] as const;

export type ScoreGroup = {
  id: string;
  items: readonly LoadItem[];
};

export type ScoreGroupOrderBound = {
  threshold: (typeof DISPLAYED_SCORE_THRESHOLDS)[number];
  status: "possible" | "impossible" | "unknown";
  earliest: { prefixLength: number; order: string[] } | null;
  latest: { prefixLength: number; order: string[] } | null;
};

type Fraction = { num: bigint; den: bigint };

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

function multiply(a: Fraction, b: Fraction): Fraction {
  return { num: a.num * b.num, den: a.den * b.den };
}

function compare(a: Fraction, b: Fraction): number {
  const left = a.num * b.den;
  const right = b.num * a.den;
  return left < right ? -1 : left > right ? 1 : 0;
}

function groupTerms(group: ScoreGroup): { count: bigint; tokens: Fraction } {
  let count = 0n;
  let tokens: Fraction = { num: 0n, den: 1n };
  for (const item of group.items) {
    const present =
      item.inContext !== false &&
      (item.loaded || item.inContext) &&
      !(item.kind === "tool" && item.definitionInContext === false);
    if (present) {
      count += 1n;
      tokens = add(tokens, decimalFraction(item.tokens));
    }
  }
  return { count, tokens };
}

/** Bound the first displayed warning prefix while keeping the measurement fixed. */
export function calculateScoreGroupOrderBounds(
  initial: LoadScoreInput,
  groups: readonly ScoreGroup[],
): ScoreGroupOrderBound[] {
  const initialScore = calculateLoadScore(initial);
  const ids = new Set<string>();
  for (const group of groups) {
    if (!group.id || ids.has(group.id)) {
      throw new RangeError("group ids must be non-empty and unique");
    }
    ids.add(group.id);
  }

  if (
    initialScore.contextCapacity === null ||
    initialScore.contextCapacity === 0
  ) {
    return DISPLAYED_SCORE_THRESHOLDS.map((threshold) => ({
      threshold,
      status: "unknown",
      earliest: null,
      latest: null,
    }));
  }

  // All groups share the same capacity and multiplier, so this exact
  // numerator preserves the scorer's decimal ordering without division.
  let capacity = decimalFraction(initial.totalContext ?? initial.freeContext!);
  if (initial.freeContext !== undefined) {
    let residentTokens = decimalFraction(initial.residentTokens ?? 0);
    for (const item of initial.items) {
      const present =
        item.inContext !== false &&
        (item.loaded || item.resident || item.inContext) &&
        !(item.kind === "tool" && item.definitionInContext === false);
      if (item.resident && (present || item.residentTokens !== undefined)) {
        residentTokens = add(
          residentTokens,
          decimalFraction(item.residentTokens ?? item.tokens),
        );
      }
    }
    capacity = add(decimalFraction(initial.freeContext), residentTokens);
  }
  const multiplier = decimalFraction(initial.multiplier ?? 5);
  const contribution = (group: ScoreGroup): Fraction => {
    const { count, tokens } = groupTerms(group);
    return add(
      multiply({ num: count, den: 1n }, capacity),
      multiply({ num: 100n, den: 1n }, multiply(multiplier, tokens)),
    );
  };
  const byContribution = (a: ScoreGroup, b: ScoreGroup): number =>
    compare(contribution(a), contribution(b)) ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const ascending = [...groups].sort(byContribution);
  const descending = [...groups].sort((a, b) => byContribution(b, a));
  const reaches = (ordered: readonly ScoreGroup[], threshold: number) => {
    for (let count = 0; count <= ordered.length; count += 1) {
      const score = calculateLoadScore({
        ...initial,
        items: [
          ...initial.items,
          ...ordered
            .slice(0, count)
            .flatMap((group) =>
              group.items.map((item) => ({ ...item, resident: false })),
            ),
        ],
      });
      if (Number(score.display) >= threshold) return count;
    }
    return null;
  };

  return DISPLAYED_SCORE_THRESHOLDS.map((threshold) => {
    const base = Number(initialScore.display);
    if (base >= threshold) {
      return {
        threshold,
        status: "possible",
        earliest: { prefixLength: 0, order: [] },
        latest: { prefixLength: 0, order: [] },
      };
    }
    const minCount = reaches(descending, threshold);
    if (minCount === null) {
      return { threshold, status: "impossible", earliest: null, latest: null };
    }
    const maxCount = reaches(ascending, threshold)!;
    return {
      threshold,
      status: "possible",
      earliest: {
        prefixLength: minCount,
        order: descending.map(({ id }) => id),
      },
      latest: { prefixLength: maxCount, order: ascending.map(({ id }) => id) },
    };
  });
}
