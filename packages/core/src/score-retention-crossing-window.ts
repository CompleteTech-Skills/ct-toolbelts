import {
  compareRetentionUncertainty,
  type RetentionUncertaintyInput,
} from "./score-retention-uncertainty.ts";
import {
  calculateLoadScoreSequence,
  type LoadScoreSequenceInput,
} from "./score-load-sequence.ts";

export type RetentionCrossing =
  | { status: "initial" }
  | { status: "step"; step: number }
  | { status: "never" }
  | { status: "unknown" };

export type RetentionCrossingsByLevel = {
  warning: RetentionCrossing;
  slowDown: RetentionCrossing;
  strongWarning: RetentionCrossing;
};

export type RetentionCrossingWindowInput = {
  initial: RetentionUncertaintyInput;
  groups: LoadScoreSequenceInput["groups"];
};

export type RetentionCrossingWindow = {
  noneRetained: RetentionCrossingsByLevel;
  allRetained: RetentionCrossingsByLevel;
};

/** Compare first warning crossings across both unloaded-text retention bounds. */
export function calculateRetentionCrossingWindow(
  input: RetentionCrossingWindowInput,
): RetentionCrossingWindow {
  // Validate indexes and selections through the existing uncertainty contract.
  compareRetentionUncertainty(input.initial);
  const indexes = new Set(input.initial.uncertainItemIndexes ?? []);
  const sequenceFor = (retained: boolean) =>
    calculateLoadScoreSequence({
      initial: {
        ...input.initial,
        items: input.initial.items.map((item, index) => {
          if (!indexes.has(index)) return item;
          return {
            ...item,
            inContext: retained,
            ...(item.resident && item.residentTokens === undefined
              ? {
                  residentTokens:
                    item.kind === "tool" && item.definitionInContext === false
                      ? 0
                      : item.tokens,
                }
              : {}),
          };
        }),
      },
      groups: input.groups,
    });

  const none = sequenceFor(false);
  const all = sequenceFor(true);
  const crossing = (
    reached: number | null,
    initialLevel: string | null,
  ): RetentionCrossing => {
    if (reached === 0) return { status: "initial" };
    if (reached !== null) return { status: "step", step: reached };
    if (initialLevel === null) return { status: "unknown" };
    return { status: "never" };
  };
  const byLevel = (sequence: ReturnType<typeof sequenceFor>) => ({
    warning: crossing(sequence.firstReached.warning, sequence.initial.level),
    slowDown: crossing(sequence.firstReached.slowDown, sequence.initial.level),
    strongWarning: crossing(
      sequence.firstReached.strongWarning,
      sequence.initial.level,
    ),
  });

  return { noneRetained: byLevel(none), allRetained: byLevel(all) };
}
