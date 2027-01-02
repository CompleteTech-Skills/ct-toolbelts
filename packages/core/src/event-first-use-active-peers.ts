import {
  snapshotActiveItem,
  walkActiveLoads,
} from "./event-round-overlap-history.ts";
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

/**
 * Report peers in original load order at the first use of each lifetime.
 * Only first uses scan the active map, so work scales with the number of
 * events plus the number of peers returned.
 */
export function queryFirstUseActivePeers(
  events: readonly SessionEvent[],
): readonly FirstUseActivePeers[] {
  const output: FirstUseActivePeers[] = [];
  walkActiveLoads(events, {
    firstUse(eventPosition, round, active, target) {
      const peersUsed: ActiveItemOverlapEntry[] = [];
      const peersUnused: ActiveItemOverlapEntry[] = [];
      for (const peer of active.values()) {
        if (peer === target) continue;
        const peers = peer.used ? peersUsed : peersUnused;
        peers.push(snapshotActiveItem(peer, round));
      }
      output.push(
        Object.freeze({
          eventPosition,
          item: target.item,
          cause: target.cause,
          loadedAt: target.loadedAt,
          loadedRound: target.loadedRound,
          round,
          peersUsed: Object.freeze(peersUsed),
          peersUnused: Object.freeze(peersUnused),
        }),
      );
    },
  });
  return Object.freeze(output);
}
