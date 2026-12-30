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
  const active = new Map<string, SessionEventLifetime[]>();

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
      const itemKey = key(event.item);
      const itemLifetimes = active.get(itemKey) ?? [];
      itemLifetimes.push(lifetime);
      active.set(itemKey, itemLifetimes);
    } else if (event.type === "use") {
      const itemLifetimes = active.get(key(event.item));
      const lifetime = itemLifetimes?.at(-1);
      if (lifetime && lifetime.firstUseRound === null)
        lifetime.firstUseRound = event.round;
    } else if (event.type === "unload") {
      const itemKey = key(event.item);
      const itemLifetimes = active.get(itemKey);
      if (itemLifetimes) {
        for (const lifetime of itemLifetimes) {
          lifetime.unloadRound = event.round;
        }
        active.delete(itemKey);
      }
    }
  }

  return lifetimes;
}
