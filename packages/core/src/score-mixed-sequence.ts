import {
  calculateLoadScore,
  type LoadItem,
  type LoadScore,
  type LoadScoreInput,
} from "./load-score.ts";

export type KeyedLoadItem = { key: string; item: LoadItem };

export type LoadScoreBatch = {
  additions?: readonly KeyedLoadItem[];
  changes?: readonly KeyedLoadItem[];
  /** Unload an item while retaining its text in context. */
  removals?: readonly string[];
  /** Clear retained text from context. Measured resident capacity remains. */
  clears?: readonly string[];
};

export type LoadScoreMixedSequenceInput = {
  /** A single context measurement shared by the initial state and every batch. */
  initial: Omit<LoadScoreInput, "items">;
  items: readonly KeyedLoadItem[];
  batches: readonly LoadScoreBatch[];
};

export type LoadScoreMixedSequence = {
  initial: LoadScore;
  steps: readonly {
    step: number;
    score: LoadScore;
    crossings: {
      upward: readonly ("warning" | "slow-down" | "strong-warning")[];
      downward: readonly ("warning" | "slow-down" | "strong-warning")[];
    };
  }[];
};

const LEVELS = ["warning", "slow-down", "strong-warning"] as const;
const LEVEL_RANK: Record<NonNullable<LoadScore["level"]>, number> = {
  good: 0,
  warning: 1,
  "slow-down": 2,
  "strong-warning": 3,
};

function missingArraySlot(array: readonly unknown[], index: number): boolean {
  return !(index in array) || array[index] === undefined;
}

function checkedItem(item: LoadItem): LoadItem {
  if (item.kind !== "skill" && item.kind !== "tool") {
    throw new TypeError("item kind must be skill or tool");
  }
  if (typeof item.loaded !== "boolean") {
    throw new TypeError("item loaded must be a boolean");
  }
  // Let the canonical scorer validate token values and all measurement fields.
  return { ...item };
}

function isPresent(item: LoadItem): boolean {
  return (
    item.inContext !== false &&
    (item.loaded || item.resident || item.inContext === true) &&
    !(item.kind === "tool" && item.definitionInContext === false)
  );
}

function score(
  initial: Omit<LoadScoreInput, "items">,
  items: Map<string, LoadItem>,
): LoadScore {
  return calculateLoadScore({ ...initial, items: [...items.values()] });
}

/**
 * Replays keyed additions, edits, unloads, and context clears against one
 * measurement. A batch is validated completely before a new state is scored.
 */
export function calculateLoadScoreMixedSequence(
  input: LoadScoreMixedSequenceInput,
): LoadScoreMixedSequence {
  const items = new Map<string, LoadItem>();
  for (let index = 0; index < input.items.length; index += 1) {
    if (missingArraySlot(input.items, index)) {
      throw new TypeError(`items[${index}] is missing`);
    }
    const entry = input.items[index];
    if (typeof entry.key !== "string" || entry.key.length === 0) {
      throw new TypeError(`items[${index}].key must be a non-empty string`);
    }
    if (items.has(entry.key))
      throw new RangeError(`duplicate key: ${entry.key}`);
    const item = checkedItem(entry.item);
    items.set(entry.key, {
      ...item,
      ...(item.resident && item.residentTokens === undefined
        ? { residentTokens: isPresent(item) ? item.tokens : 0 }
        : {}),
    });
  }

  const initial = score(input.initial, items);
  let previous = initial;
  const steps: LoadScoreMixedSequence["steps"][number][] = [];

  for (let index = 0; index < input.batches.length; index += 1) {
    if (missingArraySlot(input.batches, index)) {
      throw new TypeError(`batches[${index}] is missing`);
    }
    const batch = input.batches[index];
    const touched = new Set<string>();
    const additions: [string, LoadItem][] = [];
    const changes: [string, LoadItem][] = [];
    const removals: string[] = [];
    const clears: string[] = [];
    const touch = (key: string, label: string) => {
      if (typeof key !== "string" || key.length === 0) {
        throw new TypeError(`${label} key must be a non-empty string`);
      }
      if (touched.has(key))
        throw new RangeError(`duplicate edit for key: ${key}`);
      touched.add(key);
    };

    for (const [field, destination] of [
      ["additions", additions],
      ["changes", changes],
    ] as const) {
      const entries = batch[field] ?? [];
      for (let itemIndex = 0; itemIndex < entries.length; itemIndex += 1) {
        if (missingArraySlot(entries, itemIndex)) {
          throw new TypeError(
            `batches[${index}].${field}[${itemIndex}] is missing`,
          );
        }
        const entry = entries[itemIndex];
        touch(entry.key, field);
        const item = checkedItem(entry.item);
        if (field === "additions") {
          if (items.has(entry.key))
            throw new RangeError(`duplicate key: ${entry.key}`);
          destination.push([
            entry.key,
            { ...item, resident: false, residentTokens: undefined },
          ]);
        } else {
          if (!items.has(entry.key))
            throw new RangeError(`unknown key: ${entry.key}`);
          const current = items.get(entry.key)!;
          destination.push([
            entry.key,
            {
              ...item,
              inContext: item.inContext ?? current.inContext,
              definitionInContext:
                item.definitionInContext ?? current.definitionInContext,
              resident: current.resident,
              residentTokens: current.residentTokens,
            },
          ]);
        }
      }
    }
    for (const [field, destination] of [
      ["removals", removals],
      ["clears", clears],
    ] as const) {
      const keys = batch[field] ?? [];
      for (let keyIndex = 0; keyIndex < keys.length; keyIndex += 1) {
        if (missingArraySlot(keys, keyIndex)) {
          throw new TypeError(
            `batches[${index}].${field}[${keyIndex}] is missing`,
          );
        }
        const key = keys[keyIndex];
        touch(key, field);
        if (!items.has(key)) throw new RangeError(`unknown key: ${key}`);
        destination.push(key);
      }
    }

    const next = new Map(items);
    for (const [key, item] of additions) next.set(key, item);
    for (const [key, item] of changes) next.set(key, item);
    for (const key of removals) {
      const current = next.get(key)!;
      next.set(key, {
        ...current,
        loaded: false,
        ...(isPresent(current) ? { inContext: true } : {}),
      });
    }
    for (const key of clears) {
      const current = next.get(key)!;
      next.set(key, { ...current, loaded: false, inContext: false });
    }

    const currentScore = score(input.initial, next);
    const upward: (typeof LEVELS)[number][] = [];
    const downward: (typeof LEVELS)[number][] = [];
    if (previous.level !== null && currentScore.level !== null) {
      const before = LEVEL_RANK[previous.level];
      const after = LEVEL_RANK[currentScore.level];
      for (const level of LEVELS) {
        const rank = LEVEL_RANK[level];
        if (before < rank && after >= rank) upward.push(level);
        if (before >= rank && after < rank) downward.push(level);
      }
    }
    steps.push({
      step: index + 1,
      score: currentScore,
      crossings: { upward, downward },
    });
    items.clear();
    for (const [key, item] of next) items.set(key, item);
    previous = currentScore;
  }

  return { initial, steps };
}
