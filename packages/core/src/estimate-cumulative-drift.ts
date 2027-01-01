import {
  compareItemEstimates,
  type ItemSizeObservation,
} from "./item-estimate-comparison.ts";

/** An expansion adds or replaces an item's current observation in a session. */
export type CumulativeDriftExpansion = {
  sessionId: string;
  label: string;
  type: "expand";
  observation: ItemSizeObservation;
};

/** A release unloads an item while its text can remain in session context. */
export type CumulativeDriftRelease = {
  sessionId: string;
  label: string;
  type: "release";
  id: string;
};

/** A removal deletes an unloaded item's text from the session context. */
export type CumulativeDriftRemoval = {
  sessionId: string;
  label: string;
  type: "remove";
  id: string;
};

export type CumulativeDriftUpdate =
  CumulativeDriftExpansion | CumulativeDriftRelease | CumulativeDriftRemoval;

export type CumulativeDriftSnapshot = {
  index: number;
  sessionId: string;
  label: string;
  status: "measured" | "unknown";
  itemCount: number;
  measuredItemCount: number;
  unknownItemCount: number;
  estimatedTokens: number;
  measuredTokens: number | null;
  /** Estimated total minus measured total when every active item is measured. */
  signedDifference: number | null;
};

export type CumulativeDriftInterval = {
  sessionId: string;
  direction: "overestimation" | "underestimation";
  startIndex: number;
  startLabel: string;
  endIndex: number;
  endLabel: string;
  /** Largest absolute signed difference in this interval, retaining its sign. */
  peakSignedDifference: number;
  endedAt: { index: number; label: string };
};

export type CumulativeDriftComparison = {
  snapshots: CumulativeDriftSnapshot[];
  intervals: CumulativeDriftInterval[];
};

type ActiveInterval = {
  sessionId: string;
  direction: CumulativeDriftInterval["direction"];
  startIndex: number;
  startLabel: string;
  endIndex: number;
  endLabel: string;
  peakSignedDifference: number;
};

type SessionItemContribution = {
  estimatedTokens: number;
  measuredTokens: number | null;
  absoluteError: number | null;
  loaded: boolean;
};

type SessionState = {
  items: Map<string, SessionItemContribution>;
  measuredItemCount: number;
  unknownItemCount: number;
  estimatedTokens: number;
  measuredTokens: number;
  totalAbsoluteError: number;
};

function subtractContribution(
  state: SessionState,
  item: SessionItemContribution,
): void {
  state.estimatedTokens -= item.estimatedTokens;
  if (item.measuredTokens === null || item.absoluteError === null) {
    state.unknownItemCount -= 1;
  } else {
    state.measuredItemCount -= 1;
    state.measuredTokens -= item.measuredTokens;
    state.totalAbsoluteError -= item.absoluteError;
  }
}

function finishInterval(interval: ActiveInterval): CumulativeDriftInterval {
  return {
    ...interval,
    endedAt: { index: interval.endIndex, label: interval.endLabel },
  };
}

/**
 * Compare cumulative estimate drift across ordered context updates. Expansions
 * replace the item's checked numeric contribution, releases mark it unloaded
 * while keeping its cost, and removals drop it from session totals. Context
 * text is passed only once to compareItemEstimates on each expansion and is
 * never retained or included in the result.
 */
