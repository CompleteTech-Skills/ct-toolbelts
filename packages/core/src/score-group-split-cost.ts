import { calculateLoadScore, type LoadScoreInput } from "./load-score.ts";
import {
  calculateWholeGroupDeferrals,
  type WholeGroupDeferral,
  type WholeGroupDeferralResult,
} from "./score-whole-group-deferrals.ts";

export type GroupSplitCostGroupStatus =
  "eligible" | "blocked-resident" | "blocked-non-removable" | "empty";

export type GroupSplitCostGroupSummary = {
  id: string;
  itemIndexes: number[];
  eligibleItemIndexes: number[];
  blockedItemIndexes: number[];
  residentItemIndexes: number[];
  totalTokens: number;
  status: GroupSplitCostGroupStatus;
  selectedWhole: boolean;
  selectedSingletonItemIndexes: number[];
};

export type GroupSplitCostChoice = {
  status: WholeGroupDeferralResult["status"];
  choiceCount: number | null;
  groupIds: string[];
  itemIndexes: number[];
  itemCount: number | null;
  tokensDeferred: number | null;
  projectedScore: string;
};

export type GroupSplitCostDifference = {
  extraItems: number | null;
  extraTokens: number | null;
  /** Both choices come from calculateWholeGroupDeferrals, which minimizes group count rather than token cost. */
  basis: "group-count-minimizing-choices";
};

export type GroupSplitCostResult = {
  baselineScore: string;
  displayedBoundary: number;
  whole: GroupSplitCostChoice;
  singletons: GroupSplitCostChoice;
  difference: GroupSplitCostDifference;
  groups: GroupSplitCostGroupSummary[];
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

function subtract(a: Fraction, b: Fraction): Fraction {
  const den = a.den > b.den ? a.den : b.den;
  return { num: a.num * (den / a.den) - b.num * (den / b.den), den };
}

function fractionToNumber(fraction: Fraction): number {
  if (fraction.num === 0n) return 0;
  const negative = fraction.num < 0n;
  const absNum = negative ? -fraction.num : fraction.num;
  let exp = absNum.toString(2).length - fraction.den.toString(2).length;
  const scaledLess =
    exp >= 0
      ? absNum < fraction.den << BigInt(exp)
      : absNum << BigInt(-exp) < fraction.den;
  if (scaledLess) exp -= 1;

  if (exp > 1023) return negative ? -Infinity : Infinity;
  if (exp < -1075) return 0;

  const shift = exp >= -1022 ? exp - 52 : -1074;
  const dividend = shift >= 0 ? absNum : absNum << BigInt(-shift);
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
    if (exp > 1023) return negative ? -Infinity : Infinity;
    const value = Number(mantissa) * 2 ** (exp - 52);
    return negative ? -value : value;
  }

  if (mantissa === 0n) return 0;
  const value = Number(mantissa) * 2 ** shift;
  return negative ? -value : value;
}

function sumTokens(
  input: LoadScoreInput,
  indexes: readonly number[],
): Fraction {
  let total: Fraction = { num: 0n, den: 1n };
  for (const index of indexes) {
    total = add(total, decimalFraction(input.items[index].tokens));
  }
  return total;
}

