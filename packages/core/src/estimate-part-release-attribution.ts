import { contextUsage, type SeenEvent } from "./estimated-usage.ts";

export type PartReleaseStep = {
  /** Position in the supplied event history. */
  eventIndex: number;
  /** Present only while an additive observation identifies one part. */
  part?: string;
  /** Change in the rounded estimate for this skill at this event. */
  deltaTokens: number;
  /** Rounded estimate after this event, matching contextUsage for the prefix. */
  totalTokens: number;
};

export type PartReleaseAttribution = {
  name: string;
  initialSummaryTokens: number;
  /** Current signed estimate changes attributed to additive named parts. */
  parts: Record<string, number>;
  /** Estimate whose source cannot currently be assigned to a part. */
  unattributedTokens: number;
  totalTokens: number;
  steps: PartReleaseStep[];
};

/**
 * Break down skill estimates from an event history without returning observed
 * text. Every step uses contextUsage on the matching prefix, so rounding and
 * replacement behaviour stay aligned with the existing estimate.
 */
export function estimatePartReleaseAttribution(
  events: readonly SeenEvent[],
): PartReleaseAttribution[] {
  // Validate the complete history up front, including histories with no text.
  contextUsage({ events });

  const output = new Map<string, PartReleaseAttribution>();
  const hasSummary = new Set<string>();
  const partsBySkill = new Map<string, Map<string, number>>();
  const prefixes: SeenEvent[] = [];

  for (let eventIndex = 0; eventIndex < events.length; eventIndex += 1) {
    const event = events[eventIndex];
    prefixes.push(event);
    if (event.kind !== "skill") continue;

    let result = output.get(event.name);
    if (result === undefined) {
      result = {
        name: event.name,
        initialSummaryTokens: 0,
        parts: {},
        unattributedTokens: 0,
        totalTokens: 0,
        steps: [],
      };
      output.set(event.name, result);
      partsBySkill.set(event.name, new Map());
    }
    if (event.text === undefined && event.event !== "instructions-read")
      continue;

    const before = result.totalTokens;
    const totalTokens =
      contextUsage({ events: prefixes }).items.find(
        (item) => item.kind === "skill" && item.name === event.name,
      )?.tokens ?? 0;
    const deltaTokens = totalTokens - before;

    if (event.text === undefined) {
      // A read without an observed body is still a zero-change read step.
    } else if (event.textMode === "current") {
      // A snapshot may combine parts or clear them. File-level history is no
      // longer recoverable, so reset attribution to this unknown source.
      result.initialSummaryTokens = 0;
      partsBySkill.set(event.name, new Map());
      result.parts = {};
      result.unattributedTokens = totalTokens;
      hasSummary.add(event.name);
    } else if (event.event === "loaded" && !hasSummary.has(event.name)) {
      result.initialSummaryTokens += deltaTokens;
      hasSummary.add(event.name);
    } else if (event.part !== undefined) {
      const parts = partsBySkill.get(event.name);
      if (parts === undefined) throw new Error("Missing skill part totals");
      parts.set(event.part, (parts.get(event.part) ?? 0) + deltaTokens);
      result.parts = Object.fromEntries(parts);
    } else {
      result.unattributedTokens += deltaTokens;
    }

    result.totalTokens = totalTokens;
    result.steps.push({
      eventIndex,
      ...(event.textMode === "current" ? {} : { part: event.part }),
      deltaTokens,
      totalTokens,
    });
  }

  return [...output.values()];
}
