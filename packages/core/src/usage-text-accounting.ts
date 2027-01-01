import type { SeenEvent } from "./estimated-usage.ts";
import {
  applyItemText,
  createItemTextAccumulator,
  estimateTokensFromCodePoints,
  type ItemTextAccumulator,
} from "./item-text-accumulator.ts";

export type UsageTextCheckpoint = (
  { kind: "skill"; serverId?: never } | { kind: "tool"; serverId: string }
) & {
  position: number;
  name: string;
  event: SeenEvent["event"];
  estimatedCodePoints: number;
  estimatedTokens: number;
  estimatedCharactersUntilNextToken: number;
  residentEstimatedCodePoints: number | undefined;
  residentEstimatedTokens: number | undefined;
};

export type UsageTextAccounting = {
  basis: "estimated";
  checkpoints: UsageTextCheckpoint[];
};

/** Replay estimated usage events into per-event Unicode character estimates. */
export function accountUsageText(
  events: readonly SeenEvent[],
): UsageTextAccounting {
  const items = new Map<string, ItemTextAccumulator>();
  const checkpoints: UsageTextCheckpoint[] = [];

  for (const [position, event] of events.entries()) {
    const key = JSON.stringify([
      event.kind,
      event.kind === "tool" ? event.serverId : "",
      event.name,
    ]);
    let item = items.get(key);
    if (item === undefined) {
      item = createItemTextAccumulator();
      items.set(key, item);
    }

    applyItemText(item, event);
    const estimatedTokens = estimateTokensFromCodePoints(item.codePoints);
    const checkpoint = {
      position,
      name: event.name,
      event: event.event,
      estimatedCodePoints: item.codePoints,
      estimatedTokens,
      estimatedCharactersUntilNextToken:
        4 * estimatedTokens - item.codePoints + 1,
      residentEstimatedCodePoints: item.residentCodePoints,
      residentEstimatedTokens:
        item.residentCodePoints === undefined
          ? undefined
          : estimateTokensFromCodePoints(item.residentCodePoints),
    };
    if (event.kind === "tool") {
      checkpoints.push({
        ...checkpoint,
        kind: "tool",
        serverId: event.serverId,
      });
    } else {
      checkpoints.push({ ...checkpoint, kind: "skill" });
    }
  }

  return { basis: "estimated", checkpoints };
}
