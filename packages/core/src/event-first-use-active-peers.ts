import { projectRoundOverlapHistory } from "./event-round-overlap-history.ts";
import type { ActiveItemOverlapEntry } from "./event-round-overlap-history.ts";
import type { ItemRef, LoadCause, SessionEvent } from "./session-events.ts";

export type FirstUseActivePeers = {
  readonly eventPosition: number;
  readonly item: ItemRef;
  readonly cause: LoadCause;
  readonly loadedAt: number;
  readonly loadedRound: number;
  readonly round: number;
  readonly peersUsed: readonly ActiveItemOverlapEntry[];
  readonly peersUnused: readonly ActiveItemOverlapEntry[];
};

function itemKey(item: ItemRef): string {
  return `${item.kind}\0${item.id}`;
}

/**
 * Join each load lifetime's first use to the other items present at that event
 * position. Peer use status is based on earlier uses in the same active load
 * lifetime; span metadata supplies each peer's original cause and round.
 */
export function queryFirstUseActivePeers(
  events: readonly SessionEvent[],
): readonly FirstUseActivePeers[] {
  const history = projectRoundOverlapHistory(events);
  const spans = history.rounds
    .flatMap((round) => round.spans)
    .concat(history.openRound?.spans ?? []);
  const used = new Set<string>();
  const active = new Map<string, ActiveItemOverlapEntry>();
  const output: FirstUseActivePeers[] = [];
  let spanIndex = 0;

  for (let position = 0; position < events.length; position += 1) {
    const event = events[position]!;
    if (event.type === "load") {
      const key = itemKey(event.item);
      if (!active.has(key)) {
        active.set(
          key,
          Object.freeze({
            item: Object.freeze({ ...event.item }),
            cause: event.cause,
            loadedAt: position,
            loadedRound: event.round,
            carriedFromPreviousRound: false,
          }),
        );
      }
      continue;
    }
    if (event.type === "unload") {
      const key = itemKey(event.item);
      active.delete(key);
      used.delete(key);
      continue;
    }
    if (event.type !== "use") continue;

    const targetKey = itemKey(event.item);
    if (!used.has(targetKey)) {
      while (
        spanIndex < spans.length &&
        spans[spanIndex]!.endPosition <= position
      ) {
        spanIndex += 1;
      }
      const span = spans[spanIndex];
      if (
        !span ||
        span.startPosition > position ||
        position >= span.endPosition ||
        !span.active.some((entry) => itemKey(entry.item) === targetKey)
      ) {
        throw new TypeError("Inconsistent session event projections");
      }
      const peers = span.active.filter(
        (entry) => itemKey(entry.item) !== targetKey,
      );
      output.push(
        Object.freeze({
          eventPosition: position,
          item: Object.freeze({ ...event.item }),
          cause: active.get(targetKey)!.cause,
          loadedAt: active.get(targetKey)!.loadedAt,
          loadedRound: active.get(targetKey)!.loadedRound,
          round: event.round,
          peersUsed: Object.freeze(
            peers.filter((peer) => used.has(itemKey(peer.item))),
          ),
          peersUnused: Object.freeze(
            peers.filter((peer) => !used.has(itemKey(peer.item))),
          ),
        }),
      );
    }
    used.add(targetKey);
  }

  return Object.freeze(output);
}
