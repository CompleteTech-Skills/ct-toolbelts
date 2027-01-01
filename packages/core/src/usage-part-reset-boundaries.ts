import { contextUsage, type SeenEvent } from "./estimated-usage.ts";

export type UsagePartResetStep = {
  eventIndex: number;
  deltaTokens: number;
  totalTokens: number;
};

export type UsagePartResetBreakdown = {
  name: string;
  /** Estimate immediately before the most recent full replacement, or zero. */
  beforeReplacementTokens: number;
  /** The last event that replaced the complete observed context, if any. */
  lastReset?: {
    eventIndex: number;
    empty: boolean;
    deltaTokens: number;
    totalTokens: number;
  };
  /** Signed rounded changes from additive observations since the last reset. */
  subsequentParts: Record<string, number>;
  subsequentUnattributedTokens: number;
  totalTokens: number;
  steps: UsagePartResetStep[];
};

/** Summarize rounded skill estimates around their latest full text replacement. */
export function usagePartResetBoundaries(
  events: readonly SeenEvent[],
): UsagePartResetBreakdown[] {
  const trace = contextUsage({ events, trace: true }).eventTrace ?? [];

  const output = new Map<string, UsagePartResetBreakdown>();
  const partChanges = new Map<string, Map<string, number>>();

  for (let eventIndex = 0; eventIndex < events.length; eventIndex += 1) {
    const event = events[eventIndex];
    if (event.kind !== "skill") continue;

    let result = output.get(event.name);
    if (result === undefined) {
      result = {
        name: event.name,
        beforeReplacementTokens: 0,
        subsequentParts: {},
        subsequentUnattributedTokens: 0,
        totalTokens: 0,
        steps: [],
      };
      output.set(event.name, result);
      partChanges.set(event.name, new Map());
    }
    if (event.text === undefined && event.event !== "instructions-read")
      continue;

    const previousTokens = result.totalTokens;
    const checkpoint = trace[eventIndex];
    if (checkpoint?.kind !== "skill" || checkpoint.name !== event.name)
      throw new Error("Missing skill usage checkpoint");
    const totalTokens = checkpoint.afterTokens;
    const deltaTokens = totalTokens - previousTokens;

    if (event.text !== undefined && event.textMode === "current") {
      result.beforeReplacementTokens = previousTokens;
      result.lastReset = {
        eventIndex,
        empty: event.text.length === 0,
        deltaTokens,
        totalTokens,
      };
      result.subsequentParts = {};
      result.subsequentUnattributedTokens = 0;
      partChanges.set(event.name, new Map());
    } else if (
      event.text !== undefined &&
      result.lastReset !== undefined &&
      event.textMode !== "current"
    ) {
      if (event.part === undefined) {
        result.subsequentUnattributedTokens += deltaTokens;
      } else {
        const changes = partChanges.get(event.name);
        if (changes === undefined)
          throw new Error("Missing skill part changes");
        changes.set(event.part, (changes.get(event.part) ?? 0) + deltaTokens);
      }
    }

    result.totalTokens = totalTokens;
    result.steps.push({ eventIndex, deltaTokens, totalTokens });
  }

  for (const [name, result] of output) {
    const changes = partChanges.get(name);
    if (changes === undefined) throw new Error("Missing skill part changes");
    result.subsequentParts = Object.fromEntries(changes);
  }

  return [...output.values()];
}
