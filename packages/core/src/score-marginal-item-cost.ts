import {
  calculateLoadScore,
  type LoadScoreInput,
  type LoadScore,
} from "./load-score.ts";

export type MarginalItemScoreRow = {
  /** Input array position, or null for the aggregate of omitted resident items. */
  position: number | null;
  /** Tokens contributing to the score at this measurement. */
  tokens: number;
  /** The half point contributed by each counted item. */
  itemCountContribution: number;
  /** This row's share of the context term, or null when capacity is unknown. */
  contextContribution: number | null;
  /** Sum of this row's terms, or null when capacity is unknown. */
  totalContribution: number | null;
  /** The unchanged capacity used for every row. */
  contextCapacity: number | null;
};

export type MarginalItemScoreBreakdown = {
  /** Authoritative total, display, and level from calculateLoadScore. */
  score: LoadScore;
  rows: MarginalItemScoreRow[];
};

function contextShare(tokens: number, capacity: number, multiplier: number) {
  const scaledTokens = multiplier * 50 * tokens;
  return Number.isFinite(scaledTokens)
    ? scaledTokens / capacity
    : (tokens / capacity) * multiplier * 50;
}

/** Explain the measured score as per-item contributions without simulating loads. */
export function breakdownLoadScore(
  input: LoadScoreInput,
): MarginalItemScoreBreakdown {
  const score = calculateLoadScore(input);
  const rows: MarginalItemScoreRow[] = [];
  const multiplier = input.multiplier ?? 5;

  for (const [position, item] of input.items.entries()) {
    const present =
      item.inContext !== false &&
      (item.loaded || item.resident || item.inContext) &&
      !(item.kind === "tool" && item.definitionInContext === false);
    if (!present) continue;

    const contextContribution =
      score.contextCapacity === null || score.contextCapacity === 0
        ? null
        : contextShare(item.tokens, score.contextCapacity, multiplier);
    rows.push({
      position,
      tokens: item.tokens,
      itemCountContribution: 0.5,
      contextContribution,
      totalContribution:
        contextContribution === null ? null : 0.5 + contextContribution,
      contextCapacity: score.contextCapacity,
    });
  }

  const residentCount = input.residentCount ?? 0;
  if (residentCount > 0) {
    const tokens = input.residentTokens ?? 0;
    const contextContribution =
      score.contextCapacity === null || score.contextCapacity === 0
        ? null
        : contextShare(tokens, score.contextCapacity, multiplier);
    rows.push({
      position: null,
      tokens,
      itemCountContribution: residentCount / 2,
      contextContribution,
      totalContribution:
        contextContribution === null
          ? null
          : residentCount / 2 + contextContribution,
      contextCapacity: score.contextCapacity,
    });
  }

  return { score, rows };
}
