export type LoadItem = {
  kind: "skill" | "tool";
  tokens: number;
  loaded: boolean;
  /** Set false for a code-mode tool whose definition is not yet in context. */
  definitionInContext?: boolean;
  /** Context observed after measurement can remain even when unloaded. */
  inContext?: boolean;
  /** This item was present when freeContext was measured. */
  resident?: boolean;
  /** Tokens present at measurement; omitted means the current total was measured. */
  residentTokens?: number;
};

export type LoadScoreInput = {
  /**
   * List every Tool Belts item in context, including resident ones, or put
   * the unlisted resident items in residentTokens and residentCount. Never
   * count an item in both places.
   */
  items: readonly LoadItem[];
  /** Total context capacity, used when scoring at the start of a session. */
  totalContext?: number;
  /**
   * Free space before this load takes precedence over totalContext.
   * The score uses this space plus the tokens of resident items.
   */
  freeContext?: number;
  /** Token total for resident Tool Belts items omitted from items. */
  residentTokens?: number;
  /** Number of resident Tool Belts items omitted from items. */
  residentCount?: number;
  multiplier?: number;
};

export type LoadScoreLevel =
  "good" | "warning" | "slow-down" | "strong-warning";

export type LoadScore = {
  itemCount: number;
  tokensUsed: number;
  contextCapacity: number | null;
  percentUsed: number | null;
  rawScore: number | null;
  display: string;
  level: LoadScoreLevel | null;
};

function nonNegativeFinite(name: string, value: number): number {
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError(`${name} must be a finite non-negative number`);
  }
  return value;
}

function safeResidentCount(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError("residentCount must be a non-negative safe integer");
  }
  return value;
}

function validateCombinedCount(
  residentCount: number,
  listedCount: bigint,
  adjustment: -1 | 0 = 0,
): bigint {
  const count = BigInt(residentCount) + listedCount + BigInt(adjustment);
  if (count < 0n) {
    throw new RangeError(
      "item count adjustment cannot make the count negative",
    );
  }
  if (count > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new RangeError("item count must be a safe integer");
  }
  return count;
}

function itemIsPresent(item: LoadItem): boolean {
  return (
    item.inContext !== false &&
    Boolean(item.loaded || item.resident || item.inContext) &&
    !(item.kind === "tool" && item.definitionInContext === false)
  );
}

type Fraction = { num: bigint; den: bigint };

export type ExactLoadScoreRaw = Readonly<{
  numerator: bigint;
  denominator: bigint;
}>;

// Interpret each finite input using its decimal representation, including exponents.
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
  // Decimal denominators are powers of ten, so the larger is a common denominator.
  const den = a.den > b.den ? a.den : b.den;
  return { num: a.num * (den / a.den) + b.num * (den / b.den), den };
}

function measuredResidentTokens(input: LoadScoreInput): Fraction {
  if (
    (input.residentTokens === undefined) !==
    (input.residentCount === undefined)
  ) {
    throw new RangeError(
      "residentTokens and residentCount must be given together",
    );
  }
  const unlisted =
    input.residentTokens === undefined
      ? 0
      : nonNegativeFinite("residentTokens", input.residentTokens);
  const unlistedCount = safeResidentCount(input.residentCount ?? 0);
  if (unlistedCount === 0 && unlisted > 0) {
    throw new RangeError(
      "residentTokens must be zero when residentCount is zero",
    );
  }

  let total = decimalFraction(unlisted);
  for (const item of input.items) {
    const tokens = nonNegativeFinite("item tokens", item.tokens);
    const present = itemIsPresent(item);
    if (item.resident && (present || item.residentTokens !== undefined)) {
      total = add(
        total,
        decimalFraction(
          nonNegativeFinite("resident tokens", item.residentTokens ?? tokens),
        ),
      );
    }
  }
  return total;
}

/** Returns the resident tokens included in the score's available capacity. */
export function calculateResidentTokenTotal(
  input: LoadScoreInput,
  itemCountAdjustment: -1 | 0 = 0,
): number {
  const unlistedCount = safeResidentCount(input.residentCount ?? 0);
  const listedCount = input.items.reduce(
    (count, item) => count + (itemIsPresent(item) ? 1n : 0n),
    0n,
  );
  validateCombinedCount(unlistedCount, listedCount, itemCountAdjustment);
  return finiteFractionToNumber(
    "residentTokens",
    measuredResidentTokens(input),
  );
}

