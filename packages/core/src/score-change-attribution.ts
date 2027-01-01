import {
  calculateLoadScore,
  exactLoadScoreRaw,
  type ExactLoadScoreRaw,
  type LoadScore,
  type LoadScoreInput,
  type LoadScoreLevel,
} from "./load-score.ts";

export type ScoreChangeComponentName =
  "item-count" | "occupied-tokens" | "available-capacity" | "multiplier";

export type ScoreChangeComponent = {
  name: ScoreChangeComponentName;
  /** Raw score contribution; null when either endpoint has no calculable score. */
  delta: number | null;
  fromScore: number | null;
  toScore: number | null;
};

export type ScoreChangeAttribution = {
  before: LoadScore;
  after: LoadScore;
  /** Components are applied in this order: count, tokens, capacity, multiplier. */
  components: ScoreChangeComponent[];
  /** Threshold levels crossed in order from the before display to the after display. */
  crossedLevels: LoadScoreLevel[];
};

type Dimensions = {
  itemCount: number;
  tokensUsed: number;
  capacity: number;
  multiplier: number;
};

function dimensions(input: LoadScoreInput, score: LoadScore): Dimensions {
  if (score.contextCapacity === null) {
    throw new RangeError("capacity is unavailable");
  }
  return {
    itemCount: score.itemCount,
    tokensUsed: score.tokensUsed,
    capacity: score.contextCapacity,
    multiplier: input.multiplier ?? 5,
  };
}

function dimensionsInput(value: Dimensions): {
  input: LoadScoreInput;
  countAdjustment: -1 | 0;
} {
  const countAdjustment =
    value.itemCount === 0 && value.tokensUsed > 0 ? -1 : 0;
  const residentCount = countAdjustment === -1 ? 1 : value.itemCount;
  return {
    input: {
      items: [],
      residentCount,
      residentTokens: value.tokensUsed,
      totalContext: value.capacity,
      multiplier: value.multiplier,
    },
    countAdjustment,
  };
}

function rationalToNumber(numerator: bigint, denominator: bigint): number {
  if (numerator === 0n) return 0;
  const negative = numerator < 0n;
  const absNum = negative ? -numerator : numerator;

  let exp = absNum.toString(2).length - denominator.toString(2).length;
  const scaledLess =
    exp >= 0
      ? absNum < denominator << BigInt(exp)
      : absNum << BigInt(-exp) < denominator;
  if (scaledLess) exp -= 1;

  if (exp > 1023) return negative ? -Infinity : Infinity;
  if (exp < -1075) return 0;

  const shift = exp >= -1022 ? exp - 52 : -1074;
  const dividend = shift >= 0 ? absNum : absNum << BigInt(-shift);
  const divisor = shift >= 0 ? denominator << BigInt(shift) : denominator;

  let mantissa = dividend / divisor;
  const twiceRemainder = (dividend % divisor) << 1n;
  if (
    twiceRemainder > divisor ||
    (twiceRemainder === divisor && (mantissa & 1n) === 1n)
  ) {
    mantissa += 1n;
  }

  if (exp >= -1022 && mantissa === 1n << 53n) {
    mantissa >>= 1n;
    exp += 1;
    if (exp > 1023) return negative ? -Infinity : Infinity;
    const value = Number(mantissa) * 2 ** (exp - 52);
    return negative ? -value : value;
  }

  if (mantissa === 0n) return 0;
  const value = Number(mantissa) * 2 ** shift;
  return negative ? -value : value;
}

function exactScoreDelta(
  from: ExactLoadScoreRaw,
  to: ExactLoadScoreRaw,
): number {
  if (from.denominator === to.denominator) {
    return rationalToNumber(to.numerator - from.numerator, from.denominator);
  }
  return rationalToNumber(
    to.numerator * from.denominator - from.numerator * to.denominator,
    to.denominator * from.denominator,
  );
}

function crossedLevels(before: LoadScore, after: LoadScore): LoadScoreLevel[] {
  if (before.level === null || after.level === null) return [];
  const levels: readonly LoadScoreLevel[] = [
    "good",
    "warning",
    "slow-down",
    "strong-warning",
  ];
  const start = levels.indexOf(before.level);
  const end = levels.indexOf(after.level);
  if (start === end) return [];
  return start < end
    ? levels.slice(start + 1, end + 1)
    : levels.slice(end, start).reverse();
}

/** Explain a score change using endpoint dimensions in a fixed documented order. */
export function explainLoadScoreChange(
  beforeInput: LoadScoreInput,
  afterInput: LoadScoreInput,
): ScoreChangeAttribution {
  const before = calculateLoadScore(beforeInput);
  const after = calculateLoadScore(afterInput);
  const beforeRawScore = before.rawScore;
  const afterRawScore = after.rawScore;
  const unavailable = beforeRawScore === null || afterRawScore === null;
  if (unavailable) {
    return {
      before,
      after,
      components: [
        "item-count",
        "occupied-tokens",
        "available-capacity",
        "multiplier",
      ].map((name) => ({
        name: name as ScoreChangeComponentName,
        delta: null,
        fromScore: null,
        toScore: null,
      })),
      crossedLevels: [],
    };
  }

  const start = dimensions(beforeInput, before);
  const finish = dimensions(afterInput, after);
  const stages: Dimensions[] = [
    { ...start, itemCount: finish.itemCount },
    { ...start, itemCount: finish.itemCount, tokensUsed: finish.tokensUsed },
    {
      ...start,
      itemCount: finish.itemCount,
      tokensUsed: finish.tokensUsed,
      capacity: finish.capacity,
    },
    finish,
  ];
  const names: readonly ScoreChangeComponentName[] = [
    "item-count",
    "occupied-tokens",
    "available-capacity",
    "multiplier",
  ];
  const beforeExact = exactLoadScoreRaw(beforeInput);
  const afterExact = exactLoadScoreRaw(afterInput);
  if (beforeExact === null || afterExact === null) {
    throw new Error("endpoint exact score unexpectedly became unavailable");
  }

  let priorScore: number = beforeRawScore;
  let priorExact: ExactLoadScoreRaw = beforeExact;
  const components = stages.map((stage, index) => {
    let nextScore: number | null;
    let nextExact: ExactLoadScoreRaw | null;
    if (index === stages.length - 1) {
      nextScore = afterRawScore;
      nextExact = afterExact;
    } else {
      const { input, countAdjustment } = dimensionsInput(stage);
      nextScore = calculateLoadScore(input, countAdjustment).rawScore;
      nextExact = exactLoadScoreRaw(input, countAdjustment);
    }
    if (nextScore === null || nextExact === null) {
      throw new Error("intermediate score unexpectedly became unavailable");
    }
    const component = {
      name: names[index],
      delta: exactScoreDelta(priorExact, nextExact),
      fromScore: priorScore,
      toScore: nextScore,
    };
    priorScore = nextScore;
    priorExact = nextExact;
    return component;
  });

  return {
    before,
    after,
    components,
    crossedLevels: crossedLevels(before, after),
  };
}
