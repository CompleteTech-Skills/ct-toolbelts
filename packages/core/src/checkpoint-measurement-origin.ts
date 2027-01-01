import {
  diagnoseUsageCheckpoints,
  type UsageCheckpoint,
  type UsageCheckpointHistoryItem,
} from "./context-usage-checkpoints.ts";
import type { UsageContextState } from "./usage-context-bridge.ts";

export type CheckpointMeasurementOriginItem = UsageCheckpointHistoryItem & {
  /** Checkpoint index of the item's last fresh resident reading, or null if unknown. */
  readonly originCheckpoint: number | null;
  /** Whether the current checkpoint's capacity calculation includes this reading (true even for a measured 0). */
  readonly contributesToCapacity: boolean;
  /** Intervening fresh free-space measurements that omitted this item since its last fresh reading (or start if unknown). */
  readonly omittingFreshMeasurements: number;
};

export type CheckpointMeasurementOriginHistory = {
  readonly checkpointIndex: number;
  readonly residentTokens: number;
  readonly freshMeasurement: boolean;
  readonly items: readonly CheckpointMeasurementOriginItem[];
};

export type CheckpointMeasurementOriginReport = {
  readonly checkpoints: readonly UsageCheckpoint[];
  readonly history: readonly CheckpointMeasurementOriginHistory[];
};

type ItemOriginState = {
  lastFreshCheckpoint: number | null;
  omittingFreshMeasurements: number;
};

/**
 * Trace each diagnoseUsageCheckpoints history row back to the checkpoint of
 * its last fresh resident reading using explicit fresh-reading flags.
 * Leaves scoring, capacity, and measurement policy unchanged and returns no
 * item text.
 */
export function traceCheckpointMeasurementOrigins(
  states: readonly UsageContextState[],
  freshReadings: readonly boolean[],
): CheckpointMeasurementOriginReport {
  if (!Array.isArray(states)) {
    throw new TypeError("states must be an array");
  }
  if (!Array.isArray(freshReadings)) {
    throw new TypeError("freshReadings must be an array");
  }
  if (freshReadings.length !== states.length) {
    throw new RangeError(
      `freshReadings length (${freshReadings.length}) must match states length (${states.length})`,
    );
  }
  for (let i = 0; i < freshReadings.length; i++) {
    if (typeof freshReadings[i] !== "boolean") {
      throw new TypeError(`freshReadings[${i}] must be a boolean`);
    }
  }

  const base = diagnoseUsageCheckpoints(states);
  const originById = new Map<string, ItemOriginState>();

  const history: CheckpointMeasurementOriginHistory[] = base.history.map(
    (row, index) => {
      const measurement = states[index].context.measurement;
      const hasMeasurement = measurement !== undefined;
      const freshMeasurement = freshReadings[index] && hasMeasurement;
      const measuredIds = new Set<string>();
      if (measurement !== undefined) {
        for (const resident of measurement.residentItems) {
          measuredIds.add(resident.id);
        }
      }

      if (freshMeasurement) {
        for (const [id, origin] of originById) {
          if (measuredIds.has(id)) {
            origin.lastFreshCheckpoint = index;
            origin.omittingFreshMeasurements = 0;
          } else {
            origin.omittingFreshMeasurements += 1;
          }
        }
        for (const item of row.items) {
          if (!originById.has(item.id)) {
            const present = measuredIds.has(item.id);
            originById.set(item.id, {
              lastFreshCheckpoint: present ? index : null,
              omittingFreshMeasurements: present ? 0 : 1,
            });
          }
        }
      } else {
        for (const item of row.items) {
          if (!originById.has(item.id)) {
            originById.set(item.id, {
              lastFreshCheckpoint: null,
              omittingFreshMeasurements: 0,
            });
          }
        }
      }

      const items: CheckpointMeasurementOriginItem[] = row.items.map((item) => {
        const origin = originById.get(item.id)!;
        return Object.freeze({
          id: item.id,
          kind: item.kind,
          presence: item.presence,
          measuredTokens: item.measuredTokens,
          capacityTokens: item.capacityTokens,
          originCheckpoint: origin.lastFreshCheckpoint,
          contributesToCapacity: measuredIds.has(item.id),
          omittingFreshMeasurements: origin.omittingFreshMeasurements,
        });
      });

      return Object.freeze({
        checkpointIndex: row.checkpointIndex,
        residentTokens: row.residentTokens,
        freshMeasurement,
        items: Object.freeze(items),
      });
    },
  );

  return Object.freeze({
    checkpoints: base.checkpoints,
    history: Object.freeze(history),
  });
}