function isResidentBlocked(input: LoadScoreInput, index: number): boolean {
  const item = input.items[index];
  return Boolean(item.resident) || item.residentTokens !== undefined;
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

function classifyGroup(
  input: LoadScoreInput,
  group: WholeGroupDeferral,
): {
  eligibleItemIndexes: number[];
  blockedItemIndexes: number[];
  residentItemIndexes: number[];
  status: GroupSplitCostGroupStatus;
} {
  const eligibleItemIndexes: number[] = [];
  const blockedItemIndexes: number[] = [];
  const residentItemIndexes: number[] = [];
  for (const index of group.itemIndexes) {
    if (isRemovable(input, index)) {
      eligibleItemIndexes.push(index);
    } else {
      blockedItemIndexes.push(index);
      if (isResidentBlocked(input, index)) {
        residentItemIndexes.push(index);
      }
    }
  }
  const status: GroupSplitCostGroupStatus =
    group.itemIndexes.length === 0
      ? "empty"
      : residentItemIndexes.length > 0
        ? "blocked-resident"
        : blockedItemIndexes.length > 0
          ? "blocked-non-removable"
          : "eligible";
  return {
    eligibleItemIndexes,
    blockedItemIndexes,
    residentItemIndexes,
    status,
  };
}

function buildChoice(
  input: LoadScoreInput,
  result: WholeGroupDeferralResult,
  groupMap: ReadonlyMap<string, readonly number[]>,
): { choice: GroupSplitCostChoice; tokens: Fraction | null } {
  if (result.status === "unknown" || result.status === "impossible") {
    return {
      choice: {
        status: result.status,
        choiceCount: null,
        groupIds: [],
        itemIndexes: [],
        itemCount: null,
        tokensDeferred: null,
        projectedScore: result.projectedScore,
      },
      tokens: null,
    };
  }
  const itemIndexes: number[] = [];
  for (const id of result.groupIds) {
    const members = groupMap.get(id)!;
    for (const index of members) {
      itemIndexes.push(index);
    }
  }
  const tokens = sumTokens(input, itemIndexes);
  return {
    choice: {
      status: result.status,
      choiceCount: result.count,
      groupIds: [...result.groupIds],
      itemIndexes,
      itemCount: itemIndexes.length,
      tokensDeferred: fractionToNumber(tokens),
      projectedScore: result.projectedScore,
    },
    tokens,
  };
}

/**
 * Compare whole-group deferrals against deferring their eligible members as singletons.
 * Both choices come from calculateWholeGroupDeferrals, which minimizes group count
 * rather than token cost, so the difference is not a minimum token cost.
 */
export function calculateGroupSplitCost(
  input: LoadScoreInput,
  displayedBoundary: number,
  groups: readonly WholeGroupDeferral[],
): GroupSplitCostResult {
  const baseline = calculateLoadScore(input);
  const wholeResult = calculateWholeGroupDeferrals(
    input,
    displayedBoundary,
    groups,
  );

  if (wholeResult.status === "unknown") {
    const unknownChoice: GroupSplitCostChoice = {
      status: "unknown",
      choiceCount: null,
      groupIds: [],
      itemIndexes: [],
      itemCount: null,
      tokensDeferred: null,
      projectedScore: "unknown",
    };
    return {
      baselineScore: "unknown",
      displayedBoundary,
      whole: unknownChoice,
      singletons: { ...unknownChoice, groupIds: [], itemIndexes: [] },
      difference: {
        extraItems: null,
        extraTokens: null,
        basis: "group-count-minimizing-choices",
      },
      groups: groups.map((group) => {
        const valid = group.itemIndexes.every(
          (index) =>
            Number.isInteger(index) && index >= 0 && index < input.items.length,
        );
        if (!valid) {
          return {
            id: group.id,
            itemIndexes: [...group.itemIndexes],
            eligibleItemIndexes: [],
            blockedItemIndexes: [],
            residentItemIndexes: [],
            totalTokens: 0,
            status: group.itemIndexes.length === 0 ? "empty" : "eligible",
            selectedWhole: false,
            selectedSingletonItemIndexes: [],
          };
        }
        const classified = classifyGroup(input, group);
        return {
          id: group.id,
          itemIndexes: [...group.itemIndexes],
          ...classified,
          totalTokens: fractionToNumber(sumTokens(input, group.itemIndexes)),
          selectedWhole: false,
          selectedSingletonItemIndexes: [],
        };
      }),
    };
  }

  const padWidth = String(Math.max(input.items.length, 1)).length;
  const singletonGroups: WholeGroupDeferral[] = [];
  const wholeGroupMap = new Map<string, readonly number[]>();
  const singletonGroupMap = new Map<string, readonly number[]>();
  const classifiedGroups = groups.map((group) => {
    wholeGroupMap.set(group.id, group.itemIndexes);
    const classified = classifyGroup(input, group);
    for (const index of classified.eligibleItemIndexes) {
      const id = `item:${String(index).padStart(padWidth, "0")}`;
      singletonGroups.push({ id, itemIndexes: [index] });
      singletonGroupMap.set(id, [index]);
    }
    return { group, classified };
  });

  const singletonResult = calculateWholeGroupDeferrals(
    input,
    displayedBoundary,
    singletonGroups,
  );

  const wholeBuilt = buildChoice(input, wholeResult, wholeGroupMap);
  const singletonBuilt = buildChoice(input, singletonResult, singletonGroupMap);

  const wholeSelectedIds = new Set(wholeBuilt.choice.groupIds);
  const singletonSelectedIndexes = new Set(singletonBuilt.choice.itemIndexes);

  const difference: GroupSplitCostDifference = {
    extraItems:
      wholeBuilt.choice.itemCount !== null &&
      singletonBuilt.choice.itemCount !== null
        ? wholeBuilt.choice.itemCount - singletonBuilt.choice.itemCount
        : null,
    extraTokens:
      wholeBuilt.tokens !== null && singletonBuilt.tokens !== null
        ? fractionToNumber(subtract(wholeBuilt.tokens, singletonBuilt.tokens))
        : null,
    basis: "group-count-minimizing-choices",
  };

  return {
    baselineScore: baseline.display,
    displayedBoundary,
    whole: wholeBuilt.choice,
    singletons: singletonBuilt.choice,
    difference,
    groups: classifiedGroups.map(({ group, classified }) => ({
      id: group.id,
      itemIndexes: [...group.itemIndexes],
      ...classified,
      totalTokens: fractionToNumber(sumTokens(input, group.itemIndexes)),
      selectedWhole: wholeSelectedIds.has(group.id),
      selectedSingletonItemIndexes: classified.eligibleItemIndexes.filter(
        (index) => singletonSelectedIndexes.has(index),
      ),
    })),
  };
}
