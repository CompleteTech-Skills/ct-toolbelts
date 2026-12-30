import type { ItemRef, SessionEvent } from "./session-events.ts";

export type SessionEventLifetime = {
  item: ItemRef;
  loadRound: number;
  cause: "user" | "automatic";
  firstUseRound: number | null;
  unloadRound: number | null;
};

function key(item: ItemRef): string {
  return `${item.kind}\0${item.id}`;
}

/** Summarize each recorded load as a lifetime, preserving event sequence order. */
export function summarizeSessionEventLifetimes(
  events: readonly SessionEvent[],
): SessionEventLifetime[] {
  const lifetimes: SessionEventLifetime[] = [];
  const active = new Map<string, SessionEventLifetime>();

  for (const event of events) {
    if (event.type === "load") {
      const lifetime: SessionEventLifetime = {
        item: { kind: event.item.kind, id: event.item.id },
        loadRound: event.round,
        cause: event.cause,
        firstUseRound: null,
        unloadRound: null,
      };
      lifetimes.push(lifetime);
      active.set(key(event.item), lifetime);
    } else if (event.type === "use") {
      const lifetime = active.get(key(event.item));
      if (lifetime && lifetime.firstUseRound === null)
        lifetime.firstUseRound = event.round;
    } else if (event.type === "unload") {
      const itemKey = key(event.item);
      const lifetime = active.get(itemKey);
      if (lifetime) {
        lifetime.unloadRound = event.round;
        active.delete(itemKey);
      }
    }
  }

  return lifetimes;
}
