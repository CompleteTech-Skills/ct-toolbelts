import type { LoadScoreInput } from "./load-score.ts";

export type ScoreRoundingHeadroom =
  | { status: "unknown" }
  | { status: "constant"; display: string }
  | {
      status: "finite";
      minimumTokens: number;
      maximumTokens: number;
      display: string;
    };

type Fraction = { num: bigint; den: bigint };

const ZERO_FRACTION: Fraction = { num: 0n, den: 1n };
const MAX_SAFE_TOKENS = BigInt(Number.MAX_SAFE_INTEGER);

/** Find whole token counts for one item that keep the current displayed score. */
export function calculateScoreRoundingHeadroom(
  input: LoadScoreInput,
  currentTextItemIndex: number,
): ScoreRoundingHeadroom {
  const items = input.items;
  const itemLength = items.length;
  if (
    !Number.isInteger(currentTextItemIndex) ||
    currentTextItemIndex < 0 ||
    currentTextItemIndex >= itemLength
  ) {
    throw new RangeError("current text item index is out of range");
  }

  const multiplier = nonNegativeFinite("multiplier", input.multiplier ?? 5);
  if (
    (input.residentTokens === undefined) !==
    (input.residentCount === undefined)
  ) {
    throw new RangeError(
      "residentTokens and residentCount must be given together",
    );
  }
  const unlistedTokensInput =
    input.residentTokens === undefined
      ? 0
      : nonNegativeFinite("residentTokens", input.residentTokens);
  const unlistedCount = safeResidentCount(input.residentCount ?? 0);
  if (unlistedCount === 0 && unlistedTokensInput > 0) {
    throw new RangeError(
      "residentTokens must be zero when residentCount is zero",
    );
  }

  const unlistedTokens = decimalFraction(unlistedTokensInput);
  let itemCount = BigInt(unlistedCount);
  let fixedTokens = unlistedTokens;
  let residentTokens = unlistedTokens;
  let selectedPresent = false;
  let selectedInitialTokens = ZERO_FRACTION;

  // Read each item once to separate fixed contributions from the selected item.
  for (let index = 0; index < itemLength; index += 1) {
    const item = items[index];
    const tokens = nonNegativeFinite("item tokens", item.tokens);
    const inContext = item.inContext;
    const residentTokensInput = item.residentTokens;
    const resident = Boolean(item.resident);
    const present =
      inContext !== false &&
      Boolean(item.loaded || resident || inContext) &&
      !(item.kind === "tool" && item.definitionInContext === false);

    if (present) {
      itemCount += 1n;
      const itemFraction = decimalFraction(tokens);
      if (index === currentTextItemIndex) {
        selectedPresent = true;
        selectedInitialTokens = itemFraction;
      } else {
        fixedTokens = addFraction(fixedTokens, itemFraction);
      }
    }
    if (resident && (present || residentTokensInput !== undefined)) {
      residentTokens = addFraction(
        residentTokens,
        decimalFraction(
          nonNegativeFinite("resident tokens", residentTokensInput ?? tokens),
        ),
      );
    }
  }

  if (itemCount > MAX_SAFE_TOKENS) {
    throw new RangeError("item count must be a safe integer");
  }

  let capacity: Fraction | null = null;
  if (input.freeContext !== undefined) {
    const free = nonNegativeFinite("freeContext", input.freeContext);
    capacity = addFraction(decimalFraction(free), residentTokens);
    ensureFiniteFraction("contextCapacity", capacity);
  } else if (input.totalContext !== undefined) {
    capacity = decimalFraction(
      nonNegativeFinite("totalContext", input.totalContext),
    );
  }

  const currentTokens = selectedPresent
    ? addFraction(fixedTokens, selectedInitialTokens)
    : fixedTokens;
  ensureFiniteFraction("tokensUsed", currentTokens);

  if (capacity === null || capacity.num === 0n) {
    return { status: "unknown" };
  }

  const factor = decimalFraction(multiplier);
  const targetTenths = tenthsForTokens(
    itemCount,
    currentTokens,
    capacity,
    factor,
  );
  const display = formatTenths(targetTenths);

  if (!selectedPresent || factor.num === 0n) {
    return { status: "constant", display };
  }

  // For whole token count T >= 0:
  //   tenths(T) = floor((base + slope * T) / denom)
  // where:
  //   denom = 2 * fD * bD * cN
  //   base  = (10 * count + 1) * fD * bD * cN + 1000 * fN * cD * bN
  //   slope = 1000 * fN * cD * bD
  const commonScale = factor.den * fixedTokens.den * capacity.num;
  const denom = 2n * commonScale;
  const slopeBase = 1000n * factor.num * capacity.den;
  const base =
    (10n * itemCount + 1n) * commonScale + slopeBase * fixedTokens.num;
  const slope = slopeBase * fixedTokens.den;

  const lowerNumerator = targetTenths * denom - base;
  const minimumTokens =
    lowerNumerator <= 0n ? 0n : (lowerNumerator + slope - 1n) / slope;

  const upperNumerator = (targetTenths + 1n) * denom - base;
  const afterMatching =
    upperNumerator <= 0n ? 0n : (upperNumerator + slope - 1n) / slope;

  if (minimumTokens === 0n && afterMatching > MAX_SAFE_TOKENS) {
    return { status: "constant", display };
  }
  if (minimumTokens > MAX_SAFE_TOKENS || minimumTokens >= afterMatching) {
    throw new RangeError("current display has no whole-token interval");
  }
  if (afterMatching > MAX_SAFE_TOKENS) {
    throw new RangeError("upper whole-token interval exceeds safe integers");
  }

  return {
    status: "finite",
    minimumTokens: Number(minimumTokens),
    maximumTokens: Number(afterMatching - 1n),
    display,
  };
}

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

