import { contextUsage, type SeenEvent } from "./estimated-usage.ts";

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

type SkillState = {
  codePoints: number;
  lastCodeUnit?: number;
  represented: Set<string>;
  parts: Map<string, Set<string>>;
};

function countCodePoints(text: string): number {
  let count = 0;
  for (const _ of text) count += 1;
  return count;
}

function appendCodePoints(state: SkillState, text: string): void {
  state.codePoints += countCodePoints(text);
  if (text.length === 0) return;

  const first = text.charCodeAt(0);
  if (
    state.lastCodeUnit !== undefined &&
    state.lastCodeUnit >= 0xd800 &&
    state.lastCodeUnit <= 0xdbff &&
    first >= 0xdc00 &&
    first <= 0xdfff
  ) {
    state.codePoints -= 1;
  }
  state.lastCodeUnit = text.charCodeAt(text.length - 1);
}

function skillTokens(events: readonly SeenEvent[], name: string): number {
  return (
    contextUsage({ events }).items.find(
      (item) => item.kind === "skill" && item.name === name,
    )?.tokens ?? 0
  );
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
  // Validate the full event series up front via contextUsage.
  contextUsage({ events });

  const output = new Map<string, SkillFileReadMargins>();
  const states = new Map<string, SkillState>();
  const prefixes: SeenEvent[] = [];

  for (let eventIndex = 0; eventIndex < events.length; eventIndex += 1) {
    const event = events[eventIndex];
    prefixes.push(event);
    if (event.kind !== "skill") continue;

    let result = output.get(event.name);
    let state = states.get(event.name);
    if (result === undefined || state === undefined) {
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
      state = {
        codePoints: 0,
        represented: new Set(),
        parts: new Map(),
      };
      output.set(event.name, result);
      states.set(event.name, state);
    }

    if (event.text === undefined && event.event !== "instructions-read") {
      continue;
    }

    const beforeCodePoints = state.codePoints;
    const beforeTokens = result.totalTokens;
    const mode: "current" | "additional" =
      event.textMode === "current" ? "current" : "additional";
    let isRepeated = false;

    if (event.text !== undefined) {
      const text = event.text;
      if (mode === "current") {
        state.codePoints = countCodePoints(text);
        state.lastCodeUnit =
          text.length === 0 ? undefined : text.charCodeAt(text.length - 1);
        state.represented = new Set(
          [...state.represented].filter((fragment) => text.includes(fragment)),
        );
        for (const [part, fragments] of state.parts) {
          const retained = new Set(
            [...fragments].filter((fragment) => text.includes(fragment)),
          );
          if (retained.size === 0) state.parts.delete(part);
          else state.parts.set(part, retained);
        }
        state.represented.add(text);
      } else if (event.part !== undefined) {
        let fragments = state.parts.get(event.part);
        if (fragments === undefined) {
          fragments = new Set();
          state.parts.set(event.part, fragments);
        }
        if (fragments.has(text)) {
          isRepeated = true;
        } else {
          appendCodePoints(state, text);
          fragments.add(text);
          state.represented.add(text);
        }
      } else if (state.represented.has(text)) {
        isRepeated = true;
      } else {
        appendCodePoints(state, text);
        state.represented.add(text);
      }
    }

    const codePointDelta = state.codePoints - beforeCodePoints;
    const totalTokens = skillTokens(prefixes, event.name);
    const deltaTokens = totalTokens - beforeTokens;
    const standaloneTokens =
      event.text === undefined ? 0 : skillTokens([event], event.name);
    const roundingMarginTokens = standaloneTokens - deltaTokens;

    let classification: FileReadMarginClassification;
    if (mode === "current") {
      if (deltaTokens < 0) classification = "shrunk";
      else if (deltaTokens > 0) classification = "expanded";
      else classification = "unchanged";
    } else if (event.text === undefined) {
      classification = "unchanged";
    } else if (isRepeated) {
      classification = "repeated";
    } else if (deltaTokens > 0) {
      classification = "expanded";
    } else if (codePointDelta > 0) {
      classification = "absorbed";
    } else {
      classification = "unchanged";
    }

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