/** Returns whether two load-score inputs have the same exact decimal resident token total. */
export function hasSameResidentTokenTotal(
  left: LoadScoreInput,
  right: LoadScoreInput,
): boolean {
  validateCombinedCount(
    safeResidentCount(left.residentCount ?? 0),
    left.items.reduce(
      (count, item) => count + (itemIsPresent(item) ? 1n : 0n),
      0n,
    ),
  );
  validateCombinedCount(
    safeResidentCount(right.residentCount ?? 0),
    right.items.reduce(
      (count, item) => count + (itemIsPresent(item) ? 1n : 0n),
      0n,
    ),
  );
  const leftTotal = measuredResidentTokens(left);
  const rightTotal = measuredResidentTokens(right);
  return leftTotal.num * rightTotal.den === rightTotal.num * leftTotal.den;
}

const MIN_NORMAL_NUMBER = 2 ** -1022;

function fractionToNumber(fraction: Fraction): number {
  if (fraction.num === 0n) return 0;

  let exp = fraction.num.toString(2).length - fraction.den.toString(2).length;
  const scaledLess =
    exp >= 0
      ? fraction.num < fraction.den << BigInt(exp)
      : fraction.num << BigInt(-exp) < fraction.den;
  if (scaledLess) exp -= 1;

  if (exp > 1023) return Infinity;
  if (exp < -1075) return 0;

  const shift = exp >= -1022 ? exp - 52 : -1074;
  const dividend = shift >= 0 ? fraction.num : fraction.num << BigInt(-shift);
  const divisor = shift >= 0 ? fraction.den << BigInt(shift) : fraction.den;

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
    if (exp > 1023) return Infinity;
    return Number(mantissa) * 2 ** (exp - 52);
  }

  if (mantissa === 0n) return 0;
  return Number(mantissa) * 2 ** shift;
}

function finiteFractionToNumber(name: string, fraction: Fraction): number {
  const value = fractionToNumber(fraction);
  if (!Number.isFinite(value)) {
    throw new RangeError(`${name} exceeds the representable number range`);
  }
  return value;
}

/** Adds finite decimal inputs without an intermediate binary floating-point sum. */
export function addDecimalNumbers(a: number, b: number): number {
  return fractionToNumber(add(decimalFraction(a), decimalFraction(b)));
}

function exactScoreFractions(
  count: number,
  tokens: Fraction,
  capacity: Fraction,
  multiplier: number,
): { percent: Fraction; rawScore: Fraction } {
  const factor = decimalFraction(multiplier);
  const percent: Fraction = {
    num: 100n * tokens.num * capacity.den,
    den: tokens.den * capacity.num,
  };
  // score = (count + multiplier * tokens / capacity * 100) / 2
  const scale = factor.den * tokens.den * capacity.num;
  const rawScore: Fraction = {
    num: BigInt(count) * scale + 100n * factor.num * tokens.num * capacity.den,
    den: 2n * scale,
  };
  return { percent, rawScore };
}

function displayFromRawScore(rawScore: Fraction): {
  display: string;
  tenths: bigint;
} {
  const tenths = (20n * rawScore.num + rawScore.den) / (2n * rawScore.den);
  const fractional = tenths % 10n;
  return {
    display: `${tenths / 10n}${fractional ? `.${fractional}` : ""}`,
    tenths,
  };
}