// Interpret each finite input using its decimal representation, including exponents.
function decimalFraction(value: number): Fraction {
  if (value === 0) return ZERO_FRACTION;
  const [mantissa, exponentText] = value.toString().toLowerCase().split("e");
  const [whole, decimal = ""] = mantissa.split(".");
  const exponent = Number(exponentText ?? 0) - decimal.length;
  const digits = BigInt(whole + decimal);
  return exponent >= 0
    ? { num: digits * 10n ** BigInt(exponent), den: 1n }
    : { num: digits, den: 10n ** BigInt(-exponent) };
}

function addFraction(a: Fraction, b: Fraction): Fraction {
  if (a.num === 0n) return b;
  if (b.num === 0n) return a;
  // Decimal denominators are powers of ten, so the larger is a common denominator.
  const den = a.den > b.den ? a.den : b.den;
  return { num: a.num * (den / a.den) + b.num * (den / b.den), den };
}

function ensureFiniteFraction(name: string, fraction: Fraction): void {
  if (fraction.num === 0n) return;
  let exp = fraction.num.toString(2).length - fraction.den.toString(2).length;
  const scaledLess =
    exp >= 0
      ? fraction.num < fraction.den << BigInt(exp)
      : fraction.num << BigInt(-exp) < fraction.den;
  if (scaledLess) exp -= 1;

  if (exp > 1023) {
    throw new RangeError(`${name} exceeds the representable number range`);
  }
  if (exp < -1075) return;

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
  if (exp === 1023 && mantissa === 1n << 53n) {
    throw new RangeError(`${name} exceeds the representable number range`);
  }
}

function tenthsForTokens(
  count: bigint,
  tokens: Fraction,
  capacity: Fraction,
  factor: Fraction,
): bigint {
  const scale = factor.den * tokens.den * capacity.num;
  const rawNum = count * scale + 100n * factor.num * tokens.num * capacity.den;
  const rawDen = 2n * scale;
  return (20n * rawNum + rawDen) / (2n * rawDen);
}

function formatTenths(tenths: bigint): string {
  const fractional = tenths % 10n;
  return `${tenths / 10n}${fractional ? `.${fractional}` : ""}`;
}
