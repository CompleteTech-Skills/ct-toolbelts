import {
  contextUsage,
  type SeenEvent,
  type UsageEventTrace,
} from "./estimated-usage.ts";

export type FragmentDeliveryOutcome =
  "added" | "duplicate" | "replaced" | "removed" | "no-text";

export type SharedFragmentStep = {
  /** Position in the supplied event history. */
  eventIndex: number;
  /** Event name from the supplied history. */
  event: SeenEvent["event"];
  /** Present only for additive observations that identify one part. */
  part?: string;
  /** How this event affected the skill's synthetic size estimate. */
  outcome: FragmentDeliveryOutcome;
  /** True when a distinct named part delivered text already seen in another part or unparted read. */
  sharedTextAcrossParts: boolean;
  /** Unicode code point count of the delivered text (0 when omitted or empty). */
  codePoints: number;
  /** Change in contextUsage's rounded estimate at this event. */
  deltaTokens: number;
  /** Rounded estimate after this event, matching contextUsage for the prefix. */
  currentTokens: number;
  /** Rounded estimate from counting every additive delivered fragment so far. */
  naiveTokens: number;
  /** Sum of individually rounded additive fragments delivered so far. */
  naivePerFragmentTokens: number;
  /** Synthetic tokens avoided by deduplicating repeated additive reads. */
  repeatedTokens: number;
  /** Cumulative signed token change from current-snapshot replacements and removals. */
  replacementDeltaTokens: number;
  /** Residual token difference from rounding remainder shifts across replacements. */
  roundingDriftTokens: number;
};

export type SharedFragmentCounts = {
  added: number;
  duplicate: number;
  replaced: number;
  removed: number;
  noText: number;
  sharedTextAcrossParts: number;
};

export type SharedFragmentSavings = {
  /** Skill identifier. */
  name: string;
  /** Always "estimated"; these are synthetic estimates, not real token counts. */
  basis: "estimated";
  /** Final rounded estimate from contextUsage. */
  currentTokens: number;
  /** Rounded estimate counting every additive delivered fragment (with contextUsage's code-point append rule). */
  naiveTokens: number;
  /** Sum of individually rounded additive fragments (ceil(codePoints / 4) per delivery). */
  naivePerFragmentTokens: number;
  /** Synthetic tokens avoided due to deduplicating repeated additive reads. */
  repeatedTokens: number;
  /** Cumulative signed token change from replacement and removal snapshots. */
  replacementDeltaTokens: number;
  /** Residual token difference from rounding remainder shifts across replacements. */
  roundingDriftTokens: number;
  /** True when at least one non-empty current snapshot replaced prior text. */
  hasReplacement: boolean;
  /** True when at least one empty current snapshot cleared prior text. */
  hasRemoval: boolean;
  /** Event indices where reads added no size due to repetition. */
  duplicateEventIndices: number[];
  /** Event indices where additive reads added distinct text. */
  addedEventIndices: number[];
  /** Event indices where current snapshots replaced or cleared text. */
  replacementEventIndices: number[];
  /** Summary counts by outcome. */
  counts: SharedFragmentCounts;
  /** Per-event synthetic estimate breakdown retaining only identifiers, positions, and numbers. */
  steps: SharedFragmentStep[];
};

type CodePointAccumulator = {
  codePoints: number;
  lastCodeUnit?: number;
};

type SkillTracker = {
  result: SharedFragmentSavings;
  represented: Set<string>;
  parts: Map<string, Set<string>>;
  naive: CodePointAccumulator;
  uniqueAdditive: CodePointAccumulator;
};

function countCodePoints(text: string): number {
  let count = 0;
  for (const _ of text) count += 1;
  return count;
}

function appendCodePoints(acc: CodePointAccumulator, text: string): void {
  acc.codePoints += countCodePoints(text);
  if (text.length === 0) return;

  const first = text.charCodeAt(0);
  if (
    acc.lastCodeUnit !== undefined &&
    acc.lastCodeUnit >= 0xd800 &&
    acc.lastCodeUnit <= 0xdbff &&
    first >= 0xdc00 &&
    first <= 0xdfff
  ) {
    acc.codePoints -= 1;
  }
  acc.lastCodeUnit = text.charCodeAt(text.length - 1);
}

/**
 * Compare a naive estimate that counts every additive delivered fragment
 * against contextUsage for the same ordered skill events.
 *
 * Replacement and removal snapshots are tracked separately from savings due
 * to repetition so they are never misattributed as deduplication savings.
 * Only identifiers, event positions, outcome labels, and numeric results are
 * returned; observed text is never retained in the output.
 *
 * All results are synthetic character-based estimates, not real token counts.
 */
