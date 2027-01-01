import type { OtherItem, OtherItemsReport } from "./other-items.ts";
import { el, type PickerView, type ViewElement } from "./picker-view.ts";

export type DuplicateOtherItemSizeGroup = {
  readonly kind: "skill" | "tool";
  readonly name: string;
  readonly previousCount: number;
  readonly currentCount: number;
  readonly unchangedKnownReadings: number;
  readonly minimumChangedKnownReadings: number;
  readonly added: number;
  readonly removed: number;
  readonly previousUnknownSizes: number;
  readonly currentUnknownSizes: number;
  readonly uncertainKnownReadings: number;
};

export type DuplicateOtherItemSizeRange =
  | {
      readonly supported: false;
      readonly previousReason: string;
      readonly currentSupported: boolean;
    }
  | {
      readonly supported: true;
      readonly previousKnownTokens: number;
      readonly currentKnownTokens: number;
      readonly previousKnownReadings: number;
      readonly currentKnownReadings: number;
      readonly previousUnknownSizes: number;
      readonly currentUnknownSizes: number;
      readonly groups: readonly DuplicateOtherItemSizeGroup[];
    };

const HEADING = "Repeated external item size changes";

function assertValidTokens(tokens: number | null): void {
  if (tokens === null) return;
  if (typeof tokens !== "number" || !Number.isFinite(tokens) || tokens < 0) {
    throw new RangeError(
      "Item token size must be a finite non-negative number or null",
    );
  }
}

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function grouped(items: readonly OtherItem[]) {
  const result = new Map<
    string,
    { kind: "skill" | "tool"; name: string; values: (number | null)[] }
  >();
  for (const item of items) {
    assertValidTokens(item.tokens);
    const key = JSON.stringify([item.kind, item.name]);
    let entry = result.get(key);
    if (entry === undefined) {
      entry = { kind: item.kind, name: item.name, values: [] };
      result.set(key, entry);
    }
    entry.values.push(item.tokens);
  }
  return result;
}

type Fraction = { num: bigint; den: bigint };

// Interpret each finite non-negative input using its decimal representation,
// matching the exact summation approach in packages/core/src/load-score.ts.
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
  // Decimal denominators are powers of ten, so the larger is a common denominator.
  const den = a.den > b.den ? a.den : b.den;
  return { num: a.num * (den / a.den) + b.num * (den / b.den), den };
}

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

function totals(items: readonly OtherItem[]): {
  known: number;
  knownReadings: number;
  unknown: number;
} {
  let known: Fraction = { num: 0n, den: 1n };
  let knownReadings = 0;
  let unknown = 0;
  for (const item of items) {
    assertValidTokens(item.tokens);
    if (item.tokens === null) unknown += 1;
    else {
      known = addFraction(known, decimalFraction(item.tokens));
      knownReadings += 1;
    }
  }
  return { known: fractionToNumber(known), knownReadings, unknown };
}

/** Compares duplicate labels as multisets; no row is paired by report position. */
export function compareDuplicateOtherItemSizes(
  previous: OtherItemsReport,
  current: OtherItemsReport,
): DuplicateOtherItemSizeRange {
  if (!previous.supported) {
    return {
      supported: false,
      previousReason: previous.reason,
      currentSupported: current.supported,
    };
  }
  if (!current.supported) {
    return {
      supported: false,
      previousReason: current.reason,
      currentSupported: false,
    };
  }

  const previousTotals = totals(previous.items);
  const currentTotals = totals(current.items);
  const previousGroups = grouped(previous.items);
  const currentGroups = grouped(current.items);
  const keys = new Set([...previousGroups.keys(), ...currentGroups.keys()]);
  const groups: DuplicateOtherItemSizeGroup[] = [];

  for (const key of keys) {
    const before = previousGroups.get(key);
    const after = currentGroups.get(key);
    const beforeValues = before?.values ?? [];
    const afterValues = after?.values ?? [];
    if (beforeValues.length < 2 && afterValues.length < 2) continue;
    const kind = (before ?? after)!.kind;
    const name = (before ?? after)!.name;
    const beforeKnown = new Map<number, number>();
    const afterKnown = new Map<number, number>();
    let previousUnknownSizes = 0;
    let currentUnknownSizes = 0;
    for (const value of beforeValues) {
      if (value === null) previousUnknownSizes += 1;
      else beforeKnown.set(value, (beforeKnown.get(value) ?? 0) + 1);
    }
    for (const value of afterValues) {
      if (value === null) currentUnknownSizes += 1;
      else afterKnown.set(value, (afterKnown.get(value) ?? 0) + 1);
    }

    let unchangedKnownReadings = 0;
    let remainingBeforeKnown = 0;
    let remainingAfterKnown = 0;
    for (const [value, count] of beforeKnown) {
      const matched = Math.min(count, afterKnown.get(value) ?? 0);
      unchangedKnownReadings += matched;
      remainingBeforeKnown += count - matched;
    }
    for (const [value, count] of afterKnown) {
      remainingAfterKnown +=
        count - Math.min(count, beforeKnown.get(value) ?? 0);
    }

    const matchedRows = Math.min(beforeValues.length, afterValues.length);
    let possibleUnknownMatches = 0;
    for (
      let unknownToUnknown = 0;
      unknownToUnknown <= Math.min(previousUnknownSizes, currentUnknownSizes);
      unknownToUnknown += 1
    ) {
      possibleUnknownMatches = Math.max(
        possibleUnknownMatches,
        unknownToUnknown +
          Math.min(
            previousUnknownSizes - unknownToUnknown,
            remainingAfterKnown,
          ) +
          Math.min(
            currentUnknownSizes - unknownToUnknown,
            remainingBeforeKnown,
          ),
      );
    }
    const minimumChangedKnownReadings = Math.max(
      0,
      matchedRows - unchangedKnownReadings - possibleUnknownMatches,
    );
    const uncertainKnownReadings =
      Math.min(remainingBeforeKnown, currentUnknownSizes) +
      Math.min(remainingAfterKnown, previousUnknownSizes);

    groups.push({
      kind,
      name,
      previousCount: beforeValues.length,
      currentCount: afterValues.length,
      unchangedKnownReadings,
      minimumChangedKnownReadings,
      added: Math.max(0, afterValues.length - beforeValues.length),
      removed: Math.max(0, beforeValues.length - afterValues.length),
      previousUnknownSizes,
      currentUnknownSizes,
      uncertainKnownReadings,
    });
  }

  groups.sort(
    (a, b) =>
      compareCodeUnits(a.kind, b.kind) || compareCodeUnits(a.name, b.name),
  );
  return {
    supported: true,
    previousKnownTokens: previousTotals.known,
    currentKnownTokens: currentTotals.known,
    previousKnownReadings: previousTotals.knownReadings,
    currentKnownReadings: currentTotals.knownReadings,
    previousUnknownSizes: previousTotals.unknown,
    currentUnknownSizes: currentTotals.unknown,
    groups,
  };
}

