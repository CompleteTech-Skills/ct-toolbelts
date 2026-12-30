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

type SessionItem = { observation: ItemSizeObservation; loaded: boolean };

function finishInterval(interval: ActiveInterval): CumulativeDriftInterval {
  return {
    ...interval,
    endedAt: { index: interval.endIndex, label: interval.endLabel },
  };
}

/**
 * Compare cumulative estimate drift across ordered context updates. Expansions
 * replace the item's observation, releases mark it unloaded, and removals drop
 * its text from context. Context text is passed only to compareItemEstimates
 * and is never included in the result.
 */
export function compareCumulativeDrift(
  updates: readonly CumulativeDriftUpdate[],
): CumulativeDriftComparison {
  if (!Array.isArray(updates)) {
    throw new TypeError("Updates must be an array");
  }

  const itemsBySession = new Map<string, Map<string, SessionItem>>();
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

    let items = itemsBySession.get(update.sessionId);
    if (items === undefined) {
      items = new Map();
      itemsBySession.set(update.sessionId, items);
    }

    if (update.type === "expand") {
      const checked = compareItemEstimates([update.observation]).items[0];
      if (checked === undefined)
        throw new TypeError("Expansion observation is required");
      items.set(checked.id, { observation: update.observation, loaded: true });
    } else if (update.type === "release") {
      if (typeof update.id !== "string" || update.id.trim() === "") {
        throw new TypeError("Release id must be a non-empty string");
      }
      const item = items.get(update.id);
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
      const item = items.get(update.id);
      if (item === undefined || item.loaded) {
        throw new RangeError(
          "Cannot remove an item that is not released in the session",
        );
      }
      items.delete(update.id);
    } else {
      throw new TypeError("Update type must be expand, release, or remove");
    }

    const comparison = compareItemEstimates(
      [...items.values()].map(({ observation }) => observation),
    );
    let estimatedTokens = 0;
    let measuredTokens = 0;
    for (const item of comparison.items) {
      estimatedTokens += item.estimatedTokens;
      if (item.status === "measured") measuredTokens += item.measuredTokens;
    }
    const measured = comparison.unknownCount === 0;
    const signedDifference = measured ? estimatedTokens - measuredTokens : null;
    const snapshot: CumulativeDriftSnapshot = {
      index,
      sessionId: update.sessionId,
      label: update.label,
      status: measured ? "measured" : "unknown",
      itemCount: comparison.items.length,
      measuredItemCount: comparison.sampleCount,
      unknownItemCount: comparison.unknownCount,
      estimatedTokens,
      measuredTokens: measured ? measuredTokens : null,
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
