import type { LoadItem, LoadScore, LoadScoreInput } from "./load-score.ts";
import {
  calculateLoadScoreMixedSequence,
  type KeyedLoadItem,
  type LoadScoreBatch,
  type LoadScoreMixedSequence,
} from "./score-mixed-sequence.ts";

export type StagedSkillGrowthRead = {
  /** Key of an item from input.items. */
  key: string;
  /** Cumulative token size at this read; replaces the item's current size. */
  tokens: number;
  /** Set when a code-mode tool definition becomes visible or hidden. */
  definitionInContext?: boolean;
};

export type StagedSkillGrowthInput = {
  /** A single context measurement shared by the initial state and every read. */
  initial: Omit<LoadScoreInput, "items">;
  items: readonly KeyedLoadItem[];
  reads: readonly StagedSkillGrowthRead[];
};

export type StagedSkillGrowthStep = {
  step: number;
  key: string;
  tokens: number;
  score: LoadScore;
  crossings: LoadScoreMixedSequence["steps"][number]["crossings"];
};

export type StagedSkillGrowthResult = {
  initial: LoadScore;
  steps: readonly StagedSkillGrowthStep[];
};

function missingArraySlot(array: readonly unknown[], index: number): boolean {
  return !(index in array) || array[index] === undefined;
}

/**
 * Scores ordered reads that replace the cumulative token size of identified
 * items under one fixed context measurement. Built on
 * calculateLoadScoreMixedSequence so resident capacity stays fixed at the
 * initial measurement and existing context state is preserved across reads.
 */
export function calculateStagedSkillGrowth(
  input: StagedSkillGrowthInput,
): StagedSkillGrowthResult {
  const initialItems = new Map<string, LoadItem>();
  for (let index = 0; index < input.items.length; index += 1) {
    if (missingArraySlot(input.items, index)) {
      throw new TypeError(`items[${index}] is missing`);
    }
    const entry = input.items[index];
    if (typeof entry.key !== "string" || entry.key.length === 0) {
      throw new TypeError(`items[${index}].key must be a non-empty string`);
    }
    if (initialItems.has(entry.key)) {
      throw new RangeError(`duplicate key: ${entry.key}`);
    }
    initialItems.set(entry.key, entry.item);
  }

  const batches: LoadScoreBatch[] = [];
  for (let index = 0; index < input.reads.length; index += 1) {
    if (missingArraySlot(input.reads, index)) {
      throw new TypeError(`reads[${index}] is missing`);
    }
    const read = input.reads[index];
    if (typeof read.key !== "string" || read.key.length === 0) {
      throw new TypeError(`reads[${index}].key must be a non-empty string`);
    }
    const base = initialItems.get(read.key);
    if (!base) {
      throw new RangeError(`unknown key: ${read.key}`);
    }
    if (
      read.definitionInContext !== undefined &&
      typeof read.definitionInContext !== "boolean"
    ) {
      throw new TypeError(
        `reads[${index}].definitionInContext must be a boolean`,
      );
    }
    batches.push({
      changes: [
        {
          key: read.key,
          item: {
            kind: base.kind,
            loaded: base.loaded,
            tokens: read.tokens,
            ...(read.definitionInContext !== undefined
              ? { definitionInContext: read.definitionInContext }
              : {}),
          },
        },
      ],
    });
  }

  const sequence = calculateLoadScoreMixedSequence({
    initial: input.initial,
    items: input.items,
    batches,
  });

  return {
    initial: sequence.initial,
    steps: sequence.steps.map((step, index) => ({
      step: step.step,
      key: input.reads[index].key,
      tokens: input.reads[index].tokens,
      score: step.score,
      crossings: step.crossings,
    })),
  };
}
