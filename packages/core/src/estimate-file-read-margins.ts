import {
  contextUsage,
  type SeenEvent,
  type UsageEventTrace,
} from "./estimated-usage.ts";
import { accountUsageText } from "./usage-text-accounting.ts";

export type FileReadMarginClassification =
  "expanded" | "absorbed" | "repeated" | "shrunk" | "unchanged";

export type FileReadMarginStep = {
  /** Position in the supplied event series. */
  eventIndex: number;
  /** Event name from the supplied observation. */
  event: SeenEvent["event"];
  /** File or part identifier when supplied for an additive observation. */
  part?: string;
  /** Whether the observation replaced prior context or added to it. */
  mode: "current" | "additional";
  /** Classification of this step's effect on the per-item estimate. */
  classification: FileReadMarginClassification;
  /** Signed change in code points for this skill at this step. */
  codePointDelta: number;
  /** Rounded estimate of this observation counted alone via contextUsage. */
  standaloneTokens: number;
  /** Signed change in the rounded per-item estimate at this step. */
  deltaTokens: number;
  /** Difference between counting separately and the marginal change. */
  roundingMarginTokens: number;
  /** Rounded per-item estimate after this step, matching contextUsage. */
  totalTokens: number;
};

export type SkillFileReadMargins = {
  /** Skill identifier. */
  name: string;
  /** Sum of standalone estimates for each recorded step. */
  standaloneTotalTokens: number;
  /** Sum of signed deltaTokens across all recorded steps. */
  sumDeltaTokens: number;
  /** Difference between standaloneTotalTokens and sumDeltaTokens. */
  totalMarginTokens: number;
  /** Final rounded estimate matching contextUsage({ events }). */
  totalTokens: number;
  /** Event indices where context grew without raising the rounded total. */
  absorbedEventIndices: number[];
  /** Event indices where a repeated observation added nothing. */
  repeatedEventIndices: number[];
  /** Event indices where a current replacement shrank the rounded total. */
  shrunkEventIndices: number[];
  /** Ordered per-step comparisons for this skill. */
  steps: FileReadMarginStep[];
};

function standaloneSkillTokens(event: SeenEvent): number {
  if (event.text === undefined) return 0;
  return contextUsage({ events: [event] }).items[0]?.tokens ?? 0;
}

function classifyStep(
  mode: "current" | "additional",
  contentEffect: UsageEventTrace["contentEffect"],
  codePointDelta: number,
  deltaTokens: number,
): FileReadMarginClassification {
  if (mode === "current") {
    if (deltaTokens < 0) return "shrunk";
    if (deltaTokens > 0) return "expanded";
    return "unchanged";
  }
  if (contentEffect === "none") return "unchanged";
  if (contentEffect === "repeated") return "repeated";
  if (deltaTokens > 0) return "expanded";
  if (codePointDelta > 0) return "absorbed";
  return "unchanged";
}

/**
 * Show how much each skill file observation contributes to the per-item
 * contextUsage estimate compared with counting each observation separately.
 * Returns identifiers and numeric changes only; never includes observed text.
 * Uses the shared offline estimate and makes no claim about measured tokenizer
 * error.
 */
export function estimateFileReadMargins(
  events: readonly SeenEvent[],
): SkillFileReadMargins[] {
  if (!Array.isArray(events)) {
    throw new TypeError("Events must be an array");
  }
  // Validate the full event series and collect per-event checkpoints in bounded passes.
  const eventTrace = contextUsage({ events, trace: true }).eventTrace ?? [];
  const checkpoints = accountUsageText(events).checkpoints;

  const output = new Map<string, SkillFileReadMargins>();
  const previousCodePoints = new Map<string, number>();

  for (let eventIndex = 0; eventIndex < events.length; eventIndex += 1) {
    const event = events[eventIndex];
    if (event.kind !== "skill") continue;

    const trace = eventTrace[eventIndex];
    const checkpoint = checkpoints[eventIndex];

    let result = output.get(event.name);
    if (result === undefined) {
      result = {
        name: event.name,
        standaloneTotalTokens: 0,
        sumDeltaTokens: 0,
        totalMarginTokens: 0,
        totalTokens: 0,
        absorbedEventIndices: [],
        repeatedEventIndices: [],
        shrunkEventIndices: [],
        steps: [],
      };
      output.set(event.name, result);
    }

    const beforeCodePoints = previousCodePoints.get(event.name) ?? 0;
    const afterCodePoints = checkpoint.estimatedCodePoints;
    previousCodePoints.set(event.name, afterCodePoints);

    if (event.text === undefined && event.event !== "instructions-read") {
      continue;
    }

    const mode: "current" | "additional" =
      event.textMode === "current" ? "current" : "additional";
    const codePointDelta = afterCodePoints - beforeCodePoints;
    const totalTokens = trace.afterTokens;
    const deltaTokens = trace.tokenDelta;
    const standaloneTokens = standaloneSkillTokens(event);
    const roundingMarginTokens = standaloneTokens - deltaTokens;
    const classification = classifyStep(
      mode,
      trace.contentEffect,
      codePointDelta,
      deltaTokens,
    );

    if (classification === "absorbed") {
      result.absorbedEventIndices.push(eventIndex);
    } else if (classification === "repeated") {
      result.repeatedEventIndices.push(eventIndex);
    } else if (classification === "shrunk") {
      result.shrunkEventIndices.push(eventIndex);
    }

    result.standaloneTotalTokens += standaloneTokens;
    result.sumDeltaTokens += deltaTokens;
    result.totalMarginTokens =
      result.standaloneTotalTokens - result.sumDeltaTokens;
    result.totalTokens = totalTokens;

    result.steps.push({
      eventIndex,
      event: event.event,
      ...(mode === "additional" && event.part !== undefined
        ? { part: event.part }
        : {}),
      mode,
      classification,
      codePointDelta,
      standaloneTokens,
      deltaTokens,
      roundingMarginTokens,
      totalTokens,
    });
  }

  return [...output.values()];
}
