import type { LoadItem, LoadScore, LoadScoreInput } from "./load-score.ts";
import {
  calculateStagedSkillGrowth,
  type StagedSkillGrowthInput,
  type StagedSkillGrowthRead,
  type StagedSkillGrowthResult,
} from "./score-staged-skill-growth.ts";

export type ReadOrderPeak = {
  /** 0 for the initial baseline, or 1-based read step. */
  step: number;
  display: string;
  score: LoadScore;
};

export type ReadOrderLevelDifference = {
  /** 1-based read step where the two orders first display different levels. */
  step: number;
  first: LoadScore;
  second: LoadScore;
};

export type ReadOrderStepInterval = {
  /** Inclusive 1-based start step. */
  startStep: number;
  /** Inclusive 1-based end step. */
  endStep: number;
};

export type ReadOrderPeakComparison = {
  initial: LoadScore;
  first: StagedSkillGrowthResult;
  second: StagedSkillGrowthResult;
  firstDifferentLevel: ReadOrderLevelDifference | null;
  peaks: {
    first: ReadOrderPeak | null;
    second: ReadOrderPeak | null;
  };
  strongWarningOnly: {
    first: readonly ReadOrderStepInterval[];
    second: readonly ReadOrderStepInterval[];
  };
};

type Measurement = Omit<LoadScoreInput, "items">;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function missingArraySlot(array: readonly unknown[], index: number): boolean {
  return !(index in array) || array[index] === undefined;
}

function sameOptionalNumber(
  a: number | undefined,
  b: number | undefined,
): boolean {
  if (a === undefined || b === undefined) {
    return a === b;
  }
  return a === b || (Number.isNaN(a) && Number.isNaN(b));
}

function cloneMeasurement(value: Measurement, label: string): Measurement {
  if (!isRecord(value)) {
    throw new TypeError(`${label} must be an object`);
  }
  const cloned: Measurement = {};
  if (value.totalContext !== undefined) {
    cloned.totalContext = value.totalContext as number;
  }
  if (value.freeContext !== undefined) {
    cloned.freeContext = value.freeContext as number;
  }
  if (value.residentTokens !== undefined) {
    cloned.residentTokens = value.residentTokens as number;
  }
  if (value.residentCount !== undefined) {
    cloned.residentCount = value.residentCount as number;
  }
  if (value.multiplier !== undefined) {
    cloned.multiplier = value.multiplier as number;
  }
  return cloned;
}

function assertSameMeasurement(first: Measurement, second: Measurement): void {
  const fields = [
    "totalContext",
    "freeContext",
    "residentTokens",
    "residentCount",
    "multiplier",
  ] as const;
  for (const field of fields) {
    if (!sameOptionalNumber(first[field], second[field])) {
      throw new RangeError(
        `initial.${field} must match across both read orders`,
      );
    }
  }
}

function cloneItem(item: LoadItem, label: string): LoadItem {
  if (!isRecord(item)) {
    throw new TypeError(`${label} must be an object`);
  }
  const cloned: LoadItem = {
    kind: item.kind,
    tokens: item.tokens,
    loaded: item.loaded,
  };
  if (item.definitionInContext !== undefined) {
    cloned.definitionInContext = item.definitionInContext;
  }
  if (item.inContext !== undefined) {
    cloned.inContext = item.inContext;
  }
  if (item.resident !== undefined) {
    cloned.resident = item.resident;
  }
  if (item.residentTokens !== undefined) {
    cloned.residentTokens = item.residentTokens;
  }
  return cloned;
}

function sameItem(a: LoadItem, b: LoadItem): boolean {
  return (
    a.kind === b.kind &&
    sameOptionalNumber(a.tokens, b.tokens) &&
    a.loaded === b.loaded &&
    a.definitionInContext === b.definitionInContext &&
    a.inContext === b.inContext &&
    a.resident === b.resident &&
    sameOptionalNumber(a.residentTokens, b.residentTokens)
  );
}