/** Return the raw score's exact decimal-input fraction before Number conversion. */
export function exactLoadScoreRaw(
  input: LoadScoreInput,
  itemCountAdjustment: -1 | 0 = 0,
): ExactLoadScoreRaw | null {
  const multiplier = nonNegativeFinite("multiplier", input.multiplier ?? 5);
  if (
    (input.residentTokens === undefined) !==
    (input.residentCount === undefined)
  ) {
    throw new RangeError(
      "residentTokens and residentCount must be given together",
    );
  }
  const unlistedTokens =
    input.residentTokens === undefined
      ? 0
      : nonNegativeFinite("residentTokens", input.residentTokens);
  const unlistedCount = safeResidentCount(input.residentCount ?? 0);
  if (unlistedCount === 0 && unlistedTokens > 0) {
    throw new RangeError(
      "residentTokens must be zero when residentCount is zero",
    );
  }

  let itemCount = BigInt(unlistedCount);
  let tokens = decimalFraction(unlistedTokens);
  let residentTokens = tokens;
  for (const item of input.items) {
    const itemTokens = nonNegativeFinite("item tokens", item.tokens);
    if (item.inContext !== undefined || item.residentTokens !== undefined) {
      const present = itemIsPresent(item);
      if (present) {
        itemCount += 1n;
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
    if (
      (!item.loaded && !item.resident) ||
      (item.kind === "tool" && item.definitionInContext === false)
    )
      continue;
    itemCount += 1n;
    tokens = add(tokens, decimalFraction(itemTokens));
    if (item.resident)
      residentTokens = add(residentTokens, decimalFraction(itemTokens));
  }

  const scoredItemCount = validateCombinedCount(
    unlistedCount,
    itemCount - BigInt(unlistedCount),
    itemCountAdjustment,
  );

  let capacity: Fraction | null = null;
  if (input.freeContext !== undefined) {
    capacity = add(
      decimalFraction(nonNegativeFinite("freeContext", input.freeContext)),
      residentTokens,
    );
  } else if (input.totalContext !== undefined) {
    capacity = decimalFraction(
      nonNegativeFinite("totalContext", input.totalContext),
    );
  }
  if (capacity === null || capacity.num === 0n) return null;
  const factor = decimalFraction(multiplier);
  const numerator =
    scoredItemCount * factor.den * tokens.den * capacity.num +
    100n * factor.num * tokens.num * capacity.den;
  const denominator = 2n * factor.den * tokens.den * capacity.num;
  return { numerator, denominator };
}

type LoadScoreTotals = {
  multiplier: number;
  unlistedResidentCount: number;
  listedCount: bigint;
  exactTokens: Fraction;
  residentTokens: Fraction;
  freeContext: number | undefined;
  totalContext: number | undefined;
};

function collectLoadScoreTotals(input: LoadScoreInput): LoadScoreTotals {
  const multiplier = nonNegativeFinite("multiplier", input.multiplier ?? 5);
  if (
    (input.residentTokens === undefined) !==
    (input.residentCount === undefined)
  ) {
    throw new RangeError(
      "residentTokens and residentCount must be given together",
    );
  }
  const unlistedResidentTokens =
    input.residentTokens === undefined
      ? 0
      : nonNegativeFinite("residentTokens", input.residentTokens);
  const unlistedResidentCount = safeResidentCount(input.residentCount ?? 0);
  if (unlistedResidentCount === 0 && unlistedResidentTokens > 0) {
    throw new RangeError(
      "residentTokens must be zero when residentCount is zero",
    );
  }
  let listedCount = 0n;
  let exactTokens: Fraction = decimalFraction(unlistedResidentTokens);
  const residentTokens = measuredResidentTokens(input);

  for (const item of input.items) {
    const tokens = nonNegativeFinite("item tokens", item.tokens);
    if (item.inContext !== undefined || item.residentTokens !== undefined) {
      const present = itemIsPresent(item);
      if (present) {
        listedCount += 1n;
        exactTokens = add(exactTokens, decimalFraction(tokens));
      }
      continue;
    }
    if (
      (!item.loaded && !item.resident) ||
      (item.kind === "tool" && item.definitionInContext === false)
    )
      continue;
    listedCount += 1n;
    exactTokens = add(exactTokens, decimalFraction(tokens));
  }

  return {
    multiplier,
    unlistedResidentCount,
    listedCount,
    exactTokens,
    residentTokens,
    freeContext: input.freeContext,
    totalContext: input.totalContext,
  };
}

function finalizeLoadScore(
  totals: LoadScoreTotals,
  itemCountAdjustment: -1 | 0 = 0,
): LoadScore {
  let contextCapacity: number | null = null;
  let capacityFraction: Fraction | null = null;
  if (totals.freeContext !== undefined) {
    const free = nonNegativeFinite("freeContext", totals.freeContext);
    capacityFraction = add(decimalFraction(free), totals.residentTokens);
    contextCapacity = finiteFractionToNumber(
      "contextCapacity",
      capacityFraction,
    );
  } else if (totals.totalContext !== undefined) {
    contextCapacity = nonNegativeFinite("totalContext", totals.totalContext);
    capacityFraction = decimalFraction(contextCapacity);
  }
  const exactItemCount = validateCombinedCount(
    totals.unlistedResidentCount,
    totals.listedCount,
    itemCountAdjustment,
  );
  const scoredItemCount = Number(exactItemCount);
  const tokensUsed = finiteFractionToNumber("tokensUsed", totals.exactTokens);
  if (contextCapacity === null || contextCapacity === 0 || !capacityFraction) {
    return {
      itemCount: scoredItemCount,
      tokensUsed,
      contextCapacity,
      percentUsed: null,
      rawScore: null,
      display: "unknown",
      level: null,
    };
  }

  const { percent: percentFraction, rawScore: rawScoreFraction } =
    exactScoreFractions(
      scoredItemCount,
      totals.exactTokens,
      capacityFraction,
      totals.multiplier,
    );
  const quotient = tokensUsed / contextCapacity;
  const rawPercentUsed = quotient * 100;
  const percentUsed =
    totals.exactTokens.num === 0n
      ? 0
      : Number.isFinite(rawPercentUsed) && quotient >= MIN_NORMAL_NUMBER
        ? rawPercentUsed
        : fractionToNumber(percentFraction);
  const product = totals.multiplier * percentUsed;
  const rawFloat = (scoredItemCount + product) / 2;
  const rawScore =
    totals.multiplier === 0 || totals.exactTokens.num === 0n
      ? scoredItemCount / 2
      : Number.isFinite(rawFloat) &&
          Number.isFinite(product) &&
          quotient >= MIN_NORMAL_NUMBER &&
          product >= MIN_NORMAL_NUMBER
        ? rawFloat
        : fractionToNumber(rawScoreFraction);
  const { display, tenths } = displayFromRawScore(rawScoreFraction);
  const level: LoadScoreLevel =
    tenths >= 750n
      ? "strong-warning"
      : tenths >= 500n
        ? "slow-down"
        : tenths >= 250n
          ? "warning"
          : "good";

  return {
    itemCount: scoredItemCount,
    tokensUsed,
    contextCapacity,
    percentUsed,
    rawScore,
    display,
    level,
  };
}

export type RepeatedLoadScore = {
  baseline: LoadScore;
  contributes: boolean;
  itemGrowth: number;
  scoreAt: (repetitions: number) => LoadScore;
};

/**
 * Prepare a pure scorer that adds repeated non-resident batch items to an initial
 * load without expanding item arrays.
 */
export function prepareRepeatedLoadScore(
  initial: LoadScoreInput,
  batch: readonly LoadItem[],
): RepeatedLoadScore {
  const baseTotals = collectLoadScoreTotals(initial);
  const baseline = finalizeLoadScore(baseTotals);

  let batchCount = 0n;
  let batchTokens: Fraction = { num: 0n, den: 1n };
  for (const item of batch) {
    const tokens = nonNegativeFinite("item tokens", item.tokens);
    const present =
      item.inContext !== false &&
      Boolean(item.loaded || item.inContext) &&
      !(item.kind === "tool" && item.definitionInContext === false);
    if (present) {
      batchCount += 1n;
      batchTokens = add(batchTokens, decimalFraction(tokens));
    }
  }

  const contributes = batchCount > 0n || batchTokens.num > 0n;
  const scoreAt = (repetitions: number): LoadScore => {
    if (!Number.isSafeInteger(repetitions) || repetitions < 0) {
      throw new RangeError("repetitions must be a non-negative safe integer");
    }
    if (repetitions === 0 || !contributes) {
      return finalizeLoadScore(baseTotals);
    }
    const repeat = BigInt(repetitions);
    return finalizeLoadScore({
      ...baseTotals,
      listedCount: baseTotals.listedCount + batchCount * repeat,
      exactTokens: add(baseTotals.exactTokens, {
        num: batchTokens.num * repeat,
        den: batchTokens.den,
      }),
    });
  };

  return {
    baseline,
    contributes,
    itemGrowth: Number(batchCount),
    scoreAt,
  };
}

export function calculateLoadScore(
  input: LoadScoreInput,
  itemCountAdjustment: -1 | 0 = 0,
): LoadScore {
  return finalizeLoadScore(collectLoadScoreTotals(input), itemCountAdjustment);
}
