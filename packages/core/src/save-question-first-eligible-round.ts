import {
  addedItems,
  compareItems,
  completedRoundPrefix,
} from "./save-question-timing.ts";
import type { ItemRef, SessionEvent } from "./session-events.ts";

export type SaveQuestionFirstEligibleRound = {
  items: ItemRef[];
  afterRounds: number;
  completedRounds: number;
  /** Earliest completed round where this current set met the timing threshold. */
  firstEligibleRound: number | null;
  /** Start of the current continuous eligible run, if the set is eligible now. */
  latestUninterruptedRunStartRound: number | null;
};

function sameSet(left: readonly ItemRef[], right: readonly ItemRef[]): boolean {
  return (
    left.length === right.length &&
    left.every(
      (item, index) =>
        item.kind === right[index].kind && item.id === right[index].id,
    )
  );
}

/** Explain when the current independently added set first qualified, using completed rounds only. */
export function explainSaveQuestionFirstEligibleRound(o: {
  events: readonly SessionEvent[];
  beltItems: readonly ItemRef[];
  afterRounds?: number;
}): SaveQuestionFirstEligibleRound {
  const afterRounds = o.afterRounds ?? 2;
  if (!Number.isSafeInteger(afterRounds) || afterRounds < 1) {
    throw new RangeError("afterRounds must be a positive integer");
  }

  const events = completedRoundPrefix(o.events);
  const boundaries: number[] = [];
  for (let index = 0; index < events.length; index++) {
    if (events[index].type === "round-end") boundaries.push(index);
  }
  const completedRounds = boundaries.length;
  const items = addedItems(events, o.beltItems).sort(compareItems);
  const eligibleNow = items.length >= 2 && completedRounds >= afterRounds;
  const setAtRound: boolean[] = [];
  let firstEligibleRound: number | null = null;

  for (let roundIndex = 0; roundIndex < boundaries.length; roundIndex++) {
    const prefix = events.slice(0, boundaries[roundIndex] + 1);
    const matches = sameSet(addedItems(prefix, o.beltItems), items);
    const eligible =
      matches && items.length >= 2 && roundIndex + 1 >= afterRounds;
    setAtRound.push(eligible);
    if (eligible && firstEligibleRound === null) {
      firstEligibleRound = roundIndex + 1;
    }
  }

  let latestUninterruptedRunStartRound: number | null = null;
  if (eligibleNow) {
    latestUninterruptedRunStartRound = completedRounds;
    while (
      latestUninterruptedRunStartRound > 1 &&
      setAtRound[latestUninterruptedRunStartRound - 2]
    ) {
      latestUninterruptedRunStartRound--;
    }
  }

  return {
    items,
    afterRounds,
    completedRounds,
    firstEligibleRound,
    latestUninterruptedRunStartRound,
  };
}
