import {
  toLoadScoreInput,
  type ContextItem,
  type ContextState,
} from "./available-context.ts";
import {
  calculateLoadScore,
  calculateResidentTokenTotal,
} from "./load-score.ts";

export type ContextMeasurementContributionCategory =
  "measurement-only" | "continuing" | "later-arrival";

export type ContextMeasurementContributionRow = {
  readonly id: string;
  readonly kind: ContextItem["kind"];
  readonly category: ContextMeasurementContributionCategory;
  readonly measuredTokens: number | null;
  readonly currentTokens: number | null;
  readonly deltaTokens: number | null;
};

export type ContextMeasurementContributionTable = {
  readonly status: "measured" | "no-measurement";
  readonly freeSpaceTokens: number | null;
  readonly measuredResidentTokens: number | null;
  readonly currentResidentTokens: number;
  readonly measuredCapacityTokens: number | null;
  readonly scoreCapacityTokens: number | null;
  readonly reconciled: boolean | null;
  readonly rows: readonly ContextMeasurementContributionRow[];
  readonly measurementOnly: readonly ContextMeasurementContributionRow[];
  readonly continuing: readonly ContextMeasurementContributionRow[];
  readonly laterArrivals: readonly ContextMeasurementContributionRow[];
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

function addFraction(a: Fraction, b: Fraction): Fraction {
  const den = a.den > b.den ? a.den : b.den;
  return { num: a.num * (den / a.den) + b.num * (den / b.den), den };
}

function subtractFraction(a: Fraction, b: Fraction): Fraction {
  const den = a.den > b.den ? a.den : b.den;
  return { num: a.num * (den / a.den) - b.num * (den / b.den), den };
}

function fractionToNumber(fraction: Fraction): number {
  const negative = fraction.num < 0n;
  const absNum = negative ? -fraction.num : fraction.num;
  const whole = absNum / fraction.den;
  const remainder = absNum % fraction.den;
  if (remainder === 0n) return negative ? -Number(whole) : Number(whole);
  const scale = fraction.den.toString().length - 1;
  const text = `${whole}.${remainder.toString().padStart(scale, "0")}`;
  return negative ? -Number(text) : Number(text);
}

function isResident(item: ContextItem): boolean {
  return item.kind !== "tool" || item.definitionInContext !== false;
}

function validateNonNegativeFinite(label: string, value: number): void {
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError(`${label} must be a finite non-negative number`);
  }
}

function validateUniqueItems(
  label: string,
  items: readonly Pick<ContextItem, "id" | "tokens">[],
): void {
  const seen = new Set<string>();
  for (const item of items) {
    if (seen.has(item.id)) {
      throw new Error(`duplicate ${label} item id: ${item.id}`);
    }
    seen.add(item.id);
    validateNonNegativeFinite(`${label} item tokens`, item.tokens);
  }
}

/**
 * Derive a read-only contribution table from ContextState.measurement and
 * current resident items, reconciling measured occupancy plus free space
 * against the capacity used by toLoadScoreInput.
 */
export function buildContextMeasurementContributions(
  state: ContextState,
): ContextMeasurementContributionTable {
  validateUniqueItems("current", state.items);
  const currentResidents = state.items.filter(isResident);

  let currentTotal: Fraction = decimalFraction(0);
  for (const item of currentResidents) {
    currentTotal = addFraction(currentTotal, decimalFraction(item.tokens));
  }
  const currentResidentTokens = fractionToNumber(currentTotal);

  const scoreInput = toLoadScoreInput(state);
  const score = calculateLoadScore(scoreInput);

  if (state.measurement === undefined) {
    return Object.freeze({
      status: "no-measurement",
      freeSpaceTokens: null,
      measuredResidentTokens: null,
      currentResidentTokens,
      measuredCapacityTokens: null,
      scoreCapacityTokens: score.contextCapacity,
      reconciled: null,
      rows: Object.freeze([]),
      measurementOnly: Object.freeze([]),
      continuing: Object.freeze([]),
      laterArrivals: Object.freeze([]),
    });
  }

  validateNonNegativeFinite(
    "measurement freeSpace",
    state.measurement.freeSpace,
  );
  validateUniqueItems("measurement resident", state.measurement.residentItems);

  const currentById = new Map<string, ContextItem>();
  for (const item of currentResidents) currentById.set(item.id, item);

  const measuredIds = new Set<string>();
  let measuredTotal: Fraction = decimalFraction(0);

  const measurementOnly: ContextMeasurementContributionRow[] = [];
  const continuing: ContextMeasurementContributionRow[] = [];
  const laterArrivals: ContextMeasurementContributionRow[] = [];

  for (const resident of state.measurement.residentItems) {
    measuredIds.add(resident.id);
    measuredTotal = addFraction(
      measuredTotal,
      decimalFraction(resident.tokens),
    );
    const current = currentById.get(resident.id);
    if (current === undefined) {
      measurementOnly.push(
        Object.freeze({
          id: resident.id,
          kind: resident.kind,
          category: "measurement-only",
          measuredTokens: resident.tokens,
          currentTokens: null,
          deltaTokens: null,
        }),
      );
    } else {
      const deltaTokens = fractionToNumber(
        subtractFraction(
          decimalFraction(current.tokens),
          decimalFraction(resident.tokens),
        ),
      );
      continuing.push(
        Object.freeze({
          id: resident.id,
          kind: current.kind,
          category: "continuing",
          measuredTokens: resident.tokens,
          currentTokens: current.tokens,
          deltaTokens,
        }),
      );
    }
  }

  for (const current of currentResidents) {
    if (!measuredIds.has(current.id)) {
      laterArrivals.push(
        Object.freeze({
          id: current.id,
          kind: current.kind,
          category: "later-arrival",
          measuredTokens: null,
          currentTokens: current.tokens,
          deltaTokens: null,
        }),
      );
    }
  }

  const measuredResidentTokens = fractionToNumber(measuredTotal);
  const measuredCapacityTokens = fractionToNumber(
    addFraction(decimalFraction(state.measurement.freeSpace), measuredTotal),
  );
  const scoreResidentTokens = calculateResidentTokenTotal(scoreInput);
  const reconciled =
    measuredCapacityTokens === score.contextCapacity &&
    measuredResidentTokens === scoreResidentTokens &&
    currentResidentTokens === score.tokensUsed;

  const frozenMeasurementOnly = Object.freeze(measurementOnly);
  const frozenContinuing = Object.freeze(continuing);
  const frozenLaterArrivals = Object.freeze(laterArrivals);

  return Object.freeze({
    status: "measured",
    freeSpaceTokens: state.measurement.freeSpace,
    measuredResidentTokens,
    currentResidentTokens,
    measuredCapacityTokens,
    scoreCapacityTokens: score.contextCapacity,
    reconciled,
    rows: Object.freeze([
      ...frozenContinuing,
      ...frozenMeasurementOnly,
      ...frozenLaterArrivals,
    ]),
    measurementOnly: frozenMeasurementOnly,
    continuing: frozenContinuing,
    laterArrivals: frozenLaterArrivals,
  });
}