function cloneItems(
  items: StagedSkillGrowthInput["items"],
  label: string,
): { list: { key: string; item: LoadItem }[]; map: Map<string, LoadItem> } {
  if (!Array.isArray(items)) {
    throw new TypeError(`${label}.items must be an array`);
  }
  const list: { key: string; item: LoadItem }[] = [];
  const map = new Map<string, LoadItem>();
  for (let index = 0; index < items.length; index += 1) {
    if (missingArraySlot(items, index)) {
      throw new TypeError(`${label}.items[${index}] is missing`);
    }
    const entry = items[index];
    if (!isRecord(entry)) {
      throw new TypeError(`${label}.items[${index}] must be an object`);
    }
    if (typeof entry.key !== "string" || entry.key.length === 0) {
      throw new TypeError(
        `${label}.items[${index}].key must be a non-empty string`,
      );
    }
    if (map.has(entry.key)) {
      throw new RangeError(`duplicate key: ${entry.key}`);
    }
    const item = cloneItem(
      entry.item as LoadItem,
      `${label}.items[${index}].item`,
    );
    list.push({ key: entry.key, item });
    map.set(entry.key, item);
  }
  return { list, map };
}

function assertSameItems(
  first: Map<string, LoadItem>,
  second: Map<string, LoadItem>,
): void {
  if (first.size !== second.size) {
    throw new RangeError("initial items must match across both read orders");
  }
  for (const [key, item] of first) {
    const other = second.get(key);
    if (!other || !sameItem(item, other)) {
      throw new RangeError(`initial item ${key} must match across both orders`);
    }
  }
}

function cloneReadsByItem(
  reads: readonly StagedSkillGrowthRead[],
  items: Map<string, LoadItem>,
  label: string,
): {
  list: StagedSkillGrowthRead[];
  byItem: Map<string, StagedSkillGrowthRead[]>;
} {
  if (!Array.isArray(reads)) {
    throw new TypeError(`${label}.reads must be an array`);
  }
  const list: StagedSkillGrowthRead[] = [];
  const byItem = new Map<string, StagedSkillGrowthRead[]>();
  for (let index = 0; index < reads.length; index += 1) {
    if (missingArraySlot(reads, index)) {
      throw new TypeError(`${label}.reads[${index}] is missing`);
    }
    const read = reads[index];
    if (!isRecord(read)) {
      throw new TypeError(`${label}.reads[${index}] must be an object`);
    }
    if (typeof read.key !== "string" || read.key.length === 0) {
      throw new TypeError(
        `${label}.reads[${index}].key must be a non-empty string`,
      );
    }
    if (!items.has(read.key)) {
      throw new RangeError(`unknown key: ${read.key}`);
    }
    if (
      read.definitionInContext !== undefined &&
      typeof read.definitionInContext !== "boolean"
    ) {
      throw new TypeError(
        `${label}.reads[${index}].definitionInContext must be a boolean`,
      );
    }
    const cloned: StagedSkillGrowthRead = {
      key: read.key,
      tokens: read.tokens as number,
      ...(read.definitionInContext !== undefined
        ? { definitionInContext: read.definitionInContext }
        : {}),
    };
    list.push(cloned);
    const group = byItem.get(read.key);
    if (group) {
      group.push(cloned);
    } else {
      byItem.set(read.key, [cloned]);
    }
  }
  return { list, byItem };
}

function assertSameReadsWithinItems(
  firstByItem: Map<string, StagedSkillGrowthRead[]>,
  secondByItem: Map<string, StagedSkillGrowthRead[]>,
): void {
  if (firstByItem.size !== secondByItem.size) {
    throw new RangeError(
      "both orders must contain the same ordered reads within each item",
    );
  }
  for (const [key, firstReads] of firstByItem) {
    const secondReads = secondByItem.get(key);
    if (!secondReads || firstReads.length !== secondReads.length) {
      throw new RangeError(
        `read count for item ${key} must match across both orders`,
      );
    }
    for (let index = 0; index < firstReads.length; index += 1) {
      const a = firstReads[index];
      const b = secondReads[index];
      if (
        !sameOptionalNumber(a.tokens, b.tokens) ||
        a.definitionInContext !== b.definitionInContext
      ) {
        throw new RangeError(
          `ordered reads for item ${key} must match at position ${index}`,
        );
      }
    }
  }
}

