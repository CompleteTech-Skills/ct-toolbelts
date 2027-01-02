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

function isWholeToken(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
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

function safeAdd(a: number, b: number): number | null {
  const sum = a + b;
  return Number.isSafeInteger(sum) && sum >= 0 ? sum : null;
}

function scoreCompact(
  initial: Omit<LoadScoreInput, "items">,
  totalCount: number,
  totalTokens: number,
  fixedCapacity: number | null,
): LoadScore {
  const compactInput: LoadScoreInput = {
    items: [],
    residentCount: totalCount,
    residentTokens: totalTokens,
    ...(fixedCapacity !== null ? { totalContext: fixedCapacity } : {}),
    ...(initial.multiplier !== undefined
      ? { multiplier: initial.multiplier }
      : {}),
  };
  return calculateLoadScore(compactInput);
}

/**
 * Replays keyed additions, edits, unloads, and context clears against one
 * measurement. A batch is validated completely before a new state is scored.
 */
export function calculateLoadScoreMixedSequence(
  input: LoadScoreMixedSequenceInput,
): LoadScoreMixedSequence {
  const items = new Map<string, LoadItem>();
  let listedCount = 0;
  let listedTokens = 0;
  let listedResidentTokens = 0;
  let canCompact = true;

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
    const present = isPresent(item);
    const stored: LoadItem = {
      ...item,
      ...(item.resident && item.residentTokens === undefined
        ? { residentTokens: present ? item.tokens : 0 }
        : {}),
    };
    items.set(entry.key, stored);

    if (canCompact) {
      if (!isWholeToken(stored.tokens)) {
        canCompact = false;
      } else {
        if (present) {
          const nextCount = safeAdd(listedCount, 1);
          const nextTokens = safeAdd(listedTokens, stored.tokens);
          if (nextCount === null || nextTokens === null) {
            canCompact = false;
          } else {
            listedCount = nextCount;
            listedTokens = nextTokens;
          }
        }
        if (canCompact && stored.resident) {
          const residentValue = stored.residentTokens ?? stored.tokens;
          const nextResident = isWholeToken(residentValue)
            ? safeAdd(listedResidentTokens, residentValue)
            : null;
          if (nextResident === null) {
            canCompact = false;
          } else {
            listedResidentTokens = nextResident;
          }
        }
      }
    }
  }

  const initial = score(input.initial, items);

  let unlistedResidentCount = 0;
  let unlistedResidentTokens = 0;
  let fixedCapacity: number | null = null;

  if (canCompact) {
    const rawUnlistedCount = input.initial.residentCount ?? 0;
    const rawUnlistedTokens = input.initial.residentTokens ?? 0;
    if (
      !isWholeToken(rawUnlistedCount) ||
      !isWholeToken(rawUnlistedTokens) ||
      (rawUnlistedCount === 0 && rawUnlistedTokens > 0)
    ) {
      canCompact = false;
    } else {
      unlistedResidentCount = rawUnlistedCount;
      unlistedResidentTokens = rawUnlistedTokens;
      const initialTotalCount = safeAdd(unlistedResidentCount, listedCount);
      const initialTotalTokens = safeAdd(unlistedResidentTokens, listedTokens);
      if (
        initialTotalCount === null ||
        initialTotalTokens === null ||
        (initialTotalCount === 0 && initialTotalTokens > 0)
      ) {
        canCompact = false;
      }
    }
  }

  if (canCompact) {
    if (input.initial.freeContext !== undefined) {
      if (!isWholeToken(input.initial.freeContext)) {
        canCompact = false;
      } else {
        const residentTotal = safeAdd(
          unlistedResidentTokens,
          listedResidentTokens,
        );
        const cap =
          residentTotal === null
            ? null
            : safeAdd(input.initial.freeContext, residentTotal);
        if (cap === null) {
          canCompact = false;
        } else {
          fixedCapacity = cap;
        }
      }
    } else if (input.initial.totalContext !== undefined) {
      if (!isWholeToken(input.initial.totalContext)) {
        canCompact = false;
      } else {
        fixedCapacity = input.initial.totalContext;
      }
    } else {
      fixedCapacity = null;
    }
  }

  let previous = initial;
  const steps: LoadScoreMixedSequence["steps"][number][] = [];

  for (let index = 0; index < input.batches.length; index += 1) {
    if (missingArraySlot(input.batches, index)) {
      throw new TypeError(`batches[${index}] is missing`);
    }
    const batch = input.batches[index];
    const touched = new Set<string>();
    const updates: [string, LoadItem, LoadItem | undefined][] = [];
    const touch = (key: string, label: string) => {
      if (typeof key !== "string" || key.length === 0) {
        throw new TypeError(`${label} key must be a non-empty string`);
      }
      if (touched.has(key))
        throw new RangeError(`duplicate edit for key: ${key}`);
      touched.add(key);
    };

    for (const field of ["additions", "changes"] as const) {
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
          updates.push([
            entry.key,
            { ...item, resident: false, residentTokens: undefined },
            undefined,
          ]);
        } else {
          if (!items.has(entry.key))
            throw new RangeError(`unknown key: ${entry.key}`);
          const current = items.get(entry.key)!;
          updates.push([
            entry.key,
            {
              ...item,
              inContext: item.inContext ?? current.inContext,
              definitionInContext:
                item.definitionInContext ?? current.definitionInContext,
              resident: current.resident,
              residentTokens: current.residentTokens,
            },
            current,
          ]);
        }
      }
    }
    for (const field of ["removals", "clears"] as const) {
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
        const current = items.get(key)!;
        if (field === "removals") {
          updates.push([
            key,
            {
              ...current,
              loaded: false,
              ...(isPresent(current) ? { inContext: true } : {}),
            },
            current,
          ]);
        } else {
          updates.push([
            key,
            { ...current, loaded: false, inContext: false },
            current,
          ]);
        }
      }
    }

    let currentScore: LoadScore;
    if (canCompact) {
      let nextListedCount = listedCount;
      let nextListedTokens = listedTokens;
      let batchCompact = true;

      for (const [, nextItem, currentItem] of updates) {
        if (!isWholeToken(nextItem.tokens)) {
          batchCompact = false;
          break;
        }
        if (currentItem !== undefined && isPresent(currentItem)) {
          nextListedCount -= 1;
          nextListedTokens -= currentItem.tokens;
        }
        if (isPresent(nextItem)) {
          const addedCount = safeAdd(nextListedCount, 1);
          const addedTokens = safeAdd(nextListedTokens, nextItem.tokens);
          if (addedCount === null || addedTokens === null) {
            batchCompact = false;
            break;
          }
          nextListedCount = addedCount;
          nextListedTokens = addedTokens;
        }
      }

      if (batchCompact && nextListedCount >= 0 && nextListedTokens >= 0) {
        const nextTotalCount = safeAdd(unlistedResidentCount, nextListedCount);
        const nextTotalTokens = safeAdd(
          unlistedResidentTokens,
          nextListedTokens,
        );
        if (
          nextTotalCount !== null &&
          nextTotalTokens !== null &&
          !(nextTotalCount === 0 && nextTotalTokens > 0)
        ) {
          currentScore = scoreCompact(
            input.initial,
            nextTotalCount,
            nextTotalTokens,
            fixedCapacity,
          );
          for (const [key, nextItem] of updates) items.set(key, nextItem);
          listedCount = nextListedCount;
          listedTokens = nextListedTokens;
        } else {
          canCompact = false;
          for (const [key, nextItem] of updates) items.set(key, nextItem);
          currentScore = score(input.initial, items);
        }
      } else {
        canCompact = false;
        for (const [key, nextItem] of updates) items.set(key, nextItem);
        currentScore = score(input.initial, items);
      }
    } else {
      for (const [key, nextItem] of updates) items.set(key, nextItem);
      currentScore = score(input.initial, items);
    }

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
    previous = currentScore;
  }

  return { initial, steps };
}