export function compareCumulativeDrift(
  updates: readonly CumulativeDriftUpdate[],
): CumulativeDriftComparison {
  if (!Array.isArray(updates)) {
    throw new TypeError("Updates must be an array");
  }

  const sessions = new Map<string, SessionState>();
  const intervalsBySession = new Map<string, ActiveInterval>();
  const snapshots: CumulativeDriftSnapshot[] = [];
  const intervals: CumulativeDriftInterval[] = [];

  for (let index = 0; index < updates.length; index += 1) {
    const update = updates[index];
    if (typeof update !== "object" || update === null) {
      throw new TypeError("Each update must be an object");
    }
    if (
      typeof update.sessionId !== "string" ||
      update.sessionId.trim() === ""
    ) {
      throw new TypeError("Update sessionId must be a non-empty string");
    }
    if (typeof update.label !== "string" || update.label.trim() === "") {
      throw new TypeError("Update label must be a non-empty string");
    }

    let state = sessions.get(update.sessionId);
    if (state === undefined) {
      state = {
        items: new Map(),
        measuredItemCount: 0,
        unknownItemCount: 0,
        estimatedTokens: 0,
        measuredTokens: 0,
        totalAbsoluteError: 0,
      };
      sessions.set(update.sessionId, state);
    }

    if (update.type === "expand") {
      const checked = compareItemEstimates([update.observation]).items[0];
      if (checked === undefined)
        throw new TypeError("Expansion observation is required");
      const previousItem = state.items.get(checked.id);
      const baseAbsoluteError =
        previousItem === undefined || previousItem.absoluteError === null
          ? state.totalAbsoluteError
          : state.totalAbsoluteError - previousItem.absoluteError;
      if (
        checked.status === "measured" &&
        checked.absoluteError > Number.MAX_SAFE_INTEGER - baseAbsoluteError
      ) {
        throw new RangeError(
          "Aggregate absolute error exceeds safe integer precision",
        );
      }
      if (previousItem !== undefined) {
        subtractContribution(state, previousItem);
      }
      state.items.set(checked.id, {
        estimatedTokens: checked.estimatedTokens,
        measuredTokens: checked.measuredTokens,
        absoluteError: checked.absoluteError,
        loaded: true,
      });
      state.estimatedTokens += checked.estimatedTokens;
      if (checked.status === "measured") {
        state.measuredItemCount += 1;
        state.measuredTokens += checked.measuredTokens;
        state.totalAbsoluteError += checked.absoluteError;
      } else {
        state.unknownItemCount += 1;
      }
    } else if (update.type === "release") {
      if (typeof update.id !== "string" || update.id.trim() === "") {
        throw new TypeError("Release id must be a non-empty string");
      }
      const item = state.items.get(update.id);
      if (item === undefined || !item.loaded) {
        throw new RangeError(
          "Cannot release an item that is not active in the session",
        );
      }
      item.loaded = false;
    } else if (update.type === "remove") {
      if (typeof update.id !== "string" || update.id.trim() === "") {
        throw new TypeError("Removal id must be a non-empty string");
      }
      const item = state.items.get(update.id);
      if (item === undefined || item.loaded) {
        throw new RangeError(
          "Cannot remove an item that is not released in the session",
        );
      }
      subtractContribution(state, item);
      state.items.delete(update.id);
    } else {
      throw new TypeError("Update type must be expand, release, or remove");
    }

    const measured = state.unknownItemCount === 0;
    const signedDifference = measured
      ? state.estimatedTokens - state.measuredTokens
      : null;
    const snapshot: CumulativeDriftSnapshot = {
      index,
      sessionId: update.sessionId,
      label: update.label,
      status: measured ? "measured" : "unknown",
      itemCount: state.items.size,
      measuredItemCount: state.measuredItemCount,
      unknownItemCount: state.unknownItemCount,
      estimatedTokens: state.estimatedTokens,
      measuredTokens: measured ? state.measuredTokens : null,
      signedDifference,
    };
    snapshots.push(snapshot);

    const previous = intervalsBySession.get(update.sessionId);
    const direction =
      signedDifference === null || signedDifference === 0
        ? null
        : signedDifference > 0
          ? "overestimation"
          : "underestimation";
    if (previous !== undefined && direction !== previous.direction) {
      intervals.push(finishInterval(previous));
      intervalsBySession.delete(update.sessionId);
    }
    if (direction !== null && signedDifference !== null) {
      const current = intervalsBySession.get(update.sessionId);
      if (current === undefined) {
        intervalsBySession.set(update.sessionId, {
          sessionId: update.sessionId,
          direction,
          startIndex: index,
          startLabel: update.label,
          endIndex: index,
          endLabel: update.label,
          peakSignedDifference: signedDifference,
        });
      } else {
        current.endIndex = index;
        current.endLabel = update.label;
        if (
          Math.abs(signedDifference) > Math.abs(current.peakSignedDifference)
        ) {
          current.peakSignedDifference = signedDifference;
        }
      }
    }
  }

  for (const interval of intervalsBySession.values()) {
    intervals.push(finishInterval(interval));
  }
  intervals.sort((left, right) => left.startIndex - right.startIndex);
  return { snapshots, intervals };
}
