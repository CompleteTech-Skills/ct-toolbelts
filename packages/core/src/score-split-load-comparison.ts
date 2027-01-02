import {
  calculateLoadScore,
  calculateResidentTokenTotal,
  type LoadItem,
  type LoadScore,
  type LoadScoreInput,
  type LoadScoreLevel,
} from "./load-score.ts";

export type SplitLoadItem = LoadItem & {
  /** Optional stable identifier used to apply between-step updates such as skill expansion. */
  key?: string;
};

export type BetweenStepChange = {
  /** Key of an item from initial.items or firstStep. */
  key: string;
  /** Cumulative token total after step 1 and before step 2. */
  tokens: number;
  /**
   * Optional measured token count at the intervening free-space reading.
   * When omitted, the updated tokens total is treated as resident at the second reading.
   */
  residentTokens?: number;
  /** Optionally update whether a code-mode tool definition is in context. */
  definitionInContext?: boolean;
  /** Optionally update whether the item remains in context. */
  inContext?: boolean;
  /** Optionally update whether the item is marked loaded. */
  loaded?: boolean;
};

export type SplitLoadComparisonInput = {
  /** Initial state and capacity measurement before loading the proposed items. */
  initial: Omit<LoadScoreInput, "items"> & {
    items: readonly SplitLoadItem[];
  };
  /** Proposed items loaded in step 1 of the split load. */
  firstStep: readonly SplitLoadItem[];
  /** Proposed items loaded in step 2 of the split load. */
  secondStep: readonly SplitLoadItem[];
  /**
   * Optional changes observed between step 1 and step 2, such as a retained
   * skill expanding after it was loaded.
   */
  betweenSteps?: readonly BetweenStepChange[];
  /**
   * Intervening free-space reading taken before loading secondStep.
   * Leave undefined when the second reading is unknown; free space is never inferred.
   */
  secondFreeContext?: number;
};

export type SplitLoadOutcome = {
  score: LoadScore;
  /** Actual resident token total included in capacity when freeContext is used. */
  residentTokens: number;
  /** Displayed rounded score string from score.display. */
  display: string;
  /** Displayed warning level from score.level. */
  level: LoadScoreLevel | null;
};

export type SplitLoadDelta = {
  /** target.score.rawScore - baseline.score.rawScore, or null when either is unavailable. */
  rawScoreDelta: number | null;
  /** target.score.contextCapacity - baseline.score.contextCapacity, or null when either is unavailable. */
  capacityDifference: number | null;
  /** target.residentTokens - baseline.residentTokens. */
  residentTokensDelta: number;
  /** True when target.display differs from baseline.display. */
  displayChanged: boolean;
  /** True when target.level differs from baseline.level. */
  levelChanged: boolean;
  /** Threshold levels crossed from baseline to target in order. */
  crossedLevels: readonly LoadScoreLevel[];
};

export type SplitLoadComparison = {
  singleLoad: SplitLoadOutcome;
  splitStepOne: SplitLoadOutcome;
  splitUnchangedCapacity: SplitLoadOutcome;
  splitWithNewReading: SplitLoadOutcome;
  /** Total difference: splitWithNewReading minus singleLoad. */
  totalDifference: SplitLoadDelta;
  /** Isolated effect of the new free-space reading: splitWithNewReading minus splitUnchangedCapacity. */
  measurementEffect: SplitLoadDelta;
  /** Isolated effect of splitting and between-step changes: splitUnchangedCapacity minus singleLoad. */
  stepChangeEffect: SplitLoadDelta;
};

const LEVEL_ORDER: readonly LoadScoreLevel[] = [
  "good",
  "warning",
  "slow-down",
  "strong-warning",
];

function nonNegativeFinite(name: string, value: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new RangeError(`${name} must be a finite non-negative number`);
  }
  return value;
}

function stripKey(item: SplitLoadItem): LoadItem {
  const result: LoadItem = {
    kind: item.kind,
    tokens: item.tokens,
    loaded: item.loaded,
  };
  if (item.definitionInContext !== undefined) {
    result.definitionInContext = item.definitionInContext;
  }
  if (item.inContext !== undefined) {
    result.inContext = item.inContext;
  }
  if (item.resident !== undefined) {
    result.resident = item.resident;
  }
  if (item.residentTokens !== undefined) {
    result.residentTokens = item.residentTokens;
  }
  return result;
}

function isPresentInContext(item: LoadItem): boolean {
  if (item.kind === "tool" && item.definitionInContext === false) return false;
  if (item.inContext !== undefined || item.residentTokens !== undefined) {
    return (
      item.inContext !== false &&
      Boolean(item.loaded || item.resident || item.inContext)
    );
  }
  return Boolean(item.loaded || item.resident);
}

function toOutcome(input: LoadScoreInput): SplitLoadOutcome {
  const score = calculateLoadScore(input);
  const residentTokens = calculateResidentTokenTotal(input);
  return {
    score,
    residentTokens,
    display: score.display,
    level: score.level,
  };
}