export function estimateSharedFragmentSavings(
  events: readonly SeenEvent[],
): SharedFragmentSavings[] {
  // Validate the complete history and collect per-event checkpoints in one pass.
  const usage = contextUsage({ events, trace: true });
  const traceByPosition = new Map<number, UsageEventTrace>();
  for (const checkpoint of usage.eventTrace ?? []) {
    traceByPosition.set(checkpoint.position, checkpoint);
  }

  const trackers = new Map<string, SkillTracker>();

  for (let eventIndex = 0; eventIndex < events.length; eventIndex += 1) {
    const event = events[eventIndex];
    if (event.kind !== "skill") continue;

    let tracker = trackers.get(event.name);
    if (tracker === undefined) {
      tracker = {
        result: {
          name: event.name,
          basis: "estimated",
          currentTokens: 0,
          naiveTokens: 0,
          naivePerFragmentTokens: 0,
          repeatedTokens: 0,
          replacementDeltaTokens: 0,
          roundingDriftTokens: 0,
          hasReplacement: false,
          hasRemoval: false,
          duplicateEventIndices: [],
          addedEventIndices: [],
          replacementEventIndices: [],
          counts: {
            added: 0,
            duplicate: 0,
            replaced: 0,
            removed: 0,
            noText: 0,
            sharedTextAcrossParts: 0,
          },
          steps: [],
        },
        represented: new Set(),
        parts: new Map(),
        naive: { codePoints: 0 },
        uniqueAdditive: { codePoints: 0 },
      };
      trackers.set(event.name, tracker);
    }

    const { result } = tracker;
    const checkpoint = traceByPosition.get(eventIndex);
    if (
      checkpoint === undefined ||
      checkpoint.kind !== "skill" ||
      checkpoint.name !== event.name ||
      checkpoint.event !== event.event
    ) {
      throw new Error(
        `Missing matching usage trace checkpoint at event ${eventIndex}`,
      );
    }
    const currentTokens = checkpoint.afterTokens;
    const deltaTokens = checkpoint.tokenDelta;

    let outcome: FragmentDeliveryOutcome = "no-text";
    let sharedTextAcrossParts = false;
    let codePoints = 0;

    if (event.text === undefined) {
      result.counts.noText += 1;
    } else {
      const text = event.text;
      codePoints = countCodePoints(text);

      if (event.textMode === "current") {
        // Replacement and removal are kept separate from repetition savings.
        result.replacementDeltaTokens += deltaTokens;
        result.replacementEventIndices.push(eventIndex);
        if (text.length === 0) {
          outcome = "removed";
          result.hasRemoval = true;
          result.counts.removed += 1;
        } else {
          outcome = "replaced";
          result.hasReplacement = true;
          result.counts.replaced += 1;
        }

        // Mirror contextUsage's snapshot retention rules so subsequent reads
        // are classified consistently with what remains in context.
        tracker.represented = new Set(
          [...tracker.represented].filter((fragment) =>
            text.includes(fragment),
          ),
        );
        for (const [part, fragments] of tracker.parts) {
          const retained = new Set(
            [...fragments].filter((fragment) => text.includes(fragment)),
          );
          if (retained.size === 0) tracker.parts.delete(part);
          else tracker.parts.set(part, retained);
        }
        tracker.represented.add(text);
      } else {
        // Additive delivery: always count in naive totals.
        appendCodePoints(tracker.naive, text);
        result.naivePerFragmentTokens += Math.ceil(codePoints / 4);

        if (event.part !== undefined) {
          let fragments = tracker.parts.get(event.part);
          if (fragments === undefined) {
            fragments = new Set();
            tracker.parts.set(event.part, fragments);
          }
          if (fragments.has(text)) {
            outcome = "duplicate";
            result.counts.duplicate += 1;
            result.duplicateEventIndices.push(eventIndex);
          } else {
            outcome = "added";
            sharedTextAcrossParts = tracker.represented.has(text);
            if (sharedTextAcrossParts) {
              result.counts.sharedTextAcrossParts += 1;
            }
            appendCodePoints(tracker.uniqueAdditive, text);
            fragments.add(text);
            tracker.represented.add(text);
            result.counts.added += 1;
            result.addedEventIndices.push(eventIndex);
          }
        } else if (tracker.represented.has(text)) {
          outcome = "duplicate";
          result.counts.duplicate += 1;
          result.duplicateEventIndices.push(eventIndex);
        } else {
          outcome = "added";
          appendCodePoints(tracker.uniqueAdditive, text);
          tracker.represented.add(text);
          result.counts.added += 1;
          result.addedEventIndices.push(eventIndex);
        }
      }
    }

    const naiveTokens = Math.ceil(tracker.naive.codePoints / 4);
    const uniqueAdditiveTokens = Math.ceil(
      tracker.uniqueAdditive.codePoints / 4,
    );
    const repeatedTokens = naiveTokens - uniqueAdditiveTokens;
    const roundingDriftTokens =
      currentTokens - uniqueAdditiveTokens - result.replacementDeltaTokens;

    result.currentTokens = currentTokens;
    result.naiveTokens = naiveTokens;
    result.repeatedTokens = repeatedTokens;
    result.roundingDriftTokens = roundingDriftTokens;

    result.steps.push({
      eventIndex,
      event: event.event,
      ...(event.textMode === "current" || event.part === undefined
        ? {}
        : { part: event.part }),
      outcome,
      sharedTextAcrossParts,
      codePoints,
      deltaTokens,
      currentTokens,
      naiveTokens,
      naivePerFragmentTokens: result.naivePerFragmentTokens,
      repeatedTokens,
      replacementDeltaTokens: result.replacementDeltaTokens,
      roundingDriftTokens,
    });
  }

  return [...trackers.values()].map(({ result }) => result);
}
