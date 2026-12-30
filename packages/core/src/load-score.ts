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

type Fraction = { num: bigint; den: bigint };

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

function fractionToFiniteNumber(name: string, fraction: Fraction): number {
  const { num, den } = fraction;
  if (num === 0n) return 0;

  // Estimate base-2 exponent so that 2^exp <= num / den < 2^(exp + 1).
  let exp = num.toString(2).length - den.toString(2).length;
  if (exp >= 0 ? num < den << BigInt(exp) : num << BigInt(-exp) < den) {
    exp -= 1;
  } else if (
    exp + 1 >= 0
      ? num >= den << BigInt(exp + 1)
      : num << BigInt(-(exp + 1)) >= den
  ) {
    exp += 1;
  }
  if (exp > 1023) {
    throw new RangeError(`${name} must be a finite number`);
  }

  // Round to nearest-even at the IEEE 754 double precision boundary (including subnormals).
  const shift = Math.max(exp - 52, -1074);
  const scaledNum = shift < 0 ? num << BigInt(-shift) : num;
  const scaledDen = shift >= 0 ? den << BigInt(shift) : den;
  let q = scaledNum / scaledDen;
  const twiceRem = (scaledNum % scaledDen) << 1n;
  if (twiceRem > scaledDen || (twiceRem === scaledDen && (q & 1n) === 1n)) {
    q += 1n;
  }
  if (q >= 1n << 53n && exp === 1023) {
    throw new RangeError(`${name} must be a finite number`);
  }
  const result = Number(q) * 2 ** shift;
  if (!Number.isFinite(result)) {
    throw new RangeError(`${name} must be a finite number`);
  }
  return result;
}

function displayScore(
  count: number,
  tokens: Fraction,
  capacity: Fraction,
  multiplier: number,
): { display: string; tenths: bigint; rawScoreFraction: Fraction } {
  const factor = decimalFraction(multiplier);
  // score = (count + multiplier * tokens / capacity * 100) / 2
  const den = 2n * factor.den * tokens.den * capacity.num;
  const num =
    BigInt(count) * factor.den * tokens.den * capacity.num +
    100n * factor.num * tokens.num * capacity.den;
  const tenths = (20n * num + den) / (2n * den);
  const fractional = tenths % 10n;
  return {
    display: `${tenths / 10n}${fractional ? `.${fractional}` : ""}`,
    tenths,
    rawScoreFraction: { num, den },
  };
}

export function calculateLoadScore(
  input: LoadScoreInput,
  itemCountAdjustment: -1 | 0 = 0,
): LoadScore {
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
  const unlistedResidentCount =
    input.residentCount === undefined
      ? 0
      : nonNegativeFinite("residentCount", input.residentCount);
  if (!Number.isInteger(unlistedResidentCount)) {
    throw new RangeError("residentCount must be an integer");
  }
  if (unlistedResidentCount === 0 && unlistedResidentTokens > 0) {
    throw new RangeError(
      "residentTokens must be zero when residentCount is zero",
    );
  }
  let itemCount = 0;
  let exactTokens: Fraction = decimalFraction(unlistedResidentTokens);
  let residentTokens: Fraction = decimalFraction(unlistedResidentTokens);

  itemCount += unlistedResidentCount;

  for (const item of input.items) {
    const tokens = nonNegativeFinite("item tokens", item.tokens);
    if (item.inContext !== undefined || item.residentTokens !== undefined) {
      const present =
        item.inContext !== false &&
        (item.loaded || item.resident || item.inContext) &&
        !(item.kind === "tool" && item.definitionInContext === false);
      if (present) {
        itemCount += 1;
        exactTokens = add(exactTokens, decimalFraction(tokens));
      }
      if (item.resident && (present || item.residentTokens !== undefined)) {
        const measured = nonNegativeFinite(
          "resident tokens",
          item.residentTokens ?? tokens,
        );
        residentTokens = add(residentTokens, decimalFraction(measured));
      }
      continue;
    }
    if (
      (!item.loaded && !item.resident) ||
      (item.kind === "tool" && item.definitionInContext === false)
    )
      continue;
    itemCount += 1;
    exactTokens = add(exactTokens, decimalFraction(tokens));
    if (item.resident) {
      residentTokens = add(residentTokens, decimalFraction(tokens));
    }
  }

  let contextCapacity: number | null = null;
  let capacityFraction: Fraction | null = null;
  if (input.freeContext !== undefined) {
    const free = nonNegativeFinite("freeContext", input.freeContext);
    capacityFraction = add(decimalFraction(free), residentTokens);
    contextCapacity = fractionToFiniteNumber(
      "contextCapacity",
      capacityFraction,
    );
  } else if (input.totalContext !== undefined) {
    contextCapacity = nonNegativeFinite("totalContext", input.totalContext);
    capacityFraction = decimalFraction(contextCapacity);
  }
  const scoredItemCount = itemCount + itemCountAdjustment;
  if (scoredItemCount < 0) {
    throw new RangeError(
      "item count adjustment cannot make the count negative",
    );
  }
  const tokensUsed = fractionToFiniteNumber("tokensUsed", exactTokens);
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

  const percentUsed = fractionToFiniteNumber("percentUsed", {
    num: 100n * exactTokens.num * capacityFraction.den,
    den: exactTokens.den * capacityFraction.num,
  });
  const { display, tenths, rawScoreFraction } = displayScore(
    scoredItemCount,
    exactTokens,
    capacityFraction,
    multiplier,
  );
  const rawScore = fractionToFiniteNumber("rawScore", rawScoreFraction);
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
