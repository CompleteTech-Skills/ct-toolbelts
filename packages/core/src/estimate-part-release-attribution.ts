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
 * text. Every step uses a single contextUsage trace, so rounding and
 * replacement behaviour stay aligned with the existing estimate without
 * replaying growing prefixes.
 */
export function estimatePartReleaseAttribution(
  events: readonly SeenEvent[],
): PartReleaseAttribution[] {
  // Validate the complete history up front and compute one trace for all steps.
  const { eventTrace } = contextUsage({ events, trace: true });
  if (eventTrace === undefined) {
    throw new Error("Missing context usage event trace");
  }

  const output = new Map<string, PartReleaseAttribution>();
  const hasSummary = new Set<string>();
  const partsBySkill = new Map<string, Map<string, number>>();

  for (const checkpoint of eventTrace) {
    if (checkpoint.kind !== "skill") continue;

    const eventIndex = checkpoint.position;
    const event = events[eventIndex];
    let result = output.get(checkpoint.name);
    let parts = partsBySkill.get(checkpoint.name);
    if (result === undefined || parts === undefined) {
      result = {
        name: checkpoint.name,
        initialSummaryTokens: 0,
        parts: {},
        unattributedTokens: 0,
        totalTokens: 0,
        steps: [],
      };
      parts = new Map();
      output.set(checkpoint.name, result);
      partsBySkill.set(checkpoint.name, parts);
    }
    if (event.text === undefined && event.event !== "instructions-read")
      continue;

    const deltaTokens = checkpoint.tokenDelta;
    const totalTokens = checkpoint.afterTokens;

    if (event.text === undefined) {
      // A read without an observed body is still a zero-change read step.
    } else if (event.textMode === "current") {
      // A snapshot may combine parts or clear them. File-level history is no
      // longer recoverable, so reset attribution to this unknown source.
      result.initialSummaryTokens = 0;
      parts.clear();
      result.unattributedTokens = totalTokens;
      hasSummary.add(checkpoint.name);
    } else if (event.event === "loaded" && !hasSummary.has(checkpoint.name)) {
      result.initialSummaryTokens += deltaTokens;
      hasSummary.add(checkpoint.name);
    } else if (event.part !== undefined) {
      parts.set(event.part, (parts.get(event.part) ?? 0) + deltaTokens);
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

  for (const [name, result] of output) {
    const parts = partsBySkill.get(name);
    if (parts !== undefined && parts.size > 0) {
      result.parts = Object.fromEntries(parts);
    }
  }

  return [...output.values()];
}
