import {
  contextUsage,
  type SeenEvent,
  type UsageItem,
} from "./estimated-usage.ts";
import { estimateItemSize } from "./item-size.ts";

export type RemeasurementIdentity =
  | { kind: "skill"; name: string }
  | { kind: "tool"; serverId: string; name: string };

export type UsageRemeasurementResult = {
  status: "unknown" | "available";
  totalSizeChange: number | null;
  sizeChanges: Array<{
    identity: RemeasurementIdentity;
    previousTokens: number;
    currentTokens: number;
    changeTokens: number;
    estimatedTokens: number;
    previousDifferenceTokens: number;
    currentDifferenceTokens: number;
  }>;
  newlyReported: RemeasurementIdentity[];
  noLongerReported: RemeasurementIdentity[];
};

function identityOf(item: UsageItem): RemeasurementIdentity {
  return item.kind === "tool"
    ? { kind: "tool", serverId: item.serverId, name: item.name }
    : { kind: "skill", name: item.name };
}

function identityKey(identity: RemeasurementIdentity): string {
  return identity.kind === "tool"
    ? JSON.stringify(["tool", identity.serverId, identity.name])
    : JSON.stringify(["skill", identity.name]);
}

function usageByIdentity(items: readonly UsageItem[]): Map<string, UsageItem> {
  const result = new Map<string, UsageItem>();
  for (const item of items) {
    if (
      item === null ||
      typeof item !== "object" ||
      (item.kind !== "skill" && item.kind !== "tool") ||
      typeof item.name !== "string" ||
      item.name.length === 0 ||
      (item.kind === "tool" &&
        (typeof item.serverId !== "string" || item.serverId.length === 0)) ||
      (item.kind === "skill" && item.serverId !== undefined) ||
      !Number.isSafeInteger(item.tokens) ||
      item.tokens < 0
    ) {
      throw new TypeError("Usage report contains an invalid item");
    }
    const key = identityKey(identityOf(item));
    if (result.has(key))
      throw new RangeError("Usage report has duplicate items");
    result.set(key, item);
  }
  return result;
}

function estimateByIdentity(events: readonly SeenEvent[]): Map<string, number> {
  const texts = new Map<string, Set<string>>();
  for (const event of events) {
    if (event.text === undefined) continue;
    const identity: RemeasurementIdentity =
      event.kind === "tool"
        ? { kind: "tool", serverId: event.serverId, name: event.name }
        : { kind: "skill", name: event.name };
    const key = identityKey(identity);
    let fragments = texts.get(key);
    if (fragments === undefined) {
      fragments = new Set();
      texts.set(key, fragments);
    }
    fragments.add(event.text);
  }
  return new Map(
    [...texts].map(([key, fragments]) => [
      key,
      estimateItemSize([...fragments].join("")),
    ]),
  );
}

/** Compare two reported snapshots for one event history; missing snapshots stay unknown. */
export function reconcileUsageRemeasurement(input: {
  events: readonly SeenEvent[];
  previous?: readonly UsageItem[] | null;
  current?: readonly UsageItem[] | null;
}): UsageRemeasurementResult {
  if (
    input === null ||
    typeof input !== "object" ||
    !Array.isArray(input.events)
  ) {
    throw new TypeError("Remeasurement input requires an event array");
  }
  if (input.previous == null || input.current == null) {
    return {
      status: "unknown",
      totalSizeChange: null,
      sizeChanges: [],
      newlyReported: [],
      noLongerReported: [],
    };
  }

  const previous = contextUsage({
    reported: input.previous,
    events: input.events,
  });
  const current = contextUsage({
    reported: input.current,
    events: input.events,
  });
  const previousById = usageByIdentity(previous.items);
  const currentById = usageByIdentity(current.items);
  const estimates = new Map(
    contextUsage({ events: input.events }).items.map((item) => [
      identityKey(identityOf(item)),
      item.tokens,
    ]),
  );
  // Use the shared per-item estimator for observed text; contextUsage supplies the
  // same-history identity set and handles observations without text as zero.
  const sharedEstimates = estimateByIdentity(input.events);
  let totalSizeChange = 0;
  const sizeChanges: UsageRemeasurementResult["sizeChanges"] = [];
  const newlyReported: RemeasurementIdentity[] = [];
  const noLongerReported: RemeasurementIdentity[] = [];

  for (const [key, oldItem] of previousById) {
    const nextItem = currentById.get(key);
    if (nextItem === undefined) {
      noLongerReported.push(identityOf(oldItem));
      continue;
    }
    const changeTokens = nextItem.tokens - oldItem.tokens;
    totalSizeChange += changeTokens;
    sizeChanges.push({
      identity: identityOf(oldItem),
      previousTokens: oldItem.tokens,
      currentTokens: nextItem.tokens,
      changeTokens,
      estimatedTokens: sharedEstimates.get(key) ?? estimates.get(key) ?? 0,
      previousDifferenceTokens:
        oldItem.tokens - (sharedEstimates.get(key) ?? estimates.get(key) ?? 0),
      currentDifferenceTokens:
        nextItem.tokens - (sharedEstimates.get(key) ?? estimates.get(key) ?? 0),
    });
  }
  for (const [key, item] of currentById) {
    if (!previousById.has(key)) newlyReported.push(identityOf(item));
  }

  return {
    status: "available",
    totalSizeChange,
    sizeChanges,
    newlyReported,
    noLongerReported,
  };
}