function computeCrossedLevels(
  fromLevel: LoadScoreLevel | null,
  toLevel: LoadScoreLevel | null,
): LoadScoreLevel[] {
  if (fromLevel === null || toLevel === null) return [];
  const start = LEVEL_ORDER.indexOf(fromLevel);
  const end = LEVEL_ORDER.indexOf(toLevel);
  if (start === end) return [];
  return start < end
    ? LEVEL_ORDER.slice(start + 1, end + 1)
    : LEVEL_ORDER.slice(end, start).reverse();
}

function compareOutcomes(
  baseline: SplitLoadOutcome,
  target: SplitLoadOutcome,
): SplitLoadDelta {
  const rawScoreDelta =
    baseline.score.rawScore === null || target.score.rawScore === null
      ? null
      : target.score.rawScore - baseline.score.rawScore;
  const capacityDifference =
    baseline.score.contextCapacity === null ||
    target.score.contextCapacity === null
      ? null
      : target.score.contextCapacity - baseline.score.contextCapacity;
  return {
    rawScoreDelta,
    capacityDifference,
    residentTokensDelta: target.residentTokens - baseline.residentTokens,
    displayChanged: baseline.display !== target.display,
    levelChanged: baseline.level !== target.level,
    crossedLevels: computeCrossedLevels(baseline.level, target.level),
  };
}

function buildContextBase(
  initial: SplitLoadComparisonInput["initial"],
): Omit<LoadScoreInput, "items"> {
  const base: Omit<LoadScoreInput, "items"> = {};
  if (initial.totalContext !== undefined) {
    base.totalContext = initial.totalContext;
  }
  if (initial.freeContext !== undefined) {
    base.freeContext = initial.freeContext;
  }
  if (initial.residentTokens !== undefined) {
    base.residentTokens = initial.residentTokens;
  }
  if (initial.residentCount !== undefined) {
    base.residentCount = initial.residentCount;
  }
  if (initial.multiplier !== undefined) {
    base.multiplier = initial.multiplier;
  }
  return base;
}

function validateAndIndexKeys(
  initialItems: readonly SplitLoadItem[],
  firstStep: readonly SplitLoadItem[],
  betweenSteps: readonly BetweenStepChange[],
): Map<string, BetweenStepChange> {
  const knownKeys = new Set<string>();
  const register = (item: SplitLoadItem, label: string) => {
    if (item.key === undefined) return;
    if (typeof item.key !== "string" || item.key.length === 0) {
      throw new TypeError(`${label}.key must be a non-empty string`);
    }
    if (knownKeys.has(item.key)) {
      throw new RangeError(`duplicate item key: ${item.key}`);
    }
    knownKeys.add(item.key);
  };

  for (let i = 0; i < initialItems.length; i += 1) {
    register(initialItems[i], `initial.items[${i}]`);
  }
  for (let i = 0; i < firstStep.length; i += 1) {
    register(firstStep[i], `firstStep[${i}]`);
  }

  const changesByKey = new Map<string, BetweenStepChange>();
  for (let i = 0; i < betweenSteps.length; i += 1) {
    const change = betweenSteps[i];
    if (typeof change.key !== "string" || change.key.length === 0) {
      throw new TypeError(`betweenSteps[${i}].key must be a non-empty string`);
    }
    if (!knownKeys.has(change.key)) {
      throw new RangeError(`unknown betweenSteps key: ${change.key}`);
    }
    if (changesByKey.has(change.key)) {
      throw new RangeError(`duplicate betweenSteps key: ${change.key}`);
    }
    nonNegativeFinite(`betweenSteps[${i}].tokens`, change.tokens);
    if (change.residentTokens !== undefined) {
      nonNegativeFinite(
        `betweenSteps[${i}].residentTokens`,
        change.residentTokens,
      );
    }
    if (
      change.definitionInContext !== undefined &&
      typeof change.definitionInContext !== "boolean"
    ) {
      throw new TypeError(
        `betweenSteps[${i}].definitionInContext must be a boolean`,
      );
    }
    if (
      change.inContext !== undefined &&
      typeof change.inContext !== "boolean"
    ) {
      throw new TypeError(`betweenSteps[${i}].inContext must be a boolean`);
    }
    if (change.loaded !== undefined && typeof change.loaded !== "boolean") {
      throw new TypeError(`betweenSteps[${i}].loaded must be a boolean`);
    }
    changesByKey.set(change.key, change);
  }
  return changesByKey;
}

function applyChangeForUnchangedCapacity(
  item: SplitLoadItem,
  wasResidentAtFirstMeasurement: boolean,
  change: BetweenStepChange | undefined,
): LoadItem {
  const base = stripKey(item);
  if (!wasResidentAtFirstMeasurement) {
    base.resident = false;
    delete base.residentTokens;
  }
  if (!change) return base;

  const updated: LoadItem = {
    ...base,
    tokens: change.tokens,
  };
  if (wasResidentAtFirstMeasurement) {
    // Preserve the token count measured at the initial reading when capacity is replayed unchanged.
    updated.resident = true;
    updated.residentTokens = item.residentTokens ?? item.tokens;
  } else {
    updated.resident = false;
    delete updated.residentTokens;
  }
  if (change.definitionInContext !== undefined) {
    updated.definitionInContext = change.definitionInContext;
  }
  if (change.inContext !== undefined) {
    updated.inContext = change.inContext;
  }
  if (change.loaded !== undefined) {
    updated.loaded = change.loaded;
  }
  return updated;
}

