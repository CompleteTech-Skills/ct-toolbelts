import type { SaveMemory, SaveDecision } from "./save-question-timing.ts";
import {
  addedItems,
  compareItems,
  completedRoundPrefix,
} from "./save-question-timing.ts";
import type { ItemRef, SessionEvent } from "./session-events.ts";

export type SaveQuestionRoundBreakdown = {
  candidates: ItemRef[];
  automatic: ItemRef[];
  belt: ItemRef[];
  unloaded: ItemRef[];
};

export type SaveQuestionRoundExplanation = {
  /** This is the timing decision, not evidence that a UI prompt was shown. */
  decision: SaveDecision;
  promptStatus: "not-recorded";
  completedRounds: number;
  breakdown: SaveQuestionRoundBreakdown;
};

function key(item: ItemRef): string {
  return `${item.kind}\0${item.id}`;
}

function sorted(items: Map<string, ItemRef>): ItemRef[] {
  return [...items.values()].sort(compareItems);
}

/** Explain the current timing decision without claiming a prompt was presented or writing memory. */
export async function explainSaveQuestionRound(o: {
  memory: Pick<SaveMemory, "shouldAsk">;
  project: string;
  events: readonly SessionEvent[];
  beltItems: readonly ItemRef[];
  afterRounds?: number;
}): Promise<SaveQuestionRoundExplanation> {
  const events = completedRoundPrefix(o.events);
  const decision = await o.memory.shouldAsk({
    project: o.project,
    events,
    beltItems: o.beltItems,
    ...(o.afterRounds !== undefined ? { afterRounds: o.afterRounds } : {}),
  });
  const beltKeys = new Set(o.beltItems.map(key));
  const automatic = new Map<string, ItemRef>();
  const unloaded = new Map<string, ItemRef>();
  const userSeen = new Map<string, ItemRef>();
  const candidates = addedItems(events, o.beltItems);
  const candidateKeys = new Set(candidates.map(key));

  for (const event of events) {
    if (event.type === "load") {
      const itemKey = key(event.item);
      if (event.cause === "user") {
        if (
          (event.item.kind === "skill" || event.item.kind === "tool") &&
          !beltKeys.has(itemKey)
        ) {
          userSeen.set(itemKey, event.item);
        }
        automatic.delete(itemKey);
        unloaded.delete(itemKey);
      } else {
        unloaded.delete(itemKey);
        if (
          (event.item.kind === "skill" || event.item.kind === "tool") &&
          !beltKeys.has(itemKey)
        ) {
          automatic.set(itemKey, event.item);
        }
      }
    } else if (event.type === "unload") {
      const itemKey = key(event.item);
      if (userSeen.has(itemKey)) unloaded.set(itemKey, event.item);
      automatic.delete(itemKey);
    }
  }

  const belt = new Map(
    o.beltItems.map((item) => [key(item), { kind: item.kind, id: item.id }]),
  );

  return {
    decision,
    promptStatus: "not-recorded",
    completedRounds: events.reduce(
      (count, event) => count + (event.type === "round-end" ? 1 : 0),
      0,
    ),
    breakdown: {
      candidates,
      automatic: sorted(
        new Map(
          [...automatic].filter(([itemKey]) => !candidateKeys.has(itemKey)),
        ),
      ),
      belt: sorted(belt),
      unloaded: sorted(unloaded),
    },
  };
}
