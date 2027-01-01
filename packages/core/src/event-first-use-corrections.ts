import type { SessionEventReader } from "./event-consumer-catchup.ts";
import { summarizeUnusedLoadHistory } from "./event-unused-load-history.ts";
import {
  getRoundCatchupCorrections,
  type RoundCatchupCorrections,
} from "./round-catchup-corrections.ts";
import type { ItemRef, LoadCause, SessionEvent } from "./session-events.ts";

export type FirstUseOriginRecord = {
  readonly item: ItemRef;
  readonly cause: LoadCause;
  readonly loadedRound: number;
  readonly usedRound: number;
  readonly usedTime: string;
  readonly completed: boolean;
};

export type FirstUseCorrectionReason =
  "unfinished-first-use" | "removed-by-rewrite";

export type FirstUseCorrection = {
  readonly item: ItemRef;
  readonly cause: LoadCause;
  readonly loadedRound: number;
  readonly usedRound: number;
  readonly usedTime: string;
  readonly reason: FirstUseCorrectionReason;
  readonly previousCompleted: boolean;
};

export type EventFirstUseCorrections = {
  readonly checkpoint: readonly SessionEvent[];
  readonly rebuildRequired: boolean;
  readonly catchup: RoundCatchupCorrections;
  readonly previousCompletedRounds: number;
  readonly currentCompletedRounds: number;
  readonly reopenedRounds: readonly number[];
  readonly previousUses: readonly FirstUseOriginRecord[];
  readonly currentUses: readonly FirstUseOriginRecord[];
  readonly unfinished: readonly FirstUseCorrection[];
  readonly removed: readonly FirstUseCorrection[];
  readonly corrections: readonly FirstUseCorrection[];
  readonly added: readonly FirstUseOriginRecord[];
  readonly completedUses: readonly FirstUseOriginRecord[];
  readonly unresolved: readonly FirstUseOriginRecord[];
};

type KeyedUse = {
  readonly key: string;
  readonly record: FirstUseOriginRecord;
};

function baseUseKey(record: FirstUseOriginRecord): string {
  return `${record.usedRound}\0${record.item.kind}\0${record.item.id}\0${record.cause}\0${record.loadedRound}`;
}

function projectFirstUseOrigins(events: readonly SessionEvent[]): {
  readonly completedRounds: number;
  readonly uses: readonly FirstUseOriginRecord[];
} {
  const history = summarizeUnusedLoadHistory(events);
  const uses: FirstUseOriginRecord[] = [];
  for (const lifetime of history.lifetimes) {
    if (lifetime.usedRound === null || lifetime.usedTime === null) continue;
    uses.push(
      Object.freeze({
        item: Object.freeze({
          kind: lifetime.item.kind,
          id: lifetime.item.id,
        }),
        cause: lifetime.cause,
        loadedRound: lifetime.loadedRound,
        usedRound: lifetime.usedRound,
        usedTime: lifetime.usedTime,
        completed: lifetime.usedRound <= history.completedRounds,
      }),
    );
  }
  return Object.freeze({
    completedRounds: history.completedRounds,
    uses: Object.freeze(uses),
  });
}

function keyUses(uses: readonly FirstUseOriginRecord[]): KeyedUse[] {
  const counts = new Map<string, number>();
  return uses.map((record) => {
    const base = baseUseKey(record);
    const occurrence = counts.get(base) ?? 0;
    counts.set(base, occurrence + 1);
    return {
      key: `${base}\0${occurrence}`,
      record,
    };
  });
}

function toCorrection(
  record: FirstUseOriginRecord,
  reason: FirstUseCorrectionReason,
): FirstUseCorrection {
  return Object.freeze({
    item: record.item,
    cause: record.cause,
    loadedRound: record.loadedRound,
    usedRound: record.usedRound,
    usedTime: record.usedTime,
    reason,
    previousCompleted: record.completed,
  });
}

/**
 * Combine round catch-up corrections with first-use origin projections to
 * identify previously reported uses that became unfinished or were removed
 * when a completed round reopens or history is rewritten.
 */
export async function getEventFirstUseCorrections(o: {
  events: SessionEventReader;
  checkpoint?: readonly SessionEvent[];
}): Promise<EventFirstUseCorrections> {
  const previousEvents = o.checkpoint ?? [];
  const previous = projectFirstUseOrigins(previousEvents);
  const catchup = await getRoundCatchupCorrections({
    events: o.events,
    checkpoint: previousEvents,
  });
  const current = projectFirstUseOrigins(catchup.checkpoint);

  const previousKeyed = keyUses(previous.uses);
  const currentKeyed = keyUses(current.uses);
  const previousByKey = new Map(
    previousKeyed.map((entry) => [entry.key, entry.record]),
  );
  const currentByKey = new Map(
    currentKeyed.map((entry) => [entry.key, entry.record]),
  );

  const unfinished: FirstUseCorrection[] = [];
  const removed: FirstUseCorrection[] = [];
  const corrections: FirstUseCorrection[] = [];
  const added: FirstUseOriginRecord[] = [];

  for (const entry of previousKeyed) {
    const next = currentByKey.get(entry.key);
    if (!next) {
      const correction = toCorrection(entry.record, "removed-by-rewrite");
      removed.push(correction);
      corrections.push(correction);
    } else if (entry.record.completed && !next.completed) {
      const correction = toCorrection(entry.record, "unfinished-first-use");
      unfinished.push(correction);
      corrections.push(correction);
    }
  }

  for (const entry of currentKeyed) {
    if (!previousByKey.has(entry.key)) {
      added.push(entry.record);
    }
  }

  const reopenedRounds = catchup.revised
    .filter((entry) => entry.previous.completed && !entry.current.completed)
    .map((entry) => entry.round);

  const completedUses = current.uses.filter((use) => use.completed);
  const unresolved = current.uses.filter((use) => !use.completed);

  return Object.freeze({
    checkpoint: catchup.checkpoint,
    rebuildRequired: catchup.rebuildRequired,
    catchup,
    previousCompletedRounds: previous.completedRounds,
    currentCompletedRounds: current.completedRounds,
    reopenedRounds: Object.freeze(reopenedRounds),
    previousUses: previous.uses,
    currentUses: current.uses,
    unfinished: Object.freeze(unfinished),
    removed: Object.freeze(removed),
    corrections: Object.freeze(corrections),
    added: Object.freeze(added),
    completedUses: Object.freeze(completedUses),
    unresolved: Object.freeze(unresolved),
  });
}
