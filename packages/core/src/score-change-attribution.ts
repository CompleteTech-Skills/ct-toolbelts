import {
  calculateLoadScore,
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

function scoreDimensions(value: Dimensions): LoadScore {
  const countAdjustment =
    value.itemCount === 0 && value.tokensUsed > 0 ? -1 : 0;
  const itemCount = countAdjustment === -1 ? 1 : value.itemCount;
  const items = Array.from({ length: itemCount }, (_, index) => ({
    kind: "skill" as const,
    tokens: index === 0 ? value.tokensUsed : 0,
    loaded: true,
  }));
  return calculateLoadScore(
    {
      items,
      totalContext: value.capacity,
      multiplier: value.multiplier,
    },
    countAdjustment,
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
  let priorScore: number = beforeRawScore;
  const components = stages.map((stage, index) => {
    const nextScore = scoreDimensions(stage).rawScore;
    if (nextScore === null) {
      throw new Error("intermediate score unexpectedly became unavailable");
    }
    const component = {
      name: names[index],
      delta: nextScore - priorScore,
      fromScore: priorScore,
      toScore: nextScore,
    };
    priorScore = nextScore;
    return component;
  });

  return {
    before,
    after,
    components,
    crossedLevels: crossedLevels(before, after),
  };
}