function parseDisplayedTenths(display: string): bigint | null {
  if (display === "unknown") {
    return null;
  }
  const [whole, fractional = ""] = display.split(".");
  if (!/^\d+$/.test(whole) || !/^\d?$/.test(fractional)) {
    throw new RangeError(`unexpected displayed score: ${display}`);
  }
  return BigInt(whole) * 10n + BigInt(fractional === "" ? "0" : fractional);
}

function findPeak(result: StagedSkillGrowthResult): ReadOrderPeak | null {
  let best: ReadOrderPeak | null = null;
  let bestTenths: bigint | null = null;

  const consider = (step: number, score: LoadScore) => {
    if (score.level === null) {
      return;
    }
    const tenths = parseDisplayedTenths(score.display);
    if (tenths === null) {
      return;
    }
    if (bestTenths === null || tenths > bestTenths) {
      bestTenths = tenths;
      best = { step, display: score.display, score };
    }
  };

  consider(0, result.initial);
  for (let index = 0; index < result.steps.length; index += 1) {
    consider(index + 1, result.steps[index].score);
  }
  return best;
}

function findFirstDifferentLevel(
  first: StagedSkillGrowthResult,
  second: StagedSkillGrowthResult,
): ReadOrderLevelDifference | null {
  for (let index = 0; index < first.steps.length; index += 1) {
    const firstScore = first.steps[index].score;
    const secondScore = second.steps[index].score;
    if (firstScore.level !== secondScore.level) {
      return {
        step: index + 1,
        first: firstScore,
        second: secondScore,
      };
    }
  }
  return null;
}

function collectStrongWarningOnlyIntervals(
  targetSteps: StagedSkillGrowthResult["steps"],
  otherSteps: StagedSkillGrowthResult["steps"],
): ReadOrderStepInterval[] {
  const intervals: ReadOrderStepInterval[] = [];
  let startStep: number | null = null;
  for (let index = 0; index < targetSteps.length; index += 1) {
    const onlyTarget =
      targetSteps[index].score.level === "strong-warning" &&
      otherSteps[index].score.level !== "strong-warning";
    const step = index + 1;
    if (onlyTarget && startStep === null) {
      startStep = step;
    } else if (!onlyTarget && startStep !== null) {
      intervals.push({ startStep, endStep: step - 1 });
      startStep = null;
    }
  }
  if (startStep !== null) {
    intervals.push({ startStep, endStep: targetSteps.length });
  }
  return intervals;
}

/**
 * Compares two supplied orders of the same per-item skill reads against
 * identical initial items and context measurement by reusing
 * calculateStagedSkillGrowth.
 */
export function compareReadOrderPeaks(
  first: StagedSkillGrowthInput,
  second: StagedSkillGrowthInput,
): ReadOrderPeakComparison {
  if (!isRecord(first) || !isRecord(second)) {
    throw new TypeError("both read order inputs must be objects");
  }

  const firstInitial = cloneMeasurement(first.initial, "first.initial");
  const secondInitial = cloneMeasurement(second.initial, "second.initial");
  assertSameMeasurement(firstInitial, secondInitial);

  const firstItems = cloneItems(first.items, "first");
  const secondItems = cloneItems(second.items, "second");
  assertSameItems(firstItems.map, secondItems.map);

  const firstReads = cloneReadsByItem(first.reads, firstItems.map, "first");
  const secondReads = cloneReadsByItem(second.reads, secondItems.map, "second");
  assertSameReadsWithinItems(firstReads.byItem, secondReads.byItem);

  const firstResult = calculateStagedSkillGrowth({
    initial: firstInitial,
    items: firstItems.list,
    reads: firstReads.list,
  });
  const secondResult = calculateStagedSkillGrowth({
    initial: secondInitial,
    items: secondItems.list,
    reads: secondReads.list,
  });

  return {
    initial: firstResult.initial,
    first: firstResult,
    second: secondResult,
    firstDifferentLevel: findFirstDifferentLevel(firstResult, secondResult),
    peaks: {
      first: findPeak(firstResult),
      second: findPeak(secondResult),
    },
    strongWarningOnly: {
      first: collectStrongWarningOnlyIntervals(
        firstResult.steps,
        secondResult.steps,
      ),
      second: collectStrongWarningOnlyIntervals(
        secondResult.steps,
        firstResult.steps,
      ),
    },
  };
}