function applyChangeForSecondReading(
  item: SplitLoadItem,
  change: BetweenStepChange | undefined,
): LoadItem {
  const updated = stripKey(item);
  if (change) {
    updated.tokens = change.tokens;
    if (change.definitionInContext !== undefined) {
      updated.definitionInContext = change.definitionInContext;
    }
    if (change.inContext !== undefined) {
      updated.inContext = change.inContext;
    }
    if (change.loaded !== undefined) {
      updated.loaded = change.loaded;
    }
  }

  if (isPresentInContext(updated)) {
    updated.resident = true;
    if (change?.residentTokens !== undefined) {
      updated.residentTokens = change.residentTokens;
    } else {
      // Omitting residentTokens tells calculateLoadScore to use updated.tokens at the new reading.
      delete updated.residentTokens;
    }
  } else {
    updated.resident = false;
    delete updated.residentTokens;
  }
  return updated;
}

function markProposedAfterMeasurement(item: SplitLoadItem): LoadItem {
  const result = stripKey(item);
  result.resident = false;
  delete result.residentTokens;
  return result;
}

/**
 * Compares loading proposed items in one step against splitting them across two
 * steps with an intervening free-space reading. Also replays the split load
 * under the unchanged initial capacity to isolate the effect of the new reading.
 *
 * Never infers free space from elapsed conversation and never recommends a load.
 */
export function compareSplitLoad(
  input: SplitLoadComparisonInput,
): SplitLoadComparison {
  if (input.secondFreeContext !== undefined) {
    nonNegativeFinite("secondFreeContext", input.secondFreeContext);
  }
  const betweenSteps = input.betweenSteps ?? [];
  const changesByKey = validateAndIndexKeys(
    input.initial.items,
    input.firstStep,
    betweenSteps,
  );
  const initialContext = buildContextBase(input.initial);

  // Path 1: single load under the initial measurement.
  const singleItems: LoadItem[] = [
    ...input.initial.items.map(stripKey),
    ...input.firstStep.map(markProposedAfterMeasurement),
    ...input.secondStep.map(markProposedAfterMeasurement),
  ];
  const singleLoad = toOutcome({ ...initialContext, items: singleItems });

  // Step 1 of the split load, before any between-step change or second reading.
  const stepOneItems: LoadItem[] = [
    ...input.initial.items.map(stripKey),
    ...input.firstStep.map(markProposedAfterMeasurement),
  ];
  const splitStepOne = toOutcome({ ...initialContext, items: stepOneItems });

  // Path 2: split load replayed with unchanged initial capacity (isolates the new reading).
  const unchangedItems: LoadItem[] = [
    ...input.initial.items.map((item) =>
      applyChangeForUnchangedCapacity(
        item,
        item.resident === true,
        item.key !== undefined ? changesByKey.get(item.key) : undefined,
      ),
    ),
    ...input.firstStep.map((item) =>
      applyChangeForUnchangedCapacity(
        item,
        false,
        item.key !== undefined ? changesByKey.get(item.key) : undefined,
      ),
    ),
    ...input.secondStep.map(markProposedAfterMeasurement),
  ];
  const splitUnchangedCapacity = toOutcome({
    ...initialContext,
    items: unchangedItems,
  });

  // Path 3: split load using the intervening free-space reading, or unknown if omitted.
  const secondReadingItems: LoadItem[] = [
    ...input.initial.items.map((item) =>
      applyChangeForSecondReading(
        item,
        item.key !== undefined ? changesByKey.get(item.key) : undefined,
      ),
    ),
    ...input.firstStep.map((item) =>
      applyChangeForSecondReading(
        item,
        item.key !== undefined ? changesByKey.get(item.key) : undefined,
      ),
    ),
    ...input.secondStep.map(markProposedAfterMeasurement),
  ];

  const secondContext: Omit<LoadScoreInput, "items"> = {};
  if (input.secondFreeContext !== undefined) {
    secondContext.freeContext = input.secondFreeContext;
  }
  if (initialContext.residentTokens !== undefined) {
    secondContext.residentTokens = initialContext.residentTokens;
  }
  if (initialContext.residentCount !== undefined) {
    secondContext.residentCount = initialContext.residentCount;
  }
  if (initialContext.multiplier !== undefined) {
    secondContext.multiplier = initialContext.multiplier;
  }
  const splitWithNewReading = toOutcome({
    ...secondContext,
    items: secondReadingItems,
  });

  return {
    singleLoad,
    splitStepOne,
    splitUnchangedCapacity,
    splitWithNewReading,
    totalDifference: compareOutcomes(singleLoad, splitWithNewReading),
    measurementEffect: compareOutcomes(
      splitUnchangedCapacity,
      splitWithNewReading,
    ),
    stepChangeEffect: compareOutcomes(singleLoad, splitUnchangedCapacity),
  };
}
