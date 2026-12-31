import {
  calculateLoadScore,
  type LoadItem,
  type LoadScoreInput,
} from "./load-score.ts";

export const DISPLAYED_SCORE_THRESHOLDS = [25, 50, 75] as const;

export type ScoreGroup = {
  id: string;
  items: readonly LoadItem[];
};

export type ScoreGroupOrderBound = {
  threshold: (typeof DISPLAYED_SCORE_THRESHOLDS)[number];
  status: "possible" | "impossible" | "unknown";
  earliest: { prefixLength: number; order: string[] } | null;
  latest: { prefixLength: number; order: string[] } | null;
};

/** Bound the first displayed warning prefix while keeping the measurement fixed. */
export function calculateScoreGroupOrderBounds(
  initial: LoadScoreInput,
  groups: readonly ScoreGroup[],
): ScoreGroupOrderBound[] {
  const initialScore = calculateLoadScore(initial);
  const ids = new Set<string>();
  for (const group of groups) {
    if (!group.id || ids.has(group.id)) {
      throw new RangeError("group ids must be non-empty and unique");
    }
    ids.add(group.id);
  }

  if (
    initialScore.contextCapacity === null ||
    initialScore.contextCapacity === 0
  ) {
    return DISPLAYED_SCORE_THRESHOLDS.map((threshold) => ({
      threshold,
      status: "unknown",
      earliest: null,
      latest: null,
    }));
  }

  const contribution = (group: ScoreGroup): number => {
    const score = calculateLoadScore({
      ...initial,
      items: [...initial.items, ...group.items],
    });
    return (score.rawScore! - initialScore.rawScore!) * 2;
  };
  const byContribution = (a: ScoreGroup, b: ScoreGroup): number =>
    contribution(a) - contribution(b) ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const ascending = [...groups].sort(byContribution);
  const descending = [...groups].sort((a, b) => byContribution(b, a));
  const reaches = (ordered: readonly ScoreGroup[], threshold: number) => {
    for (let count = 0; count <= ordered.length; count += 1) {
      const score = calculateLoadScore({
        ...initial,
        items: [
          ...initial.items,
          ...ordered.slice(0, count).flatMap((group) => group.items),
        ],
      });
      if (Number(score.display) >= threshold) return count;
    }
    return null;
  };

  return DISPLAYED_SCORE_THRESHOLDS.map((threshold) => {
    const base = Number(initialScore.display);
    if (base >= threshold) {
      return {
        threshold,
        status: "possible",
        earliest: { prefixLength: 0, order: [] },
        latest: { prefixLength: 0, order: [] },
      };
    }
    const minCount = reaches(descending, threshold);
    if (minCount === null) {
      return { threshold, status: "impossible", earliest: null, latest: null };
    }
    const maxCount = reaches(ascending, threshold)!;
    return {
      threshold,
      status: "possible",
      earliest: {
        prefixLength: minCount,
        order: descending.map(({ id }) => id),
      },
      latest: { prefixLength: maxCount, order: ascending.map(({ id }) => id) },
    };
  });
}
