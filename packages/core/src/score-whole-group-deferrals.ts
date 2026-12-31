import { calculateLoadScore, type LoadScoreInput } from "./load-score.ts";

export type WholeGroupDeferral = {
  id: string;
  /** Indexes into input.items. A group is deferred as one indivisible unit. */
  itemIndexes: readonly number[];
};

export type WholeGroupDeferralResult =
  | { status: "unknown"; count: null; groupIds: []; projectedScore: "unknown" }
  | { status: "target-met"; count: 0; groupIds: []; projectedScore: string }
  | {
      status: "possible";
      count: number;
      groupIds: string[];
      projectedScore: string;
    }
  | { status: "impossible"; count: null; groupIds: []; projectedScore: string };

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

function isRemovable(input: LoadScoreInput, index: number): boolean {
  const item = input.items[index];
  return (
    item.loaded &&
    !item.resident &&
    item.inContext === undefined &&
    item.residentTokens === undefined &&
    !(item.kind === "tool" && item.definitionInContext === false)
  );
}

/** Find the fewest whole explicitly removable groups that put the displayed score below a boundary. */
export function calculateWholeGroupDeferrals(
  input: LoadScoreInput,
  displayedBoundary: number,
  groups: readonly WholeGroupDeferral[],
): WholeGroupDeferralResult {
  if (!Number.isFinite(displayedBoundary) || displayedBoundary < 0) {
    throw new RangeError("displayedBoundary must be finite and non-negative");
  }

  const baseline = calculateLoadScore(input);
  if (baseline.display === "unknown") {
    return {
      status: "unknown",
      count: null,
      groupIds: [],
      projectedScore: "unknown",
    };
  }
  if (Number(baseline.display) < displayedBoundary) {
    return {
      status: "target-met",
      count: 0,
      groupIds: [],
      projectedScore: baseline.display,
    };
  }

  const ids = new Set<string>();
  const assignedIndexes = new Set<number>();
  for (const group of groups) {
    if (!group.id || ids.has(group.id)) {
      throw new RangeError("group ids must be non-empty and unique");
    }
    ids.add(group.id);
    const withinGroup = new Set<number>();
    for (const index of group.itemIndexes) {
      if (
        !Number.isInteger(index) ||
        index < 0 ||
        index >= input.items.length
      ) {
        throw new RangeError(
          "group item indexes must be valid indexes into input.items",
        );
      }
      if (withinGroup.has(index) || assignedIndexes.has(index)) {
        throw new RangeError("groups must contain disjoint item indexes");
      }
      withinGroup.add(index);
      assignedIndexes.add(index);
    }
  }

  const eligible = groups.filter(
    (group) =>
      group.itemIndexes.length > 0 &&
      group.itemIndexes.every((index) => isRemovable(input, index)),
  );
  const capacity = decimalFraction(baseline.contextCapacity!);
  const multiplier = decimalFraction(input.multiplier ?? 5);
  const contribution = (group: WholeGroupDeferral): Fraction => {
    let tokens: Fraction = { num: 0n, den: 1n };
    for (const index of group.itemIndexes) {
      tokens = add(tokens, decimalFraction(input.items[index].tokens));
    }
    return add(
      multiply({ num: BigInt(group.itemIndexes.length), den: 1n }, capacity),
      multiply({ num: 100n, den: 1n }, multiply(multiplier, tokens)),
    );
  };
  eligible.sort(
    (a, b) =>
      compare(contribution(b), contribution(a)) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );

  const removed = new Set<number>();
  let projectedScore = baseline.display;
  for (let count = 1; count <= eligible.length; count += 1) {
    for (const index of eligible[count - 1].itemIndexes) removed.add(index);
    projectedScore = calculateLoadScore({
      ...input,
      items: input.items.map((item, index) =>
        removed.has(index) ? { ...item, loaded: false } : item,
      ),
    }).display;
    if (Number(projectedScore) < displayedBoundary) {
      return {
        status: "possible",
        count,
        groupIds: eligible.slice(0, count).map(({ id }) => id),
        projectedScore,
      };
    }
  }

  return {
    status: "impossible",
    count: null,
    groupIds: [],
    projectedScore,
  };
}