function formatGroup(group: DuplicateOtherItemSizeGroup): string {
  const parts: string[] = [];
  if (group.unchangedKnownReadings > 0) {
    parts.push(
      `${group.unchangedKnownReadings} equal known ${group.unchangedKnownReadings === 1 ? "reading" : "readings"} canceled`,
    );
  }
  if (group.minimumChangedKnownReadings > 0) {
    parts.push(
      `at least ${group.minimumChangedKnownReadings} known size ${group.minimumChangedKnownReadings === 1 ? "reading" : "readings"} changed`,
    );
  }
  if (group.removed > 0) parts.push(`${group.removed} removed`);
  if (group.added > 0) parts.push(`${group.added} added`);
  if (group.previousUnknownSizes > 0 || group.currentUnknownSizes > 0) {
    const before =
      group.previousUnknownSizes === 0
        ? "none"
        : String(group.previousUnknownSizes);
    const after =
      group.currentUnknownSizes === 0
        ? "none"
        : String(group.currentUnknownSizes);
    parts.push(
      `${before} unknown ${group.previousUnknownSizes === 1 ? "reading" : "readings"} before, ${after} now`,
    );
  }
  if (group.uncertainKnownReadings > 0) {
    parts.push(
      "unknown readings may reflect a correction or a different reported entry",
    );
  }
  if (parts.length === 0) parts.push("no changed size readings established");
  return `${group.kind} ${group.name}: ${parts.join("; ")}`;
}

export function duplicateOtherItemSizeRangeSection(
  result: DuplicateOtherItemSizeRange,
): ViewElement {
  if (!result.supported) {
    return el(
      "section",
      {},
      el("h2", {}, HEADING),
      el(
        "p",
        {},
        `Cannot compare duplicate size readings: reporting is unsupported (${result.previousReason}).`,
      ),
      el(
        "p",
        {},
        "These items do not change the load score, and Tool Belts cannot unload them.",
      ),
    );
  }

  const hasUnknownSizes =
    result.previousUnknownSizes > 0 || result.currentUnknownSizes > 0;
  const hasKnownSizes =
    result.previousKnownReadings > 0 || result.currentKnownReadings > 0;
  const totalLine = hasUnknownSizes
    ? !hasKnownSizes
      ? `No known item sizes are available; unknown item sizes: ${result.previousUnknownSizes} before, ${result.currentUnknownSizes} now.`
      : result.previousKnownTokens === result.currentKnownTokens
        ? `The known-size subtotal is unchanged at about ${result.currentKnownTokens} tokens; unknown item sizes: ${result.previousUnknownSizes} before, ${result.currentUnknownSizes} now.`
        : `The known-size subtotal changed from about ${result.previousKnownTokens} to about ${result.currentKnownTokens} tokens; unknown item sizes: ${result.previousUnknownSizes} before, ${result.currentUnknownSizes} now.`
    : result.previousKnownTokens === result.currentKnownTokens
      ? `The existing separate estimated total is unchanged at about ${result.currentKnownTokens} tokens.`
      : `The existing separate estimated total changed from about ${result.previousKnownTokens} to about ${result.currentKnownTokens} tokens.`;
  return el(
    "section",
    {},
    el("h2", {}, HEADING),
    el("p", {}, totalLine),
    el(
      "p",
      {},
      "For repeated kind and name groups, equal known readings cancel by multiplicity. The remaining counts give a minimum; individual entries cannot be identified.",
    ),
    ...(result.groups.length === 0
      ? [el("p", {}, "No repeated kind and name groups to compare.")]
      : [
          el(
            "ul",
            {},
            ...result.groups.map((group) => el("li", {}, formatGroup(group))),
          ),
        ]),
    el(
      "p",
      {},
      "Unknown sizes remain uncertain. These items do not change the load score, and Tool Belts cannot unload them.",
    ),
  );
}

export function withDuplicateOtherItemSizeRangeSection(
  view: PickerView,
  result: DuplicateOtherItemSizeRange,
): PickerView {
  return {
    ...view,
    body: [...view.body, duplicateOtherItemSizeRangeSection(result)],
  };
}
