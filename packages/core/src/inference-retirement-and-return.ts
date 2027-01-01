import type { IndexEntry, Task } from "./index-entry.ts";
import {
  reviewRetiredCapabilities,
  type RetiredCapabilityReview,
} from "./inference-retired-capability-review.ts";

export type RetirementSnapshot = {
  revision?: string;
  entry: IndexEntry;
  activeTasks?: readonly Task[];
  retiredTasks?: readonly Task[];
};

export type RetirementSequence = {
  id: string;
  snapshots: readonly RetirementSnapshot[];
};

export type RetirementPhase = {
  sequenceId: string;
  index: number;
  revision: string | undefined;
  entryId: string;
  review: RetiredCapabilityReview | undefined;
};

export type RetirementReturnReport = {
  phases: RetirementPhase[];
  completeSequences: string[];
  missingLabelSequences: string[];
  missingRevisionSequences: string[];
  counts: {
    sequences: number;
    completeSequences: number;
    missingLabelSequences: number;
    missingRevisionSequences: number;
    phases: number;
    activeMatches: number;
    retiredInferred: number;
    otherGuesses: number;
    abstentions: number;
    statedTasks: number;
  };
  evidence: "synthetic or caller-supplied ordered snapshots; not empirical listings";
};

/** Reviews ordered, hand-labelled snapshots without treating names as identity. */
export function reviewInferenceRetirementAndReturn(
  sequences: readonly RetirementSequence[],
): RetirementReturnReport {
  const phases: RetirementPhase[] = [];
  const completeSequences: string[] = [];
  const missingLabelSequences: string[] = [];
  const missingRevisionSequences: string[] = [];
  const totals = {
    activeMatches: 0,
    retiredInferred: 0,
    otherGuesses: 0,
    abstentions: 0,
    statedTasks: 0,
  };

  for (const sequence of sequences) {
    if (typeof sequence.id !== "string" || sequence.id.trim().length === 0) {
      throw new TypeError("sequence.id must be a non-empty string");
    }
    if (sequence.snapshots.length === 0) {
      throw new TypeError("sequence.snapshots must not be empty");
    }
    const firstEntryId = sequence.snapshots[0].entry?.id;
    if (typeof firstEntryId !== "string" || firstEntryId.trim().length === 0) {
      throw new TypeError("entry.id must be a non-empty string");
    }

    let hasMissingLabels = false;
    let hasMissingRevision = false;
    let complete = sequence.snapshots.length >= 2;
    for (const [index, snapshot] of sequence.snapshots.entries()) {
      if (snapshot.entry?.id !== firstEntryId) {
        throw new TypeError("all snapshots in a sequence must share entry.id");
      }
      const revisionValid =
        typeof snapshot.revision === "string" &&
        snapshot.revision.trim().length > 0;
      const labelsValid =
        Array.isArray(snapshot.activeTasks) &&
        Array.isArray(snapshot.retiredTasks);
      if (!revisionValid) hasMissingRevision = true;
      if (!labelsValid) hasMissingLabels = true;
      if (!revisionValid || !labelsValid) complete = false;

      let review: RetiredCapabilityReview | undefined;
      if (labelsValid) {
        review = reviewRetiredCapabilities([
          {
            entry: snapshot.entry,
            activeTasks: snapshot.activeTasks!,
            retiredTasks: snapshot.retiredTasks!,
          },
        ]);
        totals.activeMatches += review.counts.activeMatches;
        totals.retiredInferred += review.counts.retiredInferred;
        totals.otherGuesses += review.counts.otherGuesses;
        totals.abstentions += review.counts.abstentions;
        totals.statedTasks += review.counts.statedTasks;
      }
      phases.push({
        sequenceId: sequence.id,
        index,
        revision: revisionValid ? snapshot.revision : undefined,
        entryId: firstEntryId,
        review,
      });
    }
    if (complete) completeSequences.push(sequence.id);
    if (hasMissingLabels) missingLabelSequences.push(sequence.id);
    if (hasMissingRevision) missingRevisionSequences.push(sequence.id);
  }

  return {
    phases,
    completeSequences,
    missingLabelSequences,
    missingRevisionSequences,
    counts: {
      sequences: sequences.length,
      completeSequences: completeSequences.length,
      missingLabelSequences: missingLabelSequences.length,
      missingRevisionSequences: missingRevisionSequences.length,
      phases: phases.length,
      ...totals,
    },
    evidence:
      "synthetic or caller-supplied ordered snapshots; not empirical listings",
  };
}
