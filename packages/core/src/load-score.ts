export type LoadItem = {
  kind: 'skill' | 'tool';
  tokens: number;
  loaded: boolean;
  /** A tool contributes only after its definition enters the model context. */
  definitionInContext?: boolean;
};

export type LoadScoreInput = {
  items: readonly LoadItem[];
  /** Total context capacity, used when scoring at the start of a session. */
  totalContext?: number;
  /** Free context before this load, used later in a session. */
  freeContext?: number;
  /** Tokens already resident in context when freeContext is supplied. */
  residentLoadTokens?: number;
  multiplier?: number;
};

export type LoadScoreLevel = 'good' | 'warning' | 'slow-down' | 'strong-warning';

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

function roundHalfUpToTenth(value: number): number {
  return Math.floor(value * 10 + 0.5 + Number.EPSILON * Math.max(1, value * 10)) / 10;
}

export function calculateLoadScore(input: LoadScoreInput): LoadScore {
  const multiplier = nonNegativeFinite('multiplier', input.multiplier ?? 5);
  let itemCount = 0;
  let itemTokens = 0;

  for (const item of input.items) {
    const tokens = nonNegativeFinite('item tokens', item.tokens);
    if (!item.loaded || (item.kind === 'tool' && !item.definitionInContext)) continue;
    itemCount += 1;
    itemTokens += tokens;
  }

  const laterSession = input.freeContext !== undefined;
  const contextCapacity = input.totalContext !== undefined
    ? nonNegativeFinite('totalContext', input.totalContext)
    : laterSession
      ? nonNegativeFinite('freeContext', input.freeContext!) + nonNegativeFinite('residentLoadTokens', input.residentLoadTokens ?? 0)
      : null;

  const tokensUsed = itemTokens + (laterSession ? nonNegativeFinite('residentLoadTokens', input.residentLoadTokens ?? 0) : 0);
  if (contextCapacity === null || contextCapacity === 0) {
    return {
      itemCount,
      tokensUsed,
      contextCapacity,
      percentUsed: null,
      rawScore: null,
      display: 'unknown',
      level: null,
    };
  }

  const percentUsed = tokensUsed / contextCapacity * 100;
  const rawScore = (itemCount + multiplier * percentUsed) / 2;
  const displayedScore = roundHalfUpToTenth(rawScore);
  const level: LoadScoreLevel = displayedScore >= 75
    ? 'strong-warning'
    : displayedScore >= 50
      ? 'slow-down'
      : displayedScore >= 25
        ? 'warning'
        : 'good';

  return {
    itemCount,
    tokensUsed,
    contextCapacity,
    percentUsed,
    rawScore,
    display: displayedScore.toFixed(1).replace(/\.0$/, ''),
    level,
  };
}
